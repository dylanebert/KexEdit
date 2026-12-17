//! Policy oracle ABIs. Not linked into the browser kernel.
use super::policy::Refusal;
use super::policy::{advance, Constants, Energy, ForceQuantity, Intent, Lane, Shape, Stop};
use super::prescriptions::{resolve, Lanes, Quantity, Region, Samples, Speed};
use super::publication::{publish, Error as PublicationError, Row, Verdict, VERSION};
use super::State;
use core::fmt::{self, Write};
use core::mem::{offset_of, size_of, size_of_val};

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
    march_trace(
        &source[..16],
        source[16..].chunks_exact(7).map(decode_intent),
        trace,
        &mut message,
    );
    message.1 as u32
}

fn decode_header(source: &[f64], has_rail: bool) -> (State, f64, Constants) {
    let rate = source[0];
    let constants = Constants {
        g: source[1],
        heart_to_com: source[2],
        heart_to_rail: has_rail.then_some(source[3]),
        friction: source[4],
        drag: source[5],
        mass: source[6],
    };
    let state = State {
        position: source[7..10].try_into().unwrap(),
        rotation: source[10..14].try_into().unwrap(),
        speed: source[14],
        distance: source[15],
    };
    (state, rate, constants)
}

fn refusal_words(refusal: &Refusal) -> [f64; 4] {
    let tag = match refusal.lane {
        Lane::Energy => 1.0,
        Lane::Forces(ForceQuantity::SpeedMagnitude) => 2.0,
        Lane::Forces(ForceQuantity::NormalDiscriminant) => 3.0,
        Lane::Forces(ForceQuantity::LateralDenominator) => 4.0,
    };
    [tag, refusal.tick as f64, refusal.need, refusal.have]
}

fn march_trace(
    source: &[f64],
    intents: impl Iterator<Item = Intent>,
    trace: &mut [f64],
    message: &mut Diagnostic<'_>,
) {
    let (mut state, rate, constants) = decode_header(source, true);
    let (header, rows) = trace.split_at_mut(14);
    header[..5].fill(0.0);
    store_state(&mut header[5..], state);
    for (tick, (Intent { shape, energy }, row)) in
        intents.zip(rows.chunks_exact_mut(13)).enumerate()
    {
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
                header[1..5].copy_from_slice(&refusal_words(&refusal));
                if let Some(error) = refusal.evaluation_error() {
                    write!(message, "{error}").unwrap();
                }
                break;
            }
        }
    }
}

/// Like policyTrace, with a rail-presence flag and packed byte capacity
/// before the intent rows.
/// Output: status, publication header (with rail presence), refusal, row
/// stride and eight offset/width pairs, followed by Rust's packed row bytes.
/// On error only the status and diagnostic are written.
/// Buffers follow policyTrace's safety contract. If the rows do not fit the
/// advertised capacity, only the header and layout are written.
#[no_mangle]
pub unsafe extern "C" fn policyPublication(
    source: *const f64,
    len: u32,
    output: *mut f64,
    message: *mut u8,
) -> u32 {
    let source = core::slice::from_raw_parts(source, 18 + 7 * len as usize);
    let (initial, rate, constants) = decode_header(source, source[16] == 1.0);
    let intents: Vec<_> = source[18..].chunks_exact(7).map(decode_intent).collect();
    let publication = match publish(initial, &intents, rate, constants) {
        Ok(publication) => publication,
        Err(error) => {
            *output = match error {
                PublicationError::EmptyIntents => 1.0,
                PublicationError::Evaluation(_) => 2.0,
                PublicationError::Publication(_) => 3.0,
            };
            let mut diagnostic = Diagnostic(core::slice::from_raw_parts_mut(message, 256), 0);
            diagnostic.write_str(error.diagnostic()).unwrap();
            return diagnostic.1 as u32;
        }
    };
    let (reason, refusal) = match &publication.verdict {
        Verdict::Complete => (0.0, [0.0; 4]),
        Verdict::Stalled(refusal) => (1.0, refusal_words(refusal)),
        Verdict::Unsatisfiable(refusal) => (2.0, refusal_words(refusal)),
    };
    let c = publication.constants;
    let first = &publication.rows[0];
    macro_rules! layout {
        ($($field:ident),+ $(,)?) => { [$(
            offset_of!(Row, $field) as f64, size_of_val(&first.$field) as f64,
        )+] };
    }
    let layout = layout!(position, w, rotation, speed, distance, omega, a, reserved);
    let header = [
        0.0,
        VERSION as f64,
        publication.rows.len() as f64,
        publication.rate,
        reason,
        publication.end_tick() as f64,
        c.g,
        c.heart_to_com,
        u8::from(c.heart_to_rail.is_some()) as f64,
        c.heart_to_rail.unwrap_or(0.0),
        c.friction,
        c.drag,
        c.mass,
    ];
    output.copy_from_nonoverlapping(header.as_ptr(), header.len());
    output
        .add(header.len())
        .copy_from_nonoverlapping(refusal.as_ptr(), refusal.len());
    let stride = output.add(header.len() + refusal.len());
    *stride = size_of::<Row>() as f64;
    stride
        .add(1)
        .copy_from_nonoverlapping(layout.as_ptr(), layout.len());
    let bytes = size_of_val(publication.rows.as_slice());
    if bytes <= source[17] as usize {
        // repr(C) Row is entirely initialized f32 fields, with no padding.
        stride
            .add(1 + layout.len())
            .cast::<u8>()
            .copy_from_nonoverlapping(publication.rows.as_ptr().cast(), bytes);
    }
    0
}

