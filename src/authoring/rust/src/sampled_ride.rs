//! Connect validated v6 regions to the shared prescription resolver.

use crate::{
    AccelerationLimit, Lane, RegionSamples, SampledDocument, SampledRegion, read_ride_envelope,
    read_sampled_document, ride::evaluate_ride,
};
use kexedit_trajectory_kernel::{
    motion,
    policy::Intent,
    prescriptions::{self, Lanes, Quantity, Region, Samples, Speed},
};

/// Open v6 without requiring lane compatibility or materializing intents.
/// The returned document holds the authored prescription regions directly.
pub fn open_sampled_ride(text: &str) -> Result<SampledDocument, Vec<u16>> {
    let envelope = read_ride_envelope(text).map_err(|error| error.diagnostic())?;
    read_sampled_document(&envelope.fields).map_err(|error| error.diagnostic().to_vec())
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum SampledPrescription {
    Free,
    Angular {
        quantity: &'static str,
        value: f64,
    },
    Driven {
        target: f64,
        acceleration_limit: f64,
    },
}

fn limits(limit: &AccelerationLimit) -> Samples<'_> {
    match limit {
        AccelerationLimit::Scalar(value) => Samples::Scalar(*value),
        AccelerationLimit::PerTick(values) => Samples::PerTick(values),
    }
}

impl SampledDocument {
    /// Query one validated lane without expanding scalar limits, resolving other
    /// lanes or narrowing the absolute tick to the target's index width.
    pub fn sample(&self, lane: Lane, tick: u64) -> Option<SampledPrescription> {
        let regions = &self.lanes[lane as usize];
        let region = regions.get(regions.partition_point(|r| r.end as u64 <= tick))?;
        // Only numeric regions need an index into an existing sample vector.
        let offset = || usize::try_from(tick - region.start as u64).ok();
        Some(match &region.samples {
            RegionSamples::Free => SampledPrescription::Free,
            RegionSamples::Values { quantity, values } => SampledPrescription::Angular {
                quantity,
                value: values[offset()?],
            },
            RegionSamples::Driven {
                values,
                acceleration_limit,
            } => {
                let i = offset()?;
                SampledPrescription::Driven {
                    target: values[i],
                    acceleration_limit: limits(acceleration_limit).at(i),
                }
            }
        })
    }
}

fn quantity(label: &str) -> Quantity {
    match label {
        "normalG" => Quantity::NormalG,
        "lateralG" => Quantity::LateralG,
        "pitchRadPerSecond" => Quantity::PitchRadPerSecond,
        "yawRadPerSecond" => Quantity::YawRadPerSecond,
        "rollRadPerSecond" => Quantity::RollRadPerSecond,
        "pitchRadPerMeter" => Quantity::PitchRadPerMeter,
        "yawRadPerMeter" => Quantity::YawRadPerMeter,
        "rollRadPerMeter" => Quantity::RollRadPerMeter,
        _ => unreachable!("validated angular quantity"),
    }
}

fn region<T>(source: &SampledRegion, prescription: T) -> Region<T> {
    // Resolution guards the authored length before narrowing any region bounds.
    Region {
        start: source.start as usize,
        end: source.end as usize,
        prescription,
    }
}

/// Resolve a validated v6 document, borrowing its sample arrays. An incompatible
/// combination reports the first offending tick without changing the document.
pub fn resolve_sampled_ride(
    document: &SampledDocument,
) -> Result<Vec<Intent>, prescriptions::Error> {
    let length = document.length as u64;
    prescriptions::check_intent_capacity(length)?;
    let [pitch, yaw, roll] = [Lane::Pitch, Lane::Yaw, Lane::Roll].map(|lane| {
        document.lanes[lane as usize]
            .iter()
            .map(|source| {
                let RegionSamples::Values {
                    quantity: label,
                    values,
                } = &source.samples
                else {
                    unreachable!("validated angular lane")
                };
                region(source, (quantity(label), Samples::PerTick(values)))
            })
            .collect::<Vec<_>>()
    });
    let speed: Vec<_> = document.lanes[Lane::Speed as usize]
        .iter()
        .map(|source| {
            let prescription = match &source.samples {
                RegionSamples::Free => Speed::Free,
                RegionSamples::Driven {
                    values,
                    acceleration_limit,
                } => Speed::Driven {
                    target: Samples::PerTick(values),
                    accel: limits(acceleration_limit),
                },
                RegionSamples::Values { .. } => unreachable!("validated speed lane"),
            };
            region(source, prescription)
        })
        .collect();
    prescriptions::resolve_owned(
        length as usize,
        Lanes {
            pitch: &pitch,
            yaw: &yaw,
            roll: &roll,
            speed: &speed,
        },
    )
}

/// Solve the resolved v6 ride through the same evaluator as v5.
pub fn solve_sampled_ride(document: &SampledDocument) -> Result<motion::Evaluation, String> {
    let intents = resolve_sampled_ride(document).map_err(|error| error.to_string())?;
    evaluate_ride(&document.state, document.length, &intents)
}
