//! Pack the policy prefix, separately from execution and spatial resampling.

use super::policy::{advance, Constants, Error as PolicyError, Intent, Lane, Refusal, Stop};
use super::{Input, State};

pub const VERSION: u32 = 1;

/// Contiguous native-endian floats. Compatibility with external schemas is checked at the boundary.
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

impl Row {
    fn pack(state: State, input: Input) -> Self {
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
}

impl Error {
    pub fn diagnostic(&self) -> &'static str {
        match self {
            Self::EmptyIntents => "run intents: expected at least one intent",
            Self::Evaluation(error) => error.diagnostic(),
        }
    }
}

pub struct Publication {
    pub rate: f64,
    pub constants: Constants,
    pub verdict: Verdict,
    pub rows: Vec<Row>,
}

impl Publication {
    pub fn end_tick(&self) -> usize {
        self.rows.len() - 1
    }
}

const REST: Input = Input {
    omega: [0.0; 3],
    a: 0.0,
};

/// Run the sampled policy in f64 and pack only emitted rows. The first row
/// carries the first accepted input, if any. Each later row carries its cause.
/// Header and lane validation are not part of this packer.
pub fn publish(
    initial: State,
    intents: &[Intent],
    rate: f64,
    constants: Constants,
) -> Result<Publication, Error> {
    if intents.is_empty() {
        return Err(Error::EmptyIntents);
    }
    let mut rows = vec![Row::pack(initial, REST)];
    let mut state = initial;
    let mut verdict = Verdict::Complete;
    for (tick, intent) in intents.iter().enumerate() {
        match advance(&state, intent.shape, intent.energy, rate, constants, tick) {
            Ok((input, next)) => {
                if tick == 0 {
                    rows[0] = Row::pack(initial, input);
                }
                rows.push(Row::pack(next, input));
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
    Ok(Publication {
        rate,
        constants,
        verdict,
        rows,
    })
}
