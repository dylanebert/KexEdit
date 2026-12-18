//! Queries on already published spatial poses.

use super::{rotate, spatial, spatial::PackedPose, Quat, Vec3, FORWARD};

/// Traversal from the solved prefix's packed signed distance lane.
pub struct TickStations {
    pub stations: Vec<f64>,
    pub order: f64,
    pub directions: [f64; 2],
}

impl TickStations {
    /// Read only solved ticks, including the initial row and any holds.
    pub fn from_distances(ticks: usize, distance: impl Fn(usize) -> f32) -> Self {
        let mut stations = vec![0.0; ticks];
        let mut first = 0.0;
        let mut last = 0.0;
        let mut has_forward = false;
        for i in 1..ticks {
            let travel = f64::from(distance(i)) - f64::from(distance(i - 1));
            stations[i] = stations[i - 1] + travel.abs();
            if travel != 0.0 {
                last = travel.signum();
                if first == 0.0 {
                    first = last;
                }
                has_forward |= travel > 0.0;
            }
        }
        Self {
            stations,
            // Keep one nose-to-tail order across reversals.
            order: if first < 0.0 && !has_forward {
                -1.0
            } else {
                1.0
            },
            directions: [first, last].map(|d| if d == 0.0 { 1.0 } else { d }),
        }
    }

    /// Station in metres at a solved tick, shifted by a signed noseward offset.
    pub fn station(&self, tick: usize, noseward: f64) -> f64 {
        self.stations[tick] + self.order * noseward
    }
}

/// Place on a nonempty published path. Average the two axle positions and
/// shortest-arc frames, then apply the local xyz offset in that blended frame.
/// Station and wheelbase are in metres; endpoint directions match `sample_station`.
pub fn place_asset(
    poses: &[PackedPose],
    spacing: f64,
    length: f64,
    station: f64,
    wheelbase: f64,
    offset: Vec3,
    directions: [f64; 2],
) -> (Vec3, Quat) {
    let sample = |s| sample_station(poses, spacing, length, s, directions);
    let half = wheelbase / 2.0;
    let (rear, qr) = sample(station - half);
    let (front, qf) = if wheelbase == 0.0 {
        (rear, qr)
    } else {
        sample(station + half)
    };
    let q = spatial::slerp(qr, qf, 0.5);
    let delta = rotate(q, offset);
    (
        core::array::from_fn(|c| (rear[c] + front[c]) / 2.0 + delta[c]),
        q,
    )
}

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
