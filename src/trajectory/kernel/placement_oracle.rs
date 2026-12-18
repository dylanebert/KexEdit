//! Packed-path transport for release placement checks.
use crate::placement::{place_asset, TickStations};
use crate::spatial::PackedPose;
use core::slice;

/// Input: six f64 header fields (pose count, spacing, length, tick count,
/// tick stride, distance lane), then packed f32 poses and ticks, padded to
/// f64 alignment, then `queries` f64 rows (tick, noseward, wheelbase, xyz).
/// Output: order, two directions, tick stations, then one f64 row per query
/// (station, position xyz, rotation xyzw). Returns the number of output words.
///
/// # Safety
/// The harness supplies disjoint, aligned buffers of the described sizes,
/// a valid nonempty packed path, solved ticks and valid query indices.
#[no_mangle]
pub unsafe extern "C" fn placementQuery(
    input: *const f64,
    queries: u32,
    output: *mut f64,
    _message: *mut u8,
) -> u32 {
    let [count, spacing, length, ticks, stride, lane] = core::array::from_fn(|i| *input.add(i));
    let (count, ticks, stride, lane) = (
        count as usize,
        ticks as usize,
        stride as usize,
        lane as usize,
    );
    let poses = slice::from_raw_parts(input.add(6).cast::<PackedPose>(), count);
    let rows = input.add(6 + 4 * count).cast::<f32>();
    let traversal = TickStations::from_distances(ticks, |i| *rows.add(i * stride + lane));
    let queries = slice::from_raw_parts(
        input.add(6 + 4 * count + (ticks * stride).div_ceil(2)),
        queries as usize * 6,
    );
    let output = slice::from_raw_parts_mut(output, 3 + ticks + queries.len() / 6 * 8);
    output[0] = traversal.order;
    output[1..3].copy_from_slice(&traversal.directions);
    output[3..3 + ticks].copy_from_slice(&traversal.stations);
    for (query, row) in queries
        .chunks_exact(6)
        .zip(output[3 + ticks..].chunks_exact_mut(8))
    {
        let station = traversal.station(query[0] as usize, query[1]);
        let (p, q) = place_asset(
            poses,
            spacing,
            length,
            station,
            query[2],
            [query[3], query[4], query[5]],
            traversal.directions,
        );
        row[0] = station;
        row[1..4].copy_from_slice(&p);
        row[4..8].copy_from_slice(&q);
    }
    output.len() as u32
}
