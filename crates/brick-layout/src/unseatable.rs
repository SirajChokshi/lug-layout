use crate::volume::VolumePose;
use brick_connect::{Gender, Mate, SnapShape};
use brick_math::units::{PLATE_LDU, STUD_LDU};

const HALF_STUD_LDU: f64 = STUD_LDU as f64 / 2.0;
const REFUSED: u8 = 1;
const MATES: u8 = 2;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ShapedConnector {
    pub gender: Gender,
    pub origin: [f64; 3],
    pub axis: [f64; 3],
    pub shape: usize,
}

#[derive(Clone, Copy, Debug, Default)]
struct Boxed {
    male: bool,
    shape: usize,
    axis: [f64; 3],
    low: [f64; 3],
    high: [f64; 3],
}

#[derive(Clone, Copy, Debug)]
struct ModelSpan {
    owner: u32,
    connectors: [usize; 2],
    sites: [usize; 2],
}

#[derive(Default)]
pub struct UnseatableCheck {
    shapes: Vec<SnapShape>,
    radii: Vec<f64>,
    lengths: Vec<f64>,
    pairs: Vec<u8>,
    boxed: Vec<Boxed>,
    models: Vec<ModelSpan>,
}

fn turn(rot: u8, x: f64, z: f64) -> (f64, f64) {
    match rot % 4 {
        0 => (x, z),
        1 => (z, -x),
        2 => (-x, -z),
        _ => (-z, x),
    }
}

fn gap(a: &Boxed, b: &Boxed, k: usize) -> f64 {
    (a.low[k] - b.high[k]).max(b.low[k] - a.high[k]).max(0.0)
}

impl UnseatableCheck {
    pub fn clear(&mut self) {
        self.boxed.clear();
        self.models.clear();
    }

    pub fn shape_count(&self) -> usize {
        self.shapes.len()
    }

    pub fn shape(&self, index: usize) -> Option<&SnapShape> {
        self.shapes.get(index)
    }

    pub fn add_shape(&mut self, shape: SnapShape) -> usize {
        let radius = shape
            .sections()
            .fold(0.0_f64, |widest, s| widest.max(s.size));
        let length = shape.sections().map(|s| s.length).sum();
        self.shapes.push(shape);
        self.radii.push(radius);
        self.lengths.push(length);
        let n = self.shapes.len();
        let old = n - 1;
        self.pairs.resize(n * n, REFUSED);
        for male in (0..old).rev() {
            self.pairs
                .copy_within(male * old..(male + 1) * old, male * n);
        }
        for other in 0..n {
            self.pairs[old * n + other] = Self::pair(&self.shapes[old], &self.shapes[other]);
            self.pairs[other * n + old] = Self::pair(&self.shapes[other], &self.shapes[old]);
        }
        old
    }

    fn pair(male: &SnapShape, female: &SnapShape) -> u8 {
        if Mate::new(male, female).offsets().ranges().is_empty() {
            REFUSED
        } else {
            MATES
        }
    }

    pub fn reserve(&mut self, connectors: usize, models: usize) {
        self.boxed
            .reserve(connectors.saturating_sub(self.boxed.len()));
        self.models
            .reserve(models.saturating_sub(self.models.len()));
    }

    pub fn begin_model(&mut self, owner: u32) {
        let at = self.boxed.len();
        self.models.push(ModelSpan {
            owner,
            connectors: [at, at],
            sites: [at, at],
        });
    }

    pub fn push(&mut self, connector: ShapedConnector, pose: VolumePose, shift: [f64; 3]) {
        let (x, z) = turn(
            pose.rot,
            connector.origin[0] + shift[0],
            connector.origin[2] + shift[2],
        );
        let origin = [
            x + f64::from(pose.x),
            connector.origin[1] + shift[1] + f64::from(pose.y_plates) * f64::from(PLATE_LDU),
            z + f64::from(pose.z),
        ];
        let (ax, az) = turn(pose.rot, connector.axis[0], connector.axis[2]);
        let axis = [ax, connector.axis[1], az];
        let radius = self.radii[connector.shape];
        let length = self.lengths[connector.shape];
        let reach = [0, 1, 2]
            .map(|k| axis[k].abs() * length + radius * (1.0 - axis[k] * axis[k]).max(0.0).sqrt());
        self.boxed.push(Boxed {
            male: connector.gender == Gender::Male,
            shape: connector.shape,
            axis,
            low: [0, 1, 2].map(|k| origin[k] - reach[k]),
            high: [0, 1, 2].map(|k| origin[k] + reach[k]),
        });
    }

