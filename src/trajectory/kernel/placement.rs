//! Queries on already published spatial poses.

use super::{rotate, spatial, spatial::PackedPose, Quat, Vec3, FORWARD};

/// Sample a nonempty packed path by metres. `poses` uses the published xyz0/xyzw
/// layout and `length` and `spacing` are from its header. Endpoint directions
/// are +1 along the frame's forward axis or -1 when backing. A singleton uses
/// the start frame and direction on both sides of zero.
pub fn sample_station(
    poses: &[PackedPose],
    spacing: f64,
    length: f64,
    s: f64,
    directions: [f64; 2],
) -> (Vec3, Quat) {
    let count = poses.len();
    let pose = |i: usize| {
        let [x, y, z, _, qx, qy, qz, qw] = poses[i];
        ([x, y, z].map(f64::from), [qx, qy, qz, qw].map(f64::from))
    };
    if count == 1 || s <= 0.0 || s >= length {
        let (i, offset) = if s > 0.0 && count > 1 {
            (count - 1, (s - length) * directions[1])
        } else {
            (0, s * directions[0])
        };
        let (p, q) = pose(i);
        let forward = rotate(q, FORWARD);
        return (core::array::from_fn(|c| p[c] + forward[c] * offset), q);
    }
    let i = ((s / spacing) as usize).min(count - 2);
    let start = i as f64 * spacing;
    let t = (s - start) / (spatial::station(i + 1, spacing, length) - start);
    let (a, qa) = pose(i);
    let (b, qb) = pose(i + 1);
    (
        core::array::from_fn(|c| a[c] + t * (b[c] - a[c])),
        spatial::slerp(qa, qb, t),
    )
}
