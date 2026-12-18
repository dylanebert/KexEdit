//! Packed-tick transport for the native and standalone WASM release checks.
use crate::spatial::{prepare, PrepareError};

/// `input` has ten f64 layout/capacity/spacing fields followed by `ticks` packed
/// rows. `output` has four f64 header fields followed by room for `capacity`
/// packed poses. Returns 0 on success, 1 on overflow, 2 with no march.
///
/// # Safety
/// The harness supplies disjoint, aligned buffers of the described sizes,
/// a valid packed layout and finite fixture values.
#[no_mangle]
pub unsafe extern "C" fn spatialPath(
    input: *const f64,
    ticks: u32,
    output: *mut f64,
    _message: *mut u8,
) -> u32 {
    let [tick, pos, rot, dist, stride, position, w, rotation, capacity] =
        core::array::from_fn(|i| *input.add(i) as usize);
    let spacing = *input.add(9);
    let rows = input.add(10).cast::<f32>();
    let distance = |i| *rows.add(i * tick + dist);
    let prepared = match prepare(ticks as usize, distance, spacing, capacity) {
        Ok(prepared) => prepared,
        Err(PrepareError::PoseCapacity) => return 1,
        Err(PrepareError::NothingMarched) => return 2,
        Err(error) => panic!("invalid spatial oracle input: {error:?}"),
    };
    let poses = output.add(4).cast::<f32>();
    let frame = |i: usize| {
        let row = rows.add(i * tick);
        (
            core::array::from_fn(|c| f64::from(*row.add(pos + c))),
            core::array::from_fn(|c| f64::from(*row.add(rot + c))),
        )
    };
    prepared.resample(frame, distance, |i, p, q| {
        let row = poses.add(i * stride);
        core::ptr::copy_nonoverlapping(p.as_ptr(), row.add(position), p.len());
        *row.add(w) = 0.0;
        core::ptr::copy_nonoverlapping(q.as_ptr(), row.add(rotation), q.len());
    });
    let header = [
        1.0, // Path format version; the packed transport has no auxiliary slots.
        prepared.stations().len() as f64,
        spacing,
        prepared.length(),
    ];
    core::ptr::copy_nonoverlapping(header.as_ptr(), output, header.len());
    0
}
