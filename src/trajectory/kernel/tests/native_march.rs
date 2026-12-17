use kexedit_trajectory_kernel::{march, Input, State};

const STEPS: usize = 128;
const DT: f64 = 1.0 / STEPS as f64;
// Unpacked analytic fixture bound from docs/rust-core-inventory.md.
const ROUNDING: f64 = 1e-9;
const INITIAL: State = State {
    position: [0.0; 3],
    rotation: [0.0, 0.0, 0.0, 1.0],
    speed: 3.0,
    distance: 0.0,
};

fn near(tick: usize, field: &str, actual: f64, expected: f64, bound: f64) {
    assert!(
        (actual - expected).abs() <= bound,
        "tick {tick} {field}: expected {expected} ± {bound}, got {actual}"
    );
}

fn check(
    initial: State,
    inputs: &[Input],
    analytic: impl Fn(f64) -> State,
    position_bound: impl Fn(usize) -> f64,
) {
    let mut states = march(initial, inputs, DT);
    for tick in 0..=inputs.len() {
        let actual = states
            .next()
            .unwrap_or_else(|| panic!("missing tick {tick}"));
        let expected = analytic(tick as f64 * DT);
        for (i, axis) in ["x", "y", "z"].into_iter().enumerate() {
            near(
                tick,
                axis,
                actual.position[i],
                expected.position[i],
                position_bound(tick),
            );
        }
        for (i, axis) in ["qx", "qy", "qz", "qw"].into_iter().enumerate() {
            near(
                tick,
                axis,
                actual.rotation[i],
                expected.rotation[i],
                ROUNDING,
            );
        }
        near(tick, "speed", actual.speed, expected.speed, ROUNDING);
        near(
            tick,
            "distance",
            actual.distance,
            expected.distance,
            ROUNDING,
        );
    }
    assert!(states.next().is_none(), "extra state after final tick");
}

#[test]
fn straight() {
    // A half-turn about Y points local forward along world +Z. Switch the
    // acceleration halfway so replaying a single input cannot pass.
    let initial = State {
        position: [1.0, 2.0, 3.0],
        rotation: [0.0, 1.0, 0.0, 0.0],
        distance: 8.0,
        ..INITIAL
    };
    let mut inputs = [Input {
        omega: [0.0; 3],
        a: 2.0,
    }; STEPS];
    inputs[STEPS / 2..].fill(Input {
        omega: [0.0; 3],
        a: -1.0,
    });
    let analytic = |t: f64| {
        let (speed, travel) = if t <= 0.5 {
            (3.0 + 2.0 * t, 3.0 * t + t * t)
        } else {
            let u = t - 0.5;
            (4.0 - u, 1.75 + 4.0 * u - 0.5 * u * u)
        };
        State {
            position: [1.0, 2.0, 3.0 + travel],
            speed,
            distance: 8.0 + travel,
            ..initial
        }
    };
    check(initial, &[], analytic, |_| 0.0);
    check(initial, &inputs, analytic, |_| 0.0);
}

#[test]
fn circle() {
    let inputs = [Input {
        omega: [0.0, 1.0, 0.0],
        a: 0.0,
    }; STEPS];
    check(
        INITIAL,
        &inputs,
        |t| State {
            position: [3.0 * (t.cos() - 1.0), 0.0, -3.0 * t.sin()],
            rotation: [0.0, (0.5 * t).sin(), 0.0, (0.5 * t).cos()],
            distance: 3.0 * t,
            ..INITIAL
        },
        |_| ROUNDING,
    );
}

#[test]
fn helix() {
    let inputs = [Input {
        omega: [0.0, 0.6, 0.8],
        a: 0.0,
    }; STEPS];
    // About axis (0, 0.6, -0.8), the initial forward has a constant
    // parallel part (0, 0.48, -0.64) and a rotating perpendicular part.
    check(
        INITIAL,
        &inputs,
        |t| {
            let s = (0.5 * t).sin();
            State {
                position: [
                    1.8 * (t.cos() - 1.0),
                    1.44 * (t - t.sin()),
                    -1.92 * t - 1.08 * t.sin(),
                ],
                rotation: [0.0, 0.6 * s, -0.8 * s, (0.5 * t).cos()],
                distance: 3.0 * t,
                ..INITIAL
            }
        },
        |_| ROUNDING,
    );
}

#[test]
fn accelerating_turn() {
    let a = 2.0;
    let inputs = [Input {
        omega: [0.0, 1.0, 0.0],
        a,
    }; STEPS];
    check(
        INITIAL,
        &inputs,
        |t| {
            let speed = 3.0 + a * t;
            // Integrate (3 + a*t) * (-sin(t), 0, -cos(t)) in world coordinates.
            State {
                position: [
                    speed * t.cos() - 3.0 - a * t.sin(),
                    0.0,
                    -speed * t.sin() + a * (1.0 - t.cos()),
                ],
                rotation: [0.0, (0.5 * t).sin(), 0.0, (0.5 * t).cos()],
                speed,
                distance: 3.0 * t + 0.5 * a * t * t,
            }
            // Inventory allowance for replacing linear speed by midpoint speed:
            // |a| * |omega| * dt^3 / 12 per tick, with |omega| = 1.
        },
        |tick| ROUNDING + tick as f64 * a * DT.powi(3) / 12.0,
    );
}
