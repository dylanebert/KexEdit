//! Spatial stations and poses from packed trajectory ticks.

use super::{rotate, Quat, Vec3, FORWARD};
use libm::{acos, sin, sqrt};

/// A published pose row: position xyz, a reserved zero, then quaternion xyzw.
#[cfg(any(not(target_arch = "wasm32"), feature = "motion"))]
pub type PackedPose = [f32; 8];

/// Fill cumulative travel by tick and record the starting tick of each moving span.
/// The caller provides one sigma slot per tick and one span slot per interval.
#[inline]
pub(crate) fn walk(distance: impl Fn(usize) -> f32, sigma: &mut [f64], spans: &mut [u32]) -> usize {
    let mut n = 0;
    sigma[0] = 0.0;
    for i in 1..sigma.len() {
        let ds = (f64::from(distance(i)) - f64::from(distance(i - 1))).abs();
        sigma[i] = sigma[i - 1] + ds;
        if ds > 0.0 {
            spans[n] = (i - 1) as u32;
            n += 1;
        }
    }
    n
}

#[inline]
pub(crate) fn station(i: usize, spacing: f64, length: f64) -> f64 {
    (i as f64 * spacing).min(length)
}

pub(crate) fn slerp(p: Quat, q: Quat, u: f64) -> Quat {
    let mut dot = p[0] * q[0] + p[1] * q[1] + p[2] * q[2] + p[3] * q[3];
    let sign = if dot < 0.0 { -1.0 } else { 1.0 };
    dot *= sign;
    let mut a = 1.0 - u;
    let mut b = u * sign;
    if dot < 1.0 - 1e-9 {
        let theta = acos(dot);
        let s = sin(theta);
        a = sin((1.0 - u) * theta) / s;
        b = (sin(u * theta) / s) * sign;
    }
    let r = [
        a * p[0] + b * q[0],
        a * p[1] + b * q[1],
        a * p[2] + b * q[2],
        a * p[3] + b * q[3],
    ];
    let norm = sqrt(r[0] * r[0] + r[1] * r[1] + r[2] * r[2] + r[3] * r[3]);
    [r[0] / norm, r[1] / norm, r[2] / norm, r[3] / norm]
}

/// Walk prepared moving spans in order, emitting binary32 poses without allocating.
pub(crate) fn interpolate(
    sigma: &[f64],
    spans: &[u32],
    stations: impl Iterator<Item = f64>,
    frame: impl Fn(usize) -> (Vec3, Quat),
    distance: impl Fn(usize) -> f32,
    mut write: impl FnMut(usize, [f32; 3], [f32; 4]),
) {
    if spans.is_empty() {
        for (i, _) in stations.enumerate() {
            let (p, q) = frame(0);
            write(i, p.map(|x| x as f32), q.map(|x| x as f32));
        }
        return;
    }
    let span = |k: usize| spans[k] as usize;
    let end_sigma = |k: usize| sigma[span(k) + 1];
    let last = spans.len() - 1;
    let mut k = 0;
    for (i, s) in stations.enumerate() {
        while k < last && end_sigma(k) < s {
            k += 1;
        }
        // At a stationary turn use the departing frame. Start/end holds lie outside the moving spans.
        if k < last && end_sigma(k) == s && span(k + 1) > span(k) + 1 {
            k += 1;
        }
        let j = span(k);
        let s0 = sigma[j];
        let h = sigma[j + 1] - s0;
        let u = ((s - s0) / h).max(0.0).min(1.0);
        let dd = f64::from(distance(j + 1)) - f64::from(distance(j));
        let direction = (if dd > 0.0 {
            1.0
        } else if dd < 0.0 {
            -1.0
        } else {
            0.0
        }) * h;
        let (p0, q0) = frame(j);
        let (p1, q1) = frame(j + 1);
        let m0 = rotate(q0, FORWARD);
        let m1 = rotate(q1, FORWARD);
        let u2 = u * u;
        let u3 = u2 * u;
        let h00 = 2.0 * u3 - 3.0 * u2 + 1.0;
        let h10 = (u3 - 2.0 * u2 + u) * direction;
        let h01 = -2.0 * u3 + 3.0 * u2;
        let h11 = (u3 - u2) * direction;
        let p = core::array::from_fn(|c| {
            (h00 * p0[c] + h10 * m0[c] + h01 * p1[c] + h11 * m1[c]) as f32
        });
        write(i, p, slerp(q0, q1, u).map(|x| x as f32));
    }
}

