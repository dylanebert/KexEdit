#![cfg(feature = "policy-test")]

use kexedit_trajectory_kernel::{
    execution::{EndReason, Execution},
    path_execution::{PathExecution, PublishedPath},
    Input, State,
};
use std::{fmt::Write, num::NonZeroUsize};

fn inputs(batch: &str) -> Vec<Input> {
    batch
        .split(',')
        .map(|row| {
            let (a, yaw) = row.split_once(':').unwrap_or((row, "0"));
            Input {
                omega: [0.0, yaw.parse().unwrap(), 0.0],
                a: a.parse().unwrap(),
            }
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
                .map(|result| result.generation.to_string())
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

const CHUNK: usize = 4;

fn dirty_ride() -> PathExecution {
    PathExecution::new(
        Execution::new(16, NonZeroUsize::new(CHUNK).unwrap(), 1.0),
        24,
        0.5,
    )
}

fn packed(path: &PublishedPath) -> Vec<[u32; 8]> {
    path.poses
        .iter()
        .map(|pose| pose.map(f32::to_bits))
        .collect()
}

fn readback(path: &PublishedPath) -> String {
    let mut result = format!(
        "{}\t{}\t{}\t",
        path.generation, path.header.count, path.header.length
    );
    for byte in path.poses.iter().flatten().flat_map(|v| v.to_le_bytes()) {
        write!(result, "{byte:02x}").unwrap();
    }
    result
}

#[test]
fn dirty_range_matches_publication() {
    let cases = include_str!("../../../../oracle/rust-core/path-dirty-cases.tsv");
    let reference = include_str!("../../../../oracle/rust-core/path-dirty-reference.tsv");
    assert_eq!(cases.lines().count(), reference.lines().count());
    let mut ride = dirty_ride();
    let mut previous = Vec::new();
    let mut retained = String::new();
    for (case, expected) in cases.lines().zip(reference.lines()) {
        let mut args = case.split('\t');
        let id = args.next().unwrap();
        let (expected_id, expected) = expected.split_once('\t').unwrap();
        assert_eq!(id, expected_id);
        match args.next().unwrap() {
            "initial" => {
                ride.execution_mut().set_initial(State {
                    position: [0.0; 3],
                    rotation: [0.0, 0.0, 0.0, 1.0],
                    speed: args.next().unwrap().parse().unwrap(),
                    distance: args.next().unwrap_or("0").parse().unwrap(),
                });
            }
            "set" => {
                let rows = inputs(args.next().unwrap());
                ride.execution_mut()
                    .set_inputs(&rows, EndReason::Complete, rows.len() as f64)
                    .unwrap();
            }
            "edit" => {
                let from = args.next().unwrap().parse().unwrap();
                ride.execution_mut()
                    .edit_inputs(from, &inputs(args.next().unwrap()))
                    .unwrap();
            }
            "march" => assert_eq!(
                ride.execution_mut().march().unwrap().to_string(),
                expected,
                "{id}: march restart"
            ),
            "read" => {
                let path = ride.path().unwrap();
                assert_eq!(
                    readback(path),
                    retained,
                    "{id}: retained generation, header and poses"
                );
                assert_eq!(
                    (path.header.version, path.header.spacing),
                    (1, 0.5),
                    "{id}: fixed header fields"
                );
                if id == "retained" {
                    assert_eq!(retained, expected, "{id}: pin readback");
                } else {
                    assert_eq!(
                        expected,
                        "path count: expected a non-negative integer, got NaN"
                    );
                }
            }
            "pass" => {
                if id == "overflow" {
                    assert_eq!(ride.pass().unwrap_err(), expected, "{id}: diagnostic");
                    continue;
                }
                if id == "indeterminate" {
                    assert!(expected
                        .ends_with("\tNaN\tpath count: expected a non-negative integer, got NaN"));
                    assert_eq!(ride.pass().unwrap_err(), "ride resample: invalid distance");
                    let ticks = ride.execution_mut().ticks();
                    assert_eq!([ticks[0].distance, ticks[1].distance], [f32::INFINITY; 2]);
                    continue;
                }
                let result = ride.pass().unwrap();
                let path = ride.path().unwrap();
                let current = packed(path);
                let mut first_change = None;
                for i in 0..previous.len().max(current.len()) {
                    if previous.get(i) != current.get(i) {
                        first_change.get_or_insert(i);
                        assert!(
                            result.dirty.contains(&(i / CHUNK)),
                            "{id}: first uncovered pose {i} (chunk {} outside {:?})",
                            i / CHUNK,
                            result.dirty
                        );
                    }
                }
                assert_eq!(
                    first_change,
                    match id {
                        "first" => Some(0),
                        "incoming" => Some(4),
                        "outgoing" | "separate" | "recovery" => Some(5),
                        "shrink" | "regrow" => Some(3),
                        "repeat" | "restore" => None,
                        _ => panic!("unknown pass {id}"),
                    },
                    "{id}: first changed or removed pose"
                );

                let mut fields = expected.splitn(5, '\t');
                let pin_generation = fields.next().unwrap();
                let pin_restart = fields.next().unwrap();
                let pin_first = fields.next().unwrap();
                let pin_end = fields.next().unwrap();
                retained = readback(path);
                let (generation, bytes) = retained.split_once('\t').unwrap();
                assert_eq!(
                    result.generation.to_string(),
                    generation,
                    "{id}: pass/read generation"
                );
                if id == "restore" {
                    // The pin had published the unreadable generation; its old NaN count also poisons dirty.end.
                    assert_eq!((pin_generation, pin_end), ("10", "NaN"));
                    assert_eq!((result.generation, result.dirty.end), (9, 4));
                } else {
                    assert_eq!(generation, pin_generation, "{id}: pin generation");
                    assert_eq!(result.dirty.end.to_string(), pin_end, "{id}: pin dirty end");
                }
                assert_eq!(result.restart.to_string(), pin_restart, "{id}: pin restart");
                match id {
                    "separate" | "recovery" => {
                        let pin_first: usize = pin_first.parse().unwrap();
                        assert!(
                            first_change.unwrap() / CHUNK < pin_first,
                            "{id}: pin coverage conflict"
                        );
                        assert_eq!(result.dirty.start, 1, "{id}: dirty since last publication");
                    }
                    _ => assert_eq!(
                        result.dirty.start.to_string(),
                        pin_first,
                        "{id}: pin dirty start"
                    ),
                }
                assert_eq!(
                    bytes,
                    fields.next().unwrap(),
                    "{id}: pin count, length and pose bytes"
                );
                previous = current;

                let execution = ride.execution_mut();
                let mut fresh = dirty_ride();
                fresh
                    .execution_mut()
                    .set_initial(execution.initial().unwrap());
                let rows = execution.inputs();
                fresh
                    .execution_mut()
                    .set_inputs(rows, EndReason::Complete, rows.len() as f64)
                    .unwrap();
                fresh.pass().unwrap();
                let fresh = fresh.path().unwrap();
                assert_eq!(packed(fresh), previous, "{id}: fresh pose bytes");
                assert_eq!(
                    readback(fresh).split_once('\t').unwrap().1,
                    retained.split_once('\t').unwrap().1,
                    "{id}: fresh readback"
                );
            }
            op => panic!("unknown operation {op}"),
        }
    }
}
