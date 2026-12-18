#![cfg(feature = "policy-test")]

use kexedit_trajectory_kernel::{
    execution::{EndReason, Execution},
    path_execution::PathExecution,
    Input, State,
};
use std::{fmt::Write, num::NonZeroUsize};

fn inputs(batch: &str) -> Vec<Input> {
    batch
        .split(',')
        .map(|a| Input {
            omega: [0.0; 3],
            a: a.parse().unwrap(),
        })
        .collect()
}

#[test]
fn path_pass_matches_pin() {
    let cases = include_str!("../../../../oracle/rust-core/path-pass-cases.tsv");
    let reference = include_str!("../../../../oracle/rust-core/path-pass-reference.tsv");
    assert_eq!(cases.lines().count(), reference.lines().count());
    let mut ride = PathExecution::new(
        Execution::new(8, NonZeroUsize::new(4).unwrap(), 1.0),
        4,
        0.5,
    );
    for (case, expected) in cases.lines().zip(reference.lines()) {
        let mut args = case.split('\t');
        let id = args.next().unwrap();
        let (expected_id, expected) = expected.split_once('\t').unwrap();
        assert_eq!(id, expected_id);
        let actual = match args.next().unwrap() {
            "initial" => {
                let speed = args.next().unwrap().parse().unwrap();
                let x = args.next().unwrap_or("0").parse().unwrap();
                ride.execution_mut().set_initial(State {
                    position: [x, 0.0, 0.0],
                    rotation: [0.0, 0.0, 0.0, 1.0],
                    speed,
                    distance: 0.0,
                });
                "ok".into()
            }
            "set" => {
                let rows = inputs(args.next().unwrap());
                ride.execution_mut()
                    .set_inputs(&rows, EndReason::Complete, rows.len() as f64)
                    .unwrap();
                "ok".into()
            }
            "edit" => {
                let from = args.next().unwrap().parse().unwrap();
                ride.execution_mut()
                    .edit_inputs(from, &inputs(args.next().unwrap()))
                    .unwrap();
                "ok".into()
            }
            "pass" => ride
                .pass()
                .map(|generation| generation.to_string())
                .unwrap_or_else(|error| error),
            "read" => match ride.path() {
                Ok(path) => {
                    assert_eq!(
                        path.generation.to_string(),
                        expected.split('\t').next().unwrap(),
                        "{id}: generation"
                    );
                    let h = &path.header;
                    let mut result = format!(
                        "{}\t{}\t{}\t{}\t{}\t[]\t",
                        path.generation, h.version, h.count, h.spacing, h.length
                    );
                    for byte in path.poses.iter().flatten().flat_map(|v| v.to_le_bytes()) {
                        write!(result, "{byte:02x}").unwrap();
                    }
                    result
                }
                Err(error) => error.into(),
            },
            op => panic!("unknown operation {op}"),
        };
        assert_eq!(actual, expected, "{id}: result");
        if id == "overflow" {
            assert_eq!(
                ride.execution_mut().ticks().last().unwrap().distance,
                2.0,
                "overflow: march reached the edited endpoint"
            );
        } else if id == "packed-overflow" {
            let ticks = ride.execution_mut().ticks();
            assert!(ticks[1].distance.is_finite());
            assert_eq!(ticks[2].distance, f32::INFINITY);
        }
    }
}
