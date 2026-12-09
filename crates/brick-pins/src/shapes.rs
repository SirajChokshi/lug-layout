use brick_connect::SnapShape;
use brick_layout::{ShapeId, ShapeSet};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Snap(pub u32);

#[derive(Default)]
pub struct Snaps {
    values: ShapeSet,
}

impl Snaps {
    pub fn intern(&mut self, shape: &SnapShape) -> Snap {
        match self.values.find(shape) {
            Some(found) => Snap(found.0),
            None => Snap(self.values.intern(shape.clone()).0),
        }
    }

    pub fn count(&self) -> usize {
        self.values.len()
    }

    pub fn snap(&self, id: Snap) -> &SnapShape {
        self.values
            .get(ShapeId(id.0))
            .expect("a snap names an interned shape")
    }

    pub fn length(&self, id: Snap) -> f64 {
        self.snap(id).length()
    }
}
