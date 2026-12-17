use super::legacy_regions::{body_rates, handoffs, Handoff};
use kexedit_trajectory_kernel::{
    policy::{advance, Constants, Energy, Error, Intent, Shape, Stop},
    prescriptions::{resolve, Region, Samples, Speed},
    State,
};

const CASES: &str = include_str!("legacy-span-cases.tsv");
const REFERENCE: &str = include_str!("legacy-span-reference.tsv");

fn scalar(sample: Samples<'_>, name: &str, lane: &str, tick: usize) -> f64 {
    match sample {
        Samples::Scalar(value) => value,
        Samples::PerTick(_) => panic!("{name} {lane} tick {tick}: expected scalar region"),
    }
}

fn energy_fields(energy: Energy) -> String {
    match energy {
        Energy::Free => "free".into(),
        Energy::Driven { target, accel } => format!("driven\t{target}\t{accel}"),
    }
}

fn check_policy_boundary(name: &str, initial_speed: f64, intents: &[Intent]) {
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

pub(super) fn check() {
    let mut reference = REFERENCE.lines();
    for case in CASES.split("\ncase\t").skip(1) {
        let mut lines = case.lines();
        let header: Vec<_> = lines.next().unwrap().split('\t').collect();
        let [name, version, speed, kind, params @ ..] = header.as_slice() else {
            panic!("bad case header")
        };
        let parse = |s: &str| s.parse::<f64>().unwrap();
        let energy = match (*kind, params) {
            ("free", []) => Energy::Free,
            ("driven", [target, accel]) => Energy::Driven {
                target: parse(target),
                accel: parse(accel),
            },
            _ => panic!("{name}: invalid energy fixture"),
        };
        let spans: Vec<_> = lines
            .map(|line| {
                let parts: Vec<_> = line.split('\t').collect();
                let [kind, start, end, x, y, z] = parts.try_into().unwrap();
                (
                    kind,
                    start.parse::<usize>().unwrap(),
                    end.parse::<usize>().unwrap(),
                    [parse(x), parse(y), parse(z)],
                )
            })
            .collect();
        let length = spans.last().unwrap().2;
        let view = match (*version, spans.as_slice()) {
            ("3", [("body-rates", 0, end, rates)]) => body_rates(*end, *rates, energy),
            ("4", _) => {
                let spans: Vec<_> = spans
                    .iter()
                    .map(|&(kind, start, end, values)| Region {
                        start,
                        end,
                        prescription: match kind {
                            "forces" => Handoff::Forces(values),
                            "geometry" => Handoff::Geometry(values),
                            _ => panic!("{name}: invalid v4 span {kind}"),
                        },
                    })
                    .collect();
                handoffs(&spans, energy)
            }
            _ => panic!("{name}: spans do not match version {version}"),
        };
        let lanes = view.lanes();
        let mut compare = |actual: String| {
            assert_eq!(
                reference.next(),
                Some(actual.as_str()),
                "{name}: first differing row (left: pin; right: native)"
            );
        };
        compare(format!("{name}\t{length}"));
        for (lane, regions) in [
            ("pitch", lanes.pitch),
            ("yaw", lanes.yaw),
            ("roll", lanes.roll),
        ] {
            for region in regions {
                let (quantity, values) = region.prescription;
                let (start, end) = (region.start, region.end);
                let value = scalar(values, name, lane, start);
                compare(format!(
                    "{lane}\t{}\t{start}\t{end}\t{value}",
                    quantity.label()
                ));
            }
        }
        for region in lanes.speed {
            let (start, end) = (region.start, region.end);
            compare(match region.prescription {
                Speed::Free => format!("speed\tfree\t{start}\t{end}"),
                Speed::Driven { target, accel } => format!(
                    "speed\tspeedMps\t{start}\t{end}\t{}\t{}",
                    scalar(target, name, "speed target", start),
                    scalar(accel, name, "speed limit", start)
                ),
            });
        }
        let mut intents = vec![
            Intent {
                shape: Shape::Rates([0.0; 3]),
                energy: Energy::Free
            };
            length
        ];
        resolve(lanes, &mut intents).unwrap_or_else(|e| panic!("{name}: {e}"));
        for (tick, &Intent { shape, energy }) in intents.iter().enumerate() {
            let (kind, [x, y, z]) = match shape {
                Shape::Rates(values) => ("rates", values),
                Shape::Geometry(values) => ("geometry", values),
                Shape::Forces {
                    normal,
                    lateral,
                    roll,
                } => ("forces", [normal, lateral, roll]),
            };
            compare(format!(
                "intent\t{tick}\t{kind}\t{x}\t{y}\t{z}\t{}",
                energy_fields(energy)
            ));
        }
        check_policy_boundary(name, parse(speed), &intents);
    }
    assert_eq!(reference.next(), None);
    println!("v3 and v4: native regions and intents match pin; policy checks pass");
}
