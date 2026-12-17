//! Default sampled motion policy, not enabled in the production kernel.

use super::{rotate, step, Input, State, Vec3};
use core::fmt;
use libm::sqrt;

const FORCE_FLOOR: f64 = 5.0;

#[derive(Clone, Copy)]
pub struct Constants {
    pub g: f64,
    pub heart_to_com: f64,
    pub heart_to_rail: Option<f64>,
    pub friction: f64,
    pub drag: f64,
    pub mass: f64,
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

#[derive(Clone, Copy)]
pub struct Intent {
    pub shape: Shape,
    pub energy: Energy,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    GeometryCruise,
}

impl Error {
    pub fn diagnostic(&self) -> &'static str {
        match self {
            Self::GeometryCruise => "geometry: only driven forward cruise is supported",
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

#[derive(Debug)]
pub enum Lane {
    Forces(ForceQuantity),
    Energy,
}

/// A nonfinite payload is retained at the motion boundary but is an
/// evaluation error at the solve boundary.
#[derive(Debug)]
pub struct Refusal {
    pub tick: usize,
    pub lane: Lane,
    pub need: f64,
    pub have: f64,
}

impl Refusal {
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
        Some(NonfiniteRefusal(self, have))
    }
}

struct NonfiniteRefusal<'a>(&'a Refusal, &'static str);

impl fmt::Display for NonfiniteRefusal<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let Self(refusal, have) = self;
        write!(
            f,
            "{}: nonfinite refusal values (need {}, have {have})",
            match &refusal.lane {
                Lane::Forces(quantity) => quantity.label(),
                Lane::Energy => "energy",
            },
            refusal.need
        )
    }
}

#[derive(Debug)]
pub enum Stop {
    Refused(Refusal),
    Evaluation(Error),
}

