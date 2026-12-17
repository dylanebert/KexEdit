use kexedit_trajectory_kernel::{
    policy::{advance, Constants, Energy, Error, Intent, Stop},
    State,
};

pub(super) fn check_policy_boundary(name: &str, initial_speed: f64, intents: &[Intent]) {
    let constants = Constants {
        g: 9.81,
        heart_to_com: 0.0,
        heart_to_rail: 0.0,
        friction: 0.0,
        drag: 0.0,
        mass: 1.0,
    };
    let mut state = State {
        position: [0.0; 3],
        rotation: [0.0, 0.0, 0.0, 1.0],
        speed: initial_speed,
        distance: 0.0,
    };
    match name {
        "v3-rates" => {
            let intent = intents[0];
            for speed in [8.0, 16.0] {
                state.speed = speed;
                let (input, _) =
                    advance(&state, intent.shape, intent.energy, 100.0, constants, 0).unwrap();
                assert_eq!(
                    input.omega,
                    [0.125, -0.25, 0.0],
                    "{name} tick 0 at {speed} m/s"
                );
            }
        }
        "v4-both-seams" => {
            let intent = intents[2];
            // These dyadic curvatures times 16 m/s are exact angular velocities.
            let (input, _) =
                advance(&state, intent.shape, intent.energy, 100.0, constants, 2).unwrap();
            assert_eq!(input.omega, [2.0, -1.0, 4.0], "{name} tick 2 at cruise");
            assert_eq!(input.a, 0.0, "{name} tick 2 at cruise");
            state.speed = 8.0;
            assert!(
                matches!(
                    advance(&state, intent.shape, intent.energy, 100.0, constants, 2),
                    Err(Stop::Evaluation(Error::GeometryCruise))
                ),
                "{name} tick 2 off cruise"
            );
            let energy = Energy::Driven {
                target: 8.0,
                accel: 0.75,
            };
            let (input, _) = advance(&state, intent.shape, energy, 100.0, constants, 2).unwrap();
            assert_eq!(
                input.omega,
                [1.0, -0.5, 2.0],
                "{name} tick 2 at half cruise speed"
            );
        }
        "v4-free-geometry" => {
            let intent = intents[0];
            assert!(
                matches!(
                    advance(&state, intent.shape, intent.energy, 100.0, constants, 0),
                    Err(Stop::Evaluation(Error::GeometryCruise))
                ),
                "{name} tick 0: policy must reject free geometry"
            );
        }
        _ => unreachable!(),
    }
}