    pub fn connectors_done(&mut self) {
        let at = self.boxed.len();
        if let Some(model) = self.models.last_mut() {
            model.connectors[1] = at;
            model.sites = [at, at];
        }
    }

    pub fn sites_done(&mut self) {
        let at = self.boxed.len();
        if let Some(model) = self.models.last_mut() {
            model.sites[1] = at;
        }
    }

    fn mates(&mut self, a: Boxed, b: Boxed) -> bool {
        if a.male == b.male {
            return false;
        }
        let n = self.shapes.len();
        let (male, female) = if a.male {
            (a.shape, b.shape)
        } else {
            (b.shape, a.shape)
        };
        self.pairs[male * n + female] == MATES
    }

    fn meets(&mut self, one: [usize; 2], other: [usize; 2]) -> bool {
        for i in one[0]..one[1] {
            let a = self.boxed[i];
            for j in other[0]..other[1] {
                let b = self.boxed[j];
                let facing = a.axis[0] * b.axis[0] + a.axis[1] * b.axis[1] + a.axis[2] * b.axis[2];
                if facing < 0.0
                    && gap(&a, &b, 0) <= HALF_STUD_LDU
                    && gap(&a, &b, 2) <= HALF_STUD_LDU
                    && gap(&a, &b, 1) <= HALF_STUD_LDU
                    && self.mates(a, b)
                {
                    return true;
                }
            }
        }
        false
    }

