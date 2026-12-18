//! Spatial publication from a resolved-input march.

use super::{
    execution::Execution,
    publication::{norm, UNIT_TOLERANCE},
    spatial::{prepare_detailed, PackedPose, PreparationFailure, PrepareError},
};

/// One complete published path. Base poses have no auxiliary lanes.
pub struct PublishedPath {
    pub generation: u64,
    pub header: PathHeader,
    pub poses: Vec<PackedPose>,
}

pub struct PathHeader {
    pub version: u32,
    pub count: usize,
    pub spacing: f64,
    pub length: f64,
}

#[derive(Debug, PartialEq, Eq)]
pub struct PassResult {
    pub generation: u64,
    /// Tick chunk used by this pass's march.
    pub restart: usize,
    /// Half-open range of dirty pose chunks, including removed poses.
    pub dirty: std::ops::Range<usize>,
}

pub struct PathExecution {
    execution: Execution,
    pose_capacity: usize,
    spacing: f64,
    active: Option<PublishedPath>,
}

impl PathExecution {
    pub fn new(execution: Execution, pose_capacity: usize, spacing: f64) -> Self {
        Self {
            execution,
            pose_capacity,
            spacing,
            active: None,
        }
    }

    pub fn execution(&self) -> &Execution {
        &self.execution
    }

    /// Edit resolved inputs or march without altering the active path.
    pub fn execution_mut(&mut self) -> &mut Execution {
        &mut self.execution
    }

    /// Inspect the active publication without checking the packed frames.
    pub fn raw_path(&self) -> Result<&PublishedPath, &'static str> {
        self.active
            .as_ref()
            .ok_or("ride path: no generation published")
    }

    /// Read the typed base path, checking packed frame norms in pose order.
    /// A refusal leaves the active publication and generation unchanged.
    pub fn path(&self) -> Result<&PublishedPath, String> {
        let path = self.raw_path()?;
        for (index, pose) in path.poses.iter().enumerate() {
            let rotation = &pose[4..];
            // Math.hypot gives infinity precedence over NaN.
            let length = if rotation.iter().any(|v| v.is_infinite()) {
                f64::INFINITY
            } else if rotation.iter().any(|v| v.is_nan()) {
                f64::NAN
            } else {
                norm(rotation)
            };
            if !((length - 1.0).abs() <= UNIT_TOLERANCE) {
                return Err(format!(
                    "path rotation: pose {index} quaternion norm {} is not unit",
                    ryu_js::Buffer::new().format(length)
                ));
            }
        }
        Ok(path)
    }

    /// March, sample, then publish. A failed pass may advance the march but does
    /// not change any part of the active publication.
    pub fn pass(&mut self) -> Result<PassResult, String> {
        let restart = self.execution.march()?;
        let ticks = self.execution.ticks();
        let distance = |i: usize| ticks[i].distance;
        let prepared =
            match prepare_detailed(ticks.len(), distance, self.spacing, self.pose_capacity) {
                Ok(prepared) => prepared,
                Err(PreparationFailure::Overflow(count)) => {
                    let mut number = ryu_js::Buffer::new();
                    return Err(format!(
                        "ride capacity: {} poses exceed {}",
                        number.format(count),
                        self.pose_capacity
                    ));
                }
                Err(PreparationFailure::Invalid(error)) => {
                    return Err(match error {
                        PrepareError::NothingMarched => "ride resample: nothing marched",
                        PrepareError::InvalidSpacing => "ride resample: invalid spacing",
                        PrepareError::InvalidDistance => "ride resample: invalid distance",
                        PrepareError::TickCapacity => "ride resample: too many ticks",
                        PrepareError::PoseCapacity => {
                            unreachable!("overflow carries the requested count")
                        }
                    }
                    .into())
                }
            };
        let header = PathHeader {
            version: 1,
            count: prepared.stations().len(),
            spacing: self.spacing,
            length: prepared.length(),
        };
        let mut poses = Vec::with_capacity(header.count);
        prepared.resample(
            |i| {
                (
                    ticks[i].position.map(f64::from),
                    ticks[i].rotation.map(f64::from),
                )
            },
            distance,
            |_, [x, y, z], [qx, qy, qz, qw]| poses.push([x, y, z, 0.0, qx, qy, qz, qw]),
        );
        let (boundary, chunk) = self.execution.publication_boundary();
        let (generation, first, old_count) = self.active.as_ref().map_or((1, 0, 0), |path| {
            // The packed distances through this boundary are unchanged since publication,
            // even if a separate march or a failed pass already processed later ticks.
            let first = (prepared.sigma[boundary] / self.spacing).floor() as usize / chunk;
            (path.generation + 1, first, path.header.count)
        });
        let end = header.count.max(old_count).div_ceil(chunk);
        self.active = Some(PublishedPath {
            generation,
            header,
            poses,
        });
        self.execution.mark_published();
        Ok(PassResult {
            generation,
            restart,
            dirty: first..end,
        })
    }
}
