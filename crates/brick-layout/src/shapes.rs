use rustc_hash::FxHashMap;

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

#[derive(PartialEq, Eq, Hash)]
struct ShapeKey {
    caps: u8,
    slide: bool,
    group: Option<Box<str>>,
    sections: Box<[(u8, u64, u64)]>,
}

impl ShapeKey {
    fn of(shape: &Shape) -> Self {
        Self {
            caps: shape.caps,
            slide: shape.slide,
            group: shape.group.clone(),
            sections: shape
                .sections
                .iter()
                .map(|section| {
                    (
                        section.code,
                        section.size.to_bits(),
                        section.length.to_bits(),
                    )
                })
                .collect(),
        }
    }
}

#[derive(Default)]
pub struct ShapeSet {
    shapes: Vec<Shape>,
    ids: FxHashMap<ShapeKey, ShapeId>,
}

impl ShapeSet {
    pub fn intern(&mut self, shape: Shape) -> ShapeId {
        let key = ShapeKey::of(&shape);
        if let Some(&id) = self.ids.get(&key) {
            return id;
        }
        let id = ShapeId(self.shapes.len() as u32);
        self.shapes.push(shape);
        self.ids.insert(key, id);
        id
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
}
