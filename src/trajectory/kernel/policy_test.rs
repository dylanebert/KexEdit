//! Unpacked trace ABI for the oracle only. Not linked into the browser kernel.
use super::policy::{advance, Constants, Energy, ForceQuantity, Lane, Shape, Stop};
use super::State;
use core::fmt::{self, Write};

fn store_state(row: &mut [f64], state: State) {
    row[..3].copy_from_slice(&state.position);
    row[3..7].copy_from_slice(&state.rotation);
    row[7] = state.speed;
    row[8] = state.distance;
}

struct Diagnostic<'a>(&'a mut [u8], usize);
impl Write for Diagnostic<'_> {
    fn write_str(&mut self, s: &str) -> fmt::Result {
        self.0
            .get_mut(self.1..self.1 + s.len())
            .ok_or(fmt::Error)?
            .copy_from_slice(s.as_bytes());
        self.1 += s.len();
        Ok(())
    }
}

/// Input: rate, six constants, nine initial-state fields, then `len` intent
/// rows of seven floats (shape tag, three shape values, energy tag, target,
/// limit).
/// Output: accepted count, stop tag, refusal tick/need/have, initial state,
/// then up to `len` rows of four input fields and nine state fields.
/// Returns the length of the diagnostic written to the 256-byte message area.
///
/// Safety: all buffers must be initialized, aligned, disjoint and large
/// enough for the specified layout. The caller owns the buffers.
#[no_mangle]
pub unsafe extern "C" fn policyTrace(
    source: *const f64,
    len: u32,
    trace: *mut f64,
    message: *mut u8,
) -> u32 {
    let len = len as usize;
    let source = core::slice::from_raw_parts(source, 16 + 7 * len);
    let trace = core::slice::from_raw_parts_mut(trace, 14 + 13 * len);
    let mut message = Diagnostic(core::slice::from_raw_parts_mut(message, 256), 0);
    let rate = source[0];
    let constants = Constants {
        g: source[1],
        heart_to_com: source[2],
        heart_to_rail: source[3],
        friction: source[4],
        drag: source[5],
        mass: source[6],
    };
    let mut state = State {
        position: source[7..10].try_into().unwrap(),
        rotation: source[10..14].try_into().unwrap(),
        speed: source[14],
        distance: source[15],
    };
    let (header, rows) = trace.split_at_mut(14);
    header[..5].fill(0.0);
    store_state(&mut header[5..], state);
    for (tick, (intent, row)) in source[16..]
        .chunks_exact(7)
        .zip(rows.chunks_exact_mut(13))
        .enumerate()
    {
        let vector = intent[1..4].try_into().unwrap();
        let shape = match intent[0] {
            0.0 => Shape::Rates(vector),
            1.0 => Shape::Geometry(vector),
            2.0 => {
                let [normal, lateral, roll] = vector;
                Shape::Forces {
                    normal,
                    lateral,
                    roll,
                }
            }
            _ => unreachable!(),
        };
        let energy = match intent[4] {
            0.0 => Energy::Free,
            1.0 => Energy::Driven {
                target: intent[5],
                accel: intent[6],
            },
            _ => unreachable!(),
        };
        match advance(&state, shape, energy, rate, constants, tick) {
            Ok((input, next)) => {
                row[..3].copy_from_slice(&input.omega);
                row[3] = input.a;
                store_state(&mut row[4..], next);
                state = next;
                header[0] = (tick + 1) as f64;
            }
            Err(Stop::Evaluation(error)) => {
                header[1] = 5.0;
                message.write_str(error.diagnostic()).unwrap();
                break;
            }
            Err(Stop::Refused(refusal)) => {
                header[1] = match refusal.lane {
                    Lane::Energy => 1.0,
                    Lane::Forces(ForceQuantity::SpeedMagnitude) => 2.0,
                    Lane::Forces(ForceQuantity::NormalDiscriminant) => 3.0,
                    Lane::Forces(ForceQuantity::LateralDenominator) => 4.0,
                };
                header[2..5].copy_from_slice(&[refusal.tick as f64, refusal.need, refusal.have]);
                if let Some(error) = refusal.evaluation_error() {
                    write!(message, "{error}").unwrap();
                }
                break;
            }
        }
    }
    message.1 as u32
}
