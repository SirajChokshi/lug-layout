use brick_connect::{Gender as SnapGender, MatingFace, ShapeError, SnapShape};
use brick_extract::TierRecord;
use brick_layout::connector_words::encode;
use brick_layout::face::RecordFace;
use brick_layout::{Axis, ConnectorId, Gender};

fn record_face(connector: usize, face: &MatingFace) -> Option<Result<RecordFace, ShapeError>> {
    let connector = ConnectorId(u32::try_from(connector).ok()?);
    let axis = face.direction.and_then(Axis::from_code)?;
    let origin = face.sixteenths?;
    Some(SnapShape::of_face(face).map(|shape| RecordFace {
        connector,
        gender: match face.gender {
            SnapGender::Male => Gender::Male,
            SnapGender::Female => Gender::Female,
        },
        axis,
        origin,
        shape,
    }))
}

pub fn face_words(faces: &[MatingFace]) -> Result<Vec<u32>, ShapeError> {
    let kept = faces
        .iter()
        .enumerate()
        .filter_map(|(connector, face)| record_face(connector, face))
        .collect::<Result<Vec<RecordFace>, ShapeError>>()?;
    Ok(encode(&kept))
}

pub fn tier_words(record: &TierRecord) -> Result<Vec<u32>, ShapeError> {
    face_words(&record.faces)
}
