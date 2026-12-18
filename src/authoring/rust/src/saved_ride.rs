//! Raw saved-document dispatch. Opening validates fields, not motion.

use crate::{
    Lane, LaneDocument, MotionVersion, SampledDocument, SampledPrescription, StateError,
    legacy_ride::LegacyRide, read_lane_document, read_legacy_v1_document, read_legacy_v2_document,
    read_legacy_v3_document, read_legacy_v4_document, read_ride_envelope, read_sampled_document,
    read_shaped_prescriptions, ride::evaluate_ride, sampled_ride::with_sampled_lanes,
};
use kexedit_trajectory_kernel::{
    motion::Evaluation,
    policy::Energy,
    prescriptions::{self, Lanes, Region, Speed},
    shaped_regions::AngularSamples,
};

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

fn at<T>(regions: &[Region<T>], tick: usize) -> &Region<T> {
    &regions[regions.partition_point(|r| r.end <= tick)]
}

impl SavedRide {
    /// Authored motion schema, independent of the file envelope revision.
    pub fn version(&self) -> MotionVersion {
        use MotionVersion::*;
        match self {
            Self::Legacy(LegacyRide::V1(_)) => V1,
            Self::Legacy(LegacyRide::V2(_)) => V2,
            Self::Legacy(LegacyRide::V3(_)) => V3,
            Self::Legacy(LegacyRide::V4(_)) => V4,
            Self::Shaped(_) => V5,
            Self::Sampled(_) => V6,
        }
    }

    /// Read pitch, yaw, roll and speed prescriptions in that order, without
    /// resolving the lanes or solving the ride. The tick is in [0, length).
    pub fn sample(&self, tick: i64) -> Result<[SampledPrescription; 4], String> {
        use SampledPrescription::{Angular, Driven, Free};
        let checked_tick = |length: u64| {
            u64::try_from(tick)
                .ok()
                .filter(|&tick| tick < length)
                .ok_or_else(|| format!("sample step: expected an integer in [0, {length})"))
        };
        Ok(match self {
            Self::Legacy(ride) => ride.read_prescriptions()?.with_lanes(|length, lanes| {
                let tick = checked_tick(length as u64)? as usize;
                let [pitch, yaw, roll] = [lanes.pitch, lanes.yaw, lanes.roll].map(|regions| {
                    let r = at(regions, tick);
                    let (quantity, values) = r.prescription;
                    Angular {
                        quantity: quantity.label(),
                        value: values.at(tick - r.start),
                    }
                });
                let r = at(lanes.speed, tick);
                let speed = match r.prescription {
                    Speed::Free => Free,
                    Speed::Driven { target, accel } => Driven {
                        target: target.at(tick - r.start),
                        acceleration_limit: accel.at(tick - r.start),
                    },
                };
                Ok::<_, String>([pitch, yaw, roll, speed])
            })?,
            Self::Shaped(ride) => {
                let regions = read_shaped_prescriptions(ride)?;
                let tick = checked_tick(regions.speed().end as u64)? as usize;
                let [pitch, yaw, roll] = regions.angular().map(|(_, quantity, regions)| {
                    let r = at(regions, tick);
                    let value = match &r.prescription {
                        AngularSamples::Hold(value) => *value,
                        AngularSamples::Transition(values) => values[tick - r.start],
                    };
                    Angular {
                        quantity: quantity.label(),
                        value,
                    }
                });
                let speed = match regions.speed().prescription {
                    Energy::Free => Free,
                    Energy::Driven { target, accel } => Driven {
                        target,
                        acceleration_limit: accel,
                    },
                };
                [pitch, yaw, roll, speed]
            }
            Self::Sampled(ride) => {
                let tick = checked_tick(ride.length as u64)?;
                [Lane::Pitch, Lane::Yaw, Lane::Roll, Lane::Speed]
                    .map(|lane| ride.sample(lane, tick).unwrap())
            }
        })
    }

    /// Resolve and evaluate a validated document without changing its prescriptions.
    pub fn solve(&self) -> Result<Evaluation, String> {
        self.solve_with_lanes(|_| ()).map(|(solved, ())| solved)
    }

    /// Evaluate and read the full authored lanes from the same normalized
    /// regions, including any unsolved tail. Only visit lanes on success.
    pub fn solve_with_lanes<T>(
        &self,
        read: impl FnOnce(Lanes<'_>) -> T,
    ) -> Result<(Evaluation, T), String> {
        let (state, length) = match self {
            Self::Legacy(ride) => ride.state_and_length(),
            Self::Shaped(ride) => (&ride.state, ride.length),
            Self::Sampled(ride) => (&ride.state, ride.length),
        };
        let diagnostic = |error: prescriptions::Error| error.to_string();
        prescriptions::check_intent_capacity(length as u64).map_err(diagnostic)?;
        let evaluate = |lanes: Lanes<'_>| {
            let intents = prescriptions::resolve_owned(length as usize, Lanes { ..lanes })
                .map_err(diagnostic)?;
            let solved = evaluate_ride(state, length, &intents)?;
            Ok((solved, read(lanes)))
        };
        match self {
            Self::Legacy(ride) => ride
                .read_prescriptions()?
                .with_lanes(|_, lanes| evaluate(lanes)),
            Self::Shaped(ride) => read_shaped_prescriptions(ride)?.with_lanes(evaluate),
            Self::Sampled(ride) => with_sampled_lanes(ride, evaluate).map_err(diagnostic)?,
        }
    }
}
