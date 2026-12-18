use super::*;
use crate::{
    policy::Constants,
    publication::{floats, validate, Header, VERSION},
};

const DT: f64 = 0.01;

const CASES: &str = include_str!("../../../oracle/rust-core/restart-edit-cases.tsv");
const REFERENCE: &str = include_str!("../../../oracle/rust-core/restart-edit-reference.tsv");

fn reason(text: &str) -> EndReason {
    match text {
        "complete" => EndReason::Complete,
        "stalled" => EndReason::Stalled,
        "unsatisfiable" => EndReason::Unsatisfiable,
        _ => panic!("unknown reason {text}"),
    }
}

fn execution() -> Execution {
    Execution::new(8, NonZeroUsize::new(4).unwrap(), DT)
}

fn input(a: f64) -> Input {
    Input {
        omega: [a, -a, a / 2.0],
        a,
    }
}

#[test]
fn exact_append_metadata() {
    let mut ride = execution();
    ride.set_initial(initial());
    ride.set_inputs(&[input(0.0); 6], EndReason::Complete, 6.0)
        .unwrap();
    assert_eq!(ride.march(), Ok(0));
    ride.edit_inputs(6, &[input(0.0)]).unwrap();
    assert_eq!(ride.count(), 8, "native exact-append count");
    assert_eq!(ride.end_tick(), 7, "native exact-append endTick");
    assert_eq!(ride.march(), Ok(1));
    assert_readable(&ride);
}

#[test]
fn pinned_edit_sequence() {
    let mut ride = execution();
    assert!(ride.initial().is_none());
    let cases: Vec<_> = CASES
        .lines()
        .filter(|line| !line.starts_with('#'))
        .collect();
    assert_eq!(cases.len(), REFERENCE.lines().count());
    let mut expected_end = 0;
    for (case, reference) in cases.into_iter().zip(REFERENCE.lines()) {
        let fields: Vec<_> = case.split('\t').collect();
        let expected: Vec<_> = reference.split('\t').collect();
        let id = fields[0];
        assert_eq!(id, expected[0]);
        let rows: Vec<_> = fields
            .get(3)
            .filter(|&&s| s != "-")
            .into_iter()
            .flat_map(|s| s.split(','))
            .map(|s| input(s.parse().unwrap()))
            .collect();
        let snapshot = |ride: &Execution| {
            ride.inputs()
                .iter()
                .map(|i| (i.omega, i.a))
                .collect::<Vec<_>>()
        };
        let before = snapshot(&ride);
        let result = match fields[1] {
            "set" => ride.set_inputs(&rows, reason(fields[4]), fields[2].parse().unwrap()),
            "edit" => ride.edit_inputs(fields[2].parse().unwrap(), &rows),
            "initial" => {
                ride.set_initial(State {
                    position: [0.0; 3],
                    rotation: [0.0, 0.0, 0.0, 1.0],
                    speed: fields[2].parse().unwrap(),
                    distance: 0.0,
                });
                Ok(())
            }
            "march" => {
                let restart = ride.march().unwrap();
                let a = ride
                    .ticks()
                    .iter()
                    .skip(1)
                    .map(|row| {
                        assert_eq!(
                            row.omega,
                            input(row.a.into()).omega.map(|v| v as f32),
                            "native {id} omega for a={}",
                            row.a
                        );
                        row.a.to_string()
                    })
                    .collect::<Vec<_>>()
                    .join(",");
                assert_eq!(
                    format!("{}:{}:{a}", restart, ride.ticks()[0].speed),
                    expected[1],
                    "native {id} prefix"
                );
                assert_readable(&ride);
                Ok(())
            }
            op => panic!("unknown operation {op}"),
        };
        if fields[1] != "march" {
            assert_eq!(
                result.as_ref().map(|_| "ok").unwrap_or_else(|e| e.as_str()),
                expected[1],
                "native {id} diagnostic"
            );
        }
        if fields[1] == "edit" && result.is_err() {
            assert_eq!(
                snapshot(&ride),
                before,
                "native {id} rejected direct edit changed inputs"
            );
        }
        let count: usize = expected[2].parse().unwrap();
        assert_eq!(ride.count(), count, "native {id} count");
        // The pin leaves endTick stale on extension. An empty failed replacement
        // keeps the previous endpoint, just as the pin keeps its previous endpoint.
        if count != 0 {
            expected_end = count - 1;
        }
        assert_eq!(
            ride.end_tick(),
            expected_end,
            "native {id} endTick (pin: {})",
            expected[3]
        );
        assert_eq!(
            ride.end_reason(),
            reason(expected[4]),
            "native {id} endReason"
        );
        assert_eq!(
            ride.restart_chunk(),
            expected[5].parse::<usize>().unwrap(),
            "native {id} restart"
        );
    }
}

fn initial() -> State {
    State {
        position: [0.123456789, -2.345678901, 3.456789012],
        rotation: [0.0, 0.0, 0.0, 1.0],
        speed: 20.123456789,
        distance: 0.234567891,
    }
}