#[cfg(any(not(target_arch = "wasm32"), feature = "motion"))]
mod owned {
    use super::{station, walk};

    #[derive(Debug, PartialEq, Eq)]
    pub enum PrepareError {
        NothingMarched,
        InvalidSpacing,
        InvalidDistance,
        TickCapacity,
        PoseCapacity,
    }

    #[derive(Debug)]
    pub struct PreparedStations {
        pub sigma: Vec<f64>,
        pub spans: Vec<u32>,
        length: f64,
        spacing: f64,
        count: usize,
    }

    impl PreparedStations {
        pub fn length(&self) -> f64 {
            self.length
        }

        pub fn stations(&self) -> impl ExactSizeIterator<Item = f64> + '_ {
            (0..self.count).map(|i| station(i, self.spacing, self.length))
        }

        /// Visit each pose in station order. Read frames and distances from the same
        /// packed ticks used to prepare these stations, with position and quaternion widened to f64.
        pub fn resample(
            &self,
            frame: impl Fn(usize) -> (super::Vec3, super::Quat),
            distance: impl Fn(usize) -> f32,
            write: impl FnMut(usize, [f32; 3], [f32; 4]),
        ) {
            super::interpolate(
                &self.sigma,
                &self.spans,
                self.stations(),
                frame,
                distance,
                write,
            );
        }
    }

    #[derive(Debug)]
    pub(crate) enum PreparationFailure {
        Invalid(PrepareError),
        Overflow(f64),
    }

    /// Prepare from binary32 distances, e.g. by indexing the distance lane of packed ticks.
    /// Only tick scratch is allocated; pose capacity is checked before producing any stations.
    pub fn prepare(
        ticks: usize,
        distance: impl Fn(usize) -> f32,
        spacing: f64,
        pose_capacity: usize,
    ) -> Result<PreparedStations, PrepareError> {
        // Preserve the standalone preparer's finite-spacing contract. The ride
        // adapter also accepts +Infinity, publishing one pose at total travel.
        let spacing = if spacing == f64::INFINITY {
            f64::NAN
        } else {
            spacing
        };
        prepare_detailed(ticks, distance, spacing, pose_capacity).map_err(|error| match error {
            PreparationFailure::Invalid(error) => error,
            PreparationFailure::Overflow(_requested) => PrepareError::PoseCapacity,
        })
    }

    pub(crate) fn prepare_detailed(
        ticks: usize,
        distance: impl Fn(usize) -> f32,
        spacing: f64,
        pose_capacity: usize,
    ) -> Result<PreparedStations, PreparationFailure> {
        use PreparationFailure::{Invalid, Overflow};
        if ticks < 2 {
            return Err(Invalid(PrepareError::NothingMarched));
        }
        if u32::try_from(ticks).is_err() {
            return Err(Invalid(PrepareError::TickCapacity));
        }
        if !(spacing > 0.0) {
            return Err(Invalid(PrepareError::InvalidSpacing));
        }
        let mut sigma = vec![0.0; ticks];
        let mut spans = vec![0; ticks - 1];
        let moving = walk(distance, &mut sigma, &mut spans);
        spans.truncate(moving);
        let length = sigma[ticks - 1];
        let intervals = (length / spacing).ceil();
        // The path pass checks capacity before sampling, including infinite travel.
        if intervals >= usize::MAX as f64 {
            return Err(Overflow(intervals + 1.0));
        }
        if !length.is_finite() {
            return Err(Invalid(PrepareError::InvalidDistance));
        }
        let count = intervals as usize + 1;
        if count > pose_capacity {
            return Err(Overflow(count as f64));
        }
        Ok(PreparedStations {
            sigma,
            spans,
            length,
            spacing,
            count,
        })
    }
}

#[cfg(any(not(target_arch = "wasm32"), feature = "motion"))]
pub use owned::{prepare, PrepareError, PreparedStations};
#[cfg(feature = "motion")]
pub(crate) use owned::{prepare_detailed, PreparationFailure};
