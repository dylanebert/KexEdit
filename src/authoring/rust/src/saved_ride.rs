//! Raw saved-document dispatch. Opening validates fields, not motion.

use crate::{
    LaneDocument, MotionVersion, SampledDocument, StateError, legacy_ride::LegacyRide,
    read_lane_document, read_legacy_v1_document, read_legacy_v2_document, read_legacy_v3_document,
    read_legacy_v4_document, read_ride_envelope, read_sampled_document, solve_sampled_ride,
    solve_shaped_ride,
};
use kexedit_trajectory_kernel::motion::Evaluation;

#[derive(Debug)]
pub enum SavedRide {
    Legacy(LegacyRide),
    Shaped(LaneDocument),
    Sampled(SampledDocument),
}

/// Validate one raw document in its authored schema. No samples or intents are expanded.
pub fn open_saved_ride(text: &str) -> Result<SavedRide, Vec<u16>> {
    use MotionVersion::*;
    let envelope = read_ride_envelope(text).map_err(|error| error.diagnostic())?;
    let fields = &envelope.fields;
    let parsed: Result<SavedRide, StateError> = match envelope.version {
        V1 => read_legacy_v1_document(fields)
            .map(LegacyRide::V1)
            .map(SavedRide::Legacy),
        V2 => read_legacy_v2_document(fields)
            .map(LegacyRide::V2)
            .map(SavedRide::Legacy),
        V3 => read_legacy_v3_document(fields)
            .map(LegacyRide::V3)
            .map(SavedRide::Legacy),
        V4 => read_legacy_v4_document(fields)
            .map(LegacyRide::V4)
            .map(SavedRide::Legacy),
        V5 => read_lane_document(fields).map(SavedRide::Shaped),
        V6 => read_sampled_document(fields).map(SavedRide::Sampled),
    };
    parsed.map_err(|error| error.diagnostic().to_vec())
}

impl SavedRide {
    /// Resolve and evaluate a validated document without changing its prescriptions.
    pub fn solve(&self) -> Result<Evaluation, String> {
        match self {
            Self::Legacy(ride) => ride.solve(),
            Self::Shaped(ride) => solve_shaped_ride(ride),
            Self::Sampled(ride) => solve_sampled_ride(ride),
        }
    }
}
