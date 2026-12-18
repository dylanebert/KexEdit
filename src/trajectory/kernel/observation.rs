//! Motion queries over validated packed policy rows.

use super::policy::norm2;
use super::publication::{Row, Verdict};
use super::{apply_rotation_vector, gravity_lift, rotate, transverse_load, Input, State};
use libm::{atan2, sqrt};

#[derive(Clone, Copy, Debug)]
pub struct Observation {
    pub lateral: f64,
    pub normal: f64,
    pub longitudinal: f64,
    /// Bank about forward, in radians; undefined for vertical forward.
    pub bank: f64,
    pub roll_rad_per_second: f64,
    pub speed_mps: f64,
}

fn unpack(row: &Row) -> (State, Input) {
    (
        State {
            position: row.position.map(f64::from),
            rotation: row.rotation.map(f64::from),
            speed: f64::from(row.speed),
            distance: f64::from(row.distance),
        },
        Input {
            omega: row.omega.map(f64::from),
            a: f64::from(row.a),
        },
    )
}

fn observe(state: State, input: Input, g: f64) -> Observation {
    let lift = gravity_lift(state.rotation, g);
    let [lateral, normal] = transverse_load(state.speed, input.omega, lift, g);
    let right_y = rotate(state.rotation, [1.0, 0.0, 0.0])[1];
    let up_y = rotate(state.rotation, [0.0, 1.0, 0.0])[1];
    Observation {
        lateral,
        normal,
        longitudinal: (input.a - lift[2]) / g,
        bank: atan2(-right_y, up_y),
        roll_rad_per_second: input.omega[2],
        speed_mps: state.speed,
    }
}

/// Read a solved integer tick. An immediate refusal retains its initial row
/// but does not make it observable, unlike a complete singleton.
pub fn at_tick(rows: &[Row], verdict: &Verdict, g: f64, tick: f64) -> Option<Observation> {
    let (state, input) = unpack(solved_row(rows, verdict, tick)?);
    Some(observe(state, input, g))
}

fn solved_row<'a>(rows: &'a [Row], verdict: &Verdict, tick: f64) -> Option<&'a Row> {
    if !(tick >= 0.0 && tick <= rows.len().saturating_sub(1) as f64 && tick == tick.trunc())
        || (rows.len() == 1 && !matches!(verdict, Verdict::Complete))
    {
        return None;
    }
    rows.get(tick as usize)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum QueryError {
    NonFiniteOffset,
    NonForwardTraversal,
}

impl QueryError {
    pub fn message(self) -> &'static str {
        match self {
            Self::NonFiniteOffset => "offset: expected finite meters",
            Self::NonForwardTraversal => "nonzero offset requires a forward traversal (nonnegative speed and strictly increasing distance)",
        }
    }
}

/// Prepared reader for a signed displacement in meters. Validate the whole
/// retained prefix once, even if a subsequent tick or station has no coverage.
pub struct StationReader<'a> {
    rows: &'a [Row],
    verdict: &'a Verdict,
    g: f64,
    rate: f64,
    offset: f64,
}

impl<'a> StationReader<'a> {
    pub fn new(
        rows: &'a [Row],
        verdict: &'a Verdict,
        g: f64,
        rate: f64,
        offset: f64,
    ) -> Result<Self, QueryError> {
        if !offset.is_finite() {
            return Err(QueryError::NonFiniteOffset);
        }
        if offset != 0.0 && rows.len() > 1 {
            let forward = rows.iter().enumerate().all(|(i, row)| {
                row.speed >= 0.0 && (i == 0 || row.distance > rows[i - 1].distance)
            });
            if !forward {
                return Err(QueryError::NonForwardTraversal);
            }
        }
        Ok(Self {
            rows,
            verdict,
            g,
            rate,
            offset,
        })
    }

    /// None for an unreadable tick, an uncovered station or zero station speed.
    pub fn read(&self, tick: f64) -> Option<Observation> {
        let (mut current, mut input) = unpack(solved_row(self.rows, self.verdict, tick)?);
        if self.offset != 0.0 {
            let station = current.distance + self.offset;
            if self.rows.len() == 1
                || station < f64::from(self.rows.first()?.distance)
                || station > f64::from(self.rows.last()?.distance)
            {
                return None;
            }
            // The first row at or beyond the station owns the input, including
            // at its endpoint. The next row starts a different held interval.
            let hi = self
                .rows
                .partition_point(|row| f64::from(row.distance) < station);
            let (end, held) = unpack(&self.rows[hi]);
            let mut station_speed = end.speed;
            current.rotation = end.rotation;
            if end.distance != station {
                let (start, _) = unpack(&self.rows[hi - 1]);
                let f = (station - start.distance) / (end.distance - start.distance);
                // Under constant acceleration, squared speed is linear in station.
                station_speed = norm2(sqrt(1.0 - f) * start.speed, sqrt(f) * end.speed);
                let time_fraction = f * (start.speed + end.speed) / (start.speed + station_speed);
                let dt = time_fraction / self.rate;
                let [pitch, yaw, roll] = held.omega;
                current.rotation =
                    apply_rotation_vector(start.rotation, [pitch * dt, yaw * dt, -roll * dt]);
            }
            if station_speed == 0.0 {
                return None;
            }
            let ratio = current.speed / station_speed;
            input.omega = held.omega.map(|omega| omega * ratio);
        }
        Some(observe(current, input, self.g))
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Sample {
    pub value: f64,
    pub tick: usize,
}

#[derive(Clone, Copy, Debug)]
pub struct Range {
    pub min: Sample,
    pub max: Sample,
}

#[derive(Clone, Copy, Debug)]
pub struct Extrema {
    pub height: Range,
    pub speed: Range,
    pub normal: Range,
    pub lateral: Range,
}

/// Summarize the retained rows, including the initial row on immediate refusal.
/// Strict comparisons preserve the first tick of each tied extremum.
pub fn extrema(rows: &[Row], g: f64) -> Option<Extrema> {
    let values = |row: &Row| {
        let (state, input) = unpack(row);
        let [lateral, normal] =
            transverse_load(state.speed, input.omega, gravity_lift(state.rotation, g), g);
        [state.position[1], state.speed, normal, lateral]
    };
    let mut ranges = values(rows.first()?).map(|value| {
        let sample = Sample { value, tick: 0 };
        Range {
            min: sample,
            max: sample,
        }
    });
    for (tick, row) in rows.iter().enumerate().skip(1) {
        for (range, value) in ranges.iter_mut().zip(values(row)) {
            if value < range.min.value {
                range.min = Sample { value, tick };
            }
            if value > range.max.value {
                range.max = Sample { value, tick };
            }
        }
    }
    let [height, speed, normal, lateral] = ranges;
    Some(Extrema {
        height,
        speed,
        normal,
        lateral,
    })
}
