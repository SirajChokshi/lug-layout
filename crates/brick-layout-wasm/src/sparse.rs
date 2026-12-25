use brick_layout::sparse::SparseError;

use crate::state::POSE_OUT_OF_REACH;

pub const SPARSE_UNKNOWN_PART: i32 = -51;
pub const SPARSE_BAD_AXIS: i32 = -52;
pub const SPARSE_BAD_INSTANCE: i32 = -53;
pub const SPARSE_NOTHING_TO_REMOVE: i32 = -54;
pub const SPARSE_MOVED_WHILE_PAUSED: i32 = -55;
pub const SPARSE_BAD_INSTANCE_START: i32 = -56;

pub(crate) fn report(out: &mut Vec<u32>, error: SparseError) -> i32 {
    out.clear();
    match error {
        SparseError::UnknownPart(part) => {
            out.extend_from_slice(&[part.0 as u32, (part.0 >> 32) as u32]);
            SPARSE_UNKNOWN_PART
        }
        SparseError::BadAxis(axis) => {
            out.push(axis);
            SPARSE_BAD_AXIS
        }
        SparseError::BadInstance(instance) => {
            out.push(instance);
            SPARSE_BAD_INSTANCE
        }
        SparseError::NothingToRemove(at) => {
            out.extend(at.iter().map(|&value| value as u32));
            SPARSE_NOTHING_TO_REMOVE
        }
        SparseError::MovedWhilePaused => SPARSE_MOVED_WHILE_PAUSED,
        SparseError::BadInstanceStart(at) => {
            out.push(at);
            SPARSE_BAD_INSTANCE_START
        }
        SparseError::PoseOutOfReach(pose) => {
            out.extend_from_slice(&[pose.x as u32, pose.z as u32]);
            POSE_OUT_OF_REACH
        }
    }
}
