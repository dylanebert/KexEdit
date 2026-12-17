//! Integer-tick interpolation of decoded legacy sampling keys.

use core::fmt;

#[derive(Clone, Copy, Debug)]
pub struct Pin {
    pub offset: u64,
    pub value: f64,
}

#[derive(Clone, Copy, Debug)]
pub enum Ease<'a> {
    Hold,
    Linear,
    Cubic { bias: f64 },
    Quartic { seed: [f64; 5], pins: &'a [Pin] },
}

#[derive(Clone, Copy, Debug)]
pub struct SamplingKey<'a> {
    pub tick: u64,
    pub value: f64,
    pub ease: Ease<'a>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NonfiniteSample {
    pub tick: u64,
}

impl fmt::Display for NonfiniteSample {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "target tick {}: nonfinite prescribed speed", self.tick)
    }
}

/// A forward cursor over a span's decoded sampling keys. The caller supplies
/// nonempty, strictly ordered keys starting at the span start, and samples
/// nondecreasing ticks owned by that span. A key at the exclusive span end is
/// only an interpolation endpoint. Ticks and offsets are safe integers, pins
/// are ordered interior offsets, and values, bias and seed are decoded already.
pub struct Sampler<'a> {
    keys: &'a [SamplingKey<'a>],
    key: usize,
    pin: usize,
}

impl<'a> Sampler<'a> {
    pub fn new(keys: &'a [SamplingKey<'a>]) -> Self {
        Self {
            keys,
            key: 0,
            pin: 0,
        }
    }

    pub fn sample(&mut self, tick: u64) -> Result<f64, NonfiniteSample> {
        while self
            .keys
            .get(self.key + 1)
            .is_some_and(|next| next.tick <= tick)
        {
            self.key += 1;
            self.pin = 0;
        }
        let a = self.keys[self.key];
        let Some(b) = self.keys.get(self.key + 1) else {
            return Ok(a.value);
        };
        if tick == a.tick {
            return Ok(a.value);
        }
        let offset = tick - a.tick;
        let duration = b.tick - a.tick;
        let u = offset as f64 / duration as f64;
        let progress = match a.ease {
            Ease::Hold => return Ok(a.value),
            Ease::Linear => u,
            Ease::Cubic { bias } => {
                let smooth = u * u * (3.0 - 2.0 * u);
                if bias == 0.0 {
                    smooth
                } else {
                    let edge = u * (1.0 - u);
                    smooth + 3.0 * bias * (edge * edge)
                }
            }
            Ease::Quartic { seed, pins } if pins.is_empty() => seed_at(seed, u),
            Ease::Quartic { seed, pins } => {
                while pins
                    .get(self.pin)
                    .is_some_and(|right| right.offset < offset)
                {
                    self.pin += 1;
                }
                let right = pins.get(self.pin);
                if let Some(hit) = right.filter(|right| right.offset == offset) {
                    return Ok(hit.value);
                }
                let left = self.pin.checked_sub(1).map(|i| pins[i]);
                let (from, start) = left.map_or((0, a.value), |pin| (pin.offset, pin.value));
                let (to, end) = right.map_or((duration, b.value), |pin| (pin.offset, pin.value));
                let t = (offset - from) as f64 / (to - from) as f64;
                let chord = mix(start, end, t);
                let seed_chord = mix(
                    seed_at(seed, from as f64 / duration as f64),
                    seed_at(seed, to as f64 / duration as f64),
                    t,
                );
                let delta = seed_at(seed, u) - seed_chord;
                // Scale each endpoint separately: the endpoint difference may overflow.
                let start = -delta * a.value;
                let end = delta * b.value;
                let departure = start + end;
                let value = if departure.is_finite() {
                    chord + departure
                } else {
                    (chord + start) + end
                };
                return if value.is_finite() {
                    Ok(value)
                } else {
                    Err(NonfiniteSample { tick })
                };
            }
        };
        Ok(mix(a.value, b.value, progress))
    }
}

fn mix(a: f64, b: f64, t: f64) -> f64 {
    // Match Math.sign equality for finite values, including both zeros.
    if (a > 0.0 && b > 0.0) || (a < 0.0 && b < 0.0) || (a == 0.0 && b == 0.0) {
        if t <= 0.5 {
            a + t * (b - a)
        } else {
            b + (1.0 - t) * (a - b)
        }
    } else {
        (1.0 - t) * a + t * b
    }
}

fn seed_at([p0, p1, p2, p3, p4]: [f64; 5], u: f64) -> f64 {
    let a = mix(p0, p1, u);
    let b = mix(p1, p2, u);
    let c = mix(p2, p3, u);
    let d = mix(p3, p4, u);
    let e = mix(a, b, u);
    let f = mix(b, c, u);
    let g = mix(c, d, u);
    mix(mix(e, f, u), mix(f, g, u), u)
}
