//! Build v5 regions from decoded built-in transitions. No document or motion I/O.

use super::motion::MAX_AUTHORED_TICKS;
use super::policy::{Energy, Intent, Shape as MotionShape};
use super::prescriptions::{self, Lanes, Quantity, Region, Samples, Speed};
use super::shapes::{Shape, ShapeError, ShapeParams};
use core::fmt;

// A fitting ride may have transitions on all three angular lanes on every tick.
const MAX_SAMPLES: usize = 3 * MAX_AUTHORED_TICKS;

/// Reject non-fitting authored lengths before allocating or narrowing tick indices.
pub fn check_intent_capacity(length: u64) -> Result<(), prescriptions::Error> {
    if length > MAX_AUTHORED_TICKS as u64 {
        return Err(prescriptions::Error::IntentCapacity { length });
    }
    Ok(())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Lane {
    Pitch,
    Yaw,
    Roll,
    Speed,
}

impl Lane {
    pub fn label(self) -> &'static str {
        match self {
            Self::Pitch => "pitch",
            Self::Yaw => "yaw",
            Self::Roll => "roll",
            Self::Speed => "speed",
        }
    }
}

pub struct Seed<'a> {
    pub quantity: &'a str,
    pub value: f64,
}

pub struct Transition<'a> {
    pub lane: Lane,
    pub start: usize,
    pub end: usize,
    pub to: f64,
    pub shape: &'a str,
    pub params: ShapeParams,
}

#[derive(Debug)]
pub enum Error<'a> {
    Overlap(usize),
    SampleCapacity,
    Unsupported([&'a str; 4]),
    Shape {
        lane: Lane,
        start: usize,
        end: usize,
        id: &'a str,
        cause: ShapeError<'a>,
    },
    NonFinite {
        lane: Lane,
        start: usize,
        end: usize,
        id: &'a str,
        tick: usize,
    },
}

impl fmt::Display for Error<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::SampleCapacity => {
                write!(f, "ride samples: cannot materialize shaped transitions")
            }
            Self::Overlap(index) => write!(
                f,
                "ride document transitions[{index}].start: overlapping transitions in the same lane"
            ),
            Self::Unsupported([pitch, yaw, roll, speed]) => write!(
                f,
                "tick 0: unsupported lane combination ({pitch}, {yaw}, {roll}, {speed})"
            ),
            Self::Shape {
                lane,
                start,
                end,
                id,
                cause,
            } => {
                write!(f, "{} [{start}, {end}): ", lane.label())?;
                match cause {
                    ShapeError::UnknownShape(_) => write!(f, "{cause}"),
                    ShapeError::IncomingEndpoint | ShapeError::DestinationEndpoint => {
                        write!(f, "shape {id} {cause}")
                    }
                    _ => write!(f, "shape {id}: {cause}"),
                }
            }
            Self::NonFinite {
                lane,
                start,
                end,
                id,
                tick,
            } => write!(
                f,
                "{} [{start}, {end}): shape {id} is non-finite at tick {tick}",
                lane.label()
            ),
        }
    }
}

pub enum AngularSamples {
    Hold(f64),
    Transition(Vec<f64>),
}

pub struct ShapedRegions {
    pitch: Vec<Region<AngularSamples>>,
    yaw: Vec<Region<AngularSamples>>,
    roll: Vec<Region<AngularSamples>>,
    speed: Region<Energy>,
}

impl ShapedRegions {
    /// Angular lanes in pitch, yaw, roll order, followed separately by ride-wide energy.
    pub fn angular(&self) -> [(Lane, Quantity, &[Region<AngularSamples>]); 3] {
        [
            (Lane::Pitch, Quantity::NormalG, &self.pitch),
            (Lane::Yaw, Quantity::LateralG, &self.yaw),
            (Lane::Roll, Quantity::RollRadPerSecond, &self.roll),
        ]
    }

    pub fn speed(&self) -> &Region<Energy> {
        &self.speed
    }

