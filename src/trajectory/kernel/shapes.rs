//! Built-in v5 transitions from decoded parameters, independent of tick ownership.

use core::fmt;

/// The only parameter forms used by the built-ins. A decoder maps any other
/// shape of parameter (including arrays of the wrong length or types) to `Other`.
#[derive(Clone, Copy)]
pub enum ShapeParams {
    Null,
    Pair([f64; 2]),
    Other,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ShapeError<'a> {
    UnknownShape(&'a str),
    ExpectedNull(&'a str),
    InvalidBezierControls,
    IncomingEndpoint,
    DestinationEndpoint,
}

impl fmt::Display for ShapeError<'_> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownShape(id) => write!(f, "unknown shape {id}"),
            Self::ExpectedNull(id) => write!(f, "{id} expects null parameters"),
            Self::InvalidBezierControls => {
                f.write_str("bezier expects two finite absolute controls")
            }
            Self::IncomingEndpoint => f.write_str("violates incoming endpoint"),
            Self::DestinationEndpoint => f.write_str("violates destination endpoint"),
        }
    }
}

pub struct Shape(Kind);

enum Kind {
    Linear,
    Smoothstep,
    SineInOut,
    QuadIn,
    QuadOut,
    Smootherstep,
    Bezier([f64; 2]),
}

fn mix(from: f64, to: f64, u: f64) -> f64 {
    (1.0 - u) * from + u * to
}

impl Shape {
    pub fn new(id: &str, params: ShapeParams) -> Result<Self, ShapeError<'_>> {
        let kind = match id {
            "linear" => Kind::Linear,
            "smoothstep" => Kind::Smoothstep,
            "sineInOut" => Kind::SineInOut,
            "quadIn" => Kind::QuadIn,
            "quadOut" => Kind::QuadOut,
            "smootherstep" => Kind::Smootherstep,
            "bezier" => match params {
                ShapeParams::Pair([c1, c2]) if c1.is_finite() && c2.is_finite() => {
                    return Ok(Self(Kind::Bezier([c1, c2])));
                }
                _ => return Err(ShapeError::InvalidBezierControls),
            },
            _ => return Err(ShapeError::UnknownShape(id)),
        };
        match params {
            ShapeParams::Null => Ok(Self(kind)),
            _ => Err(ShapeError::ExpectedNull(id)),
        }
    }

    /// Check the sampled endpoints, in incoming-then-destination order.
    pub fn check_endpoints(&self, from: f64, to: f64) -> Result<(), ShapeError<'static>> {
        if !endpoint_matches(self.sample(0.0, from, to), from) {
            return Err(ShapeError::IncomingEndpoint);
        }
        if !endpoint_matches(self.sample(1.0, from, to), to) {
            return Err(ShapeError::DestinationEndpoint);
        }
        Ok(())
    }

    /// Sample at normalized time in [0, 1], in the same units as the endpoints.
    pub fn sample(&self, u: f64, from: f64, to: f64) -> f64 {
        let p = match self.0 {
            Kind::Linear => u,
            Kind::Smoothstep => u * u * (3.0 - 2.0 * u),
            Kind::SineInOut => (1.0 - libm::cos(core::f64::consts::PI * u)) / 2.0,
            Kind::QuadIn => u * u,
            Kind::QuadOut => 1.0 - (1.0 - u) * (1.0 - u),
            Kind::Smootherstep => u * u * u * (10.0 + u * (-15.0 + 6.0 * u)),
            Kind::Bezier([c1, c2]) => {
                let a = mix(from, c1, u);
                let b = mix(c1, c2, u);
                let c = mix(c2, to, u);
                return mix(mix(a, b, u), mix(b, c, u), u);
            }
        };
        mix(from, to, p)
    }
}

fn endpoint_matches(actual: f64, expected: f64) -> bool {
    (actual - expected).abs() <= 1e-12
}

#[cfg(test)]
mod tests {
    use super::endpoint_matches;

    #[test]
    fn endpoint_tolerance_is_inclusive_absolute_and_rejects_nan() {
        let tolerance = 1e-12_f64;
        let outside = f64::from_bits(tolerance.to_bits() + 1);
        assert!(endpoint_matches(tolerance, 0.0));
        assert!(endpoint_matches(-tolerance, 0.0));
        assert!(!endpoint_matches(outside, 0.0));
        assert!(!endpoint_matches(-outside, 0.0));
        assert!(!endpoint_matches(f64::NAN, 0.0));
    }
}
