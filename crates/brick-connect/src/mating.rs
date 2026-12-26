use crate::faces::{
    box_roll, box_roll_code, turned_box_sections, FaceSection, MatingFace, AXLE, BOX, CAP_FAR,
    CAP_ROOT, FEMALE_FINGER, FINGER_RADIUS_UNSTATED, FLARE_JOINS_NEXT, FLARE_JOINS_PREVIOUS,
    MALE_FINGER, ROUND, SPHERE, SQUARE,
};
use crate::model::Gender;
use brick_math::units::{REACH_SIXTEENTHS, SIXTEENTHS_PER_LDU};

const DIMENSIONS: usize = 3;
const REACH_LDU: f64 = (REACH_SIXTEENTHS / SIXTEENTHS_PER_LDU) as f64;
const DIRECTIONLESS_AXES: u8 = 6;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Fit {
    Misfit,
    Loose,
    Touching,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Reading {
    code: u8,
    size: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct SnapSection {
    code: u8,
    span: f64,
    size: f64,
    male: Reading,
    female: Reading,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TwinProfile {
    pub directionless: bool,
    pub role: Option<u8>,
    pub span_lead: f64,
    pub span_reach: f64,
    pub family: u64,
    pub axes: [u8; 2],
}

#[derive(Clone, Debug, PartialEq)]
pub struct SnapShape {
    caps: u8,
    slide: bool,
    group: Option<String>,
    sections: Vec<SnapSection>,
    length: f64,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum ShapeError {
    NoSections,
    Span { section: usize, span: f64 },
}

impl std::fmt::Display for ShapeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ShapeError::NoSections => write!(f, "a snap shape needs at least one section"),
            ShapeError::Span { section, span } => {
                write!(f, "snap section {section} has length {span}")
            }
        }
    }
}

enum FlarePartner {
    NotAFlare,
    Missing,
    At(usize),
}

fn flare_partner(code: u8, index: usize, count: usize) -> FlarePartner {
    let neighbour = match code {
        FLARE_JOINS_PREVIOUS => index.checked_sub(1),
        FLARE_JOINS_NEXT => Some(index + 1),
        _ => return FlarePartner::NotAFlare,
    };
    match neighbour {
        Some(at) if at < count => FlarePartner::At(at),
        _ => FlarePartner::Missing,
    }
}

impl SnapShape {
    pub fn new(
        caps: u8,
        slide: bool,
        group: Option<&str>,
        sections: &[FaceSection],
    ) -> Result<SnapShape, ShapeError> {
        if sections.is_empty() {
            return Err(ShapeError::NoSections);
        }
        let mut length = 0.0;
        for (index, section) in sections.iter().enumerate() {
            let span = section.length;
            length += span;
            if !(span >= 0.0 && length <= REACH_LDU) {
                return Err(ShapeError::Span {
                    section: index,
                    span,
                });
            }
        }
        let read = |index: usize, section: &FaceSection| {
            let own = Reading {
                code: section.code,
                size: section.size,
            };
            let partner = flare_partner(section.code, index, sections.len());
            let flare = !matches!(partner, FlarePartner::NotAFlare);
            let male = match partner {
                FlarePartner::At(at) if sections[at].code == ROUND => Reading {
                    code: ROUND,
                    size: sections[at].size,
                },
                _ => own,
            };
            let female = if flare {
                Reading { code: ROUND, ..own }
            } else {
                own
            };
            SnapSection {
                code: section.code,
                span: section.length,
                size: section.size,
                male,
                female,
            }
        };
        Ok(SnapShape {
            caps,
            slide,
            group: group.filter(|token| !token.is_empty()).map(str::to_string),
            sections: sections
                .iter()
                .enumerate()
                .map(|(index, section)| read(index, section))
                .collect(),
            length,
        })
    }

    pub fn turned(
        caps: u8,
        slide: bool,
        group: Option<&str>,
        sections: &[FaceSection],
        turn: Option<[i32; 9]>,
    ) -> Option<SnapShape> {
        match turn {
            Some(turn) => SnapShape::new(caps, slide, group, &turned_box_sections(sections, turn)),
            None if box_roll(sections.iter().copied()).is_some() => return None,
            None => SnapShape::new(caps, slide, group, sections),
        }
        .ok()
    }

    pub fn of_face(face: &MatingFace) -> Result<SnapShape, ShapeError> {
        SnapShape::new(face.caps, face.slide, face.group.as_deref(), &face.sections)
    }

    pub fn length(&self) -> f64 {
        self.length
    }

    pub fn sphere(&self) -> bool {
        matches!(self.sections.as_slice(), [only] if only.code == SPHERE)
    }

    pub fn ball(&self) -> bool {
        self.sphere() && self.caps & crate::faces::CAP_DIRECTED == 0
    }

    pub fn group_only(&self) -> bool {
        self.caps & crate::faces::CAP_GROUP_ONLY != 0
    }

    pub fn twin_profile(&self) -> TwinProfile {
        let radius = self.widest_male().max(self.widest_female());
        let sixteenths = f64::from(SIXTEENTHS_PER_LDU);
        let sections: Vec<FaceSection> = self.sections().collect();
        if let (Some(male), Some(female)) = (
            crate::faces::ball_direction(&sections, self.caps, Gender::Male),
            crate::faces::ball_direction(&sections, self.caps, Gender::Female),
        ) {
            return TwinProfile {
                directionless: true,
                role: Some(ROUND),
                span_lead: radius * sixteenths,
                span_reach: 2.0 * radius * sixteenths,
                family: radius.to_bits(),
                axes: [male + DIRECTIONLESS_AXES, female + DIRECTIONLESS_AXES],
            };
        }
        TwinProfile {
            directionless: false,
            role: None,
            span_lead: 0.0,
            span_reach: self.length * sixteenths,
            family: 0,
            axes: [0, 0],
        }
    }

    pub fn caps(&self) -> u8 {
        self.caps
    }

    pub fn slides(&self) -> bool {
        self.slide
    }

    pub fn group(&self) -> Option<&str> {
        self.group.as_deref()
    }

    pub fn widest_male(&self) -> f64 {
        self.sections
            .iter()
            .filter(|section| section.male.code != BOX)
            .fold(0.0, |widest, section| widest.max(section.male.size))
    }

    pub fn widest_female(&self) -> f64 {
        self.sections
            .iter()
            .filter(|section| section.female.code != BOX)
            .fold(0.0, |widest, section| widest.max(section.female.size))
    }

    pub fn sections(&self) -> impl ExactSizeIterator<Item = FaceSection> + '_ {
        self.sections.iter().map(|section| FaceSection {
            code: section.code,
            size: section.size,
            length: section.span,
        })
    }

    fn capped(&self, cap: u8) -> bool {
        self.caps & cap != 0
    }

    fn span(&self, section: usize) -> f64 {
        self.sections.get(section).map_or(0.0, |found| found.span)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct EngagedOffsets {
    ranges: Vec<[i32; 2]>,
}

impl EngagedOffsets {
    pub fn ranges(&self) -> &[[i32; 2]] {
        &self.ranges
    }

    pub fn contains(&self, offset_sixteenths: i32) -> bool {
        self.ranges
            .iter()
            .take_while(|range| offset_sixteenths >= range[0])
            .any(|range| offset_sixteenths <= range[1])
    }

    fn add(&mut self, from: i64, to: i64) {
        let [from, to] = [from, to].map(|bound| bound as i32);
        match self.ranges.last_mut() {
            Some(last) if i64::from(last[1]) + 1 >= i64::from(from) => last[1] = last[1].max(to),
            _ => self.ranges.push([from, to]),
        }
    }
}

fn has_reading(code: u8) -> bool {
    code == ROUND || code == AXLE || code == SQUARE
}

fn inside(inner: f64, outer: f64) -> Fit {
    if inner < outer {
        Fit::Loose
    } else if inner == outer {
        Fit::Touching
    } else {
        Fit::Misfit
    }
}

fn containment(male: Reading, female: Reading) -> Fit {
    if male.code == SPHERE || female.code == SPHERE {
        return if male.code == SPHERE && female.code == SPHERE && male.size == female.size {
            Fit::Touching
        } else {
            Fit::Misfit
        };
    }
    let symmetric = has_reading(male.code);
    match female.code {
        AXLE if male.code == AXLE => inside(male.size, female.size),
        AXLE => Fit::Misfit,
        SQUARE if symmetric => inside(male.size, female.size),
        ROUND if symmetric && male.code == SQUARE => {
            inside(2.0 * male.size * male.size, female.size * female.size)
        }
        ROUND if symmetric => inside(male.size, female.size),
        _ => Fit::Misfit,
    }
}

fn interleaves(male: u8, female: u8) -> bool {
    (male == MALE_FINGER && female == FEMALE_FINGER)
        || (male == FEMALE_FINGER && female == MALE_FINGER)
}

fn radii_agree(male: f64, female: f64) -> bool {
    male == FINGER_RADIUS_UNSTATED || female == FINGER_RADIUS_UNSTATED || male == female
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct FacePose {
    pub sixteenths: [i32; DIMENSIONS],
    pub direction: u8,
}

impl FacePose {
    fn dimension(self) -> Option<usize> {
        let dimension = usize::from(self.direction >> 1);
        (dimension < DIMENSIONS).then_some(dimension)
    }

    fn sign(self) -> i64 {
        if self.direction & 1 == 0 {
            1
        } else {
            -1
        }
    }
}

pub fn axial_offset(male: FacePose, female: FacePose) -> Option<i64> {
    let dimension = male.dimension()?;
    if female.direction != male.direction ^ 1 {
        return None;
    }
    let coaxial = (0..DIMENSIONS)
        .filter(|&k| k != dimension)
        .all(|k| male.sixteenths[k] == female.sixteenths[k]);
    coaxial.then(|| {
        (i64::from(female.sixteenths[dimension]) - i64::from(male.sixteenths[dimension]))
            * male.sign()
    })
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PosedFace<'s> {
    pub gender: Gender,
    pub pose: FacePose,
    pub shape: &'s SnapShape,
}

pub fn engaged_offset(a: PosedFace<'_>, b: PosedFace<'_>) -> Option<i64> {
    let (male, female) = match (a.gender, b.gender) {
        (Gender::Male, Gender::Female) => (a, b),
        (Gender::Female, Gender::Male) => (b, a),
        _ => return None,
    };
    let offset = if male.shape.ball() && female.shape.ball() {
        (male.pose.sixteenths == female.pose.sixteenths).then_some(0)?
    } else {
        axial_offset(male.pose, female.pose)?
    };
    let engaged = i32::try_from(offset)
        .is_ok_and(|at| Mate::new(male.shape, female.shape).offsets().contains(at));
    engaged.then_some(offset)
}

pub fn separate_receptors(a: &MatingFace, b: &MatingFace) -> bool {
    let plain = |face: &MatingFace| {
        face.gender == Gender::Female
            && face.group.as_deref().is_none_or(str::is_empty)
            && face
                .sections
                .iter()
                .all(|section| matches!(section.code, ROUND | AXLE | SQUARE))
    };
    plain(a) && plain(b) && (bore_within(a, b) || bore_within(b, a))
}

fn bore_within(bore: &MatingFace, socket: &MatingFace) -> bool {
    let two_abreast: Vec<FaceSection> = bore
        .sections
        .iter()
        .map(|section| FaceSection {
            code: section.code,
            size: 2.0 * section.size,
            length: section.length,
        })
        .collect();
    let open = |sections: &[FaceSection]| SnapShape::new(0, false, None, sections);
    let (Ok(plugs), Ok(socket)) = (open(&two_abreast), open(&socket.sections)) else {
        return false;
    };
    Mate::new(&plugs, &socket).overlaps(0.0, |male, female, _| {
        containment(male.male, female.female) != Fit::Misfit
    })
}

pub struct Mate<'s> {
    male: &'s SnapShape,
    female: &'s SnapShape,
    any_roll: bool,
}

impl<'s> Mate<'s> {
    pub fn new(male: &'s SnapShape, female: &'s SnapShape) -> Mate<'s> {
        Mate {
            male,
            female,
            any_roll: false,
        }
    }

    pub fn offsets_at_any_roll(mut self) -> EngagedOffsets {
        self.any_roll = true;
        self.offsets()
    }

    fn box_offsets(&self) -> Option<EngagedOffsets> {
        let (males, females) = (&self.male.sections, &self.female.sections);
        let boxed = |sections: &[SnapSection]| sections.iter().any(|s| s.code == BOX);
        if !boxed(males) && !boxed(females) {
            return None;
        }
        let mut engaged = EngagedOffsets::default();
        let (Some(male), Some(female)) = (males.first(), females.first()) else {
            return Some(engaged);
        };
        let rolls = male.code == BOX
            && female.code == BOX
            && match (box_roll_code(male.size), box_roll_code(female.size)) {
                (Some(m), Some(f)) => self.any_roll || m == f,
                _ => false,
            };
        let (male_extents, female_extents) = (&males[1..], &females[1..]);
        let extents = male_extents.is_empty()
            || female_extents.is_empty()
            || (male_extents.len() == female_extents.len()
                && male_extents
                    .iter()
                    .zip(female_extents)
                    .all(|(m, f)| m.code == BOX && f.code == BOX && m.size == f.size));
        if rolls && extents {
            engaged.add(0, 0);
        }
        Some(engaged)
    }

    pub fn offsets(&self) -> EngagedOffsets {
        let mut engaged = EngagedOffsets::default();
        if self.male.group != self.female.group {
            return engaged;
        }
        if self.male.sphere() || self.female.sphere() {
            if self.spheres_meet() {
                engaged.add(0, 0);
            }
            return engaged;
        }
        if let Some(boxed) = self.box_offsets() {
            return boxed;
        }
        let travel = (self.male.length - self.female.length) * f64::from(SIXTEENTHS_PER_LDU);
        let threadable = !self.female.capped(CAP_FAR) || !self.male.capped(CAP_ROOT);
        let sliding = self.male.slide || self.female.slide;
        let shorter = self.female.length <= self.male.length;
        let (low, high) = if sliding || threadable {
            (
                if shorter { 0 } else { travel.ceil() as i64 },
                if shorter { travel.floor() as i64 } else { 0 },
            )
        } else {
            (0, 0)
        };
        let partway = sliding && threadable;
        let events = self.events(low, high);
        for (i, &at) in events.iter().enumerate() {
            if self.engaged_at(at, low, high, partway) {
                engaged.add(at, at);
            }
            let Some(&next) = events.get(i + 1) else {
                continue;
            };
            if next - at >= 2 && self.engaged_at(at + 1, low, high, partway) {
                engaged.add(at + 1, next - 1);
            }
        }
        engaged
    }

    fn spheres_meet(&self) -> bool {
        let (Some(male), Some(female)) = (self.male.sections.first(), self.female.sections.first())
        else {
            return false;
        };
        self.male.sphere()
            && self.female.sphere()
            && self.male.ball() == self.female.ball()
            && (male.male.size == female.female.size
                || (self.male.group_only() && self.female.group_only()))
    }

    pub fn freedom(&self, offset_sixteenths: i32) -> (bool, bool) {
        let offset = f64::from(offset_sixteenths) / f64::from(SIXTEENTHS_PER_LDU);
        let mut locked = false;
        let mut inserted = false;
        self.overlaps(offset, |male, female, shared| {
            if shared == 0.0 {
                return true;
            }
            inserted = true;
            locked |= male.male.code == female.female.code && male.male.code != ROUND;
            true
        });
        (!locked, !inserted)
    }

    fn events(&self, low: i64, high: i64) -> Vec<i64> {
        let per_ldu = f64::from(SIXTEENTHS_PER_LDU);
        let mut events = vec![low, high];
        let mut male_at = 0.0;
        for m in 0..=self.male.sections.len() {
            if m > 0 {
                male_at += self.male.span(m - 1);
            }
            let mut female_at = 0.0;
            for f in 0..=self.female.sections.len() {
                if f > 0 {
                    female_at += self.female.span(f - 1);
                }
                let d = (male_at - female_at) * per_ldu;
                events.extend([d.floor() as i64, d.ceil() as i64]);
            }
        }
        events.sort_unstable();
        events.dedup();
        events
    }

    fn engaged_at(&self, sixteenths: i64, low: i64, high: i64, partway: bool) -> bool {
        let offset = sixteenths as f64 / f64::from(SIXTEENTHS_PER_LDU);
        if !self.stops_allow(offset) || !self.contains(offset) {
            return false;
        }
        partway || (low..=high).contains(&sixteenths) || self.seated(offset)
    }

    fn seated(&self, offset: f64) -> bool {
        let female_far = offset + self.female.length;
        let male_length = self.male.length;
        (self.female.capped(CAP_FAR) && female_far <= male_length)
            || (self.male.capped(CAP_FAR) && female_far >= male_length)
            || self.meets_blocking_section(offset)
    }

    fn meets_blocking_section(&self, offset: f64) -> bool {
        let mut male_from = 0.0;
        for male in &self.male.sections {
            let male_to = male_from + male.span;
            let mut female_from = offset;
            for female in &self.female.sections {
                let female_to = female_from + female.span;
                let meeting = male_to == female_from || female_to == male_from;
                if meeting && self.blocks(male, female, offset, [male_from, male_to]) {
                    return true;
                }
                female_from = female_to;
            }
            male_from = male_to;
        }
        false
    }

    fn blocks(
        &self,
        male: &SnapSection,
        female: &SnapSection,
        offset: f64,
        male_span: [f64; 2],
    ) -> bool {
        if !has_reading(male.male.code) || !has_reading(female.female.code) {
            return false;
        }
        if containment(male.male, female.female) == Fit::Misfit {
            return true;
        }
        let relaxed = Reading {
            code: male.male.code,
            size: male.size,
        };
        containment(relaxed, female.female) == Fit::Misfit
            && self.relaxed_within(relaxed, offset, male_span)
    }

    fn relaxed_within(
        &self,
        relaxed: Reading,
        offset: f64,
        [male_from, male_to]: [f64; 2],
    ) -> bool {
        let mut female_from = offset;
        for female in &self.female.sections {
            let female_to = female_from + female.span;
            let overlapping = male_to.min(female_to) - male_from.max(female_from) > 0.0;
            if overlapping && containment(relaxed, female.female) == Fit::Misfit {
                return false;
            }
            female_from = female_to;
        }
        true
    }

    fn stops_allow(&self, offset: f64) -> bool {
        let female_far = offset + self.female.length;
        let male_length = self.male.length;
        if self.male.capped(CAP_ROOT) && offset < 0.0 {
            return false;
        }
        if self.female.capped(CAP_FAR) && female_far < male_length {
            return false;
        }
        !self.male.capped(CAP_FAR) || female_far <= male_length
    }

    fn contains(&self, offset: f64) -> bool {
        let compares_radii = self.male.group.is_none();
        let mut touched = false;
        let fits = self.overlaps(offset, |male, female, shared| {
            let fit = Self::fit(male, female, shared, compares_radii);
            touched |= fit == Fit::Touching;
            fit != Fit::Misfit
        });
        fits && touched
    }

    fn fit(male: &SnapSection, female: &SnapSection, shared: f64, compares_radii: bool) -> Fit {
        if interleaves(male.male.code, female.female.code) {
            let exact = shared == male.span && shared == female.span;
            let radii = !compares_radii || radii_agree(male.male.size, female.female.size);
            return if exact && radii {
                Fit::Touching
            } else {
                Fit::Misfit
            };
        }
        containment(male.male, female.female)
    }

    fn overlaps(
        &self,
        offset: f64,
        mut visit: impl FnMut(&SnapSection, &SnapSection, f64) -> bool,
    ) -> bool {
        let (males, females) = (&self.male.sections, &self.female.sections);
        let (mut m, mut f) = (0, 0);
        let mut male_from: f64 = 0.0;
        let mut male_to = self.male.span(m);
        let mut female_from = offset;
        let mut female_to = offset + self.female.span(f);
        while m < males.len() && f < females.len() {
            let shared = male_to.min(female_to) - male_from.max(female_from);
            let degenerate = male_to == male_from || female_to == female_from;
            if (shared > 0.0 || (shared == 0.0 && degenerate))
                && !visit(&males[m], &females[f], shared)
            {
                return false;
            }
            if male_to <= female_to {
                m += 1;
                male_from = male_to;
                male_to += self.male.span(m);
            } else {
                f += 1;
                female_from = female_to;
                female_to += self.female.span(f);
            }
        }
        true
    }
}

#[cfg(kani)]
mod proofs;

#[cfg(test)]
mod tests {
    use super::*;

    const PAST_SIXTEENTHS: i32 = 8;

    fn shapes() -> Vec<SnapShape> {
        let section = |code, size, length| FaceSection { code, size, length };
        let stacks = [
            vec![section(ROUND, 6.0, 1.0)],
            vec![section(ROUND, 8.0, 0.53)],
            vec![section(AXLE, 6.0, 1.25)],
            vec![section(ROUND, 6.0, 0.5), section(ROUND, 8.0, 0.2)],
            vec![section(ROUND, 8.0, 0.0625), section(AXLE, 6.0, 0.9)],
            vec![
                section(FLARE_JOINS_NEXT, 6.5, 0.1),
                section(ROUND, 6.0, 0.7),
            ],
            vec![
                section(ROUND, 6.0, 0.3),
                section(FLARE_JOINS_PREVIOUS, 6.5, 0.1),
                section(ROUND, 8.0, 0.25),
            ],
            vec![
                section(MALE_FINGER, 4.0, 0.5),
                section(FEMALE_FINGER, 4.0, 0.25),
            ],
            vec![
                section(FEMALE_FINGER, 4.0, 0.5),
                section(MALE_FINGER, 4.0, 0.25),
            ],
            vec![section(SQUARE, 4.0, 0.75)],
        ];
        let caps = [0, CAP_ROOT, CAP_FAR, CAP_ROOT | CAP_FAR];
        stacks
            .iter()
            .flat_map(|stack| caps.map(|caps| [false, true].map(|slide| (stack, caps, slide))))
            .flatten()
            .map(|(stack, caps, slide)| SnapShape::new(caps, slide, None, stack).unwrap())
            .collect()
    }

    #[test]
    fn the_ranges_hold_every_offset_that_engages_when_each_is_asked_on_its_own() {
        let shapes = shapes();
        let mut engaged = 0;
        for male in &shapes {
            for female in &shapes {
                let mate = Mate::new(male, female);
                let travel = (male.length - female.length) * f64::from(SIXTEENTHS_PER_LDU);
                let threadable = !female.capped(CAP_FAR) || !male.capped(CAP_ROOT);
                let moves = male.slide || female.slide || threadable;
                let partway = (male.slide || female.slide) && threadable;
                let reach = (male.length.max(female.length) * f64::from(SIXTEENTHS_PER_LDU)) as i32
                    + PAST_SIXTEENTHS;
                let offsets = mate.offsets();
                for at in -reach..=reach {
                    let inside = if moves {
                        f64::from(at) >= travel.min(0.0) && f64::from(at) <= travel.max(0.0)
                    } else {
                        at == 0
                    };
                    let offset = f64::from(at) / f64::from(SIXTEENTHS_PER_LDU);
                    let expected = mate.stops_allow(offset)
                        && mate.contains(offset)
                        && (partway || inside || mate.seated(offset));
                    engaged += u32::from(expected);
                    assert_eq!(
                        offsets.contains(at),
                        expected,
                        "{male:?} in {female:?} at {at}"
                    );
                }
            }
        }
        assert!(engaged > 1_000, "{engaged} offsets engage");
    }
}
