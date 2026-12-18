//! Adapt validated legacy schema fields to the existing legacy samplers.

#[path = "../../legacy_keys.rs"]
mod legacy_keys;
#[path = "../../legacy_regions.rs"]
mod legacy_regions;

use crate::{
    HandoffParameters, KeyEase, LegacyKey, LegacySpan, LegacyTargetTransition, LegacyV1Document,
    LegacyV2Document, LegacyV3Document, LegacyV4Document, RideState, TargetShape,
    ride::evaluate_ride,
};
use kexedit_trajectory_kernel::{
    motion,
    policy::Intent,
    prescriptions::{self, Lanes, Region},
};
use legacy_keys::{Ease, Pin, SamplingKey};
use legacy_regions::{Handoff, LaneView, LegacyRegions, Span, Transition};

#[derive(Debug)]
pub enum LegacyRide {
    V1(LegacyV1Document),
    V2(LegacyV2Document),
    V3(LegacyV3Document),
    V4(LegacyV4Document),
}

pub struct LegacyPrescriptions {
    length: usize,
    regions: Regions,
}

enum Regions {
    Keyed(LegacyRegions),
    Constant(LaneView<'static>),
}

impl LegacyPrescriptions {
    /// Borrow normalized lanes independently of joint resolution or evaluation.
    pub fn with_lanes<T>(&self, read: impl FnOnce(usize, Lanes<'_>) -> T) -> T {
        match &self.regions {
            Regions::Keyed(regions) => read(self.length, regions.view().lanes()),
            Regions::Constant(view) => read(self.length, view.lanes()),
        }
    }

    pub fn resolve(&self) -> Result<Vec<Intent>, prescriptions::Error> {
        self.with_lanes(prescriptions::resolve_owned)
    }
}

impl LegacyRide {
    pub(crate) fn state_and_length(&self) -> (&RideState, f64) {
        match self {
            Self::V1(doc) => (&doc.state, doc.spans.last().unwrap().end),
            Self::V2(doc) => (&doc.state, doc.spans.last().unwrap().end),
            Self::V3(doc) => (&doc.state, doc.span.end),
            Self::V4(doc) => (&doc.state, doc.spans.last().unwrap().end),
        }
    }

    /// Normalize validated legacy fields without requiring the ride to solve.
    pub fn read_prescriptions(&self) -> Result<LegacyPrescriptions, String> {
        let length = self.state_and_length().1 as u64;
        // The keyed sampler always expands speed limits, even for holds.
        if matches!(self, Self::V1(_) | Self::V2(_)) {
            prescriptions::check_intent_capacity(length).map_err(|error| error.to_string())?;
        }
        let length = u32::try_from(length)
            .map_err(|_| "ride samples: authored length exceeds the target index range")?
            as usize;
        let regions = match self {
            Self::V1(doc) => Regions::Keyed(keyed(&doc.spans, &[], &[])?),
            Self::V2(doc) => {
                let pins: Vec<Vec<Pin>> = doc
                    .target_transitions
                    .iter()
                    .map(|t| {
                        t.keys
                            .as_deref()
                            .unwrap_or_default()
                            .iter()
                            .map(|pin| Pin {
                                offset: pin.offset as u64,
                                value: pin.value,
                            })
                            .collect()
                    })
                    .collect();
                let target: Vec<_> = doc
                    .target_transitions
                    .iter()
                    .zip(&pins)
                    .map(|(t, pins)| target_transition(t, pins))
                    .collect();
                let roll: Vec<_> = doc
                    .roll_transitions
                    .as_deref()
                    .unwrap_or_default()
                    .iter()
                    .map(|t| Transition {
                        start: t.start as u64,
                        end: t.end as u64,
                        destination: t.destination,
                        ease: Ease::Cubic { bias: 0.0 },
                    })
                    .collect();
                Regions::Keyed(keyed(&doc.spans, &target, &roll)?)
            }
            Self::V3(doc) => Regions::Constant(legacy_regions::body_rates(
                length,
                [
                    doc.span.pitch_rad_per_second,
                    doc.span.yaw_rad_per_second,
                    doc.span.roll_rad_per_second,
                ],
                (&doc.energy).into(),
            )),
            Self::V4(doc) => {
                let spans: Vec<_> = doc
                    .spans
                    .iter()
                    .map(|span| Region {
                        start: span.start as usize,
                        end: span.end as usize,
                        prescription: match span.parameters {
                            HandoffParameters::Forces {
                                normal_g,
                                lateral_g,
                                roll_rad_per_second,
                            } => Handoff::Forces([normal_g, lateral_g, roll_rad_per_second]),
                            HandoffParameters::Geometry {
                                pitch_rad_per_meter,
                                yaw_rad_per_meter,
                                roll_rad_per_meter,
                            } => Handoff::Geometry([
                                pitch_rad_per_meter,
                                yaw_rad_per_meter,
                                roll_rad_per_meter,
                            ]),
                        },
                    })
                    .collect();
                Regions::Constant(legacy_regions::handoffs(&spans, (&doc.energy).into()))
            }
        };
        Ok(LegacyPrescriptions { length, regions })
    }

    pub fn solve(&self) -> Result<motion::Evaluation, String> {
        let (state, length) = self.state_and_length();
        prescriptions::check_intent_capacity(length as u64).map_err(|error| error.to_string())?;
        let intents = self
            .read_prescriptions()?
            .resolve()
            .map_err(|error| error.to_string())?;
        evaluate_ride(state, length, &intents)
    }
}

fn keyed(
    spans: &[LegacySpan],
    target: &[Transition<'_>],
    roll: &[Transition<'_>],
) -> Result<LegacyRegions, String> {
    let keys: Vec<_> = spans
        .iter()
        .map(|span| {
            [
                &span.normal,
                &span.lateral,
                &span.roll,
                &span.target,
                &span.accel,
            ]
            .map(|keys| {
                keys.iter()
                    .map(|key: &LegacyKey| SamplingKey {
                        tick: key.tick as u64,
                        value: key.value,
                        ease: match key.ease {
                            KeyEase::Hold => Ease::Hold,
                            KeyEase::Linear => Ease::Linear,
                        },
                    })
                    .collect::<Vec<_>>()
            })
        })
        .collect();
    let spans: Vec<_> = spans
        .iter()
        .zip(&keys)
        .map(|(span, [normal, lateral, roll, target, accel])| Span {
            start: span.start as u64,
            end: span.end as u64,
            normal,
            lateral,
            roll,
            target,
            accel,
        })
        .collect();
    legacy_regions::build(&spans, target, roll).map_err(|error| error.to_string())
}

fn target_transition<'a>(t: &LegacyTargetTransition, pins: &'a [Pin]) -> Transition<'a> {
    Transition {
        start: t.start as u64,
        end: t.end as u64,
        destination: t.destination,
        ease: match t.shape {
            None | Some(TargetShape::Linear) => Ease::Linear,
            Some(TargetShape::Cubic) => Ease::Cubic {
                bias: t.bias.unwrap_or(0.0),
            },
            Some(TargetShape::Custom) => Ease::Quartic {
                seed: t.seed.unwrap(),
                pins,
            },
        },
    }
}
