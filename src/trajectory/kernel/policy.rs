//! Sampled driven and force policies, not enabled in the production kernel.

use super::{rotate, step, Input, State, Vec3};
use core::fmt;
use libm::sqrt;

const FORCE_FLOOR: f64 = 5.0;

#[derive(Clone, Copy)]
pub struct Constants {
    pub g: f64,
    pub heart_to_com: f64,
}

#[derive(Clone, Copy)]
pub enum Shape {
    Rates(Vec3),
    Geometry(Vec3),
    Forces {
        normal: f64,
        lateral: f64,
        roll: f64,
    },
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

#[derive(Debug, PartialEq, Eq)]
pub enum ForceQuantity {
    SpeedMagnitude,
    NormalDiscriminant,
    LateralDenominator,
}

impl ForceQuantity {
    pub fn label(&self) -> &'static str {
        match self {
            Self::SpeedMagnitude => "speed magnitude",
            Self::NormalDiscriminant => "normal discriminant",
            Self::LateralDenominator => "lateral denominator × speed",
        }
    }
}

/// An unsatisfiable force prescription at the motion boundary. A nonfinite
/// payload is retained here but is an evaluation error at the solve boundary.
#[derive(Debug)]
pub struct ForceRefusal {
    pub tick: usize,
    pub quantity: ForceQuantity,
    pub need: f64,
    pub have: f64,
}

impl ForceRefusal {
    pub fn evaluation_error(&self) -> Option<impl fmt::Display + '_> {
        let have = if self.have.is_nan() {
            "NaN"
        } else if self.have == f64::INFINITY {
            "Infinity"
        } else if self.have == f64::NEG_INFINITY {
            "-Infinity"
        } else {
            return None;
        };
        Some(NonfiniteForceRefusal(self, have))
    }
}

struct NonfiniteForceRefusal<'a>(&'a ForceRefusal, &'static str);

impl fmt::Display for NonfiniteForceRefusal<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Self(refusal, have) = self;
        write!(
            f,
            "{}: nonfinite refusal values (need {}, have {have})",
            refusal.quantity.label(),
            refusal.need
        )
    }
}

#[derive(Debug)]
pub enum Stop {
    Refused(ForceRefusal),
    Evaluation(Error),
}

fn forces(
    state: &State,
    Constants { g, heart_to_com: h }: Constants,
    tick: usize,
    normal: f64,
    lateral: f64,
    roll: f64,
) -> Result<Vec3, Stop> {
    let v = state.speed;
    let reject = |quantity, need, have| {
        Stop::Refused(ForceRefusal {
            tick,
            quantity,
            need,
            have,
        })
    };
    if !(v.abs() >= FORCE_FLOOR) {
        return Err(reject(ForceQuantity::SpeedMagnitude, FORCE_FLOOR, v.abs()));
    }
    let [x, y, z, w] = state.rotation;
    let lift = rotate([-x, -y, -z, w], [0.0, g, 0.0]);
    let wz = -roll;
    // Keep the reference's operation order. Reassociation changes both the
    // threshold rounding and the reachable overflow branches.
    let c = g * normal - lift[1] + h * wz * wz;
    let disc = v * v - 4.0 * h * c;
    if !(disc >= 0.0) {
        return Err(reject(ForceQuantity::NormalDiscriminant, 0.0, disc));
    }
    let pitch = (2.0 * c) / (v + v.signum() * sqrt(disc));
    let across = v - h * pitch;
    let lateral_product = across * v;
    if !(lateral_product > 0.0) {
        return Err(reject(
            ForceQuantity::LateralDenominator,
            0.0,
            lateral_product,
        ));
    }
    Ok([pitch, (lift[0] - g * lateral) / across, roll])
}

/// Resolve against the tick-start state, then feed the accepted input to the
/// same transition as the resolved-input march. Neither stops nor errors advance the state.
pub fn advance(
    state: &State,
    shape: Shape,
    energy: Energy,
    rate: f64,
    constants: Constants,
    tick: usize,
) -> Result<(Input, State), Stop> {
    let input = match (shape, energy) {
        (Shape::Geometry(per_meter), Energy::Driven { target, .. })
            if state.speed.is_finite() && state.speed > 0.0 && target == state.speed =>
        {
            Input {
                omega: per_meter.map(|w| w * state.speed),
                a: 0.0,
            }
        }
        (Shape::Geometry(_), _) => return Err(Stop::Evaluation(Error::GeometryCruise)),
        (shape, energy) => {
            let omega = match shape {
                Shape::Rates(omega) => omega,
                Shape::Forces {
                    normal,
                    lateral,
                    roll,
                } => forces(state, constants, tick, normal, lateral, roll)?,
                Shape::Geometry(_) => unreachable!(),
            };
            let Energy::Driven { target, accel } = energy else {
                return Err(Stop::Evaluation(Error::UnimplementedFree));
            };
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
    };
    Ok((input, step(state, input, 1.0 / rate)))
}
