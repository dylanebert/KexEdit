//! Trajectory integration and optional resolved-intent evaluation.

#![cfg_attr(all(target_arch = "wasm32", not(feature = "motion")), no_std)]

#[cfg(all(target_arch = "wasm32", not(feature = "motion")))]
mod wasm;

#[cfg(any(not(target_arch = "wasm32"), feature = "motion"))]
pub mod spatial;
#[cfg(all(target_arch = "wasm32", not(feature = "motion")))]
mod spatial;

#[cfg(feature = "policy-test")]
mod spatial_oracle;

#[cfg(any(not(target_arch = "wasm32"), feature = "motion"))]
pub mod placement;

#[cfg(feature = "policy-test")]
mod placement_oracle;

#[cfg(feature = "motion")]
pub mod execution;

#[cfg(feature = "motion")]
pub mod path_execution;

#[cfg(feature = "policy-test")]
mod path_oracle;

#[cfg(feature = "policy-test")]
mod execution_oracle;

#[cfg(feature = "motion")]
pub mod motion;

#[cfg(feature = "motion")]
pub mod policy;

#[cfg(feature = "policy-test")]
mod policy_test;

#[cfg(feature = "motion")]
pub mod publication;

#[cfg(feature = "motion")]
pub mod observation;

#[cfg(feature = "policy-test")]
mod observation_oracle;

#[cfg(feature = "policy-test")]
pub use policy_test::decoded_trace;

#[cfg(feature = "motion")]
pub mod prescriptions;

#[cfg(feature = "policy-test")]
pub mod shaped_oracle;

#[cfg(feature = "motion")]
pub mod shaped_regions;

#[cfg(feature = "motion")]
pub mod shapes;

#[cfg(not(feature = "motion"))]
use libm::sqrt;
use libm::{cos, sin};

// Stable libm uses software square root on WASM. The motion core has std,
// so use the correctly rounded f64.sqrt instruction directly.
#[cfg(feature = "motion")]
fn sqrt(x: f64) -> f64 {
    x.sqrt()
}

type Vec3 = [f64; 3];
type Quat = [f64; 4];

#[derive(Clone, Copy)]
pub struct State {
    pub position: Vec3,
    /// Unit quaternion in (x, y, z, w) order.
    pub rotation: Quat,
    pub speed: f64,
    pub distance: f64,
}

/// Resolved controls held for one tick.
#[derive(Clone, Copy)]
pub struct Input {
    /// Pitch, yaw and roll in rad/s about local +X, +Y and −Z.
    pub omega: Vec3,
    /// Signed acceleration in m/s².
    pub a: f64,
}

/// Yield the initial state and then one state per resolved input, in order.
/// `dt` is the duration of each tick in seconds. Inputs are already resolved;
/// this march does not apply ride policies or validate their verdicts.
pub fn march(initial: State, inputs: &[Input], dt: f64) -> impl Iterator<Item = State> + '_ {
    core::iter::once(initial).chain(inputs.iter().scan(initial, move |state, &input| {
        *state = step(state, input, dt);
        Some(*state)
    }))
}

const FORWARD: Vec3 = [0.0, 0.0, -1.0];

fn multiply(p: Quat, q: Quat) -> Quat {
    [
        p[3] * q[0] + p[0] * q[3] + p[1] * q[2] - p[2] * q[1],
        p[3] * q[1] - p[0] * q[2] + p[1] * q[3] + p[2] * q[0],
        p[3] * q[2] + p[0] * q[1] - p[1] * q[0] + p[2] * q[3],
        p[3] * q[3] - p[0] * q[0] - p[1] * q[1] - p[2] * q[2],
    ]
}

fn rotate(q: Quat, v: Vec3) -> Vec3 {
    let [x, y, z, w] = q;
    let tx = 2.0 * (y * v[2] - z * v[1]);
    let ty = 2.0 * (z * v[0] - x * v[2]);
    let tz = 2.0 * (x * v[1] - y * v[0]);
    [
        v[0] + w * tx + (y * tz - z * ty),
        v[1] + w * ty + (z * tx - x * tz),
        v[2] + w * tz + (x * ty - y * tx),
    ]
}

#[cfg(feature = "motion")]
fn gravity_lift([x, y, z, w]: Quat, g: f64) -> Vec3 {
    rotate([-x, -y, -z, w], [0.0, g, 0.0])
}

/// Lateral and normal specific force at the heart, in g. Roll about the
/// forward axis does not accelerate the heart along either transverse axis.
#[cfg(feature = "motion")]
fn transverse_load(v: f64, omega: Vec3, lift: Vec3, g: f64) -> [f64; 2] {
    [(-v * omega[1] + lift[0]) / g, (v * omega[0] + lift[1]) / g]
}

fn sinc(x: f64) -> f64 {
    if x.abs() < 1e-4 {
        1.0 - (x * x) / 6.0
    } else {
        sin(x) / x
    }
}

fn exp_map(r: Vec3) -> Quat {
    let half = 0.5 * sqrt(r[0] * r[0] + r[1] * r[1] + r[2] * r[2]);
    let k = 0.5 * sinc(half);
    [r[0] * k, r[1] * k, r[2] * k, cos(half)]
}

fn apply_rotation_vector(rotation: Quat, r: Vec3) -> Quat {
    let q = multiply(rotation, exp_map(r));
    let norm = sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2] + q[3] * q[3]);
    [q[0] / norm, q[1] / norm, q[2] / norm, q[3] / norm]
}

/// `integrator.ts` `step`: exponential map in rotation, exact chord in position.
fn step(state: &State, Input { omega, a }: Input, dt: f64) -> State {
    #[cfg(feature = "policy-test")]
    execution_oracle::STEPS.with(|steps| steps.set(steps.get() + 1));
    let body = [omega[0], omega[1], -omega[2]];
    let r = [body[0] * dt, body[1] * dt, body[2] * dt];
    let theta = sqrt(r[0] * r[0] + r[1] * r[1] + r[2] * r[2]);
    let half_turn = rotate(exp_map([r[0] / 2.0, r[1] / 2.0, r[2] / 2.0]), FORWARD);
    let mut chord = half_turn;
    if theta > 0.0 {
        let n = [r[0] / theta, r[1] / theta, r[2] / theta];
        let along = n[0] * FORWARD[0] + n[1] * FORWARD[1] + n[2] * FORWARD[2];
        let k = sinc(theta / 2.0);
        for c in 0..3 {
            chord[c] = along * n[c] + k * (half_turn[c] - along * n[c]);
        }
    }
    let travel = (state.speed + 0.5 * a * dt) * dt;
    let world = rotate(state.rotation, chord);
    let rotation = apply_rotation_vector(state.rotation, r);
    State {
        position: [
            state.position[0] + world[0] * travel,
            state.position[1] + world[1] * travel,
            state.position[2] + world[2] * travel,
        ],
        rotation,
        speed: state.speed + a * dt,
        distance: state.distance + travel,
    }
}
