//! Packed-prefix transport for release observation checks.
use crate::observation::{at_tick, extrema, StationReader};
use crate::policy::{ForceQuantity, Lane, Refusal};
use crate::publication::{Row, Verdict};
use core::{mem::size_of, slice};

/// Input: (row count, reason tag, g, rate, displaced mode), packed Rows,
/// then (tick, offset) f64 pairs. Output: (row count, reason tag, end tick),
/// seven f64 words per query, then (min tick, min, max tick, max) for each
/// reference extremum. A query tag is zero for null, one for a reading, or
/// the negative byte length of its diagnostic in its 128-byte message slot.
/// Returns the number of output words.
///
/// # Safety
/// The harness provides disjoint aligned buffers of the described sizes and
/// a valid nonempty packed prefix. Reason tags are 0/1/2 for complete/stalled/
/// unsatisfiable. The pins carry no refusal payload, only the header verdict.
#[no_mangle]
pub unsafe extern "C" fn observationQuery(
    input: *const f64,
    queries: u32,
    output: *mut f64,
    message: *mut u8,
) -> u32 {
    let [count, reason, g, rate, displaced] = core::array::from_fn(|i| *input.add(i));
    let count = count as usize;
    let queries = queries as usize;
    let rows = slice::from_raw_parts(input.add(5).cast::<Row>(), count);
    let queries = slice::from_raw_parts(input.add(5 + count * size_of::<Row>() / 8), 2 * queries);
    let (metadata, data) = slice::from_raw_parts_mut(
        output,
        3 + 7 * queries.len() / 2 + if displaced == 0.0 { 16 } else { 0 },
    )
    .split_at_mut(3);
    let (readings, summary) = data.split_at_mut(7 * queries.len() / 2);
    let end_tick = rows.len() - 1;
    let verdict = match reason as u32 {
        0 => Verdict::Complete,
        1 => Verdict::Stalled(Refusal {
            tick: end_tick,
            lane: Lane::Energy,
            need: 0.0,
            have: 0.0,
        }),
        2 => Verdict::Unsatisfiable(Refusal {
            tick: end_tick,
            lane: Lane::Forces(ForceQuantity::SpeedMagnitude),
            need: 5.0,
            have: f64::from(rows[end_tick].speed).abs(),
        }),
        _ => unreachable!(),
    };
    for (i, (query, reading)) in queries
        .chunks_exact(2)
        .zip(readings.chunks_exact_mut(7))
        .enumerate()
    {
        let tick = query[0];
        let result = if displaced == 0.0 {
            Ok(at_tick(rows, &verdict, g, tick))
        } else {
            StationReader::new(rows, &verdict, g, rate, query[1]).map(|reader| reader.read(tick))
        };
        match result {
            Ok(None) => reading[0] = 0.0,
            Ok(Some(o)) => reading.copy_from_slice(&[
                1.0,
                o.lateral,
                o.normal,
                o.longitudinal,
                o.bank,
                o.roll_rad_per_second,
                o.speed_mps,
            ]),
            Err(error) => {
                let text = error.message().as_bytes();
                assert!(text.len() <= 128);
                slice::from_raw_parts_mut(message.add(128 * i), text.len()).copy_from_slice(text);
                reading[0] = -(text.len() as f64);
            }
        }
    }
    if !summary.is_empty() {
        let e = extrema(rows, g).unwrap();
        for (range, out) in [e.height, e.speed, e.normal, e.lateral]
            .into_iter()
            .zip(summary.chunks_exact_mut(4))
        {
            out.copy_from_slice(&[
                range.min.tick as f64,
                range.min.value,
                range.max.tick as f64,
                range.max.value,
            ]);
        }
    }
    let (reason, end_tick) = match verdict {
        Verdict::Complete => (0.0, rows.len() - 1),
        Verdict::Stalled(r) => (1.0, r.tick),
        Verdict::Unsatisfiable(r) => (2.0, r.tick),
    };
    metadata.copy_from_slice(&[rows.len() as f64, reason, end_tick as f64]);
    (metadata.len() + readings.len() + summary.len()) as u32
}
