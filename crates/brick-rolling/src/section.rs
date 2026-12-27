use std::ops::Range;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LocalBox {
    pub min: [f64; 3],
    pub max: [f64; 3],
}

impl LocalBox {
    fn valid(&self) -> bool {
        (0..3).all(|axis| {
            self.min[axis].is_finite()
                && self.max[axis].is_finite()
                && self.min[axis] <= self.max[axis]
        })
    }

    pub fn hull(&self, other: &LocalBox) -> LocalBox {
        LocalBox {
            min: [0, 1, 2].map(|axis| self.min[axis].min(other.min[axis])),
            max: [0, 1, 2].map(|axis| self.max[axis].max(other.max[axis])),
        }
    }

    pub fn overlaps_plan(&self, other: &LocalBox) -> bool {
        self.min[0] < other.max[0]
            && other.min[0] < self.max[0]
            && self.min[2] < other.max[2]
            && other.min[2] < self.max[2]
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SectionError {
    NoParts,
    BadBox,
    BadGuides,
    NoBogie,
    BadBogie,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Rigid {
    boxes: Vec<LocalBox>,
    columns: Vec<Range<usize>>,
    outline: LocalBox,
}

impl Rigid {
    pub fn new(boxes: Vec<LocalBox>) -> Result<Rigid, SectionError> {
        let first = *boxes.first().ok_or(SectionError::NoParts)?;
        if !boxes.iter().all(LocalBox::valid) {
            return Err(SectionError::BadBox);
        }
        let outline = boxes.iter().fold(first, |hull, b| hull.hull(b));
        let columns = vec![0..0; boxes.len()];
        Ok(Rigid {
            boxes,
            columns,
            outline,
        })
    }

    pub fn with_columns(mut self, columns: Vec<Vec<LocalBox>>) -> Result<Rigid, SectionError> {
        let parts = self.columns.len();
        if columns.len() != parts || !columns.iter().flatten().all(LocalBox::valid) {
            return Err(SectionError::BadBox);
        }
        self.boxes.truncate(parts);
        for (range, own) in self.columns.iter_mut().zip(columns) {
            let from = self.boxes.len();
            self.boxes.extend(own);
            *range = from..self.boxes.len();
        }
        Ok(self)
    }

    pub fn parts(&self) -> &[LocalBox] {
        &self.boxes[..self.columns.len()]
    }

    pub(crate) fn local(&self, at: usize) -> &LocalBox {
        &self.boxes[at]
    }

    pub(crate) fn columns_of(&self, at: usize) -> Range<usize> {
        self.columns.get(at).cloned().unwrap_or_default()
    }

    pub fn outline(&self) -> &LocalBox {
        &self.outline
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Guide {
    Axle { x: f64, z: f64 },
    Bogie(usize),
}

#[derive(Clone, Debug, PartialEq)]
pub struct Bogie {
    pub lead: f64,
    pub trail: f64,
    pub axle_z: f64,
    pub pivot: [f64; 2],
    pub rigid: Option<Rigid>,
}

impl Bogie {
    pub fn spacing(&self) -> f64 {
        self.lead - self.trail
    }

    pub fn pivot_offset(&self) -> [f64; 2] {
        [
            self.pivot[0] - (self.lead + self.trail) / 2.0,
            self.pivot[1] - self.axle_z,
        ]
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Section {
    front: Guide,
    rear: Guide,
    bogies: Vec<Bogie>,
    body: Rigid,
}

impl Section {
    pub fn new(
        front: Guide,
        rear: Guide,
        bogies: Vec<Bogie>,
        body: Rigid,
    ) -> Result<Section, SectionError> {
        for bogie in &bogies {
            let finite = [
                bogie.lead,
                bogie.trail,
                bogie.axle_z,
                bogie.pivot[0],
                bogie.pivot[1],
            ]
            .iter()
            .all(|value| value.is_finite());
            if !finite || bogie.spacing() <= 0.0 {
                return Err(SectionError::BadBogie);
            }
        }
        let section = Section {
            front,
            rear,
            bogies,
            body,
        };
        for guide in [front, rear] {
            if let Guide::Bogie(index) = guide {
                if index >= section.bogies.len() {
                    return Err(SectionError::NoBogie);
                }
            }
        }
        let [fx, fz] = section.guide_local(front);
        let [rx, rz] = section.guide_local(rear);
        if !(fx.is_finite() && fz.is_finite() && rx.is_finite() && rz.is_finite()) || fx <= rx {
            return Err(SectionError::BadGuides);
        }
        if let (Guide::Bogie(a), Guide::Bogie(b)) = (front, rear) {
            if a == b {
                return Err(SectionError::BadGuides);
            }
        }
        Ok(section)
    }

    pub fn front(&self) -> Guide {
        self.front
    }

    pub fn rear(&self) -> Guide {
        self.rear
    }

    pub fn bogie(&self, index: usize) -> &Bogie {
        &self.bogies[index]
    }

    pub fn body(&self) -> &Rigid {
        &self.body
    }

    pub fn guide_local(&self, guide: Guide) -> [f64; 2] {
        match guide {
            Guide::Axle { x, z } => [x, z],
            Guide::Bogie(index) => self.bogies[index].pivot,
        }
    }

    pub fn span(&self) -> f64 {
        let [fx, fz] = self.guide_local(self.front);
        let [rx, rz] = self.guide_local(self.rear);
        ((fx - rx) * (fx - rx) + (fz - rz) * (fz - rz)).sqrt()
    }

    pub fn mid(&self) -> [f64; 2] {
        let [fx, fz] = self.guide_local(self.front);
        let [rx, rz] = self.guide_local(self.rear);
        [(fx + rx) / 2.0, (fz + rz) / 2.0]
    }

    fn guide_wheelbase(&self, guide: Guide) -> f64 {
        match guide {
            Guide::Axle { .. } => 0.0,
            Guide::Bogie(index) => {
                let bogie = &self.bogies[index];
                let [u, w] = bogie.pivot_offset();
                bogie.spacing() + (u * u + w * w).sqrt()
            }
        }
    }

    pub fn longest_chord(&self) -> f64 {
        self.span() + self.guide_wheelbase(self.front) + self.guide_wheelbase(self.rear)
    }

    pub fn reach(&self) -> f64 {
        let mut reach: f64 = 0.0;
        let [mx, mz] = self.mid();
        let corner_reach = |outline: &LocalBox, cx: f64, cz: f64| -> f64 {
            let dx = (outline.min[0] - cx).abs().max((outline.max[0] - cx).abs());
            let dz = (outline.min[2] - cz).abs().max((outline.max[2] - cz).abs());
            (dx * dx + dz * dz).sqrt()
        };
        reach = reach.max(corner_reach(self.body.outline(), mx, mz) + self.span() / 2.0);
        for bogie in &self.bogies {
            if let Some(rigid) = &bogie.rigid {
                let [u, w] = bogie.pivot_offset();
                let along = (bogie.pivot[0] - mx).abs() + self.span() / 2.0;
                reach = reach.max(corner_reach(rigid.outline(), -u, -w) + along + bogie.spacing());
            }
        }
        reach + self.longest_chord()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cube(x0: f64, x1: f64) -> LocalBox {
        LocalBox {
            min: [x0, 8.0, -60.0],
            max: [x1, 120.0, 60.0],
        }
    }

    fn bogie(at: f64) -> Bogie {
        Bogie {
            lead: at + 15.0,
            trail: at - 15.0,
            axle_z: 0.0,
            pivot: [at, 0.0],
            rigid: None,
        }
    }

    #[test]
    fn a_bogie_car_is_guided_by_its_two_pivots() {
        let section = Section::new(
            Guide::Bogie(0),
            Guide::Bogie(1),
            vec![bogie(250.0), bogie(-250.0)],
            Rigid::new(vec![cube(-350.0, 350.0)]).unwrap(),
        )
        .unwrap();
        assert_eq!(section.span(), 500.0);
        assert_eq!(section.mid(), [0.0, 0.0]);
        assert_eq!(section.longest_chord(), 560.0);
    }

    #[test]
    fn guides_must_run_front_to_rear_on_different_bogies() {
        let body = Rigid::new(vec![cube(-100.0, 100.0)]).unwrap();
        assert_eq!(
            Section::new(
                Guide::Axle { x: -50.0, z: 0.0 },
                Guide::Axle { x: 50.0, z: 0.0 },
                Vec::new(),
                body.clone()
            ),
            Err(SectionError::BadGuides)
        );
        assert_eq!(
            Section::new(
                Guide::Bogie(0),
                Guide::Bogie(0),
                vec![bogie(0.0)],
                body.clone()
            ),
            Err(SectionError::BadGuides)
        );
        assert_eq!(
            Section::new(
                Guide::Bogie(3),
                Guide::Axle { x: 0.0, z: 0.0 },
                Vec::new(),
                body
            ),
            Err(SectionError::NoBogie)
        );
    }

    #[test]
    fn a_rigid_needs_finite_boxes() {
        assert_eq!(Rigid::new(Vec::new()), Err(SectionError::NoParts));
        let broken = LocalBox {
            min: [0.0, 0.0, 0.0],
            max: [f64::NAN, 1.0, 1.0],
        };
        assert_eq!(Rigid::new(vec![broken]), Err(SectionError::BadBox));
    }
}
