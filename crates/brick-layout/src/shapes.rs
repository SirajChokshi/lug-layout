use std::hash::{Hash, Hasher};

use brick_connect::SnapShape;
use rustc_hash::{FxHashMap, FxHasher};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ShapeId(pub u32);

fn fingerprint(shape: &SnapShape) -> u64 {
    let mut hasher = FxHasher::default();
    shape.caps().hash(&mut hasher);
    shape.slides().hash(&mut hasher);
    shape.group().hash(&mut hasher);
    for section in shape.sections() {
        section.code.hash(&mut hasher);
        section.size.to_bits().hash(&mut hasher);
        section.length.to_bits().hash(&mut hasher);
    }
    hasher.finish()
}

fn same(a: &SnapShape, b: &SnapShape) -> bool {
    a.caps() == b.caps()
        && a.slides() == b.slides()
        && a.group() == b.group()
        && a.sections().len() == b.sections().len()
        && a.sections().zip(b.sections()).all(|(x, y)| {
            x.code == y.code
                && x.size.to_bits() == y.size.to_bits()
                && x.length.to_bits() == y.length.to_bits()
        })
}

#[derive(Default)]
pub struct ShapeSet {
    shapes: Vec<SnapShape>,
    buckets: FxHashMap<u64, Vec<ShapeId>>,
}

impl ShapeSet {
    pub fn intern(&mut self, shape: SnapShape) -> ShapeId {
        let key = fingerprint(&shape);
        if let Some(id) = self.found(key, &shape) {
            return id;
        }
        let id = ShapeId(self.shapes.len() as u32);
        self.shapes.push(shape);
        self.buckets.entry(key).or_default().push(id);
        id
    }

    pub fn find(&self, shape: &SnapShape) -> Option<ShapeId> {
        self.found(fingerprint(shape), shape)
    }

    pub fn get(&self, id: ShapeId) -> Option<&SnapShape> {
        self.shapes.get(id.0 as usize)
    }

    pub fn len(&self) -> usize {
        self.shapes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.shapes.is_empty()
    }

    fn found(&self, key: u64, shape: &SnapShape) -> Option<ShapeId> {
        self.buckets.get(&key)?.iter().copied().find(|id| {
            self.shapes
                .get(id.0 as usize)
                .is_some_and(|kept| same(kept, shape))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_connect::FaceSection;

    fn shape(size: f64, group: Option<&str>) -> SnapShape {
        SnapShape::new(
            1,
            false,
            group,
            &[FaceSection {
                code: 0,
                size,
                length: 4.0,
            }],
        )
        .unwrap()
    }

    #[test]
    fn gives_equal_shapes_one_id_and_tells_apart_any_bit_of_difference() {
        let mut set = ShapeSet::default();
        let stud = set.intern(shape(6.0, None));
        assert_eq!(set.intern(shape(6.0, None)), stud);
        assert_ne!(set.intern(shape(6.0 + f64::EPSILON * 8.0, None)), stud);
        assert_ne!(set.intern(shape(6.0, Some("clip"))), stud);
        assert_eq!(set.len(), 3);
        assert_eq!(set.get(stud), Some(&shape(6.0, None)));
    }

    #[test]
    fn finds_the_id_an_equal_shape_was_interned_under_without_adding_one() {
        let mut set = ShapeSet::default();
        let stud = set.intern(shape(6.0, None));
        let clip = set.intern(shape(6.0, Some("clip")));
        assert_eq!(set.find(&shape(6.0, None)), Some(stud));
        assert_eq!(set.find(&shape(6.0, Some("clip"))), Some(clip));
        assert_eq!(set.find(&shape(6.0, Some("bar"))), None);
        assert_eq!(set.find(&shape(-0.0, None)), None);
        assert_eq!(set.find(&shape(6.0 + f64::EPSILON * 8.0, None)), None);
        assert_eq!(set.len(), 2);
    }
}