fn decode_intent(row: &[f64]) -> Intent {
    let [x, y, z] = row[1..4].try_into().unwrap();
    let shape = match row[0] {
        0.0 => Shape::Rates([x, y, z]),
        1.0 => Shape::Geometry([x, y, z]),
        2.0 => Shape::Forces {
            normal: x,
            lateral: y,
            roll: z,
        },
        _ => unreachable!(),
    };
    let energy = match row[4] {
        0.0 => Energy::Free,
        1.0 => Energy::Driven {
            target: row[5],
            accel: row[6],
        },
        _ => unreachable!(),
    };
    Intent { shape, energy }
}

fn encode_intent(Intent { shape, energy }: Intent, row: &mut [f64]) {
    let (tag, values) = match shape {
        Shape::Rates(v) => (0.0, v),
        Shape::Geometry(v) => (1.0, v),
        Shape::Forces {
            normal,
            lateral,
            roll,
        } => (2.0, [normal, lateral, roll]),
    };
    row[0] = tag;
    row[1..4].copy_from_slice(&values);
    row[4..].copy_from_slice(&match energy {
        Energy::Free => [0.0, 0.0, 0.0],
        Energy::Driven { target, accel } => [1.0, target, accel],
    });
}

fn number(source: &mut &[f64]) -> f64 {
    let (first, rest) = source.split_first().unwrap();
    *source = rest;
    *first
}

fn samples<'a>(source: &mut &'a [f64]) -> Samples<'a> {
    let count = number(source);
    if count == -1.0 {
        Samples::Scalar(number(source))
    } else {
        let (values, rest) = source.split_at(count as usize);
        *source = rest;
        Samples::PerTick(values)
    }
}

fn lane<'a, T>(
    source: &mut &'a [f64],
    mut read: impl FnMut(f64, &mut &'a [f64]) -> T,
) -> Vec<Region<T>> {
    (0..number(source) as usize)
        .map(|_| Region {
            start: number(source) as usize,
            end: number(source) as usize,
            prescription: read(number(source), source),
        })
        .collect()
}

