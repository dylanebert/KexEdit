//! Pack the policy prefix, separately from execution and spatial resampling.

use super::policy::{advance, Constants, Error as PolicyError, Intent, Lane, Refusal, Stop};
use super::{Input, State};
use std::mem::{offset_of, size_of, size_of_val};

pub const VERSION: u32 = 1;

/// Contiguous native-endian floats. Compatibility with external schemas is checked at the boundary.
#[derive(Default)]
#[repr(C)]
pub struct Row {
    pub position: [f32; 3],
    pub w: f32,
    pub rotation: [f32; 4],
    pub speed: f32,
    pub distance: f32,
    pub omega: [f32; 3],
    pub a: f32,
    pub reserved: [f32; 2],
}

const ROW_FLOATS: usize = size_of::<Row>() / size_of::<f32>();
pub(crate) const UNIT_TOLERANCE: f64 = 1e-4;

// Derive diagnostic lane positions from the native row; the oracle checks its
// layout against the external schema.
macro_rules! lanes {
    ($($field:ident),+ $(,)?) => {
        [$( (offset_of!(Row, $field) / size_of::<f32>(), stringify!($field)), )+]
    };
}
const LANES: [(usize, &str); 8] =
    lanes!(position, w, rotation, speed, distance, omega, a, reserved);

pub(crate) fn floats(rows: &[Row]) -> &[f32] {
    // SAFETY: repr(C) Row consists only of f32 scalars and arrays of f32.
    // They have the same alignment and no padding, and share the slice lifetime.
    unsafe {
        std::slice::from_raw_parts(rows.as_ptr().cast(), size_of_val(rows) / size_of::<f32>())
    }
}

impl Row {
    pub(crate) fn pack(state: State, input: Input) -> Self {
        Self {
            position: state.position.map(|v| v as f32),
            w: 0.0,
            rotation: state.rotation.map(|v| v as f32),
            speed: state.speed as f32,
            distance: state.distance as f32,
            omega: input.omega.map(|v| v as f32),
            a: input.a as f32,
            reserved: [0.0; 2],
        }
    }
}

pub enum Verdict {
    Complete,
    Stalled(Refusal),
    Unsatisfiable(Refusal),
}

#[derive(Debug)]
pub enum Error {
    EmptyIntents,
    Evaluation(PolicyError),
    Publication(String),
}

impl Error {
    pub fn diagnostic(&self) -> &str {
        match self {
            Self::EmptyIntents => "run intents: expected at least one intent",
            Self::Evaluation(error) => error.diagnostic(),
            Self::Publication(error) => error,
        }
    }
}

pub struct Publication {
    pub rate: f64,
    pub constants: Constants,
    pub verdict: Verdict,
    pub rows: Vec<Row>,
    /// One full-precision control per accepted tick; no row for the initial state.
    pub inputs: Vec<Input>,
    end_tick: usize,
}

impl Publication {
    pub fn end_tick(&self) -> usize {
        self.end_tick
    }
}

/// The numeric header fields that can be malformed in Rust. The verdict is
/// typed separately; an unknown end reason is not representable.
pub struct Header {
    pub version: u32,
    pub count: usize,
    pub rate: f64,
    pub end_tick: usize,
    pub constants: Constants,
}

fn size_error(count: usize) -> String {
    format!("trajectory ticks: count {count} exceeds addressable storage")
}

fn number(value: f64) -> String {
    ryu_js::Buffer::new().format(value).to_owned()
}

// Match the pinned Bun reader's four-argument Math.hypot accumulation.
// Both the norm threshold and the diagnostic use f64, after f32 packing.
// Callers handle non-finite lanes before computing the norm.
pub(crate) fn norm(rotation: &[f32]) -> f64 {
    let (mut max, mut sum) = (0.0_f64, 0.0_f64);
    for &component in rotation {
        let abs = f64::from(component).abs();
        if abs > max {
            let scale = max / abs;
            sum = sum.mul_add(scale * scale, 1.0);
            max = abs;
        } else if max != 0.0 {
            let scale = abs / max;
            sum = scale.mul_add(scale, sum);
        }
    }
    sum.sqrt() * max
}

