use super::*;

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
    Execution::new(8, NonZeroUsize::new(4).unwrap())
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
    ride.set_inputs(&[input(0.0); 6], EndReason::Complete, 6.0)
        .unwrap();
    ride.edit_inputs(6, &[input(0.0)]).unwrap();
    assert_eq!(ride.count(), 8, "native exact-append count");
    assert_eq!(ride.end_tick(), 7, "native exact-append endTick");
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
                // Observe the stored inputs in place of marching, then simulate a
                // successful march clearing pending work. Stage 2 owns actual resumes.
                let a = ride
                    .inputs()
                    .iter()
                    .map(|i| {
                        assert_eq!(i.omega, input(i.a).omega, "native {id} omega for a={}", i.a);
                        i.a.to_string()
                    })
                    .collect::<Vec<_>>()
                    .join(",");
                assert_eq!(
                    format!(
                        "{}:{}:{a}",
                        ride.restart_chunk(),
                        ride.initial().unwrap().speed
                    ),
                    expected[1],
                    "native {id} prefix"
                );
                ride.pending = usize::MAX;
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