/// Input: policy header, tick count, then pitch/yaw/roll/speed lanes.
/// Each lane starts with a region count; each region has start, end, quantity
/// tag and its samples. A sample block starts with -1 for a scalar or its count.
/// Output: resolution status (0 success, 1 error), all seven-float intent rows,
/// then the policy trace. On resolution error only the status and message are written.
/// Buffers follow the same safety contract as policyTrace.
#[no_mangle]
pub unsafe extern "C" fn regionTrace(
    source: *const f64,
    words: u32,
    output: *mut f64,
    message: *mut u8,
) -> u32 {
    let source = core::slice::from_raw_parts(source, words as usize);
    let (header, mut regions) = source.split_at(16);
    let len = number(&mut regions) as usize;
    let output = core::slice::from_raw_parts_mut(output, 1 + 7 * len + 14 + 13 * len);
    let mut message = Diagnostic(core::slice::from_raw_parts_mut(message, 256), 0);
    fn angular<'a>(tag: f64, source: &mut &'a [f64]) -> (Quantity, Samples<'a>) {
        use Quantity::*;
        (
            [
                NormalG,
                LateralG,
                PitchRadPerSecond,
                YawRadPerSecond,
                RollRadPerSecond,
                PitchRadPerMeter,
                YawRadPerMeter,
                RollRadPerMeter,
            ][tag as usize],
            samples(source),
        )
    }
    let pitch = lane(&mut regions, angular);
    let yaw = lane(&mut regions, angular);
    let roll = lane(&mut regions, angular);
    let speed = lane(&mut regions, |tag, source| match tag {
        8.0 => Speed::Free,
        9.0 => Speed::Driven {
            target: samples(source),
            accel: samples(source),
        },
        _ => unreachable!(),
    });
    assert!(regions.is_empty());
    let mut intents = vec![
        Intent {
            shape: Shape::Rates([0.0; 3]),
            energy: Energy::Free
        };
        len
    ];
    match resolve(
        Lanes {
            pitch: &pitch,
            yaw: &yaw,
            roll: &roll,
            speed: &speed,
        },
        &mut intents,
    ) {
        Err(error) => {
            output[0] = 1.0;
            write!(message, "{error}").unwrap();
        }
        Ok(()) => {
            output[0] = 0.0;
            let (encoded, trace) = output[1..].split_at_mut(7 * len);
            for (intent, row) in intents.iter().copied().zip(encoded.chunks_exact_mut(7)) {
                encode_intent(intent, row);
            }
            march_trace(header, intents.into_iter(), trace, &mut message);
        }
    }
    message.1 as u32
}

#[no_mangle]
pub unsafe extern "C" fn shapedTrace(
    source: *const f64,
    words: u32,
    output: *mut f64,
    message: *mut u8,
) -> u32 {
    decoded_trace(source, words, output, message, |fields, len| {
        let regions = super::shaped_oracle::decode(fields).map_err(|error| error.to_string())?;
        assert_eq!(regions.speed().end, len);
        let intents = regions.resolve().map_err(|error| error.to_string())?;
        let text = super::shaped_oracle::render(&regions, &intents);
        Ok((text, intents))
    })
}

/// Input: policy header, tick count, UTF-8 byte count, text output capacity,
/// then the decoded-field text padded to a whole word. Output: status (0
/// resolved, 1 input error), motion diagnostic length, then the policy trace.
/// The message buffer holds the 256-byte motion diagnostic followed by the
/// rendered regions and intents (or input error). Returns the rendered length.
/// The decoder returns rendered rows and exactly one intent per tick.
///
/// # Safety
/// Buffers follow the same safety contract as `policyTrace`.
pub unsafe fn decoded_trace(
    source: *const f64,
    words: u32,
    output: *mut f64,
    message: *mut u8,
    decode: impl FnOnce(&str, usize) -> Result<(String, Vec<Intent>), String>,
) -> u32 {
    let header = core::slice::from_raw_parts(source, 19);
    let (len, bytes, capacity) = (
        header[16] as usize,
        header[17] as usize,
        header[18] as usize,
    );
    assert_eq!(words as usize, 19 + bytes.div_ceil(8));
    let fields = core::slice::from_raw_parts(source.add(19).cast::<u8>(), bytes);
    let fields = core::str::from_utf8(fields).unwrap();
    let output = core::slice::from_raw_parts_mut(output, 2 + 14 + 13 * len);
    let message = core::slice::from_raw_parts_mut(message, 256 + capacity);
    let (diagnostic, rendered) = message.split_at_mut(256);
    let result = match decode(fields, len) {
        Ok((text, intents)) => {
            assert_eq!(intents.len(), len);
            let mut diagnostic = Diagnostic(diagnostic, 0);
            march_trace(
                &header[..16],
                intents.into_iter(),
                &mut output[2..],
                &mut diagnostic,
            );
            output[0] = 0.0;
            output[1] = diagnostic.1 as f64;
            text
        }
        Err(error) => {
            output[0] = 1.0;
            format!("error {error}\n")
        }
    };
    rendered[..result.len()].copy_from_slice(result.as_bytes());
    result.len() as u32
}

// The test module uses Rust allocations internally. The host must also acquire
// its buffers from the allocator, not write into unreserved linear memory.
#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub unsafe extern "C" fn oracleAlloc(bytes: usize) -> *mut u8 {
    let layout = std::alloc::Layout::from_size_align(bytes, 8).unwrap();
    std::alloc::alloc_zeroed(layout)
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub unsafe extern "C" fn oracleFree(ptr: *mut u8, bytes: usize) {
    let layout = std::alloc::Layout::from_size_align(bytes, 8).unwrap();
    std::alloc::dealloc(ptr, layout);
}
