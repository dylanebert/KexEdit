//! Spatial publication from a resolved-input march.

use super::{
    execution::Execution,
    spatial::{prepare_detailed, PreparationFailure, PrepareError},
};

/// One complete published path. Base poses have no auxiliary lanes.
pub struct PublishedPath {
    pub generation: u64,
    pub header: PathHeader,
    /// Rows are position xyz, a reserved zero, then quaternion xyzw.
    pub poses: Vec<[f32; 8]>,
}

pub struct PathHeader {
    pub version: u32,
    pub count: usize,
    pub spacing: f64,
    pub length: f64,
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

    /// Edit resolved inputs or march without altering the active path.
    pub fn execution_mut(&mut self) -> &mut Execution {
        &mut self.execution
    }

    pub fn path(&self) -> Result<&PublishedPath, &'static str> {
        self.active
            .as_ref()
            .ok_or("ride path: no generation published")
    }

    /// March, sample, then publish. A failed pass may advance the march but does
    /// not change any part of the active publication.
    pub fn pass(&mut self) -> Result<u64, String> {
        self.execution.march()?;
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
        let generation = self.active.as_ref().map_or(1, |path| path.generation + 1);
        self.active = Some(PublishedPath {
            generation,
            header,
            poses,
        });
        Ok(generation)
    }
}
