use super::{
    provenance, sparse_pose, walked_pose, PROVENANCES, SOURCE_KINDS, STATUS_KINDS,
    UNKNOWN_PROVENANCE,
};
use crate::pose::proofs::any_pose;

#[kani::proof]
fn a_pose_walked_by_the_axle_search_reads_back_as_itself() {
    let pose = any_pose();
    let sparse = sparse_pose(pose);
    assert!(walked_pose([sparse.x, sparse.z, sparse.y_plates, i32::from(sparse.rot)]) == pose);
}

#[kani::proof]
fn a_provenance_names_one_source_and_one_status_or_is_unknown() {
    let (source, status): (u8, u8) = (kani::any(), kani::any());
    let known = source.count_ones() == 1 && source < 1 << SOURCE_KINDS && status < STATUS_KINDS;
    let named = provenance(source, status);
    assert!(known == (named != UNKNOWN_PROVENANCE));
    if known {
        assert!(named < PROVENANCES);
        assert!(1 << (named / STATUS_KINDS) == source && named % STATUS_KINDS == status);
    }
}
