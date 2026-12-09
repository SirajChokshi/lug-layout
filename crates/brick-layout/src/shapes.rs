use std::hash::{Hash, Hasher};

use rustc_hash::{FxHashMap, FxHasher};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ShapeId(pub u32);

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Section {
    pub code: u8,
    pub size: f64,
    pub length: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Shape {
    pub caps: u8,
    pub slide: bool,
    pub group: Option<Box<str>>,
    pub sections: Box<[Section]>,
}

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
        && a.sections.iter().zip(&b.sections).all(|(x, y)| {
            x.code == y.code
                && x.size.to_bits() == y.size.to_bits()
                && x.length.to_bits() == y.length.to_bits()
        })
}

#[derive(Default)]
pub struct ShapeSet {
    shapes: Vec<Shape>,
    buckets: FxHashMap<u64, Vec<ShapeId>>,
}

impl ShapeSet {
    pub fn intern(&mut self, shape: Shape) -> ShapeId {
        let key = fingerprint(&shape);
        if let Some(id) = self.found(key, &shape) {
            return id;
        }
        let id = ShapeId(self.shapes.len() as u32);
        self.shapes.push(shape);
        self.buckets.entry(key).or_default().push(id);
        id
    }

    pub fn find(&self, shape: &Shape) -> Option<ShapeId> {
        self.found(fingerprint(shape), shape)
    }

    pub fn get(&self, id: ShapeId) -> Option<&Shape> {
        self.shapes.get(id.0 as usize)
    }

    pub fn len(&self) -> usize {
        self.shapes.len()
    }

    pub fn is_empty(&self) -> bool {
        self.shapes.is_empty()
    }

    fn found(&self, key: u64, shape: &Shape) -> Option<ShapeId> {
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

    fn shape(size: f64, group: Option<&str>) -> Shape {
        Shape {
            caps: 1,
            slide: false,
            group: group.map(Into::into),
            sections: Box::new([Section {
                code: 0,
                size,
                length: 4.0,
            }]),
        }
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
