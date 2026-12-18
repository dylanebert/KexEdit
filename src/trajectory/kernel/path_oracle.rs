//! Batch transport for release qualification, not the browser ABI.

use super::{
    execution::{EndReason, Execution},
    path_execution::{PassResult, PathExecution, PublishedPath},
    Input, State,
};
use std::{fmt::Write, slice, str};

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

fn read(path: &PublishedPath) -> String {
    let h = &path.header;
    let mut line = format!(
        "{}\t{}\t{}\t{}\t{}\t[]\t",
        path.generation, h.version, h.count, h.spacing, h.length
    );
    for byte in path.poses.iter().flatten().flat_map(|v| v.to_le_bytes()) {
        write!(line, "{byte:02x}").unwrap();
    }
    line
}

fn pass(result: PassResult) -> String {
    format!(
        "{}\t{}\t{}\t{}",
        result.generation, result.restart, result.dirty.start, result.dirty.end
    )
}

fn run(script: &str) -> String {
    let mut lines = script.lines();
    let mut config = lines.next().unwrap().split('\t');
    let ticks = config.next().unwrap().parse().unwrap();
    let poses = config.next().unwrap().parse().unwrap();
    let initial_extra = config.next().unwrap();
    let new = || {
        PathExecution::new(
            Execution::new(ticks, 4.try_into().unwrap(), 1.0),
            poses,
            0.5,
        )
    };
    let mut ride = new();
    let mut output = String::new();
    for line in lines {
        let mut fields = line.split('\t');
        let id = fields.next().unwrap();
        let op = fields.next().unwrap();
        let mut next = || fields.next().unwrap();
        let result = match op {
            "initial" => {
                let speed = next().parse().unwrap();
                let extra = fields.next().unwrap_or("0").parse().unwrap();
                let (x, distance) = match initial_extra {
                    "x" => (extra, 0.0),
                    "distance" => (0.0, extra),
                    _ => unreachable!(),
                };
                let mut rotation = [0.0, 0.0, 0.0, 1.0];
                if let Some(frame) = fields.next() {
                    for (lane, value) in rotation.iter_mut().zip(frame.split(',')) {
                        *lane = value.parse().unwrap();
                    }
                }
                ride.execution_mut().set_initial(State {
                    position: [x, 0.0, 0.0],
                    rotation,
                    speed,
                    distance,
                });
                "ok".into()
            }
            "set" => {
                let rows = inputs(next());
                ride.execution_mut()
                    .set_inputs(&rows, EndReason::Complete, rows.len() as f64)
                    .unwrap();
                "ok".into()
            }
            "edit" => {
                let from = next().parse().unwrap();
                ride.execution_mut()
                    .edit_inputs(from, &inputs(next()))
                    .unwrap();
                "ok".into()
            }
            "march" => format!(
                "{}|{}",
                ride.execution_mut().march().unwrap(),
                read(ride.path().unwrap())
            ),
            "read" => ride.path().map(read).unwrap_or_else(|error| error),
            "raw" => ride
                .raw_path()
                .map(|path| format!("{}\t{}", path.generation, path.header.count))
                .unwrap_or_else(str::to_owned),
            "publish" => ride
                .pass()
                .map(|result| result.generation.to_string())
                .unwrap_or_else(|error| error),
            "pass" => match ride.pass() {
                Ok(result) => {
                    let current = read(ride.path().unwrap());
                    let execution = ride.execution_mut();
                    let rows = execution.inputs();
                    let mut fresh = new();
                    fresh
                        .execution_mut()
                        .set_initial(execution.initial().unwrap());
                    fresh
                        .execution_mut()
                        .set_inputs(rows, EndReason::Complete, rows.len() as f64)
                        .unwrap();
                    format!(
                        "{}|{current}|{}|{}",
                        pass(result),
                        pass(fresh.pass().unwrap()),
                        read(fresh.path().unwrap())
                    )
                }
                Err(error) => error,
            },
            _ => panic!("unknown operation {op}"),
        };
        writeln!(output, "{id}\t{result}").unwrap();
    }
    output
}

/// Input is a UTF-8 script. Output is a UTF-8 transcript, or the required size
/// without a write when the output buffer is too small.
///
/// # Safety
/// `script` and `output` must point to non-overlapping buffers of the given sizes.
#[no_mangle]
pub unsafe extern "C" fn pathSequence(
    script: *const u8,
    len: u32,
    capacity: *const f64,
    output: *mut u8,
) -> u32 {
    let text = run(str::from_utf8(slice::from_raw_parts(script, len as usize)).unwrap());
    if text.len() <= *capacity as usize {
        std::ptr::copy_nonoverlapping(text.as_ptr(), output, text.len());
    }
    text.len().try_into().unwrap()
}
