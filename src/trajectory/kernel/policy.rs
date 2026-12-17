//! Driven policy slice, not enabled in the production kernel.

use super::{step, Input, State, Vec3};

#[derive(Clone, Copy)]
pub enum Shape {
    Rates(Vec3),
    Geometry(Vec3),
}

#[derive(Clone, Copy)]
pub enum Energy {
    Driven { target: f64, accel: f64 },
    Free,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    GeometryCruise,
    UnimplementedFree,
}

impl Error {
    pub fn diagnostic(&self) -> &'static str {
        match self {
            Self::GeometryCruise => "geometry: only driven forward cruise is supported",
            Self::UnimplementedFree => "free motion is not implemented in the driven slice",
        }
    }
}

/// Resolve against the tick-start state, then feed the accepted input to the
/// same transition as the resolved-input march. Errors do not advance the state.
pub fn advance(
    state: &State,
    shape: Shape,
    energy: Energy,
    rate: f64,
) -> Result<(Input, State), Error> {
    let input = match (shape, energy) {
        (Shape::Geometry(per_meter), Energy::Driven { target, .. })
            if state.speed.is_finite() && state.speed > 0.0 && target == state.speed =>
        {
            Input {
                omega: per_meter.map(|w| w * state.speed),
                a: 0.0,
            }
        }
        (Shape::Geometry(_), _) => return Err(Error::GeometryCruise),
        (Shape::Rates(omega), Energy::Driven { target, accel }) => {
            let gap = target - state.speed;
            let capture = gap.abs() * rate;
            // Preserve Math.sign's zero and Math.min's NaN propagation; Rust's
            // signum and min alone do not have those semantics.
            let sign = if gap == 0.0 || gap.is_nan() {
                gap
            } else {
                gap.signum()
            };
            let limit = if accel.is_nan() || capture.is_nan() {
                f64::NAN
            } else if capture < accel {
                capture
            } else {
                accel
            };
            Input {
                omega,
                a: sign * limit,
            }
        }
        (Shape::Rates(_), Energy::Free) => return Err(Error::UnimplementedFree),
    };
    Ok((input, step(state, input, 1.0 / rate)))
}