fn forces(
    state: &State,
    Constants {
        g, heart_to_com: h, ..
    }: Constants,
    tick: usize,
    normal: f64,
    lateral: f64,
    roll: f64,
) -> Result<Vec3, Stop> {
    let v = state.speed;
    let reject = |quantity, need, have| {
        Stop::Refused(Refusal {
            tick,
            lane: Lane::Forces(quantity),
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

fn sign(value: f64) -> f64 {
    if value == 0.0 || value.is_nan() {
        value
    } else {
        value.signum()
    }
}

// Two-argument Math.hypot on the pinned Bun/Linux reference uses the
// non-FMA Borges correction (arXiv:1904.09481). The last bit can decide
// whether free motion advances, both in the load and in rail work.
fn work_norm(x: f64, y: f64) -> f64 {
    if x.is_infinite() || y.is_infinite() {
        return f64::INFINITY;
    }
    if x.is_nan() || y.is_nan() {
        return f64::NAN;
    }
    let (x, y) = (x.abs(), y.abs());
    let (large, small) = (x.max(y), x.min(y));
    // Keep the squared terms in range with exact binary scaling. For
    // widely separated magnitudes the small square cannot affect the norm.
    const DOWN: f64 = f64::from_bits((1023 - 600) << 52);
    const HIGH: f64 = f64::from_bits((1023 + 511) << 52);
    const LOW: f64 = f64::from_bits((1023 - 459) << 52);
    const RATIO: f64 = f64::EPSILON / 4.0;
    let scale = if large > HIGH {
        if small <= large * RATIO {
            return large + small;
        }
        DOWN
    } else if small < LOW {
        if large >= small / RATIO {
            return large + small;
        }
        1.0 / DOWN
    } else {
        if small <= large * RATIO {
            return large + small;
        }
        1.0
    };
    let (a, b) = (large * scale, small * scale);
    let h = sqrt(a * a + b * b);
    // Evaluate h² − a² − b² without subtracting the rounded squares.
    let residual = if h <= 2.0 * b {
        let d = h - b;
        a * (2.0 * d - a) + (d - 2.0 * (a - b)) * d
    } else {
        let d = h - a;
        2.0 * d * (a - 2.0 * b) + ((4.0 * d - b) * b + d * d)
    };
    (h - residual / (2.0 * h)) / scale
}

fn free_roll(
    state: &State,
    omega: Vec3,
    rate: f64,
    c: Constants,
    tick: usize,
) -> Result<f64, Stop> {
    let probe = step(
        &State {
            position: [0.0; 3],
            speed: 1.0,
            distance: 0.0,
            ..*state
        },
        Input { omega, a: 0.0 },
        1.0 / rate,
    );
    let rise = probe.position[1] * rate;
    let up_y = |rotation| rotate(rotation, [0.0, 1.0, 0.0])[1];
    let offset = c.heart_to_com * (up_y(probe.rotation) - up_y(state.rotation));
    let v0 = state.speed;
    let direction = if v0 != 0.0 { sign(v0) } else { -sign(rise) };
    let stall = |have| {
        Stop::Refused(Refusal {
            tick,
            lane: Lane::Energy,
            need: 0.0,
            have,
        })
    };
    if direction == 0.0 {
        return Err(stall(v0));
    }

    // Coulomb load is at the heart, not the COM. Drag uses v0*v1 and
    // v1 = 2*travel*rate - v0, contributing to both polynomial coefficients.
    let [x, y, z, w] = state.rotation;
    let lift = rotate([-x, -y, -z, w], [0.0, c.g, 0.0]);
    let load = work_norm(
        (v0 * omega[0] + lift[1]) / c.g,
        (-v0 * omega[1] + lift[0]) / c.g,
    );
    let rail = c.heart_to_rail.unwrap_or(0.0);
    let (rolling, coulomb) = if truthy(rail) {
        (c.friction * c.g * load, 0.0)
    } else {
        (0.0, direction * c.friction * c.g * load)
    };
    let k = c.drag / c.mass;
    let a = 2.0 * rate * rate + 2.0 * k * v0.abs() * rate;
    let b = (c.g * rise - 2.0 * v0 * rate + coulomb) + (-direction * k * v0 * v0);
    let height_work = c.g * offset;
    let disc = b * b - 4.0 * a * height_work;
    if !(disc >= 0.0) {
        return Err(stall(v0));
    }
    let q = -0.5 * (b + (if b >= 0.0 { 1.0 } else { -1.0 }) * sqrt(disc));
    let mut travel = if height_work < 0.0 && q * direction < 0.0 {
        height_work / q
    } else {
        q / a
    };
    if truthy(rolling) {
        // Rail work is convex in travel. Start at the outer root without
        // rail loss; do not continue past the moving side of the minimum.
        let offset = rail / rate;
        let lateral = offset * omega[2];
        for i in 0..=32 {
            let forward = travel - offset * omega[0];
            let length = work_norm(forward, lateral);
            let work = rolling * length;
            let balance = (a * travel + b) * travel + height_work + work;
            let scale =
                (a * travel * travel).abs() + (b * travel).abs() + height_work.abs() + work.abs();
            if balance.abs() <= f64::EPSILON * scale {
                break;
            }
            let slope = 2.0 * a * travel
                + b
                + if truthy(length) {
                    rolling * forward / length
                } else {
                    0.0
                };
            if i == 32 || slope * direction <= 0.0 {
                return Err(stall(v0));
            }
            let next = travel - balance / slope;
            if next == travel {
                break;
            }
            travel = next;
        }
    }
    let v1 = 2.0 * travel * rate - v0;
    if !(v1 * direction > 0.0) {
        return Err(stall(v1));
    }
    Ok((v1 - v0) * rate)
}

// Match the reference's numeric conditions, including NaN and signed zero.
fn truthy(value: f64) -> bool {
    value != 0.0 && !value.is_nan()
}

fn driven(speed: f64, target: f64, accel: f64, rate: f64) -> f64 {
    let gap = target - speed;
    let capture = gap.abs() * rate;
    let limit = if accel.is_nan() || capture.is_nan() {
        f64::NAN
    } else if capture < accel {
        capture
    } else {
        accel
    };
    sign(gap) * limit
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
            let a = match energy {
                Energy::Driven { target, accel } => driven(state.speed, target, accel, rate),
                Energy::Free => free_roll(state, omega, rate, constants, tick)?,
            };
            Input { omega, a }
        }
    };
    Ok((input, step(state, input, 1.0 / rate)))
}
