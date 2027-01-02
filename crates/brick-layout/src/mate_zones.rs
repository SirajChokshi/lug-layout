use rustc_hash::FxHashSet;

use crate::solid_contact::JointSpan;
use crate::technic_fit::{
    first_other_axis, items_fit, second_other_axis, Fit, PosedItem, TechnicSet, Waiver, BOX_INTS,
};
use crate::units::{PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU};
use crate::volume::{VolumePose, ZoneCover};

mod line_tree;

use line_tree::{LineTree, INDEXED_PARTS, INDEXED_QUERIES};

const AXES: usize = 3;
const X: usize = 0;
const Y: usize = 1;
const Z: usize = 2;
const TURNS: u8 = 4;
const SIXTEENTHS: f64 = SIXTEENTHS_PER_LDU as f64;
const CELL_SIXTEENTHS: f64 = (STUD_LDU * SIXTEENTHS_PER_LDU) as f64;
const NO_ZONE: i32 = -1;
pub const NO_INSTANCE: i32 = -1;
pub const ANY_INSTANCE: i32 = -2;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Engagement {
    pub along: usize,
    pub u: f64,
    pub v: f64,
    pub from: f64,
    pub to: f64,
    pub radius: f64,
    pub whole_parts: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MateRow {
    pub partner: i32,
    pub instance: i32,
    pub partner_instance: i32,
    pub joint: u32,
    pub male: bool,
    pub engaged: Option<Engagement>,
    pub whole: bool,
    pub slanted: Option<SlantedJoint>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SlantedJoint {
    pub at: [f64; AXES],
    pub axis: [f64; AXES],
    pub held_shape: u32,
    pub held_gender: u8,
    pub shape: u32,
    pub gender: u8,
    pub radius: f64,
    pub reach: f64,
    pub held_local: [f64; AXES],
    pub placed_local: [f64; AXES],
}

#[derive(Debug, Clone, Copy)]
pub struct PosedParts<'a> {
    pub boxes: &'a [[i32; BOX_INTS]],
    pub technic: &'a TechnicSet,
    pub pose: VolumePose,
}

impl PosedParts<'_> {
    pub fn posed_box(&self, instance: i32) -> [f64; BOX_INTS] {
        let local = usize::try_from(instance)
            .ok()
            .and_then(|at| self.boxes.get(at))
            .copied()
            .unwrap_or([0; BOX_INTS]);
        posed_box(local, self.pose).map(f64::from)
    }
}

pub fn posed_box(local: [i32; BOX_INTS], pose: VolumePose) -> [i32; BOX_INTS] {
    let rot = if pose.rot < TURNS { pose.rot } else { 0 };
    let cos = [1, 0, -1, 0][usize::from(rot)];
    let sin = [0, 1, 0, -1][usize::from(rot)];
    let [lo_x, lo_y, lo_z, hi_x, hi_y, hi_z] = local;
    let (x, z) = (pose.x * SIXTEENTHS_PER_LDU, pose.z * SIXTEENTHS_PER_LDU);
    let y = pose.y_plates * PLATE_LDU * SIXTEENTHS_PER_LDU;
    [
        (cos * lo_x).min(cos * hi_x) + (sin * lo_z).min(sin * hi_z) + x,
        lo_y + y,
        (-sin * lo_x).min(-sin * hi_x) + (cos * lo_z).min(cos * hi_z) + z,
        (cos * lo_x).max(cos * hi_x) + (sin * lo_z).max(sin * hi_z) + x,
        hi_y + y,
        (-sin * lo_x).max(-sin * hi_x) + (cos * lo_z).max(cos * hi_z) + z,
    ]
}

fn intersect(a: &[f64; BOX_INTS], b: &[f64; BOX_INTS], out: &mut [f64; BOX_INTS]) -> bool {
    for k in 0..AXES {
        out[k] = a[k].max(b[k]);
        out[AXES + k] = a[AXES + k].min(b[AXES + k]);
        if out[k] >= out[AXES + k] {
            return false;
        }
    }
    true
}

fn widen(into: &mut [f64; BOX_INTS], from: &[f64; BOX_INTS]) {
    for a in 0..AXES {
        into[a] = into[a].min(from[a]);
        into[AXES + a] = into[AXES + a].max(from[AXES + a]);
    }
}