/// Validate the representable publication header and the exact packed prefix.
pub fn validate(header: &Header, ticks: &[f32]) -> Result<(), String> {
    let Header {
        version,
        count,
        rate,
        end_tick,
        constants: c,
    } = *header;
    if version != VERSION {
        return Err(format!(
            "trajectory version: expected {VERSION}, got {version}"
        ));
    }
    if count == 0 {
        return Err("trajectory count: expected a positive integer, got 0".into());
    }
    let finite = |field, value: f64, lower: &str, in_range| {
        if value.is_finite() && in_range {
            Ok(())
        } else {
            Err(format!(
                "trajectory {field}: expected {lower}, got {}",
                number(value)
            ))
        }
    };
    finite("rate", rate, "a finite rate > 0", rate > 0.0)?;
    let last = count - 1;
    if end_tick != last {
        return Err(format!(
            "trajectory endTick: expected the last emitted tick {last}, got {end_tick}"
        ));
    }
    finite("g", c.g, "finite > 0", c.g > 0.0)?;
    finite("heartToCom", c.heart_to_com, "finite", true)?;
    finite("mass", c.mass, "finite > 0", c.mass > 0.0)?;
    if let Some(rail) = c.heart_to_rail {
        finite("heartToRail", rail, "finite", true)?;
    }
    finite("friction", c.friction, "finite >= 0", c.friction >= 0.0)?;
    finite("drag", c.drag, "finite >= 0", c.drag >= 0.0)?;

    let bytes = count
        .checked_mul(size_of::<Row>())
        .filter(|&bytes| bytes <= isize::MAX as usize)
        .ok_or_else(|| size_error(count))?;
    let expected = bytes / size_of::<f32>();
    if ticks.len() != expected {
        return Err(format!(
            "trajectory ticks: expected {expected} floats for count {count}, got {}",
            ticks.len()
        ));
    }
    let lane_offset = |offset| offset / size_of::<f32>();
    let rotation = lane_offset(offset_of!(Row, rotation));
    let w = lane_offset(offset_of!(Row, w));
    let reserved = lane_offset(offset_of!(Row, reserved));
    for (tick, row) in ticks.chunks_exact(ROW_FLOATS).enumerate() {
        for (k, &value) in row.iter().enumerate() {
            if !value.is_finite() {
                let &(_, lane) = LANES
                    .iter()
                    .rev()
                    .find(|&&(offset, _)| offset <= k)
                    .unwrap();
                return Err(format!(
                    "trajectory {lane}: tick {tick} float {k} is {}",
                    number(value.into())
                ));
            }
        }
        let norm = norm(&row[rotation..rotation + 4]);
        if (norm - 1.0).abs() > UNIT_TOLERANCE {
            return Err(format!(
                "trajectory rotation: tick {tick} quaternion norm {} is not unit",
                number(norm)
            ));
        }
        if row[w] != 0.0 {
            return Err(format!(
                "trajectory w: tick {tick} reserved w is {}",
                number(row[w].into())
            ));
        }
        let (x, y) = (row[reserved], row[reserved + 1]);
        if x != 0.0 || y != 0.0 {
            return Err(format!(
                "trajectory reserved: tick {tick} reserved lanes are {}, {}",
                number(x.into()),
                number(y.into())
            ));
        }
    }
    Ok(())
}

fn reserve_row(rows: &mut Vec<Row>) -> Result<(), Error> {
    rows.try_reserve(1).map_err(|_| {
        Error::Publication(format!(
            "trajectory ticks: cannot allocate space for count {}",
            rows.len() + 1
        ))
    })
}

const REST: Input = Input {
    omega: [0.0; 3],
    a: 0.0,
};

/// Run the sampled policy in f64 and pack only emitted rows. The first row
/// carries the first accepted input, if any. Each later row carries its cause.
/// Publication failures are errors, not policy verdicts.
pub fn publish(
    initial: State,
    intents: &[Intent],
    rate: f64,
    constants: Constants,
) -> Result<Publication, Error> {
    if intents.is_empty() {
        return Err(Error::EmptyIntents);
    }
    let mut rows = Vec::new();
    let mut inputs = Vec::new();
    reserve_row(&mut rows)?;
    rows.push(Row::pack(initial, REST));
    let mut state = initial;
    let mut verdict = Verdict::Complete;
    for (tick, intent) in intents.iter().enumerate() {
        match advance(&state, intent.shape, intent.energy, rate, constants, tick) {
            Ok((input, next)) => {
                if tick == 0 {
                    rows[0] = Row::pack(initial, input);
                }
                reserve_row(&mut rows)?;
                rows.push(Row::pack(next, input));
                inputs.try_reserve(1).map_err(|_| {
                    Error::Publication(format!(
                        "ride inputs: cannot allocate space for count {}",
                        tick + 1
                    ))
                })?;
                inputs.push(input);
                state = next;
            }
            Err(Stop::Refused(refusal)) => {
                verdict = match refusal.lane {
                    Lane::Energy => Verdict::Stalled(refusal),
                    Lane::Forces(_) => Verdict::Unsatisfiable(refusal),
                };
                break;
            }
            Err(Stop::Evaluation(error)) => return Err(Error::Evaluation(error)),
        }
    }
    let end_tick = rows.len() - 1;
    let header = Header {
        version: VERSION,
        count: rows.len(),
        rate,
        end_tick,
        constants,
    };
    validate(&header, floats(&rows)).map_err(Error::Publication)?;
    Ok(Publication {
        rate,
        constants,
        verdict,
        rows,
        inputs,
        end_tick,
    })
}
