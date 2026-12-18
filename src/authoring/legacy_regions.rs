//! Build normalized prescription lanes from decoded v1–v4 authoring data.

use super::legacy_keys::{Ease, NonfiniteSample, Sampler, SamplingKey};
use kexedit_trajectory_kernel::{
    policy::Energy,
    prescriptions::{Lanes, Quantity, Region, Samples, Speed},
};

pub struct Span<'a> {
    pub start: u64,
    pub end: u64,
    pub normal: &'a [SamplingKey<'a>],
    pub lateral: &'a [SamplingKey<'a>],
    pub roll: &'a [SamplingKey<'a>],
    pub target: &'a [SamplingKey<'a>],
    pub accel: &'a [SamplingKey<'a>],
}

pub struct Transition<'a> {
    pub start: u64,
    pub end: u64,
    pub destination: f64,
    pub ease: Ease<'a>,
}

enum Values {
    Scalar(f64),
    PerTick(Vec<f64>),
}

impl Values {
    fn samples(&self) -> Samples<'_> {
        match self {
            Self::Scalar(value) => Samples::Scalar(*value),
            Self::PerTick(values) => Samples::PerTick(values),
        }
    }
}

pub struct LegacyRegions {
    pitch: Vec<Region<Values>>,
    yaw: Vec<Region<Values>>,
    roll: Vec<Region<Values>>,
    speed: Vec<Region<(Values, Vec<f64>)>>,
}

pub struct LaneView<'a> {
    pitch: Vec<Region<(Quantity, Samples<'a>)>>,
    yaw: Vec<Region<(Quantity, Samples<'a>)>>,
    roll: Vec<Region<(Quantity, Samples<'a>)>>,
    speed: Vec<Region<Speed<'a>>>,
}

impl LaneView<'_> {
    pub fn lanes(&self) -> Lanes<'_> {
        Lanes {
            pitch: &self.pitch,
            yaw: &self.yaw,
            roll: &self.roll,
            speed: &self.speed,
        }
    }
}

impl LegacyRegions {
    pub fn view(&self) -> LaneView<'_> {
        LaneView {
            pitch: angular(&self.pitch, Quantity::NormalG),
            yaw: angular(&self.yaw, Quantity::LateralG),
            roll: angular(&self.roll, Quantity::RollRadPerSecond),
            speed: self
                .speed
                .iter()
                .map(|region| {
                    let (target, accel) = &region.prescription;
                    mapped(
                        region,
                        Speed::Driven {
                            target: target.samples(),
                            accel: Samples::PerTick(accel),
                        },
                    )
                })
                .collect(),
        }
    }
}

pub enum Handoff {
    /// Normal g, lateral g, roll radians per second.
    Forces([f64; 3]),
    /// Pitch, yaw and roll radians per meter.
    Geometry([f64; 3]),
}

/// Map the single validated v3 span, starting at zero. Rates are pitch, yaw
/// and roll in radians per second.
pub fn body_rates(end: usize, rates: [f64; 3], energy: Energy) -> LaneView<'static> {
    use Quantity::*;
    let mut lanes = constant_lanes(end, energy);
    lanes.push_span(
        0,
        end,
        [PitchRadPerSecond, YawRadPerSecond, RollRadPerSecond],
        rates,
    );
    lanes
}

/// Map validated v4 spans, contiguous from zero and nonempty. Cruise checks
/// depend on the tick-start state and remain in the policy.
pub fn handoffs(spans: &[Region<Handoff>], energy: Energy) -> LaneView<'static> {
    use Quantity::*;
    let mut lanes = constant_lanes(spans.last().unwrap().end, energy);
    for span in spans {
        let (quantities, values) = match span.prescription {
            Handoff::Forces(values) => ([NormalG, LateralG, RollRadPerSecond], values),
            Handoff::Geometry(values) => {
                ([PitchRadPerMeter, YawRadPerMeter, RollRadPerMeter], values)
            }
        };
        lanes.push_span(span.start, span.end, quantities, values);
    }
    lanes
}

fn constant_lanes(end: usize, energy: Energy) -> LaneView<'static> {
    let prescription = match energy {
        Energy::Free => Speed::Free,
        Energy::Driven { target, accel } => Speed::Driven {
            target: Samples::Scalar(target),
            accel: Samples::Scalar(accel),
        },
    };
    LaneView {
        pitch: Vec::new(),
        yaw: Vec::new(),
        roll: Vec::new(),
        speed: vec![Region {
            start: 0,
            end,
            prescription,
        }],
    }
}

impl LaneView<'_> {
    fn push_span(&mut self, start: usize, end: usize, quantities: [Quantity; 3], values: [f64; 3]) {
        for ((lane, quantity), value) in [&mut self.pitch, &mut self.yaw, &mut self.roll]
            .into_iter()
            .zip(quantities)
            .zip(values)
        {
            lane.push(Region {
                start,
                end,
                prescription: (quantity, Samples::Scalar(value)),
            });
        }
    }
}