fn assert_readable(ride: &Execution) {
    validate(
        &Header {
            version: VERSION,
            count: ride.count(),
            end_tick: ride.end_tick(),
            rate: 1.0 / DT,
            constants: Constants {
                g: 9.81,
                heart_to_com: 0.0,
                heart_to_rail: None,
                friction: 0.0,
                drag: 0.0,
                mass: 1.0,
            },
        },
        floats(ride.ticks()),
    )
    .unwrap();
}

fn state_bits(state: State) -> [u64; 9] {
    let [x, y, z] = state.position;
    let [qx, qy, qz, qw] = state.rotation;
    [x, y, z, qx, qy, qz, qw, state.speed, state.distance].map(f64::to_bits)
}

fn fresh_match(ride: &Execution, case: &str) {
    let inputs = ride.inputs();
    assert_eq!(ride.ticks().len(), inputs.len() + 1, "{case}: tick range");
    let chunk = ride.chunk.get();
    assert_eq!(
        ride.checkpoints().len(),
        inputs.len() / chunk + 1,
        "{case}: checkpoint range"
    );
    let states: Vec<_> = march(ride.initial().unwrap(), inputs, DT).collect();
    for (tick, (&state, packed)) in states.iter().zip(ride.ticks()).enumerate() {
        let row = Row::pack(state, inputs[tick.saturating_sub(1)]);
        let bits = |row: &Row| {
            floats(std::slice::from_ref(row))
                .iter()
                .map(|v| v.to_bits())
                .collect::<Vec<_>>()
        };
        assert_eq!(bits(packed), bits(&row), "{case}: packed tick {tick}");
    }
    for (i, (&checkpoint, &state)) in ride
        .checkpoints()
        .iter()
        .zip(states.iter().step_by(chunk))
        .enumerate()
    {
        assert_eq!(
            state_bits(checkpoint),
            state_bits(state),
            "{case}: checkpoint tick {}",
            i * chunk
        );
    }
    assert_readable(ride);
}

#[test]
fn full_precision_restart() {
    let mut ride = execution();
    let rows = [input(0.345678912); 7];
    ride.set_initial(initial());
    ride.set_inputs(&rows, EndReason::Complete, 7.0).unwrap();
    assert_eq!(ride.march(), Ok(0));
    ride.edit_inputs(5, &[input(-0.765432189)]).unwrap();
    assert_eq!(ride.march(), Ok(1));
    fresh_match(&ride, "late edit from checkpoint 4");
}

#[test]
fn resumed_march_sequence() {
    let mut ride = Execution::new(5001, NonZeroUsize::new(1024).unwrap(), DT);
    let rows: Vec<_> = (0..5000)
        .map(|t| input((t as f64 * 0.013).sin() + 0.123456789))
        .collect();
    let replace = |ride: &mut Execution, n: usize| {
        ride.set_inputs(&rows[..n], EndReason::Complete, n as f64)
            .unwrap();
    };
    let check = |ride: &mut Execution, restart, case| {
        assert_eq!(ride.march(), Ok(restart), "{case}: restart");
        fresh_match(ride, case);
    };
    replace(&mut ride, rows.len());
    assert_eq!(ride.march(), Err("ride march: no initial state"));
    assert_eq!(ride.ticks().len(), rows.len() + 1);
    assert!(floats(ride.ticks()).iter().all(|v| v.to_bits() == 0));
    assert!(ride.checkpoints().is_empty());
    ride.set_initial(initial());
    check(&mut ride, 0, "seed");
    check(&mut ride, 4, "no-op repeat");

    ride.edit_inputs(3500, &[input(0.4)]).unwrap();
    check(&mut ride, 3, "late edit");
    ride.edit_inputs(2047, &[input(-0.9)]).unwrap();
    check(&mut ride, 1, "edit producing boundary tick 2048");
    ride.edit_inputs(2048, &[input(0.8)]).unwrap();
    check(&mut ride, 2, "edit after boundary tick 2048");
    ride.edit_inputs(0, &[input(-0.2)]).unwrap();
    check(&mut ride, 0, "row zero edit");
    assert_eq!(ride.ticks()[0].a, -0.2_f32);
    assert_eq!(ride.ticks()[1].a, -0.2_f32);

    let changed = State {
        position: [1.1, 2.2, 3.3],
        rotation: [0.0, 0.0, 1.0, 0.0],
        speed: 15.2,
        distance: 4.3,
    };
    ride.set_initial(changed);
    check(&mut ride, 0, "initial replacement");
    replace(&mut ride, 2047);
    check(&mut ride, 0, "shrink just before a boundary tick");
    ride.edit_inputs(2047, &rows[2047..]).unwrap();
    check(&mut ride, 1, "regrow through boundary to exact capacity");
    check(&mut ride, 4, "repeat after regrowth");

    assert!(ride.set_inputs(&[], EndReason::Complete, 0.0).is_err());
    assert_eq!(ride.march(), Ok(0));
    assert!(ride.ticks().is_empty() && ride.checkpoints().is_empty());
    ride.edit_inputs(0, &rows[..1]).unwrap();
    check(&mut ride, 0, "recover from empty replacement");
}
