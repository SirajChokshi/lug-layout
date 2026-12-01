use std::collections::HashMap;

use super::{FaceSection, Mate, MatingFace, ShapeError, SnapShape};

pub type ShapeId = usize;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct ShapeKey {
    caps: u8,
    slide: bool,
    group: String,
    sections: Vec<(u8, u64, u64)>,
}

#[derive(Debug, Default)]
pub struct ShapeSet {
    shapes: Vec<SnapShape>,
    sections: Vec<Vec<FaceSection>>,
    slides: Vec<bool>,
    lengths: Vec<f64>,
    ids: HashMap<ShapeKey, ShapeId>,
}

impl ShapeSet {
    pub fn intern(
        &mut self,
        caps: u8,
        slide: bool,
        group: Option<&str>,
        sections: &[FaceSection],
    ) -> Result<ShapeId, ShapeError> {
        let group = group.unwrap_or_default();
        let key = ShapeKey {
            caps,
            slide,
            group: group.to_string(),
            sections: sections
                .iter()
                .map(|section| {
                    (
                        section.code,
                        section.size.to_bits(),
                        section.length.to_bits(),
                    )
                })
                .collect(),
        };
        if let Some(&id) = self.ids.get(&key) {
            return Ok(id);
        }
        let shape = SnapShape::new(caps, slide, Some(group), sections)?;
        let id = self.shapes.len();
        self.shapes.push(shape);
        self.sections.push(sections.to_vec());
        self.slides.push(slide);
        self.lengths
            .push(sections.iter().map(|section| section.length).sum());
        self.ids.insert(key, id);
        Ok(id)
    }

    pub fn of_face(&mut self, face: &MatingFace) -> Result<ShapeId, ShapeError> {
        self.intern(face.caps, face.slide, face.group.as_deref(), &face.sections)
    }

    pub fn count(&self) -> usize {
        self.shapes.len()
    }

    pub fn shape(&self, shape: ShapeId) -> &SnapShape {
        &self.shapes[shape]
    }

    pub fn sections(&self, shape: ShapeId) -> &[FaceSection] {
        &self.sections[shape]
    }

    pub fn slides(&self, shape: ShapeId) -> bool {
        self.slides[shape]
    }

    pub fn length(&self, shape: ShapeId) -> f64 {
        self.lengths[shape]
    }

    pub fn mate(&self, male: ShapeId, female: ShapeId) -> Mate<'_> {
        Mate::new(&self.shapes[male], &self.shapes[female])
    }
}
