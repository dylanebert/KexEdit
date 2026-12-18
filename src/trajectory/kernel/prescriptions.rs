//! Resolve normalized prescription regions before evaluating any motion policy.

use super::motion::MAX_AUTHORED_TICKS;
use super::policy::{Energy, Intent, Shape};
use core::fmt;

#[derive(Clone, Copy)]
pub enum Samples<'a> {
    Scalar(f64),
    PerTick(&'a [f64]),
}

impl Samples<'_> {
    pub fn at(self, offset: usize) -> f64 {
        match self {
            Self::Scalar(value) => value,
            Self::PerTick(values) => values[offset],
        }
    }
}

pub struct Region<T> {
    pub start: usize,
    pub end: usize,
    pub prescription: T,
}

#[derive(Clone, Copy, Debug)]
pub enum Quantity {
    NormalG,
    LateralG,
    PitchRadPerSecond,
    YawRadPerSecond,
    RollRadPerSecond,
    PitchRadPerMeter,
    YawRadPerMeter,
    RollRadPerMeter,
}

impl Quantity {
    pub fn label(self) -> &'static str {
        match self {
            Self::NormalG => "normalG",
            Self::LateralG => "lateralG",
            Self::PitchRadPerSecond => "pitchRadPerSecond",
            Self::YawRadPerSecond => "yawRadPerSecond",
            Self::RollRadPerSecond => "rollRadPerSecond",
            Self::PitchRadPerMeter => "pitchRadPerMeter",
            Self::YawRadPerMeter => "yawRadPerMeter",
            Self::RollRadPerMeter => "rollRadPerMeter",
        }
    }
}

pub enum Speed<'a> {
    Free,
    Driven {
        target: Samples<'a>,
        accel: Samples<'a>,
    },
}

type AngularRegion<'a> = Region<(Quantity, Samples<'a>)>;

pub struct Lanes<'a> {
    pub pitch: &'a [AngularRegion<'a>],
    pub yaw: &'a [AngularRegion<'a>],
    pub roll: &'a [AngularRegion<'a>],
    pub speed: &'a [Region<Speed<'a>>],
}

#[derive(Debug)]
pub enum Error {
    IntentCapacity {
        length: u64,
    },
    Missing {
        tick: usize,
        lane: &'static str,
    },
    Unsupported {
        tick: usize,
        quantities: [Quantity; 3],
    },
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::IntentCapacity { length } => {
                write!(f, "ride intents: cannot materialize {length} ticks")
            }
            Self::Missing { tick, lane } => write!(f, "tick {tick}: missing {lane} prescription"),
            Self::Unsupported { tick, quantities } => {
                let [pitch, yaw, roll] = quantities.map(Quantity::label);
                write!(
                    f,
                    "tick {tick}: unsupported lane combination ({pitch}, {yaw}, {roll})"
                )
            }
        }
    }
}

fn at<'a, T>(
    regions: &mut &'a [Region<T>],
    tick: usize,
    lane: &'static str,
) -> Result<&'a Region<T>, Error> {
    if regions.first().is_some_and(|region| region.end == tick) {
        *regions = &regions[1..];
    }
    regions
        .first()
        .filter(|region| (region.start..region.end).contains(&tick))
        .ok_or(Error::Missing { tick, lane })
}

/// Reject non-fitting authored lengths before allocating or narrowing tick indices.
pub fn check_intent_capacity(length: u64) -> Result<(), Error> {
    if length > MAX_AUTHORED_TICKS as u64 {
        return Err(Error::IntentCapacity { length });
    }
    Ok(())
}

/// Allocate a bounded intent buffer and resolve the normalized lanes into it.
pub fn resolve_owned(length: usize, lanes: Lanes<'_>) -> Result<Vec<Intent>, Error> {
    check_intent_capacity(length as u64)?;
    let mut output = Vec::new();
    output
        .try_reserve_exact(length)
        .map_err(|_| Error::IntentCapacity {
            length: length as u64,
        })?;
    output.resize(
        length,
        Intent {
            shape: Shape::Rates([0.0; 3]),
            energy: Energy::Free,
        },
    );
    resolve(lanes, &mut output)?;
    Ok(output)
}

/// Resolve ticks `0..output.len()` in lane order. Regions are in authored order;
/// each per-tick sample slice must contain one value per tick in its region.
/// On error the output is incomplete and must not be used for motion.
pub fn resolve(mut lanes: Lanes<'_>, output: &mut [Intent]) -> Result<(), Error> {
    use Quantity::*;
    for (tick, intent) in output.iter_mut().enumerate() {
        let pitch = at(&mut lanes.pitch, tick, "pitch")?;
        let yaw = at(&mut lanes.yaw, tick, "yaw")?;
        let roll = at(&mut lanes.roll, tick, "roll")?;
        let speed = at(&mut lanes.speed, tick, "speed")?;
        let quantities = [pitch, yaw, roll].map(|region| region.prescription.0);
        let [x, y, z] =
            [pitch, yaw, roll].map(|region| region.prescription.1.at(tick - region.start));
        let shape = match quantities {
            [NormalG, LateralG, RollRadPerSecond] => Shape::Forces {
                normal: x,
                lateral: y,
                roll: z,
            },
            [PitchRadPerSecond, YawRadPerSecond, RollRadPerSecond] => Shape::Rates([x, y, z]),
            [PitchRadPerMeter, YawRadPerMeter, RollRadPerMeter] => Shape::Geometry([x, y, z]),
            _ => return Err(Error::Unsupported { tick, quantities }),
        };
        let offset = tick - speed.start;
        let energy = match speed.prescription {
            Speed::Free => Energy::Free,
            Speed::Driven { target, accel } => Energy::Driven {
                target: target.at(offset),
                accel: accel.at(offset),
            },
        };
        *intent = Intent { shape, energy };
    }
    Ok(())
}
