use brick_math::identify::IDENTIFY_ACCEPTED_LDU;
use brick_math::units::{SIXTEENTHS_PER_LDU, STUD_LDU};
use brick_math::zeta16::js_round;
use rustc_hash::FxHashMap;

use crate::model_connectors::{Transform, FREE_AXIS, TRANSFORM_FLOATS};
use crate::model_volumes::{high_sixteenths, low_sixteenths, to_int32};

pub const AXIS_FREE: i8 = FREE_AXIS;
const GENDER_MALE: u8 = 0;
const PER_LDU: f64 = SIXTEENTHS_PER_LDU as f64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PartConnector {
    pub gender: u8,
    pub axis: i8,
    pub sixteenths: [i32; 3],
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct PartConnectors {
    pub connectors: Vec<PartConnector>,
}

#[derive(Clone, Debug, Default)]
pub struct ModelInput {
    pub part: Vec<u32>,
    pub matrices: Vec<Transform>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ModelConnector {
    pub shape: u16,
    pub gender: u8,
    pub source: u8,
    pub status: u8,
    pub origin: [i32; 3],
    pub axis: i8,
    pub instance: u32,
    pub connector: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ModelConnectors {
    pub connectors: Vec<ModelConnector>,
    pub instance_start: Vec<u32>,
}

pub fn identify_direction(t: &Transform, v: [f64; 3]) -> i8 {
    let x = t[0] * v[0] + t[1] * v[1] + t[2] * v[2];
    let y = t[4] * v[0] + t[5] * v[1] + t[6] * v[2];
    let z = t[8] * v[0] + t[9] * v[1] + t[10] * v[2];
    let (ux, uy, uz) = (js_round(x), js_round(y), js_round(z));
    let unit = ux.abs() + uy.abs() + uz.abs() == 1.0;
    let close = (x - ux).abs() <= IDENTIFY_ACCEPTED_LDU
        && (y - uy).abs() <= IDENTIFY_ACCEPTED_LDU
        && (z - uz).abs() <= IDENTIFY_ACCEPTED_LDU;
    if !unit || !close {
        return AXIS_FREE;
    }
    let dimension = if ux != 0.0 {
        0
    } else if uy != 0.0 {
        1
    } else {
        2
    };
    dimension * 2 + i8::from(ux + uy + uz < 0.0)
}

pub fn identify_point(t: &Transform, v: [f64; 3]) -> Option<[i32; 3]> {
    let scaled = [
        (t[0] * v[0] + t[1] * v[1] + t[2] * v[2] + t[3]) * PER_LDU,
        (t[4] * v[0] + t[5] * v[1] + t[6] * v[2] + t[7]) * PER_LDU,
        (t[8] * v[0] + t[9] * v[1] + t[10] * v[2] + t[11]) * PER_LDU,
    ];
    let rounded = scaled.map(js_round);
    let residual = (0..3)
        .map(|k| (scaled[k] - rounded[k]).abs())
        .fold(0.0, |most, gap| {
            if gap > most || gap.is_nan() {
                gap
            } else {
                most
            }
        })
        / PER_LDU;
    if residual.is_nan() || residual > IDENTIFY_ACCEPTED_LDU {
        return None;
    }
    Some(rounded.map(to_int32))
}

const AXIS_POS_Y: i8 = 2;
const STUD_SIXTEENTHS: i32 = STUD_LDU * SIXTEENTHS_PER_LDU;
const STUD_CENTRE: i32 = STUD_SIXTEENTHS / 2;
const NO_CONNECTOR: i32 = -1;

pub type StudBox = [f64; 6];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PartStud {
    pub primitive: u32,
    pub matrix: Transform,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct ModelStuds {
    pub studs: Vec<ModelStud>,
    pub line_start: Vec<u32>,
    pub line_connector: Vec<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ModelStud {
    pub instance: i32,
    pub solid: [i32; 6],
    pub axis: i8,
}

#[derive(Default)]
struct PartLines {
    male: Vec<i32>,
    line_start: Vec<usize>,
    line_connector: Vec<u32>,
}

struct Lines {
    keys: Vec<[i32; 4]>,
    connector: Vec<u32>,
}

fn across_u(d: usize) -> usize {
    (d + 1) % 3
}

fn across_v(d: usize) -> usize {
    (d + 2) % 3
}

impl Lines {
    fn of(part: &PartConnectors) -> Self {
        let mut rows: Vec<([i32; 4], u32)> = part
            .connectors
            .iter()
            .enumerate()
            .filter(|(_, c)| c.axis != AXIS_FREE)
            .map(|(k, c)| {
                let d = (c.axis >> 1) as usize;
                let o = c.sixteenths;
                ([d as i32, o[across_u(d)], o[across_v(d)], o[d]], k as u32)
            })
            .collect();
        rows.sort_by_key(|a| a.0);
        Lines {
            keys: rows.iter().map(|r| r.0).collect(),
            connector: rows.iter().map(|r| r.1).collect(),
        }
    }

    fn first(&self, d: i32, u: i32, v: i32) -> usize {
        self.keys
            .partition_point(|k| (k[0], k[1], k[2]) < (d, u, v))
    }

    fn holds(&self, entry: usize, d: i32, u: i32, v: i32) -> bool {
        self.keys
            .get(entry)
            .is_some_and(|k| k[0] == d && k[1] == u && k[2] == v)
    }
}

fn outward(b: &StudBox) -> f64 {
    if b[1] + b[4] < 0.0 {
        -1.0
    } else {
        1.0
    }
}

fn scale(t: &Transform, column: usize) -> f64 {
    (t[column] * t[column] + t[4 + column] * t[4 + column] + t[8 + column] * t[8 + column]).sqrt()
}

fn stud_axis(t: &Transform, b: &StudBox) -> i8 {
    let along = scale(t, 1);
    let unit = |factor: f64| (factor - 1.0).abs() <= IDENTIFY_ACCEPTED_LDU;
    if along > 1.0 && !unit(along) && unit(scale(t, 0)) && unit(scale(t, 2)) {
        identify_direction(t, [0.0, outward(b) / along, 0.0])
    } else {
        identify_direction(t, [0.0, outward(b), 0.0])
    }
}

fn base(b: &StudBox) -> f64 {
    if outward(b) > 0.0 {
        b[1]
    } else {
        b[4]
    }
}

fn compose(outer: &Transform, inner: &Transform) -> Transform {
    let mut out = [0.0; TRANSFORM_FLOATS];
    for row in 0..3 {
        let r = row * 4;
        for col in 0..4 {
            out[r + col] = outer[r] * inner[col]
                + outer[r + 1] * inner[4 + col]
                + outer[r + 2] * inner[8 + col]
                + if col == 3 { outer[r + 3] } else { 0.0 };
        }
    }
    out
}

fn bound(t: &Transform, b: &StudBox) -> StudBox {
    let mut out = [
        f64::INFINITY,
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for corner in 0..8 {
        let p = [
            b[if corner & 1 != 0 { 3 } else { 0 }],
            b[if corner & 2 != 0 { 4 } else { 1 }],
            b[if corner & 4 != 0 { 5 } else { 2 }],
        ];
        for axis in 0..3 {
            let r = axis * 4;
            let value = t[r] * p[0] + t[r + 1] * p[1] + t[r + 2] * p[2] + t[r + 3];
            out[axis] = out[axis].min(value);
            out[axis + 3] = out[axis + 3].max(value);
        }
    }
    out
}

fn cell_centre(s: i32) -> bool {
    (s - STUD_CENTRE) % STUD_SIXTEENTHS == 0
}

fn part_lines(studs: &[PartStud], part: &PartConnectors, primitives: &[StudBox]) -> PartLines {
    let lines = Lines::of(part);
    let mut out = PartLines::default();
    for stud in studs {
        out.male.push(NO_CONNECTOR);
        out.line_start.push(out.line_connector.len());
        let Some(b) = primitives.get(stud.primitive as usize) else {
            continue;
        };
        let t = &stud.matrix;
        let axis = stud_axis(t, b);
        if axis == AXIS_FREE {
            continue;
        }
        let Some(point) = identify_point(t, [0.0, base(b), 0.0]) else {
            continue;
        };
        let solid = bound(t, b);
        let d = (axis >> 1) as usize;
        let at = point[d];
        let from = low_sixteenths(solid[d]);
        let to = high_sixteenths(solid[d + 3]);
        let height = (b[4] - b[1]) * PER_LDU;
        let under_the_tip = if axis & 1 == 0 {
            to - height
        } else {
            from + height
        };
        let (u, v) = (point[across_u(d)], point[across_v(d)]);
        let mut e = lines.first(d as i32, u, v);
        while lines.holds(e, d as i32, u, v) {
            let c = lines.connector[e];
            let along = f64::from(lines.keys[e][3]);
            e += 1;
            if along < from || along > to {
                continue;
            }
            out.line_connector.push(c);
            let connector = &part.connectors[c as usize];
            if (along == f64::from(at) || along == under_the_tip)
                && connector.axis == axis
                && connector.gender == GENDER_MALE
            {
                *out.male.last_mut().expect("a stud was pushed") = c as i32;
            }
        }
    }
    out.line_start.push(out.line_connector.len());
    out
}

fn exposed_from(model: &[ModelConnector], instance: u32, connector: u32) -> usize {
    model.partition_point(|m| (m.instance, m.connector) < (instance, connector))
}

fn exposes(model: &[ModelConnector], at: usize, instance: u32, connector: u32) -> bool {
    model
        .get(at)
        .is_some_and(|m| m.instance == instance && m.connector == connector)
}

pub fn build_studs(
    parts: &[PartConnectors],
    part_studs: &[Option<Vec<PartStud>>],
    primitives: &[StudBox],
    input: &ModelInput,
    model: &[ModelConnector],
) -> ModelStuds {
    let mut by_part: FxHashMap<u32, PartLines> = FxHashMap::default();
    let mut out = ModelStuds::default();
    for (i, &p) in input.part.iter().enumerate() {
        let Some(Some(studs)) = part_studs.get(p as usize) else {
            continue;
        };
        for (s, stud) in studs.iter().enumerate() {
            let Some(b) = primitives.get(stud.primitive as usize) else {
                continue;
            };
            let t = compose(&input.matrices[i], &stud.matrix);
            let axis = stud_axis(&t, b);
            if axis == AXIS_POS_Y
                && identify_point(&t, [0.0, base(b), 0.0])
                    .is_some_and(|point| cell_centre(point[0]) && cell_centre(point[2]))
            {
                continue;
            }
            let lines = by_part
                .entry(p)
                .or_insert_with(|| part_lines(studs, &parts[p as usize], primitives));
            let male = lines.male.get(s).copied().unwrap_or(NO_CONNECTOR);
            let mates = axis != AXIS_FREE && male != NO_CONNECTOR;
            let instance = i as u32;
            if mates
                && !exposes(
                    model,
                    exposed_from(model, instance, male as u32),
                    instance,
                    male as u32,
                )
            {
                continue;
            }
            let solid = bound(&t, b);
            let mut sixteenths = [0; 6];
            for (k, &ldu) in solid.iter().enumerate() {
                sixteenths[k] = to_int32(if k < 3 {
                    low_sixteenths(ldu)
                } else {
                    high_sixteenths(ldu)
                });
            }
            out.line_start.push(out.line_connector.len() as u32);
            out.studs.push(ModelStud {
                instance: i as i32,
                solid: sixteenths,
                axis,
            });
            if !mates {
                continue;
            }
            let (from, to) = (lines.line_start[s], lines.line_start[s + 1]);
            for &c in &lines.line_connector[from..to] {
                let mut e = exposed_from(model, instance, c);
                while exposes(model, e, instance, c) {
                    out.line_connector.push(e as u32);
                    e += 1;
                }
            }
        }
    }
    out.line_start.push(out.line_connector.len() as u32);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const IDENTITY: Transform = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    const ON_ITS_SIDE: Transform = [0.0, 1.0, 0.0, 20.0, -1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    const STUD: StudBox = [-6.0, 0.0, -6.0, 6.0, 4.0, 6.0];

    fn studded() -> (Vec<PartConnectors>, Vec<Option<Vec<PartStud>>>) {
        let parts = vec![PartConnectors {
            connectors: vec![PartConnector {
                gender: GENDER_MALE,
                axis: AXIS_POS_Y,
                sixteenths: [0, 0, 0],
            }],
        }];
        let studs = vec![Some(vec![PartStud {
            primitive: 0,
            matrix: IDENTITY,
        }])];
        (parts, studs)
    }

    #[test]
    fn leaves_out_an_upright_stud_on_the_lattice_and_keeps_a_side_stud() {
        let (parts, studs) = studded();
        let input = ModelInput {
            part: vec![0, 0],
            matrices: vec![
                [1.0, 0.0, 0.0, 10.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 10.0],
                ON_ITS_SIDE,
            ],
        };
        let exposed = |instance, origin| ModelConnector {
            shape: 0,
            gender: GENDER_MALE,
            source: 0,
            status: 0,
            origin,
            axis: 0,
            instance,
            connector: 0,
        };
        let model = vec![exposed(0, [160, 0, 160]), exposed(1, [320, 0, 0])];
        let built = build_studs(&parts, &studs, &[STUD], &input, &model);
        assert_eq!(
            built.studs,
            vec![ModelStud {
                instance: 1,
                solid: [320, -96, -96, 384, 96, 96],
                axis: 0,
            }]
        );
        assert_eq!(built.line_start, vec![0, 1]);
        assert_eq!(built.line_connector, vec![1]);
    }

    #[test]
    fn a_stretched_stud_stands_along_its_axis_and_mates_through_the_connector_under_its_tip() {
        let parts = vec![PartConnectors {
            connectors: vec![PartConnector {
                gender: GENDER_MALE,
                axis: AXIS_POS_Y,
                sixteenths: [0, 128, 0],
            }],
        }];
        let studs = vec![Some(vec![PartStud {
            primitive: 0,
            matrix: [1.0, 0.0, 0.0, 0.0, 0.0, 3.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0],
        }])];
        let input = ModelInput {
            part: vec![0, 0],
            matrices: vec![
                [1.0, 0.0, 0.0, 10.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 10.0],
                ON_ITS_SIDE,
            ],
        };
        let model = vec![ModelConnector {
            shape: 0,
            gender: GENDER_MALE,
            source: 0,
            status: 0,
            origin: [448, 0, 0],
            axis: 0,
            instance: 1,
            connector: 0,
        }];
        let built = build_studs(&parts, &studs, &[STUD], &input, &[0, 0], &model);
        assert_eq!(
            built.studs,
            vec![ModelStud {
                instance: 1,
                solid: [320, -96, -96, 512, 96, 96],
                axis: 0,
            }]
        );
        assert_eq!(built.line_connector, vec![0]);
    }

    #[test]
    fn drops_a_side_stud_whose_connector_is_covered() {
        let (parts, studs) = studded();
        let input = ModelInput {
            part: vec![0],
            matrices: vec![ON_ITS_SIDE],
        };
        let built = build_studs(&parts, &studs, &[STUD], &input, &[]);
        assert!(built.studs.is_empty());
        assert_eq!(built.line_start, vec![0]);
    }
}
