//! Evaluate a scene-free source up to the policy boundary, before execution.
//! Enable `motion` for a native or standalone WASM Rust caller.

use crate::policy::{Constants, Intent};
use crate::publication::{self, Publication};
use crate::State;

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

#[derive(Debug)]
pub enum Error {
    Length,
    Rate,
    PolicyPrefix(publication::Error),
}

impl Error {
    pub fn diagnostic(&self) -> &str {
        match self {
            Self::Length => {
                "ride source: expected one intent per authored tick and a positive integer length"
            }
            Self::Rate => "ride source: expected finite positive rate",
            Self::PolicyPrefix(error) => error.diagnostic(),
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
