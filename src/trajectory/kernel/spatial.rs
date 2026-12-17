//! Spatial station preparation from the packed signed-distance lane.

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

#[cfg(any(not(target_arch = "wasm32"), feature = "policy-test"))]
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
    }

    /// Prepare from binary32 distances, e.g. by indexing the distance lane of packed ticks.
    /// Only tick scratch is allocated; pose capacity is checked before producing any stations.
    pub fn prepare(
        ticks: usize,
        distance: impl Fn(usize) -> f32,
        spacing: f64,
        pose_capacity: usize,
    ) -> Result<PreparedStations, PrepareError> {
        if ticks < 2 {
            return Err(PrepareError::NothingMarched);
        }
        if u32::try_from(ticks).is_err() {
            return Err(PrepareError::TickCapacity);
        }
        if !spacing.is_finite() || spacing <= 0.0 {
            return Err(PrepareError::InvalidSpacing);
        }
        let mut sigma = vec![0.0; ticks];
        let mut spans = vec![0; ticks - 1];
        let moving = walk(distance, &mut sigma, &mut spans);
        spans.truncate(moving);
        let length = sigma[ticks - 1];
        if !length.is_finite() {
            return Err(PrepareError::InvalidDistance);
        }
        let intervals = (length / spacing).ceil();
        if intervals >= usize::MAX as f64 {
            return Err(PrepareError::PoseCapacity);
        }
        let count = intervals as usize + 1;
        if count > pose_capacity {
            return Err(PrepareError::PoseCapacity);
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

#[cfg(any(not(target_arch = "wasm32"), feature = "policy-test"))]
pub use owned::{prepare, PrepareError, PreparedStations};
