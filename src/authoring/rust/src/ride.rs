//! Evaluate any resolved saved ride without a scene.

use crate::{Energy, RideState};
use kexedit_trajectory_kernel::{State, motion, policy};

const RATE: f64 = 100.0;

impl From<&Energy> for policy::Energy {
    fn from(energy: &Energy) -> Self {
        match *energy {
            Energy::Free => Self::Free,
            Energy::Driven { target, accel } => Self::Driven { target, accel },
        }
    }
}

pub(crate) fn evaluate_ride(
    state: &RideState,
    length: f64,
    intents: &[policy::Intent],
) -> Result<motion::Evaluation, String> {
    let constants = &state.constants;
    motion::evaluate(
        motion::Source {
            length,
            intents,
            initial: State {
                position: state.initial.position,
                rotation: state.initial.rotation,
                speed: state.initial.speed,
                distance: 0.0,
            },
            rate: RATE,
            constants: policy::Constants {
                g: constants.g,
                heart_to_com: constants.heart_to_com,
                heart_to_rail: constants.heart_to_rail,
                mass: constants.mass,
                friction: constants.friction,
                drag: constants.drag,
            },
        },
        None,
    )
    .map_err(|error| error.diagnostic().to_owned())
}