    pub fn resolve(&self) -> Result<Vec<Intent>, prescriptions::Error> {
        let length = self.speed.end;
        check_intent_capacity(length as u64)?;
        let [pitch, yaw, roll] = self.angular().map(|(_, quantity, regions)| {
            regions
                .iter()
                .map(|r| Region {
                    start: r.start,
                    end: r.end,
                    prescription: (
                        quantity,
                        match &r.prescription {
                            AngularSamples::Hold(value) => Samples::Scalar(*value),
                            AngularSamples::Transition(values) => Samples::PerTick(values),
                        },
                    ),
                })
                .collect::<Vec<_>>()
        });
        let speed = [Region {
            start: self.speed.start,
            end: self.speed.end,
            prescription: match self.speed.prescription {
                Energy::Free => Speed::Free,
                Energy::Driven { target, accel } => Speed::Driven {
                    target: Samples::Scalar(target),
                    accel: Samples::Scalar(accel),
                },
            },
        }];
        let mut output = Vec::new();
        output
            .try_reserve_exact(length)
            .map_err(|_| prescriptions::Error::IntentCapacity {
                length: length as u64,
            })?;
        output.resize(
            length,
            Intent {
                shape: MotionShape::Rates([0.0; 3]),
                energy: Energy::Free,
            },
        );
        prescriptions::resolve(
            Lanes {
                pitch: &pitch,
                yaw: &yaw,
                roll: &roll,
                speed: &speed,
            },
            &mut output,
        )?;
        Ok(output)
    }
}

/// Seeds are in pitch, yaw, roll, speed order. The decoder supplies a positive
/// length, finite values, in-range nonempty spans and transitions matching their
/// seed's quantity. Input spans may be unordered or overlap; retain their source
/// indices and check overlaps before checking the joint lane combination.
pub fn build<'a>(
    length: usize,
    seeds: [Option<Seed<'a>>; 4],
    transitions: &[Transition<'a>],
    energy: Energy,
) -> Result<ShapedRegions, Error<'a>> {
    let mut ordered: Vec<_> = transitions.iter().enumerate().collect();
    ordered.sort_by_key(|(_, span)| (span.start, span.lane));
    let mut ends = [0; 4];
    for &(index, span) in &ordered {
        let end = &mut ends[span.lane as usize];
        if span.start < *end {
            return Err(Error::Overlap(index));
        }
        *end = span.end;
    }

    let quantities = seeds
        .each_ref()
        .map(|seed| seed.as_ref().map_or("none", |s| s.quantity));
    let [Some(pitch), Some(yaw), Some(roll), None] = seeds else {
        return Err(Error::Unsupported(quantities));
    };
    if quantities != ["normalG", "lateralG", "rollRadPerSecond", "none"] {
        return Err(Error::Unsupported(quantities));
    }
    ordered
        .iter()
        .try_fold(MAX_SAMPLES, |remaining, (_, span)| {
            remaining
                .checked_sub(span.end - span.start)
                .ok_or(Error::SampleCapacity)
        })?;
    let regions = |lane, seed: Seed<'a>| {
        lane_regions(
            length,
            lane,
            seed.value,
            ordered
                .iter()
                .map(|&(_, span)| span)
                .filter(|span| span.lane == lane),
        )
    };
    Ok(ShapedRegions {
        pitch: regions(Lane::Pitch, pitch)?,
        yaw: regions(Lane::Yaw, yaw)?,
        roll: regions(Lane::Roll, roll)?,
        speed: Region {
            start: 0,
            end: length,
            prescription: energy,
        },
    })
}

fn lane_regions<'a, 's>(
    length: usize,
    lane: Lane,
    mut from: f64,
    spans: impl Iterator<Item = &'s Transition<'a>>,
) -> Result<Vec<Region<AngularSamples>>, Error<'a>>
where
    'a: 's,
{
    let mut regions = Vec::new();
    let mut cursor = 0;
    for &Transition {
        start,
        end,
        to,
        shape: id,
        params,
        ..
    } in spans
    {
        let invalid_shape = |cause| Error::Shape {
            lane,
            start,
            end,
            id,
            cause,
        };
        let shape = Shape::new(id, params).map_err(invalid_shape)?;
        shape.check_endpoints(from, to).map_err(invalid_shape)?;
        if cursor < start {
            regions.push(Region {
                start: cursor,
                end: start,
                prescription: AngularSamples::Hold(from),
            });
        }
        let duration = (end - start) as f64;
        let mut values = Vec::new();
        values
            .try_reserve_exact(end - start)
            .map_err(|_| Error::SampleCapacity)?;
        for tick in start..end {
            let u = ((tick - start) as f64 + 0.5) / duration;
            let value = shape.sample(u, from, to);
            if !value.is_finite() {
                return Err(Error::NonFinite {
                    lane,
                    start,
                    end,
                    id,
                    tick,
                });
            }
            values.push(value);
        }
        regions.push(Region {
            start,
            end,
            prescription: AngularSamples::Transition(values),
        });
        cursor = end;
        from = to;
    }
    if cursor < length {
        regions.push(Region {
            start: cursor,
            end: length,
            prescription: AngularSamples::Hold(from),
        });
    }
    Ok(regions)
}
