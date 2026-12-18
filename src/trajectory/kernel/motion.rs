//! Evaluate a scene-free source and publish an editable resolved-input march.
//! Enable `motion` for a native or standalone WASM Rust caller.

use crate::execution::{EndReason, Execution};
use crate::path_execution::PathExecution;
use crate::policy::{Constants, Intent};
use crate::publication::{self, Publication, Verdict};
use crate::State;
use std::num::NonZeroUsize;

const CHUNK: usize = 1024;
const DEFAULT_SPACING: f64 = 0.5;
// Capacity is a compatibility limit, not a description of native allocations.
const ALIGNED_HEAP_BASE: f64 = 1_049_152.0;
const MAX_BYTES: f64 = 268_435_456.0;

pub struct Source<'a> {
    /// Numeric length from the caller, checked before converting to an index.
    pub length: f64,
    pub intents: &'a [Intent],
    pub initial: State,
    pub rate: f64,
    pub constants: Constants,
}

pub struct Prefix {
    /// Authored tick count, including any unsolved tail.
    pub length: usize,
    pub trajectory: Publication,
}

pub struct Evaluation {
    pub prefix: Prefix,
    /// Absent only when the policy refused the first input.
    pub execution: Option<PathExecution>,
}

#[derive(Debug)]
pub enum Error {
    Length,
    Rate,
    PolicyPrefix(publication::Error),
    Execution(String),
}

impl Error {
    pub fn diagnostic(&self) -> &str {
        match self {
            Self::Length => {
                "ride source: expected one intent per authored tick and a positive integer length"
            }
            Self::Rate => "ride source: expected finite positive rate",
            Self::PolicyPrefix(error) => error.diagnostic(),
            Self::Execution(error) => error,
        }
    }
}

/// Validate the source guards, then resolve and validate the last good prefix.
/// An immediate physical refusal has one packed row and no accepted inputs;
/// a stationary completion still retains its accepted inputs.
pub fn evaluate_prefix(source: Source<'_>) -> Result<Prefix, Error> {
    let length = source.intents.len();
    if source.length < 1.0 || source.length.fract() != 0.0 || source.length != length as f64 {
        return Err(Error::Length);
    }
    if !(source.rate > 0.0 && source.rate.is_finite()) {
        return Err(Error::Rate);
    }
    let trajectory = publication::publish(
        source.initial,
        source.intents,
        source.rate,
        source.constants,
    )
    .map_err(Error::PolicyPrefix)?;
    Ok(Prefix { length, trajectory })
}

/// Resolve the source, size the execution from the authored and packed policy
/// data, then publish its first path from the accepted binary64 inputs.
pub fn evaluate(source: Source<'_>, spacing: Option<f64>) -> Result<Evaluation, Error> {
    let initial = source.initial;
    let prefix = evaluate_prefix(source)?;
    let trajectory = &prefix.trajectory;
    if trajectory.inputs.is_empty() {
        return Ok(Evaluation {
            prefix,
            execution: None,
        });
    }
    let spacing = spacing.unwrap_or(DEFAULT_SPACING);
    let travel = trajectory.rows.windows(2).fold(0.0, |sum, pair| {
        sum + (f64::from(pair[1].distance) - f64::from(pair[0].distance)).abs()
    });
    let (ticks, poses) = capacities(prefix.length, travel, spacing).map_err(Error::Execution)?;
    let reason = match trajectory.verdict {
        Verdict::Complete => EndReason::Complete,
        Verdict::Stalled(_) => EndReason::Stalled,
        Verdict::Unsatisfiable(_) => EndReason::Unsatisfiable,
    };
    let mut execution = Execution::new(
        ticks,
        NonZeroUsize::new(CHUNK).unwrap(),
        1.0 / trajectory.rate,
    );
    execution.set_initial(initial);
    execution
        .set_inputs(&trajectory.inputs, reason, trajectory.end_tick() as f64)
        .map_err(Error::Execution)?;
    let mut execution = PathExecution::new(execution, poses, spacing);
    execution.pass().map_err(Error::Execution)?;
    Ok(Evaluation {
        prefix,
        execution: Some(execution),
    })
}

fn capacities(length: usize, travel: f64, spacing: f64) -> Result<(usize, usize), String> {
    let chunk = CHUNK as f64;
    let tick_chunks = ((length as f64 + 1.0) / chunk).ceil();
    let pose_chunks = ((travel / spacing + 2.0) / chunk).ceil();
    // Unlike f64::max, the reference propagates NaN here.
    let pose_chunks = if pose_chunks < 1.0 { 1.0 } else { pose_chunks };
    let tick_cap = tick_chunks * chunk;
    let pose_cap = pose_chunks * chunk;
    let mut number = ryu_js::Buffer::new();
    if !pose_cap.is_finite() {
        return Err(format!(
            "ride capacity: expected positive chunk counts, got {tick_chunks}, {}",
            number.format(pose_chunks)
        ));
    }
    // Match the ordered sum of the aligned reference regions. Each region is
    // already a multiple of eight bytes with this chunk size. Keep the sum in
    // binary64 for the reference diagnostic even far above the memory limit.
    let mut bytes = ALIGNED_HEAP_BASE;
    for region in [
        tick_cap * 32.0,
        tick_cap * 64.0,
        tick_chunks * 72.0,
        tick_cap * 8.0,
        tick_cap * 4.0,
        pose_cap * 32.0,
        pose_cap * 32.0,
        16.0,
    ] {
        bytes += region;
    }
    // The limit is page-aligned, so a page-rounded check makes the same decision.
    if bytes > MAX_BYTES {
        return Err(format!(
            "ride capacity: {} bytes exceeds the kernel's {MAX_BYTES}",
            number.format(bytes)
        ));
    }
    if !(spacing > 0.0) {
        // Validate the would-be path header before resampling. The browser pin
        // can trap on a negative count before its path reader sees the header.
        let count = (travel / spacing).ceil() + 1.0;
        return Err(if !count.is_finite() || count < 0.0 {
            format!(
                "path count: expected a non-negative integer, got {}",
                number.format(count)
            )
        } else {
            format!("path spacing: expected > 0, got {}", number.format(spacing))
        });
    }
    Ok((tick_cap as usize, pose_cap as usize))
}
