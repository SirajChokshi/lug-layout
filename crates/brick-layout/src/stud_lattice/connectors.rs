use crate::axis::Axis;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct StudConnectors {
    origins: Vec<[i32; 3]>,
    axes: Vec<Option<Axis>>,
    provenances: Vec<u8>,
}

impl StudConnectors {
    pub fn with_capacity(count: usize) -> Self {
        Self {
            origins: Vec::with_capacity(count),
            axes: Vec::with_capacity(count),
            provenances: Vec::with_capacity(count),
        }
    }

    pub fn push(&mut self, origin: [i32; 3], axis: Option<Axis>, provenance: u8) {
        self.origins.push(origin);
        self.axes.push(axis);
        self.provenances.push(provenance);
    }

    pub fn len(&self) -> usize {
        self.origins.len()
    }

    pub fn is_empty(&self) -> bool {
        self.origins.is_empty()
    }

    pub fn origin(&self, connector: usize) -> [i32; 3] {
        self.origins[connector]
    }

    pub fn axis(&self, connector: usize) -> Option<Axis> {
        self.axes[connector]
    }

    pub fn provenance(&self, connector: usize) -> u8 {
        self.provenances[connector]
    }

    pub fn iter(&self) -> impl Iterator<Item = ([i32; 3], Option<Axis>, u8)> + '_ {
        self.origins
            .iter()
            .zip(&self.axes)
            .zip(&self.provenances)
            .map(|((&origin, &axis), &provenance)| (origin, axis, provenance))
    }
}
