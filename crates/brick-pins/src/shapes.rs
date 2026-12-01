use brick_compile::connect::{FaceSection, ShapeError, SnapShape};
use brick_layout::{Shape, ShapeId, ShapeSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Snap(pub u32);

#[derive(Default)]
pub struct Snaps {
    values: ShapeSet,
    snaps: Vec<SnapShape>,
}

impl Snaps {
    pub fn intern(&mut self, shape: &Shape) -> Result<Snap, ShapeError> {
        if let Some(found) = self.values.find(shape) {
            return Ok(Snap(found.0));
        }
        let sections: Vec<FaceSection> = shape
            .sections
            .iter()
            .map(|section| FaceSection {
                code: section.code,
                size: section.size,
                length: section.length,
            })
            .collect();
        let snap = SnapShape::new(shape.caps, shape.slide, shape.group.as_deref(), &sections)?;
        let id = self.values.intern(shape.clone());
        self.snaps.push(snap);
        Ok(Snap(id.0))
    }

    pub fn count(&self) -> usize {
        self.snaps.len()
    }

    pub fn shape(&self, id: Snap) -> &Shape {
        self.values
            .get(ShapeId(id.0))
            .expect("a snap names an interned shape")
    }

    pub fn snap(&self, id: Snap) -> &SnapShape {
        &self.snaps[id.0 as usize]
    }

    pub fn length(&self, id: Snap) -> f64 {
        self.shape(id)
            .sections
            .iter()
            .map(|section| section.length)
            .sum()
    }
}
