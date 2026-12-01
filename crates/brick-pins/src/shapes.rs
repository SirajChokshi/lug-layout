use std::hash::{Hash, Hasher};

use brick_compile::connect::{FaceSection, ShapeError, SnapShape};
use brick_layout::Shape;
use rustc_hash::{FxHashMap, FxHasher};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Snap(pub u32);

fn fingerprint(shape: &Shape) -> u64 {
    let mut hasher = FxHasher::default();
    shape.caps.hash(&mut hasher);
    shape.slide.hash(&mut hasher);
    shape.group.hash(&mut hasher);
    for section in &shape.sections {
        section.code.hash(&mut hasher);
        section.size.to_bits().hash(&mut hasher);
        section.length.to_bits().hash(&mut hasher);
    }
    hasher.finish()
}

fn same(a: &Shape, b: &Shape) -> bool {
    a.caps == b.caps
        && a.slide == b.slide
        && a.group == b.group
        && a.sections.len() == b.sections.len()
        && a.sections.iter().zip(b.sections.iter()).all(|(x, y)| {
            x.code == y.code
                && x.size.to_bits() == y.size.to_bits()
                && x.length.to_bits() == y.length.to_bits()
        })
}

#[derive(Default)]
pub struct Snaps {
    values: Vec<Shape>,
    snaps: Vec<SnapShape>,
    index: FxHashMap<u64, Vec<Snap>>,
}

impl Snaps {
    pub fn intern(&mut self, shape: &Shape) -> Result<Snap, ShapeError> {
        if let Some(found) = self.find(shape) {
            return Ok(found);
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
        let id = Snap(self.snaps.len() as u32);
        self.values.push(shape.clone());
        self.snaps.push(snap);
        self.index.entry(fingerprint(shape)).or_default().push(id);
        Ok(id)
    }

    pub fn find(&self, shape: &Shape) -> Option<Snap> {
        self.index
            .get(&fingerprint(shape))?
            .iter()
            .copied()
            .find(|&id| same(&self.values[id.0 as usize], shape))
    }

    pub fn shape(&self, id: Snap) -> &Shape {
        &self.values[id.0 as usize]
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