    pub fn owner(&mut self) -> Option<u32> {
        let held = *self.models.first()?;
        for k in 1..self.models.len() {
            let placed = self.models[k];
            if self.meets(held.connectors, placed.sites)
                || self.meets(held.sites, placed.connectors)
            {
                return Some(placed.owner);
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use brick_connect::{FaceSection, AXLE, ROUND};

    const ORIGIN: VolumePose = VolumePose {
        x: 0,
        z: 0,
        y_plates: 0,
        rot: 0,
    };
    const TILT: [f64; 3] = [0.258_819_045_102_520_74, -0.965_925_826_289_068_3, 0.0];
    const UP: [f64; 3] = [0.0, 1.0, 0.0];

    fn round(size: f64) -> SnapShape {
        SnapShape::new(
            0,
            false,
            None,
            &[FaceSection {
                code: ROUND,
                size,
                length: 8.0,
            }],
        )
        .unwrap()
    }

    fn axle(size: f64) -> SnapShape {
        SnapShape::new(
            0,
            false,
            None,
            &[FaceSection {
                code: AXLE,
                size,
                length: 8.0,
            }],
        )
        .unwrap()
    }

    fn connector(
        gender: Gender,
        origin: [f64; 3],
        axis: [f64; 3],
        shape: usize,
    ) -> ShapedConnector {
        ShapedConnector {
            gender,
            origin,
            axis,
            shape,
        }
    }

    fn model(
        check: &mut UnseatableCheck,
        owner: u32,
        pose: VolumePose,
        connectors: &[ShapedConnector],
        sites: &[ShapedConnector],
    ) {
        check.begin_model(owner);
        for &c in connectors {
            check.push(c, pose, [0.0; 3]);
        }
        check.connectors_done();
        for &c in sites {
            check.push(c, pose, [0.0; 3]);
        }
        check.sites_done();
    }

    fn shapes() -> (UnseatableCheck, usize, usize, usize) {
        let mut check = UnseatableCheck::default();
        let peg = check.add_shape(round(2.0));
        let hole = check.add_shape(round(2.0));
        let slot = check.add_shape(axle(2.0));
        (check, peg, hole, slot)
    }

    #[test]
    fn a_held_hole_aimed_at_a_tilted_peg_names_the_placed_owner() {
        let (mut check, peg, hole, _) = shapes();
        model(
            &mut check,
            0,
            ORIGIN,
            &[connector(Gender::Female, [0.0; 3], UP, hole)],
            &[],
        );
        model(
            &mut check,
            7,
            ORIGIN,
            &[],
            &[connector(Gender::Male, [0.0; 3], TILT, peg)],
        );
        assert_eq!(check.owner(), Some(7));
    }

    #[test]
    fn a_held_tilted_peg_aimed_at_a_placed_hole_names_the_placed_owner() {
        let (mut check, peg, hole, _) = shapes();
        model(
            &mut check,
            0,
            ORIGIN,
            &[],
            &[connector(Gender::Male, [0.0; 3], TILT, peg)],
        );
        model(
            &mut check,
            3,
            ORIGIN,
            &[connector(Gender::Female, [0.0; 3], UP, hole)],
            &[],
        );
        assert_eq!(check.owner(), Some(3));
    }

    #[test]
    fn a_tilted_peg_facing_the_same_way_as_a_held_hole_names_no_owner() {
        let (mut check, peg, hole, _) = shapes();
        model(
            &mut check,
            0,
            ORIGIN,
            &[connector(Gender::Female, [0.0; 3], UP, hole)],
            &[],
        );
        model(
            &mut check,
            7,
            ORIGIN,
            &[],
            &[connector(Gender::Male, [0.0; 3], TILT.map(|c| -c), peg)],
        );
        assert_eq!(check.owner(), None);
    }

    #[test]
    fn a_connector_the_mate_rule_refuses_names_no_owner() {
        let (mut check, peg, _, slot) = shapes();
        model(
            &mut check,
            0,
            ORIGIN,
            &[connector(Gender::Female, [0.0; 3], UP, slot)],
            &[],
        );
        model(
            &mut check,
            7,
            ORIGIN,
            &[],
            &[connector(Gender::Male, [0.0; 3], TILT, peg)],
        );
        assert_eq!(check.owner(), None);

        check.clear();
        model(
            &mut check,
            0,
            ORIGIN,
            &[connector(Gender::Male, [0.0; 3], UP, peg)],
            &[],
        );
        model(
            &mut check,
            7,
            ORIGIN,
            &[],
            &[connector(Gender::Male, [0.0; 3], TILT, peg)],
        );
        assert_eq!(check.owner(), None);
    }

    #[test]
    fn the_named_owner_follows_the_placed_models_pose() {
        let (mut check, peg, hole, _) = shapes();
        let site = connector(Gender::Male, [40.0, 0.0, 0.0], TILT, peg);
        let turned = VolumePose {
            x: 100,
            z: 0,
            y_plates: 0,
            rot: 1,
        };
        model(
            &mut check,
            0,
            ORIGIN,
            &[connector(Gender::Female, [100.0, 0.0, -40.0], UP, hole)],
            &[],
        );
        model(&mut check, 1, ORIGIN, &[], &[site]);
        model(&mut check, 2, turned, &[], &[site]);
        assert_eq!(check.owner(), Some(2));

        check.clear();
        model(
            &mut check,
            0,
            ORIGIN,
            &[connector(Gender::Female, [100.0, 0.0, -40.0], UP, hole)],
            &[],
        );
        model(&mut check, 1, ORIGIN, &[], &[site]);
        assert_eq!(check.owner(), None);
    }

    #[test]
    fn a_turned_models_tilted_peg_is_named_where_it_stands_and_not_at_its_mirror_image() {
        let (mut check, peg, hole, _) = shapes();
        let site = connector(Gender::Male, [100.0, 0.0, 40.0], TILT, peg);
        let stands_at = [
            [100.0, 40.0],
            [40.0, -100.0],
            [-100.0, -40.0],
            [-40.0, 100.0],
        ];
        for (rot, [x, z]) in (0..4).zip(stands_at) {
            let named = [z, -z].map(|z| {
                check.clear();
                model(
                    &mut check,
                    0,
                    ORIGIN,
                    &[connector(Gender::Female, [x, 0.0, z], UP, hole)],
                    &[],
                );
                model(&mut check, 7, VolumePose { rot, ..ORIGIN }, &[], &[site]);
                check.owner()
            });
            assert_eq!(named, [Some(7), None], "turned {rot} quarters");
        }
    }
}
