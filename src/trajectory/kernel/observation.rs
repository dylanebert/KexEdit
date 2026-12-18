//! Zero-offset queries over validated packed policy rows.

use super::publication::{Row, Verdict};
use super::{gravity_lift, rotate, transverse_load, Input, State};
use libm::atan2;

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
    if !(tick >= 0.0 && tick <= rows.len().saturating_sub(1) as f64 && tick == tick.trunc())
        || (rows.len() == 1 && !matches!(verdict, Verdict::Complete))
    {
        return None;
    }
    let (state, input) = unpack(rows.get(tick as usize)?);
    Some(observe(state, input, g))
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