pub fn holds_the_line(partner: &[f64; BOX_INTS], engaged: &Engagement) -> bool {
    let along = engaged.along;
    let (u, v) = (first_other_axis(along), second_other_axis(along));
    let inside = |axis: usize, at: f64| partner[axis] <= at && at <= partner[AXES + axis];
    inside(u, engaged.u)
        && inside(v, engaged.v)
        && partner[along] < engaged.to
        && engaged.from < partner[AXES + along]
}

fn within(inner: &[f64; BOX_INTS], outer: &[f64; BOX_INTS]) -> bool {
    (0..AXES).all(|k| inner[k] >= outer[k] && inner[AXES + k] <= outer[AXES + k])
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct Peg {
    from: f64,
    to: f64,
    x0: f64,
    z0: f64,
    x1: f64,
    z1: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum Rising {
    No,
    HeldMale(Peg),
    PlacedMale(Peg),
}

#[derive(Debug, Clone, Copy)]
struct Zone {
    partner: i32,
    own: i32,
    theirs: i32,
    cells: [i32; 4],
    pair_cells: [i32; 4],
    waiver: Option<Waiver>,
    region: [f64; BOX_INTS],
    rising: Rising,
    whole: bool,
    slanted: bool,
}

fn cells_under(region: &[f64; BOX_INTS]) -> [i32; 4] {
    [
        (region[X] / CELL_SIXTEENTHS).floor() as i32,
        (region[Z] / CELL_SIXTEENTHS).floor() as i32,
        (region[AXES + X] / CELL_SIXTEENTHS).ceil() as i32,
        (region[AXES + Z] / CELL_SIXTEENTHS).ceil() as i32,
    ]
}

fn cells_hold(cells: &[i32; 4], cell_x: i32, cell_z: i32) -> bool {
    (cells[0]..cells[2]).contains(&cell_x) && (cells[1]..cells[3]).contains(&cell_z)
}

fn span_of(engaged: &Engagement) -> JointSpan {
    let end = |along: f64| {
        let mut point = [0.0; AXES];
        point[engaged.along] = along / SIXTEENTHS;
        point[first_other_axis(engaged.along)] = engaged.u / SIXTEENTHS;
        point[second_other_axis(engaged.along)] = engaged.v / SIXTEENTHS;
        point
    };
    JointSpan {
        from: end(engaged.from),
        to: end(engaged.to),
        radius: engaged.radius / SIXTEENTHS,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Pair {
    owner: i32,
    own: i32,
    theirs: i32,
}

fn whole_ldu_below(sixteenths: f64) -> i32 {
    (sixteenths / SIXTEENTHS).floor() as i32
}

fn whole_ldu_above(sixteenths: f64) -> i32 {
    (sixteenths / SIXTEENTHS).ceil() as i32
}

fn cut_to_engagement(engaged: &Engagement, region: &mut [f64; BOX_INTS]) -> bool {
    let along = engaged.along;
    let (u, v) = (first_other_axis(along), second_other_axis(along));
    let mut cylinder = [0.0; BOX_INTS];
    cylinder[along] = engaged.from;
    cylinder[AXES + along] = engaged.to;
    cylinder[u] = engaged.u - engaged.radius;
    cylinder[AXES + u] = engaged.u + engaged.radius;
    cylinder[v] = engaged.v - engaged.radius;
    cylinder[AXES + v] = engaged.v + engaged.radius;
    if along == Y {
        for across in [u, v] {
            cylinder[across] = (cylinder[across] / CELL_SIXTEENTHS).floor() * CELL_SIXTEENTHS;
            cylinder[AXES + across] =
                (cylinder[AXES + across] / CELL_SIXTEENTHS).ceil() * CELL_SIXTEENTHS;
        }
    }
    let cut = *region;
    intersect(&cut, &cylinder, region)
}

fn waiver_of(engaged: &Engagement) -> Option<Waiver> {
    if engaged.whole_parts {
        return None;
    }
    let on_whole_line = engaged.u % SIXTEENTHS == 0.0 && engaged.v % SIXTEENTHS == 0.0;
    on_whole_line.then(|| Waiver {
        axis: engaged.along as u8,
        u: (engaged.u / SIXTEENTHS) as i32,
        v: (engaged.v / SIXTEENTHS) as i32,
        from: whole_ldu_below(engaged.from),
        to: whole_ldu_above(engaged.to),
    })
}

fn rising_of(row: &MateRow) -> Rising {
    let Some(engaged) = row
        .engaged
        .filter(|engaged| engaged.along == Y && !engaged.whole_parts)
    else {
        return Rising::No;
    };
    let r = engaged.radius;
    let peg = Peg {
        from: engaged.from,
        to: engaged.to,
        x0: engaged.u - r,
        z0: engaged.v - r,
        x1: engaged.u + r,
        z1: engaged.v + r,
    };
    if row.male {
        Rising::HeldMale(peg)
    } else {
        Rising::PlacedMale(peg)
    }
}

#[derive(Debug, Default)]
pub struct MateZones {
    zones: Vec<Zone>,
    zone_of_joint: Vec<i32>,
    placed_boxes: Vec<[f64; BOX_INTS]>,
    waivers: Vec<Waiver>,
    spans: Vec<(Pair, JointSpan)>,
    pair_spans: Vec<JointSpan>,
    shape_verdicts: Vec<(Pair, bool)>,
    solid_scene: Option<crate::slanted_solids::SolidScene>,
    line_trees: Vec<LineTree>,
    line_matches: Vec<usize>,
    hang_on_order: bool,
}

fn padded(region: &mut [f64; BOX_INTS]) {
    for k in 0..AXES {
        region[k] -= CELL_SIXTEENTHS;
        region[AXES + k] += CELL_SIXTEENTHS;
    }
}

impl MateZones {
    pub fn collect<'a>(
        &mut self,
        rows: &[MateRow],
        joints: usize,
        held: PosedParts<'_>,
        placed: impl Fn(i32) -> Option<PosedParts<'a>>,
    ) -> usize {
        self.zones.clear();
        self.spans.clear();
        self.shape_verdicts.clear();
        self.hang_on_order = false;
        self.zone_of_joint.clear();
        self.zone_of_joint.resize(joints, NO_ZONE);
        let mut region = [0.0; BOX_INTS];
        let mut trees = 0;
        for (index, row) in rows.iter().enumerate() {
            if row.instance == NO_INSTANCE || row.partner_instance == NO_INSTANCE {
                continue;
            }
            let Some(other) = placed(row.partner) else {
                continue;
            };
            if row.partner_instance == ANY_INSTANCE {
                let Some(engaged) = &row.engaged else {
                    continue;
                };
                let mut matches = std::mem::take(&mut self.line_matches);
                matches.clear();
                let at = if other.boxes.len() >= INDEXED_PARTS {
                    Some(
                        match self.line_trees[..trees]
                            .iter()
                            .position(|tree| tree.partner == row.partner)
                        {
                            Some(at) => at,
                            None => {
                                if trees == self.line_trees.len() {
                                    self.line_trees.push(LineTree::default());
                                }
                                let queries = rows[index..]
                                    .iter()
                                    .filter(|next| {
                                        next.partner == row.partner
                                            && next.instance != NO_INSTANCE
                                            && next.partner_instance == ANY_INSTANCE
                                            && next.engaged.is_some()
                                    })
                                    .take(INDEXED_QUERIES)
                                    .count();
                                let tree = &mut self.line_trees[trees];
                                tree.partner = row.partner;
                                tree.built = false;
                                if queries >= INDEXED_QUERIES {
                                    tree.build(other);
                                }
                                trees += 1;
                                trees - 1
                            }
                        },
                    )
                } else {
                    None
                };
                match at {
                    Some(at) if self.line_trees[at].built => {
                        self.line_trees[at].find(engaged, &mut matches);
                    }
                    _ => {
                        matches.extend((0..other.boxes.len()).filter(|&theirs| {
                            holds_the_line(&other.posed_box(theirs as i32), engaged)
                        }));
                    }
                }
                for &theirs in &matches {
                    let named = MateRow {
                        partner_instance: theirs as i32,
                        ..*row
                    };
                    self.zone_of(&named, held, other, &mut region);
                }
                self.line_matches = matches;
            } else {
                self.zone_of(row, held, other, &mut region);
            }
        }
        self.zones.len()
    }

    pub fn settle_solids(&mut self, scene: Option<crate::slanted_solids::SolidScene>) {
        self.solid_scene = scene;
    }

    fn solid_clear(&mut self, owner: i32, own: i32, theirs: i32) -> bool {
        self.solid_scene
            .as_mut()
            .is_some_and(|scene| scene.clear(owner, own, theirs))
    }

    fn zone_of(
        &mut self,
        row: &MateRow,
        held: PosedParts<'_>,
        other: PosedParts<'_>,
        region: &mut [f64; BOX_INTS],
    ) {
        let own_box = held.posed_box(row.instance);
        if !intersect(&own_box, &other.posed_box(row.partner_instance), region) {
            if row.slanted.is_none() {
                return;
            }
            *region = own_box;
        }
        if row.slanted.is_some() {
            padded(region);
            let measured = self
                .zones
                .iter()
                .any(|zone| zone.slanted && zone.partner == row.partner);
            let (held_parts, placed_parts) = if measured {
                (0, 0)
            } else {
                (held.boxes.len() as i32, other.boxes.len() as i32)
            };
            let mut placed_boxes = std::mem::take(&mut self.placed_boxes);
            placed_boxes.clear();
            placed_boxes.extend((0..placed_parts).map(|theirs| other.posed_box(theirs)));
            for mine in 0..held_parts {
                let mine_box = held.posed_box(mine);
                for (theirs, theirs_box) in (0..placed_parts).zip(&placed_boxes) {
                    if mine == row.instance && theirs == row.partner_instance {
                        continue;
                    }
                    let mut shared = [0.0; BOX_INTS];
                    if !intersect(&mine_box, theirs_box, &mut shared) {
                        continue;
                    }
                    padded(&mut shared);
                    let pair_cells = cells_under(&shared);
                    self.add_zone(
                        &MateRow {
                            instance: mine,
                            partner_instance: theirs,
                            ..*row
                        },
                        shared,
                        pair_cells,
                    );
                }
            }
            self.placed_boxes = placed_boxes;
        }
        let pair_cells = cells_under(region);
        if let Some(engaged) = row.engaged.as_ref().filter(|engaged| !engaged.whole_parts) {
            let pair = Pair {
                owner: row.partner,
                own: row.instance,
                theirs: row.partner_instance,
            };
            self.spans.push((pair, span_of(engaged)));
            if !cut_to_engagement(engaged, region) {
                return;
            }
        }
        let joint = row.joint as usize;
        match self.zone_of_joint.get(joint).copied() {
            Some(NO_ZONE) | None => {
                if let Some(slot) = self.zone_of_joint.get_mut(joint) {
                    *slot = self.zones.len() as i32;
                }
                self.add_zone(row, *region, pair_cells);
            }
            Some(zone) if self.zones[zone as usize].theirs == row.partner_instance => {
                self.widen_zone(zone as usize, row, *region);
            }
            Some(_) => self.add_zone(row, *region, pair_cells),
        }
    }

    fn add_zone(&mut self, row: &MateRow, region: [f64; BOX_INTS], pair_cells: [i32; 4]) {
        self.zones.push(Zone {
            partner: row.partner,
            own: row.instance,
            theirs: row.partner_instance,
            cells: cells_under(&region),
            pair_cells,
            waiver: row.engaged.as_ref().and_then(waiver_of),
            region,
            rising: rising_of(row),
            whole: row.whole,
            slanted: row.slanted.is_some(),
        });
    }

    fn widen_zone(&mut self, z: usize, row: &MateRow, region: [f64; BOX_INTS]) {
        let zone = &mut self.zones[z];
        let waived = row.engaged.as_ref().and_then(waiver_of).is_some();
        self.hang_on_order |= zone.rising != rising_of(row) || zone.waiver.is_some() != waived;
        widen(&mut zone.region, &region);
        zone.cells = cells_under(&zone.region);
        if let (Some(waiver), Some(engaged)) = (zone.waiver.as_mut(), row.engaged.as_ref()) {
            waiver.from = waiver.from.min(whole_ldu_below(engaged.from));
            waiver.to = waiver.to.max(whole_ldu_above(engaged.to));
        }
    }

    pub fn hang_on_order(&self) -> bool {
        self.hang_on_order
    }

    pub fn next_standing(&self, from: usize, gone: &FxHashSet<i32>) -> Option<usize> {
        let left = self.zones.get(from..)?;
        let ahead = left.iter().position(|zone| !gone.contains(&zone.partner))?;
        Some(from + ahead)
    }

    pub fn covers(&self, owner: i32, cell_x: i32, cell_z: i32) -> bool {
        self.zones
            .iter()
            .any(|zone| zone.partner == owner && cells_hold(&zone.pair_cells, cell_x, cell_z))
    }

    pub fn engages(&self, owner: i32, cell_x: i32, cell_z: i32) -> bool {
        self.zones
            .iter()
            .any(|zone| zone.partner == owner && cells_hold(&zone.cells, cell_x, cell_z))
    }

    pub fn cover_rects(&self, out: &mut Vec<ZoneCover>) {
        out.clear();
        let mut last = None;
        for zone in &self.zones {
            let cover = (zone.partner, zone.pair_cells);
            if last == Some(cover) {
                continue;
            }
            last = Some(cover);
            let [cell_x0, cell_z0, cell_x1, cell_z1] = zone.pair_cells;
            out.push(ZoneCover {
                owner: zone.partner,
                cell_x0,
                cell_z0,
                cell_x1,
                cell_z1,
            });
        }
    }

    pub fn excused(
        &mut self,
        owner: i32,
        own: i32,
        theirs: i32,
        region: &[i32; BOX_INTS],
        held: PosedParts<'_>,
        other: PosedParts<'_>,
    ) -> bool {
        let region = region.map(f64::from);
        let mut mated = false;
        let mut contained = false;
        let mut whole = false;
        self.waivers.clear();
        for zone in &self.zones {
            if zone.partner != owner || zone.own != own || zone.theirs != theirs {
                continue;
            }
            mated = true;
            whole |= zone.whole;
            contained |= within(&region, &zone.region);
            if let Some(waiver) = zone.waiver {
                self.waivers.push(waiver);
            }
        }
        if !mated {
            return self.beside_rising_peg(owner, own, theirs, &region);
        }
        if self.zones.iter().any(|zone| {
            zone.slanted && zone.partner == owner && zone.own == own && zone.theirs == theirs
        }) {
            return self.solid_clear(owner, own, theirs);
        }
        let (Some(own_item), Some(their_item)) =
            (held.technic.item_of(own), other.technic.item_of(theirs))
        else {
            return contained;
        };
        if whole {
            return contained;
        }
        let fit = items_fit(
            &PosedItem::new(held.technic, own_item, held.pose),
            &PosedItem::new(other.technic, their_item, other.pose),
            &self.waivers,
        );
        match fit {
            Fit::Clear => true,
            Fit::Overlaps => false,
            Fit::NoBoreOnTheShaftsLine => contained,
        }
    }

    pub fn clear_outside_joints(
        &mut self,
        owner: i32,
        own: i32,
        theirs: i32,
        clear: impl FnOnce(&[JointSpan]) -> bool,
    ) -> bool {
        let pair = Pair { owner, own, theirs };
        if let Some(&(_, known)) = self.shape_verdicts.iter().find(|(at, _)| *at == pair) {
            return known;
        }
        self.pair_spans.clear();
        self.pair_spans.extend(
            self.spans
                .iter()
                .filter(|(at, _)| *at == pair)
                .map(|(_, span)| span),
        );
        let verdict = !self.pair_spans.is_empty() && clear(&self.pair_spans);
        self.shape_verdicts.push((pair, verdict));
        verdict
    }

    fn beside_rising_peg(
        &self,
        owner: i32,
        own: i32,
        theirs: i32,
        region: &[f64; BOX_INTS],
    ) -> bool {
        self.zones.iter().any(|zone| {
            if zone.partner != owner {
                return false;
            }
            let peg = match zone.rising {
                Rising::PlacedMale(peg) if zone.theirs == theirs => peg,
                Rising::HeldMale(peg) if zone.own == own => peg,
                _ => return false,
            };
            let within_span = region[Y] >= peg.from && region[AXES + Y] <= peg.to;
            let clear_of_peg = region[AXES + X] <= peg.x0
                || region[X] >= peg.x1
                || region[AXES + Z] <= peg.z0
                || region[Z] >= peg.z1;
            within_span && clear_of_peg
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::technic_fit::{Feature, TechnicKind};

    const LDU: i32 = SIXTEENTHS_PER_LDU;
    const NONE: TechnicSet = TechnicSet {
        item_of_instance: Vec::new(),
        kind: Vec::new(),
        boxes: Vec::new(),
        feature_start: Vec::new(),
        features: Vec::new(),
        radii: Vec::new(),
    };

    fn at(x: i32, z: i32, y_plates: i32) -> VolumePose {
        VolumePose {
            x,
            z,
            y_plates,
            rot: 0,
        }
    }

    fn brick() -> [i32; BOX_INTS] {
        [0, -4 * LDU, 0, 40 * LDU, 24 * LDU, 20 * LDU]
    }

    fn stud_row(partner: i32, joint: u32, x_ldu: i32, male: bool) -> MateRow {
        MateRow {
            partner,
            instance: 0,
            partner_instance: 0,
            joint,
            male,
            engaged: Some(Engagement {
                along: Y,
                u: f64::from(x_ldu * LDU),
                v: f64::from(10 * LDU),
                from: f64::from(-4 * LDU),
                to: 0.0,
                radius: f64::from(6 * LDU),
                whole_parts: false,
            }),
            whole: false,
            slanted: None,
        }
    }

    fn tilted_peg(partner: i32, joint: u32, instance: i32) -> MateRow {
        MateRow {
            instance,
            partner_instance: instance,
            engaged: None,
            slanted: Some(SlantedJoint {
                at: [0.0; AXES],
                axis: [0.6, 0.8, 0.0],
                held_shape: 0,
                held_gender: 0,
                shape: 1,
                gender: 1,
                radius: 6.0,
                reach: 8.0,
                held_local: [0.0; AXES],
                placed_local: [0.0; AXES],
            }),
            ..stud_row(partner, joint, 10, true)
        }
    }

    #[test]
    fn more_tilted_pegs_between_two_halves_of_my_crane_measure_their_overlapping_bricks_once() {
        let bricks = [0, 40, 80].map(|x| {
            let [x0, y0, z0, x1, y1, z1] = brick();
            [x0 + x * LDU, y0, z0, x1 + x * LDU, y1, z1]
        });
        let left = PosedParts {
            boxes: &bricks,
            technic: &NONE,
            pose: at(0, 0, 0),
        };
        let right = PosedParts {
            pose: at(20, 0, 0),
            ..left
        };
        let mut zones = MateZones::default();
        let mut zones_joined_by = |pegs: i32| {
            let rows: Vec<MateRow> = (0..pegs)
                .map(|peg| tilted_peg(7, peg as u32, peg))
                .collect();
            zones.collect(&rows, rows.len(), left, |_| Some(right))
        };
        let overlapping_pairs = 5;
        assert_eq!(zones_joined_by(1), overlapping_pairs);
        assert_eq!(zones_joined_by(3), overlapping_pairs + 2);
        assert!((0..7).all(|cell| zones.covers(7, cell, 0)));
    }

    #[test]
    fn indexed_models_excuse_every_part_on_a_peg_in_original_order_at_every_turn() {
        let mut placed_boxes = Vec::new();
        for i in 0..80 {
            let x = (i % 10) * 40 * LDU;
            let z = (i / 10) * 40 * LDU;
            placed_boxes.push([x, 0, z, x + 40 * LDU, 24 * LDU, z + 40 * LDU]);
        }
        placed_boxes.insert(
            3,
            [
                -400 * LDU,
                -8 * LDU,
                -400 * LDU,
                400 * LDU,
                48 * LDU,
                400 * LDU,
            ],
        );
        let held_boxes = [[
            -800 * LDU,
            -800 * LDU,
            -800 * LDU,
            800 * LDU,
            800 * LDU,
            800 * LDU,
        ]];
        let held = PosedParts {
            boxes: &held_boxes,
            technic: &NONE,
            pose: at(0, 0, 0),
        };
        let mut zones = MateZones::default();
        for rot in 0..4 {
            let below = PosedParts {
                boxes: &placed_boxes,
                technic: &NONE,
                pose: VolumePose {
                    x: -60,
                    z: 80,
                    y_plates: 3,
                    rot,
                },
            };
            let mut rows = Vec::new();
            let mut expected = Vec::new();
            for (joint, along) in [Y, X, Z, Y].into_iter().enumerate() {
                let point = [
                    f64::from((-60 + 40 * joint as i32) * LDU),
                    f64::from(3 * PLATE_LDU * LDU + 12 * LDU),
                    f64::from((80 - 40 * joint as i32) * LDU),
                ];
                let engaged = Engagement {
                    along,
                    u: point[first_other_axis(along)],
                    v: point[second_other_axis(along)],
                    from: point[along] - f64::from(LDU),
                    to: point[along] + f64::from(LDU),
                    radius: f64::from(6 * LDU),
                    whole_parts: true,
                };
                rows.push(MateRow {
                    partner_instance: ANY_INSTANCE,
                    engaged: Some(engaged),
                    ..stud_row(7, joint as u32, 10, true)
                });
                for theirs in 0..placed_boxes.len() {
                    if holds_the_line(&below.posed_box(theirs as i32), &engaged) {
                        expected.push(theirs as i32);
                    }
                }
            }
            for repeats in [1, INDEXED_QUERIES] {
                let mut repeated = Vec::new();
                let mut wanted = Vec::new();
                for repeat in 0..repeats {
                    for row in &rows {
                        repeated.push(MateRow {
                            joint: row.joint + (repeat * rows.len()) as u32,
                            ..*row
                        });
                    }
                    wanted.extend(expected.iter().copied());
                }
                zones.collect(&repeated, repeated.len(), held, |_| Some(below));
                let actual: Vec<i32> = zones.zones.iter().map(|zone| zone.theirs).collect();
                assert!(!wanted.is_empty());
                assert_eq!(actual, wanted, "turn {rot}, {repeats} repeats");
            }
        }
    }

    #[test]
    fn each_joint_makes_one_zone_cut_to_its_engagement_and_widened_by_the_joint_s_other_mates() {
        let boxes = [brick()];
        let held = PosedParts {
            boxes: &boxes,
            technic: &NONE,
            pose: at(0, 0, 0),
        };
        let below = PosedParts {
            boxes: &boxes,
            technic: &NONE,
            pose: at(0, 0, -3),
        };
        let mut zones = MateZones::default();
        let rows = [stud_row(7, 0, 10, false), stud_row(7, 0, 30, false)];
        assert_eq!(zones.collect(&rows, 1, held, |_| Some(below)), 1);
        let mut covers = Vec::new();
        zones.cover_rects(&mut covers);
        assert_eq!(
            covers,
            vec![ZoneCover {
                owner: 7,
                cell_x0: 0,
                cell_z0: 0,
                cell_x1: 2,
                cell_z1: 1
            }]
        );
        assert!(zones.covers(7, 1, 0) && !zones.covers(7, 2, 0) && !zones.covers(8, 0, 0));
        assert_eq!(zones.collect(&rows, 1, held, |_| None), 0);
    }

    #[test]
    fn a_stud_lattice_mate_excuses_only_the_partner_part_that_holds_its_peg_inside_its_engaged_depth(
    ) {
        let held_boxes = [brick()];
        let placed_boxes = [
            [12 * LDU, -4 * LDU, 0, 20 * LDU, 24 * LDU, 20 * LDU],
            brick(),
        ];
        let held = PosedParts {
            boxes: &held_boxes,
            technic: &NONE,
            pose: at(0, 0, 0),
        };
        let below = PosedParts {
            boxes: &placed_boxes,
            technic: &NONE,
            pose: at(0, 0, -3),
        };
        let mut zones = MateZones::default();
        let row = MateRow {
            partner_instance: ANY_INSTANCE,
            ..stud_row(7, 0, 10, true)
        };
        assert_eq!(zones.collect(&[row], 1, held, |_| Some(below)), 1);
        assert!(zones.covers(7, 0, 0));
        let inside = [0, -4 * LDU, 0, 20 * LDU, 0, 20 * LDU];
        let on_peg = [9 * LDU, -4 * LDU, 9 * LDU, 11 * LDU, 0, 11 * LDU];
        let above = [0, -4 * LDU, 0, 20 * LDU, 2 * LDU, 20 * LDU];
        assert!(zones.excused(7, 0, 1, &inside, held, below));
        assert!(!zones.excused(7, 0, 1, &above, held, below));
        assert!(!zones.excused(7, 0, 0, &on_peg, held, below));
        assert!(!zones.excused(7, 0, 0, &above, held, below));
        assert!(!zones.excused(8, 0, 1, &inside, held, below));
    }

    #[test]
    fn a_mated_pair_is_excused_inside_its_zone_and_a_bystanding_pair_only_beside_a_rising_peg() {
        let boxes = [brick()];
        let held = PosedParts {
            boxes: &boxes,
            technic: &NONE,
            pose: at(0, 0, 0),
        };
        let below = PosedParts {
            boxes: &boxes,
            technic: &NONE,
            pose: at(0, 0, -3),
        };
        let mut zones = MateZones::default();
        let rows = [stud_row(7, 0, 10, false)];
        zones.collect(&rows, 1, held, |_| Some(below));
        let inside = [0, -4 * LDU, 0, 20 * LDU, 0, 20 * LDU];
        let above = [0, -4 * LDU, 0, 20 * LDU, 2 * LDU, 20 * LDU];
        assert!(zones.excused(7, 0, 0, &inside, held, below));
        assert!(!zones.excused(7, 0, 0, &above, held, below));
        let beside = [17 * LDU, -4 * LDU, 0, 20 * LDU, 0, 20 * LDU];
        let on_peg = [10 * LDU, -4 * LDU, 0, 20 * LDU, 0, 20 * LDU];
        assert!(zones.excused(7, 1, 0, &beside, held, below));
        assert!(!zones.excused(7, 1, 0, &on_peg, held, below));
        assert!(!zones.excused(7, 0, 1, &beside, held, below));
    }

    fn beam_with_one_recorded_bore_at(at_v: i32) -> TechnicSet {
        TechnicSet {
            item_of_instance: vec![0],
            kind: vec![TechnicKind::Hole],
            boxes: vec![brick()],
            feature_start: vec![0, 1],
            features: vec![Feature {
                axis: 1,
                at_u: 10,
                at_v,
                from: 0,
                bins: 24,
                radius_start: 0,
            }],
            radii: vec![4 * LDU; 24],
        }
    }

    fn axle_down_the_mate() -> TechnicSet {
        TechnicSet {
            kind: vec![TechnicKind::Shaft],
            features: vec![Feature {
                axis: 1,
                at_u: 10,
                at_v: 10,
                from: -24,
                bins: 48,
                radius_start: 0,
            }],
            radii: vec![6 * LDU; 48],
            ..beam_with_one_recorded_bore_at(10)
        }
    }

    #[test]
    fn a_mated_shaft_off_every_recorded_bore_is_judged_by_its_mate_zone_and_one_in_a_bore_by_the_bore(
    ) {
        let boxes = [brick()];
        let axle = axle_down_the_mate();
        let held = PosedParts {
            boxes: &boxes,
            technic: &axle,
            pose: at(0, 0, 0),
        };
        let inside = [0, -4 * LDU, 0, 20 * LDU, 0, 20 * LDU];
        let above = [0, -4 * LDU, 0, 20 * LDU, 2 * LDU, 20 * LDU];
        let excused = |bore_at: i32, region: &[i32; BOX_INTS]| {
            let beam = beam_with_one_recorded_bore_at(bore_at);
            let below = PosedParts {
                boxes: &boxes,
                technic: &beam,
                pose: at(0, 0, -3),
            };
            let mut zones = MateZones::default();
            zones.collect(&[stud_row(7, 0, 10, false)], 1, held, |_| Some(below));
            zones.excused(7, 0, 0, region, held, below)
        };
        assert!(excused(15, &inside));
        assert!(!excused(15, &above));
        assert!(!excused(10, &inside));
    }
}
