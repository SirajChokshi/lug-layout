use brick_connect::MatingFace;
use brick_extract::TierRecord;
use brick_layout::connector_words::encode;

use crate::layout_inputs::record_faces;

pub fn face_words(faces: &[MatingFace]) -> Vec<u32> {
    encode(&record_faces(faces))
}

pub fn tier_words(record: &TierRecord) -> Vec<u32> {
    face_words(&record.faces)
}
