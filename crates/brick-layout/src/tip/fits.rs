use brick_connect::{EngagedOffsets, Mate};

use super::runs::Side;
use crate::face::{Face, Gender};
use crate::placed::PlacedFace;
use crate::shapes::{ShapeId, ShapeSet};

type Form = i32;

fn form(gender: Gender, shape: ShapeId) -> Form {
    2 * shape.0 as Form + gender as Form
}

fn read(form: Form) -> (Gender, ShapeId) {
    let gender = if form % 2 == Gender::Male as Form {
        Gender::Male
    } else {
        Gender::Female
    };
    (gender, ShapeId((form / 2) as u32))
}

pub struct Fits {
    held: Vec<Form>,
    placed: Vec<Form>,
    engaged: Vec<EngagedOffsets>,
    reach: Vec<[i32; 2]>,
    widest: [i32; 2],
}

fn widest<'a>(ranges: impl Iterator<Item = &'a [i32; 2]>) -> [i32; 2] {
    ranges.fold([0, 0], |[low, high], &[from, to]| {
        [low.min(from), high.max(to)]
    })
}

fn forms(faces: impl Iterator<Item = Form>) -> Vec<Form> {
    let mut forms: Vec<_> = faces.collect();
    forms.sort_unstable();
    forms.dedup();
    forms
}

impl Fits {
    pub fn new(shapes: &ShapeSet, faces: &[Face], placed: &[PlacedFace]) -> Fits {
        let held = forms(faces.iter().map(|face| form(face.gender, face.shape)));
        let placed = forms(placed.iter().map(|face| form(face.gender, face.shape)));
        let engaged: Vec<EngagedOffsets> = held
            .iter()
            .flat_map(|&ours| placed.iter().map(move |&theirs| (read(ours), read(theirs))))
            .map(|(ours, theirs)| {
                let (male, female) = match (ours.0, theirs.0) {
                    (Gender::Male, Gender::Female) => (ours.1, theirs.1),
                    (Gender::Female, Gender::Male) => (theirs.1, ours.1),
                    _ => return EngagedOffsets::default(),
                };
                match (shapes.get(male), shapes.get(female)) {
                    (Some(male), Some(female)) => Mate::new(male, female).offsets(),
                    _ => EngagedOffsets::default(),
                }
            })
            .collect();
        let reach: Vec<[i32; 2]> = engaged
            .chunks(placed.len().max(1))
            .map(|engaged| widest(engaged.iter().flat_map(EngagedOffsets::ranges)))
            .collect();
        let widest = widest(reach.iter());
        Fits {
            held,
            placed,
            engaged,
            reach,
            widest,
        }
    }

    pub fn held(&self, gender: Gender, shape: ShapeId) -> usize {
        index_of(&self.held, form(gender, shape))
    }

    pub fn placed(&self, gender: Gender, shape: ShapeId) -> usize {
        index_of(&self.placed, form(gender, shape))
    }

    pub fn reach(&self, side: Side, held: usize) -> [i32; 2] {
        shift(side, self.reach.get(held).copied().unwrap_or([0, 0]))
    }

    pub fn widest(&self, side: Side) -> [i32; 2] {
        shift(side, self.widest)
    }

    pub fn shifts(
        &self,
        side: Side,
        held: usize,
        placed: usize,
    ) -> impl Iterator<Item = [i32; 2]> + '_ {
        self.engaged[held * self.placed.len() + placed]
            .ranges()
            .iter()
            .map(move |&range| shift(side, range))
    }
}

fn shift(side: Side, [from, to]: [i32; 2]) -> [i32; 2] {
    if side.forward() {
        [-to, -from]
    } else {
        [from, to]
    }
}

fn index_of(forms: &[Form], form: Form) -> usize {
    forms.partition_point(|&known| known < form)
}
