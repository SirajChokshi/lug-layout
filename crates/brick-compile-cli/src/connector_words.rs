use brick_compile::connect::TierRecord;
use brick_connect::{Gender as SnapGender, MatingFace};
use brick_layout::connector_words::encode;
use brick_layout::face::RecordFace;
use brick_layout::{Axis, ConnectorId, Gender, Section, Shape};

fn record_face(connector: usize, face: &MatingFace) -> Option<RecordFace> {
    Some(RecordFace {
        connector: ConnectorId(u32::try_from(connector).ok()?),
        gender: match face.gender {
            SnapGender::Male => Gender::Male,
            SnapGender::Female => Gender::Female,
        },
        axis: face.direction.and_then(Axis::from_code)?,
        origin: face.sixteenths?,
        shape: Shape {
            caps: face.caps,
            slide: face.slide,
            group: face
                .group
                .as_deref()
                .filter(|group| !group.is_empty())
                .map(Into::into),
            sections: face
                .sections
                .iter()
                .map(|section| Section {
                    code: section.code,
                    size: section.size,
                    length: section.length,
                })
                .collect(),
        },
    })
}

pub fn face_words(faces: &[MatingFace]) -> Vec<u32> {
    let kept: Vec<RecordFace> = faces
        .iter()
        .enumerate()
        .filter_map(|(connector, face)| record_face(connector, face))
        .collect();
    encode(&kept)
}

pub fn tier_words(record: &TierRecord) -> Vec<u32> {
    face_words(&record.faces)
}