fn angular(regions: &[Region<Values>], quantity: Quantity) -> Vec<Region<(Quantity, Samples<'_>)>> {
    regions
        .iter()
        .map(|region| mapped(region, (quantity, region.prescription.samples())))
        .collect()
}

fn mapped<T, U>(region: &Region<T>, prescription: U) -> Region<U> {
    Region {
        start: region.start,
        end: region.end,
        prescription,
    }
}

/// Build every lane before policy resolution. Spans are contiguous from zero;
/// their validated keys start at the span start, with hold or linear ease.
/// Sorted transitions are strictly inside their owning spans and do not
/// overlap authored keys or interpolation. Pass empty transition lists for v1.
/// The decoded ride length must fit in `usize`.
pub fn build(
    spans: &[Span<'_>],
    target: &[Transition<'_>],
    roll: &[Transition<'_>],
) -> Result<LegacyRegions, BuildError> {
    let mut lanes = LegacyRegions {
        pitch: Vec::new(),
        yaw: Vec::new(),
        roll: Vec::new(),
        speed: Vec::new(),
    };
    for span in spans {
        regions(span.normal, span.end, &[], |r| {
            lanes.pitch.push(r);
            Ok(())
        })?;
        regions(span.lateral, span.end, &[], |r| {
            lanes.yaw.push(r);
            Ok(())
        })?;
        let roll = transition_keys(span, span.roll, roll);
        regions(&roll, span.end, &[], |r| {
            lanes.roll.push(r);
            Ok(())
        })?;
        let target = transition_keys(span, span.target, target);
        let mut accel = Sampler::new(span.accel);
        regions(&target, span.end, span.accel, |r| {
            let limits = expand(r.start as u64, r.end as u64, &mut accel)?;
            lanes.speed.push(Region {
                start: r.start,
                end: r.end,
                prescription: (r.prescription, limits),
            });
            Ok(())
        })?;
    }
    Ok(lanes)
}

fn transition_keys<'a>(
    span: &Span<'_>,
    base: &'a [SamplingKey<'a>],
    transitions: &[Transition<'a>],
) -> std::borrow::Cow<'a, [SamplingKey<'a>]> {
    let first = transitions.partition_point(|t| t.start < span.start);
    let mut transitions = transitions[first..]
        .iter()
        .take_while(|t| t.start < span.end)
        .peekable();
    if transitions.peek().is_none() {
        return base.into();
    }
    let mut keys = Vec::with_capacity(base.len() + 2);
    let mut base = base.iter().copied().peekable();
    for transition in transitions {
        while base.peek().is_some_and(|key| key.tick < transition.start) {
            keys.push(base.next().unwrap());
        }
        let incoming = keys.last_mut().unwrap();
        // A final authored linear key was holding before this endpoint existed.
        incoming.ease = Ease::Hold;
        let value = incoming.value;
        keys.push(SamplingKey {
            tick: transition.start,
            value,
            ease: transition.ease,
        });
        keys.push(SamplingKey {
            tick: transition.end,
            value: transition.destination,
            ease: Ease::Hold,
        });
    }
    keys.extend(base);
    keys.into()
}

fn regions(
    keys: &[SamplingKey<'_>],
    span_end: u64,
    splits: &[SamplingKey<'_>],
    mut push: impl FnMut(Region<Values>) -> Result<(), BuildError>,
) -> Result<(), BuildError> {
    let mut sample = Sampler::new(keys);
    let mut splits = splits.iter().map(|key| key.tick).peekable();
    for (i, key) in keys.iter().enumerate() {
        let next = keys.get(i + 1);
        let end = next.map_or(span_end, |key| key.tick);
        let mut start = key.tick;
        while start < end {
            while splits.peek().is_some_and(|&tick| tick <= start) {
                splits.next();
            }
            let edge = splits.peek().copied().unwrap_or(end).min(end);
            let prescription = if next.is_none() || matches!(key.ease, Ease::Hold) {
                Values::Scalar(key.value)
            } else {
                Values::PerTick(expand(start, edge, &mut sample)?)
            };
            push(Region {
                start: start as usize,
                end: edge as usize,
                prescription,
            })?;
            start = edge;
        }
    }
    Ok(())
}

#[derive(Debug)]
pub enum BuildError {
    Capacity,
    Sample(NonfiniteSample),
}

impl core::fmt::Display for BuildError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Self::Capacity => f.write_str("ride samples: cannot materialize legacy samples"),
            Self::Sample(error) => error.fmt(f),
        }
    }
}

fn expand(start: u64, end: u64, sampler: &mut Sampler<'_>) -> Result<Vec<f64>, BuildError> {
    let count = usize::try_from(end - start).map_err(|_| BuildError::Capacity)?;
    let mut values = Vec::new();
    values
        .try_reserve_exact(count)
        .map_err(|_| BuildError::Capacity)?;
    for tick in start..end {
        values.push(sampler.sample(tick).map_err(BuildError::Sample)?);
    }
    Ok(values)
}
