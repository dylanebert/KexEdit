//! Qualification transport for policy-test builds, not the browser ABI.

use super::{
    execution::{EndReason, Execution},
    publication::{floats, Row, VERSION},
    Input, State,
};
use std::{cell::Cell, mem::size_of};

#[path = "execution_guards_oracle.rs"]
mod guards;

thread_local! {
    // Observe the transition itself, not the reported restart or number of rows written.
    pub(super) static STEPS: Cell<usize> = const { Cell::new(0) };
}

const CHUNK: usize = 1024;
const RATE: f64 = 100.0;
const ROW_FLOATS: usize = size_of::<Row>() / size_of::<f32>();

fn march(ride: &mut Execution) -> Result<(usize, usize), String> {
    STEPS.with(|steps| steps.set(0));
    let restart = ride.march()?;
    Ok((restart, STEPS.with(Cell::get)))
}

fn first_difference(a: &[f32], b: &[f32]) -> Option<usize> {
    a.iter()
        .zip(b)
        .position(|(a, b)| a.to_bits() != b.to_bits())
        .or_else(|| (a.len() != b.len()).then_some(a.len().min(b.len())))
        .map(|word| word / ROW_FLOATS)
}

fn state_bits(state: &State) -> impl Iterator<Item = u64> + '_ {
    state
        .position
        .iter()
        .chain(&state.rotation)
        .copied()
        .chain([state.speed, state.distance])
        .map(f64::to_bits)
}

fn qualify(row: usize) -> Result<([f64; 8], Execution), String> {
    let append = row == 6;
    let length = if append { 6 } else { 5000 };
    let capacity = length + 1 + usize::from(append);
    let reason = if append {
        EndReason::Stalled
    } else {
        EndReason::Complete
    };
    // The long execution fixture: pitch 0.3, heading [0.6, 0, -0.8].
    let (s, c) = (libm::sin(0.15), libm::cos(0.15));
    let (y, w) = (-libm::sqrt(0.1), libm::sqrt(0.9));
    let initial = State {
        position: [3.0, 40.0, -2.0],
        rotation: [w * s, y * c, -y * s, w * c],
        speed: 20.0,
        distance: 0.0,
    };
    let mut inputs: Vec<_> = (0..length)
        .map(|i| {
            let i = i as f64;
            Input {
                omega: [
                    0.3 * libm::sin(i / 300.0),
                    0.5 * libm::cos(i / 500.0),
                    0.2 * libm::sin(i / 900.0),
                ],
                a: 0.5 * libm::sin(i / 700.0),
            }
        })
        .collect();
    let solve = |inputs: &[Input]| -> Result<_, String> {
        let mut ride = Execution::new(capacity, CHUNK.try_into().unwrap(), 1.0 / RATE);
        ride.set_initial(initial);
        ride.set_inputs(inputs, reason, inputs.len() as f64)?;
        let (_, steps) = march(&mut ride)?;
        Ok((ride, steps))
    };
    let (mut edited, base_steps) = solve(&inputs)?;
    let before = floats(edited.ticks()).to_vec();
    let change = Input {
        omega: [0.4, -0.1, 0.3],
        a: -0.25 + inputs.get(row).map_or(0.0, |input| input.a),
    };
    edited.edit_inputs(row, &[change])?;
    if append {
        inputs.push(change);
    } else {
        inputs[row] = change;
    }
    let (restart, steps) = march(&mut edited)?;
    let (fresh, fresh_steps) = solve(&inputs)?;
    let ticks = floats(edited.ticks());
    if let Some(tick) = first_difference(ticks, floats(fresh.ticks())) {
        return Err(format!(
            "first affected tick {tick}: edited packed ticks differ from fresh"
        ));
    }
    if first_difference(&before, ticks) != Some(row + 1) {
        return Err(format!("expected first output change at tick {}", row + 1));
    }
    if edited.checkpoints().len() != fresh.checkpoints().len() {
        return Err("checkpoint count differs from fresh".into());
    }
    for (chunk, (a, b)) in edited
        .checkpoints()
        .iter()
        .zip(fresh.checkpoints())
        .enumerate()
    {
        if !state_bits(a).eq(state_bits(b)) {
            return Err(format!(
                "checkpoint at tick {} differs from fresh",
                chunk * CHUNK
            ));
        }
    }
    if edited.ticks().len() != edited.count() {
        return Err("published row count differs from edit metadata".into());
    }
    if fresh_steps != inputs.len() {
        return Err(format!(
            "fresh solve integrated {fresh_steps} steps, expected {}",
            inputs.len()
        ));
    }
    Ok((
        [
            VERSION as f64,
            edited.count() as f64,
            RATE,
            edited.end_tick() as f64,
            match edited.end_reason() {
                EndReason::Complete => 0.0,
                EndReason::Stalled => 1.0,
                EndReason::Unsatisfiable => 2.0,
            },
            restart as f64,
            steps as f64,
            base_steps as f64,
        ],
        edited,
    ))
}

/// Oracle caller supplies eight f64 metadata slots, followed by room for eight
/// packed rows (used only by append), and a separate 256-byte diagnostic buffer.
#[no_mangle]
unsafe extern "C" fn executionRestart(
    _source: *const f64,
    row: u32,
    output: *mut f64,
    message: *mut u8,
) -> u32 {
    let result = match row {
        6 | 2047 | 3500 => qualify(row as usize),
        _ => Err("unknown execution fixture".into()),
    };
    match result {
        Ok((metadata, ride)) => {
            output.copy_from_nonoverlapping(metadata.as_ptr(), metadata.len());
            if row == 6 {
                let ticks = floats(ride.ticks());
                // The caller's fixed output buffer must remain bounded on regressions.
                let ticks = &ticks[..ticks.len().min(8 * ROW_FLOATS)];
                output
                    .add(metadata.len())
                    .cast::<f32>()
                    .copy_from_nonoverlapping(ticks.as_ptr(), ticks.len());
            }
            0
        }
        Err(error) => {
            let len = error.len().min(256);
            message.copy_from_nonoverlapping(error.as_ptr(), len);
            len as u32
        }
    }
}
