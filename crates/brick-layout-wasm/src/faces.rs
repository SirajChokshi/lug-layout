use brick_connect::{FaceSection, ShapeError, SnapShape};
use brick_layout::units::REACH_SIXTEENTHS;
use brick_layout::{Axis, ConnectorId, Gender, RecordFace};

pub const SHAPE_WORDS: usize = 4;
pub const SECTION_FLOATS: usize = 2;
pub const FACE_WORDS: usize = 7;
const LAST_SECTION_CODE: u32 = brick_connect::SPHERE as u32;
const LAST_CAPS: u32 = 15;
const TWIN_ROLE_PRESENT: u32 = 2;
const TWIN_ROLE_SHIFT: u32 = 8;

pub fn twin_profiles(shapes: &[SnapShape], out: &mut Vec<u32>) {
    out.clear();
    for shape in shapes {
        let profile = shape.twin_profile();
        let role = profile.role.map_or(0, |role| {
            TWIN_ROLE_PRESENT | (u32::from(role) << TWIN_ROLE_SHIFT)
        });
        let axes = u32::from(profile.axes[0]) << 16 | u32::from(profile.axes[1]) << 20;
        out.push(u32::from(profile.directionless) | role | axes);
        for value in [
            profile.span_lead.to_bits(),
            profile.span_reach.to_bits(),
            profile.family,
        ] {
            out.push(value as u32);
            out.push((value >> 32) as u32);
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StagingError {
    Unstaged,
    Counts,
    Caps { shape: u32 },
    Slide { shape: u32 },
    Sections { shape: u32 },
    SectionCode { section: u32 },
    SectionSize { section: u32 },
    GroupText { shape: u32 },
    Shape { face: u32 },
    Gender { face: u32 },
    Axis { face: u32 },
    Origin { face: u32 },
}

impl StagingError {
    pub const fn code(self) -> u32 {
        match self {
            StagingError::Unstaged => 1,
            StagingError::Counts => 2,
            StagingError::Caps { .. } => 3,
            StagingError::Slide { .. } => 4,
            StagingError::Sections { .. } => 5,
            StagingError::SectionCode { .. } => 6,
            StagingError::SectionSize { .. } => 7,
            StagingError::GroupText { .. } => 8,
            StagingError::Shape { .. } => 9,
            StagingError::Gender { .. } => 10,
            StagingError::Axis { .. } => 11,
            StagingError::Origin { .. } => 12,
        }
    }
}

pub struct StagedShapes<'a> {
    pub words: &'a [u32],
    pub floats: &'a [f64],
    pub shapes: usize,
    pub sections: usize,
    pub group_units: usize,
}

#[derive(Default)]
pub struct Shapes(Vec<SnapShape>);

impl Shapes {
    pub fn len(&self) -> usize {
        self.0.len()
    }

    pub fn all(&self) -> &[SnapShape] {
        &self.0
    }

    pub fn extend(&mut self, staged: &StagedShapes<'_>) -> Result<(), StagingError> {
        let read = read_shapes(staged)?;
        self.0.extend(read);
        Ok(())
    }

    pub fn faces(&self, words: &[u32], count: usize) -> Result<Vec<RecordFace>, StagingError> {
        let staged = count
            .checked_mul(FACE_WORDS)
            .and_then(|length| words.get(..length))
            .ok_or(StagingError::Unstaged)?;
        staged
            .as_chunks::<FACE_WORDS>()
            .0
            .iter()
            .enumerate()
            .map(|(index, &[connector, shape, gender, axis, x, y, z])| {
                let face = index as u32;
                let shape = self
                    .0
                    .get(shape as usize)
                    .ok_or(StagingError::Shape { face })?;
                let gender = Gender::from_code(gender).ok_or(StagingError::Gender { face })?;
                let axis = u8::try_from(axis)
                    .ok()
                    .and_then(Axis::from_code)
                    .ok_or(StagingError::Axis { face })?;
                let origin = [x as i32, y as i32, z as i32];
                if origin
                    .iter()
                    .any(|along| along.unsigned_abs() >= REACH_SIXTEENTHS.unsigned_abs())
                {
                    return Err(StagingError::Origin { face });
                }
                Ok(RecordFace {
                    connector: ConnectorId(connector),
                    gender,
                    axis,
                    origin,
                    shape: shape.clone(),
                })
            })
            .collect()
    }
}

pub(crate) fn read_shapes(staged: &StagedShapes<'_>) -> Result<Vec<SnapShape>, StagingError> {
    let heads_end = staged
        .shapes
        .checked_mul(SHAPE_WORDS)
        .ok_or(StagingError::Unstaged)?;
    let codes_end = heads_end
        .checked_add(staged.sections)
        .ok_or(StagingError::Unstaged)?;
    let words = codes_end
        .checked_add(staged.group_units)
        .and_then(|length| staged.words.get(..length))
        .ok_or(StagingError::Unstaged)?;
    let floats = staged
        .sections
        .checked_mul(SECTION_FLOATS)
        .and_then(|length| staged.floats.get(..length))
        .ok_or(StagingError::Unstaged)?;
    let (heads, rest) = words.split_at(heads_end);
    let (codes, units) = rest.split_at(staged.sections);
    let heads = heads.as_chunks::<SHAPE_WORDS>().0;
    let counted = heads
        .iter()
        .try_fold((0usize, 0usize), |(sections, units), head| {
            Some((
                sections.checked_add(head[2] as usize)?,
                units.checked_add(head[3] as usize)?,
            ))
        });
    if counted != Some((staged.sections, staged.group_units)) {
        return Err(StagingError::Counts);
    }
    let mut section_at = 0;
    let mut unit_at = 0;
    heads
        .iter()
        .enumerate()
        .map(|(index, &[caps, slide, count, group_units])| {
            let shape = index as u32;
            if caps > LAST_CAPS {
                return Err(StagingError::Caps { shape });
            }
            if slide > 1 {
                return Err(StagingError::Slide { shape });
            }
            if count == 0 {
                return Err(StagingError::Sections { shape });
            }
            let group = &units[unit_at..unit_at + group_units as usize];
            unit_at += group_units as usize;
            let group = match group {
                [] => None,
                units => Some(group_text(units).ok_or(StagingError::GroupText { shape })?),
            };
            let first = section_at;
            section_at += count as usize;
            let sections = (first..section_at)
                .map(|at| read_section(at, codes[at], &floats[at * SECTION_FLOATS..]))
                .collect::<Result<Vec<_>, _>>()?;
            SnapShape::new(caps as u8, slide == 1, group.as_deref(), &sections).map_err(|error| {
                match error {
                    ShapeError::NoSections => StagingError::Sections { shape },
                    ShapeError::Span { section, .. } => StagingError::SectionSize {
                        section: (first + section) as u32,
                    },
                }
            })
        })
        .collect()
}

fn group_text(units: &[u32]) -> Option<Box<str>> {
    let units: Vec<u16> = units
        .iter()
        .map(|&unit| u16::try_from(unit).ok())
        .collect::<Option<_>>()?;
    String::from_utf16(&units).ok().map(Into::into)
}

fn read_section(at: usize, code: u32, floats: &[f64]) -> Result<FaceSection, StagingError> {
    let section = at as u32;
    if code > LAST_SECTION_CODE {
        return Err(StagingError::SectionCode { section });
    }
    let (size, length) = (floats[0], floats[1]);
    if !size.is_finite() || !length.is_finite() || length < 0.0 {
        return Err(StagingError::SectionSize { section });
    }
    Ok(FaceSection {
        code: code as u8,
        size,
        length,
    })
}
