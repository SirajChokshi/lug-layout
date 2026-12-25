use crate::units::{PLATE_LDU, SIXTEENTHS_PER_LDU};
use crate::volume::VolumePose;

pub const NO_TECHNIC_ITEM: i32 = -1;
pub const BOX_INTS: usize = 6;
const AXES: usize = 3;
const TURNS: u8 = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TechnicKind {
    Hole,
    Shaft,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Feature {
    pub axis: u8,
    pub at_u: i32,
    pub at_v: i32,
    pub from: i32,
    pub bins: u32,
    pub radius_start: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Waiver {
    pub axis: u8,
    pub u: i32,
    pub v: i32,
    pub from: i32,
    pub to: i32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TechnicSet {
    pub item_of_instance: Vec<i32>,
    pub kind: Vec<TechnicKind>,
    pub boxes: Vec<[i32; BOX_INTS]>,
    pub feature_start: Vec<u32>,
    pub features: Vec<Feature>,
    pub radii: Vec<i32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TechnicError {
    BadItem,
    BadFeature,
    BadRadii,
}

impl TechnicSet {
    pub fn check(&self) -> Result<(), TechnicError> {
        let items = self.kind.len();
        let fits_items = self.boxes.len() == items
            && self.feature_start.len() == items + 1
            && self
                .item_of_instance
                .iter()
                .all(|&item| item == NO_TECHNIC_ITEM || (0..items as i32).contains(&item));
        if !fits_items {
            return Err(TechnicError::BadItem);
        }
        let fits_features = self.feature_start.windows(2).all(|w| w[0] <= w[1])
            && self
                .feature_start
                .last()
                .is_some_and(|&last| last as usize == self.features.len())
            && self.features.iter().all(|f| usize::from(f.axis) < AXES);
        if !fits_features {
            return Err(TechnicError::BadFeature);
        }
        let in_radii = self.features.iter().all(|f| {
            (f.radius_start as usize)
                .checked_add(f.bins as usize)
                .is_some_and(|end| end <= self.radii.len())
        });
        if !in_radii {
            return Err(TechnicError::BadRadii);
        }
        Ok(())
    }

    pub fn item_of(&self, instance: i32) -> Option<usize> {
        let item = *self.item_of_instance.get(usize::try_from(instance).ok()?)?;
        usize::try_from(item).ok()
    }
}

pub fn first_other_axis(axis: usize) -> usize {
    if axis == 0 {
        1
    } else {
        0
    }
}

pub fn second_other_axis(axis: usize) -> usize {
    if axis == 2 {
        1
    } else {
        2
    }
}

#[derive(Debug, Clone, Copy)]
pub struct Turn {
    linear: [[i32; AXES]; AXES],
    offset: [i32; AXES],
}

impl Turn {
    pub fn of(pose: VolumePose) -> Self {
        let rot = if pose.rot < TURNS { pose.rot } else { 0 };
        let (cos, sin) = (
            [1, 0, -1, 0][usize::from(rot)],
            [0, 1, 0, -1][usize::from(rot)],
        );
        Self {
            linear: [[cos, 0, sin], [0, 1, 0], [-sin, 0, cos]],
            offset: [pose.x, pose.y_plates * PLATE_LDU, pose.z],
        }
    }

    fn image_of(&self, axis: usize) -> usize {
        (0..AXES)
            .find(|&row| self.linear[row][axis] != 0)
            .unwrap_or(axis)
    }

    fn source_of(&self, row: usize) -> usize {
        (0..AXES)
            .find(|&axis| self.linear[row][axis] != 0)
            .unwrap_or(row)
    }

    fn apply(&self, row: usize, point: [i32; AXES]) -> i32 {
        let r = self.linear[row];
        r[0] * point[0] + r[1] * point[1] + r[2] * point[2] + self.offset[row]
    }

    pub fn turn_box(&self, from: [i32; BOX_INTS]) -> [i32; BOX_INTS] {
        let mut out = [0; BOX_INTS];
        for row in 0..AXES {
            let axis = self.source_of(row);
            let sign = self.linear[row][axis];
            let (lo, hi) = (from[axis], from[AXES + axis]);
            let shift = self.offset[row] * SIXTEENTHS_PER_LDU;
            out[row] = if sign > 0 { lo } else { -hi } + shift;
            out[AXES + row] = if sign > 0 { hi } else { -lo } + shift;
        }
        out
    }

    fn turn_feature(&self, feature: Feature) -> PosedFeature {
        let axis = usize::from(feature.axis);
        let (at_u, at_v) = (feature.at_u, feature.at_v);
        let x = if axis == 0 { 0 } else { at_u };
        let y = match axis {
            0 => at_u,
            1 => 0,
            _ => at_v,
        };
        let z = if axis == 2 { 0 } else { at_v };
        let image = self.image_of(axis);
        let sign = self.linear[image][axis];
        let shift = self.offset[image];
        let bins = feature.bins as i32;
        PosedFeature {
            axis: image,
            at_u: self.apply(first_other_axis(image), [x, y, z]),
            at_v: self.apply(second_other_axis(image), [x, y, z]),
            from: if sign > 0 {
                feature.from + shift
            } else {
                shift - feature.from - bins
            },
            bins,
            radius_start: feature.radius_start as usize,
            reversed: sign < 0,
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct PosedFeature {
    axis: usize,
    at_u: i32,
    at_v: i32,
    from: i32,
    bins: i32,
    radius_start: usize,
    reversed: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct PosedItem<'a> {
    set: &'a TechnicSet,
    item: usize,
    turn: Turn,
}

impl<'a> PosedItem<'a> {
    pub fn new(set: &'a TechnicSet, item: usize, pose: VolumePose) -> Self {
        Self {
            set,
            item,
            turn: Turn::of(pose),
        }
    }

    fn kind(&self) -> TechnicKind {
        self.set.kind[self.item]
    }

    fn posed_box(&self) -> [i32; BOX_INTS] {
        self.turn.turn_box(self.set.boxes[self.item])
    }

    fn features(&self) -> std::ops::Range<usize> {
        self.set.feature_start[self.item] as usize..self.set.feature_start[self.item + 1] as usize
    }

    fn feature(&self, f: usize) -> PosedFeature {
        self.turn.turn_feature(self.set.features[f])
    }

    fn radius(&self, feature: &PosedFeature, bin: i32) -> i32 {
        let k = if feature.reversed {
            feature.bins - 1 - bin
        } else {
            bin
        };
        self.set.radii[feature.radius_start + k as usize]
    }
}

fn boxes_overlap(a: [i32; BOX_INTS], b: [i32; BOX_INTS]) -> bool {
    (0..AXES).all(|k| a[k] < b[AXES + k] && b[k] < a[AXES + k])
}

fn same_line(a: &PosedFeature, b: &PosedFeature) -> bool {
    a.axis == b.axis && a.at_u == b.at_u && a.at_v == b.at_v
}

fn on_line(waiver: &Waiver, hole: &PosedFeature) -> bool {
    usize::from(waiver.axis) == hole.axis && waiver.u == hole.at_u && waiver.v == hole.at_v
}

fn waived(waivers: &[Waiver], hole: &PosedFeature, t: i32) -> bool {
    waivers
        .iter()
        .any(|w| w.from <= t && t < w.to && on_line(w, hole))
}

fn covered_by_one_waiver(waivers: &[Waiver], hole: &PosedFeature, lo: i32, hi: i32) -> bool {
    waivers
        .iter()
        .any(|w| w.from <= lo && hi <= w.to && on_line(w, hole))
}

fn components_fit(
    shaft: &PosedItem<'_>,
    hole: &PosedItem<'_>,
    bore: &PosedFeature,
    waivers: &[Waiver],
) -> bool {
    let first = waivers
        .iter()
        .position(|w| on_line(w, bore))
        .unwrap_or(waivers.len());
    let waivers = &waivers[first..];
    let (hole_from, hole_to) = (bore.from, bore.from + bore.bins);
    for c in shaft.features() {
        let component = shaft.feature(c);
        let lo = component.from.max(hole_from);
        let hi = (component.from + component.bins).min(hole_to);
        if covered_by_one_waiver(waivers, bore, lo, hi) {
            continue;
        }
        for t in lo..hi {
            let too_wide =
                shaft.radius(&component, t - component.from) > hole.radius(bore, t - hole_from);
            if too_wide && !waived(waivers, bore, t) {
                return false;
            }
        }
    }
    true
}

fn shaft_fits(shaft: &PosedItem<'_>, hole: &PosedItem<'_>, waivers: &[Waiver]) -> bool {
    let line = shaft.feature(shaft.features().start);
    hole.features().any(|h| {
        let bore = hole.feature(h);
        same_line(&line, &bore) && components_fit(shaft, hole, &bore, waivers)
    })
}

pub fn items_overlap(a: &PosedItem<'_>, b: &PosedItem<'_>, waivers: &[Waiver]) -> bool {
    if !boxes_overlap(a.posed_box(), b.posed_box()) {
        return false;
    }
    match (a.kind(), b.kind()) {
        (TechnicKind::Shaft, TechnicKind::Hole) => !shaft_fits(a, b, waivers),
        (TechnicKind::Hole, TechnicKind::Shaft) => !shaft_fits(b, a, waivers),
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BORE: i32 = 96;
    const STUD: i32 = 20 * SIXTEENTHS_PER_LDU;

    fn at(x: i32, z: i32, y_plates: i32, rot: u8) -> VolumePose {
        VolumePose {
            x,
            z,
            y_plates,
            rot,
        }
    }

    fn block() -> TechnicSet {
        TechnicSet {
            item_of_instance: vec![0],
            kind: vec![TechnicKind::Hole],
            boxes: vec![[0, 0, -STUD / 2, 2 * STUD, 24 * 16, STUD / 2]],
            feature_start: vec![0, 1],
            features: vec![Feature {
                axis: 0,
                at_u: 14,
                at_v: 0,
                from: 0,
                bins: 40,
                radius_start: 0,
            }],
            radii: vec![BORE; 40],
        }
    }

    fn rod(from: i32, bins: u32, radius: i32) -> TechnicSet {
        TechnicSet {
            item_of_instance: vec![0],
            kind: vec![TechnicKind::Shaft],
            boxes: vec![[
                from * 16,
                8 * 16,
                -6 * 16,
                (from + bins as i32) * 16,
                20 * 16,
                6 * 16,
            ]],
            feature_start: vec![0, 1],
            features: vec![Feature {
                axis: 0,
                at_u: 14,
                at_v: 0,
                from,
                bins,
                radius_start: 0,
            }],
            radii: vec![radius; bins as usize],
        }
    }

    #[test]
    fn a_shaft_fits_a_bore_on_its_line_no_wider_than_it_and_clashes_when_wider_or_off_the_line() {
        let block = block();
        fn posed(set: &TechnicSet, pose: VolumePose) -> PosedItem<'_> {
            PosedItem::new(set, 0, pose)
        }
        for rot in 0..4 {
            let pose = at(40 * i32::from(rot) - 20, -340, i32::from(rot), rot);
            let snug = rod(-40, 80, BORE);
            let wide = rod(-40, 80, BORE + 8);
            let narrow = rod(-40, 80, BORE - 8);
            let verdicts = [&snug, &wide, &narrow].map(|shaft| {
                (
                    items_overlap(&posed(shaft, pose), &posed(&block, pose), &[]),
                    items_overlap(&posed(&block, pose), &posed(shaft, pose), &[]),
                )
            });
            assert_eq!(verdicts, [(false, false), (true, true), (false, false)]);
        }
        let mut aside = rod(-40, 80, BORE);
        aside.features[0].at_u = 22;
        assert!(items_overlap(
            &posed(&aside, at(0, 0, 0, 0)),
            &posed(&block, at(0, 0, 0, 0)),
            &[]
        ));
        assert!(items_overlap(
            &posed(&block, at(0, 0, 0, 0)),
            &posed(&block, at(0, 0, 0, 0)),
            &[]
        ));
    }

    #[test]
    fn a_waiver_on_the_bore_line_excuses_the_wider_bins_it_spans_and_no_others() {
        let block = block();
        let wide = rod(-40, 80, BORE + 8);
        let pose = at(0, 0, 0, 0);
        let check = |waivers: &[Waiver]| {
            items_overlap(
                &PosedItem::new(&wide, 0, pose),
                &PosedItem::new(&block, 0, pose),
                waivers,
            )
        };
        let line = |from, to| Waiver {
            axis: 0,
            u: 14,
            v: 0,
            from,
            to,
        };
        assert!(!check(&[line(0, 40)]));
        assert!(!check(&[line(0, 20), line(20, 40)]));
        assert!(check(&[line(0, 39)]));
        assert!(check(&[Waiver {
            u: 15,
            ..line(0, 40)
        }]));
    }

    #[test]
    fn two_blocks_clash_only_where_a_turn_swings_one_onto_the_other() {
        let block = block();
        let posed = |pose: VolumePose| PosedItem::new(&block, 0, pose);
        let beside = 30;
        let clashes =
            |rot: u8, z: i32| items_overlap(&posed(at(0, 0, 0, rot)), &posed(at(0, z, 0, 0)), &[]);
        assert_eq!(
            [0, 1, 2, 3].map(|rot| (clashes(rot, beside), clashes(rot, -beside))),
            [(false, false), (false, true), (false, false), (true, false)]
        );
        for rot in 0..4 {
            let pose = at(40 * i32::from(rot) - 20, -340, i32::from(rot), rot);
            assert_eq!(
                posed(pose).posed_box(),
                crate::mate_zones::posed_box(block.boxes[0], pose)
            );
        }
    }

    #[test]
    fn turning_a_shaft_by_a_half_turn_reverses_its_radius_profile_along_its_line() {
        let block = block();
        let mut stepped = rod(-40, 80, BORE);
        for radius in stepped.radii.iter_mut().take(20) {
            *radius = BORE + 8;
        }
        let straight = items_overlap(
            &PosedItem::new(&stepped, 0, at(0, 0, 0, 0)),
            &PosedItem::new(&block, 0, at(0, 0, 0, 0)),
            &[],
        );
        let turned = items_overlap(
            &PosedItem::new(&stepped, 0, at(0, 0, 0, 2)),
            &PosedItem::new(&block, 0, at(0, 0, 0, 0)),
            &[],
        );
        assert!(!straight);
        assert!(turned);
    }
}
