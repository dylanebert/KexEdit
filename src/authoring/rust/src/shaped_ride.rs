//! Connect validated v5 authoring to the scene-free motion kernel.

use crate::{
    LaneDocument, lane_document as saved, read_lane_document, read_ride_envelope,
    ride::evaluate_ride,
};
use kexedit_trajectory_kernel::{
    motion, policy, prescriptions, shaped_regions as shaped, shapes::ShapeParams,
};

/// Open v5 fields without sampling or requiring that any motion can be solved.
/// Diagnostics retain their UTF-16 code units, as in the document reader.
pub fn open_shaped_ride(text: &str) -> Result<LaneDocument, Vec<u16>> {
    let envelope = read_ride_envelope(text).map_err(|error| error.diagnostic())?;
    read_lane_document(&envelope.fields).map_err(|error| error.diagnostic().to_vec())
}

/// Expand transition samples, leaving holds and ride-wide energy as regions.
/// The input is the result of validation or a validated edit batch.
pub fn read_shaped_prescriptions(document: &LaneDocument) -> Result<shaped::ShapedRegions, String> {
    // Validated ticks convert exactly to u64. Use the same region index range
    // on native and wasm32; compact holds do not use the expansion budget.
    let length = u32::try_from(document.length as u64)
        .map_err(|_| "ride samples: authored length exceeds the target index range")?
        as usize;
    let seeds = document.initial_lanes.each_ref().map(|seed| {
        seed.as_ref().map(|seed| shaped::Seed {
            quantity: seed.quantity,
            value: seed.value,
        })
    });
    let transitions: Vec<_> = document
        .transitions
        .iter()
        .map(|span| {
            let (shape, params) = match span.shape {
                saved::Shape::Preset(id) => (id, ShapeParams::Null),
                saved::Shape::Bezier(controls) => ("bezier", ShapeParams::Pair(controls)),
            };
            shaped::Transition {
                lane: match span.lane {
                    saved::Lane::Pitch => shaped::Lane::Pitch,
                    saved::Lane::Yaw => shaped::Lane::Yaw,
                    saved::Lane::Roll => shaped::Lane::Roll,
                    saved::Lane::Speed => shaped::Lane::Speed,
                },
                start: span.start as usize,
                end: span.end as usize,
                to: span.to,
                shape,
                params,
            }
        })
        .collect();
    let energy = match document.energy {
        saved::Energy::Free => policy::Energy::Free,
        saved::Energy::Driven { target, accel } => policy::Energy::Driven { target, accel },
    };
    shaped::build(length, seeds, &transitions, energy).map_err(|error| error.to_string())
}

/// Resolve the same regions exposed to sample readers, then evaluate only the
/// solvable prefix. Refusal does not alter the document or any prescriptions.
pub fn solve_shaped_ride(document: &LaneDocument) -> Result<motion::Evaluation, String> {
    prescriptions::check_intent_capacity(document.length as u64)
        .map_err(|error| error.to_string())?;
    let intents = read_shaped_prescriptions(document)?
        .resolve()
        .map_err(|error| error.to_string())?;
    evaluate_ride(&document.state, document.length, &intents)
}
