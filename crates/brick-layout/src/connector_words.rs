use brick_connect::{FaceSection, SnapShape};

use crate::axis::Axis;
use crate::face::{Gender, RecordFace};
use crate::ids::ConnectorId;
use crate::units::REACH_SIXTEENTHS;

pub const CONNECTOR_WORDS_FORMAT: u32 = 1;
const HEADER_WORDS: usize = 4;
const FACE_WORDS: usize = 11;
const SECTION_WORDS: usize = 5;
const GROUP_MIN_WORDS: usize = 1;
const LAST_SECTION_CODE: u32 = 6;
const LAST_CAPS: u32 = 3;
const NO_GROUP: u32 = 0;
const BYTES_PER_WORD: usize = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WordsError {
    Format(u32),
    Truncated,
    Trailing,
    Gender { face: u32 },
    Axis { face: u32 },
    Caps { face: u32 },
    Slide { face: u32 },
    Group { face: u32 },
    Sections { face: u32 },
    SectionCode { section: u32 },
    SectionSize { section: u32 },
    GroupText { group: u32 },
    Origin { face: u32 },
}

impl WordsError {
    pub const fn code(self) -> u32 {
        match self {
            WordsError::Format(_) => 1,
            WordsError::Truncated => 2,
            WordsError::Trailing => 3,
            WordsError::Gender { .. } => 4,
            WordsError::Axis { .. } => 5,
            WordsError::Caps { .. } => 6,
            WordsError::Slide { .. } => 7,
            WordsError::Group { .. } => 8,
            WordsError::Sections { .. } => 9,
            WordsError::SectionCode { .. } => 10,
            WordsError::SectionSize { .. } => 11,
            WordsError::GroupText { .. } => 12,
            WordsError::Origin { .. } => 13,
        }
    }
}

struct Reader<'a> {
    words: &'a [u32],
    at: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, count: usize) -> Result<&'a [u32], WordsError> {
        let end = self.at.checked_add(count).ok_or(WordsError::Truncated)?;
        let taken = self.words.get(self.at..end).ok_or(WordsError::Truncated)?;
        self.at = end;
        Ok(taken)
    }
}

fn float(low: u32, high: u32) -> f64 {
    f64::from_bits(u64::from(high) << 32 | u64::from(low))
}

pub fn decode(words: &[u32]) -> Result<Vec<RecordFace>, WordsError> {
    let mut reader = Reader { words, at: 0 };
    let header = reader.take(HEADER_WORDS)?;
    if header[0] != CONNECTOR_WORDS_FORMAT {
        return Err(WordsError::Format(header[0]));
    }
    let (face_count, section_count, group_count) =
        (header[1] as usize, header[2] as usize, header[3]);
    let faces = reader.take(
        face_count
            .checked_mul(FACE_WORDS)
            .ok_or(WordsError::Truncated)?,
    )?;
    let sections = reader.take(
        section_count
            .checked_mul(SECTION_WORDS)
            .ok_or(WordsError::Truncated)?,
    )?;
    let words_left = words.len() - reader.at;
    if group_count as usize > words_left / GROUP_MIN_WORDS {
        return Err(WordsError::Truncated);
    }
    let mut groups: Vec<Box<str>> = Vec::with_capacity(group_count as usize);
    for group in 0..group_count {
        let length = reader.take(1)?[0] as usize;
        let packed = reader.take(length.div_ceil(BYTES_PER_WORD))?;
        let bytes: Vec<u8> = packed
            .iter()
            .flat_map(|word| word.to_le_bytes())
            .take(length)
            .collect();
        let text = String::from_utf8(bytes).map_err(|_| WordsError::GroupText { group })?;
        groups.push(text.into_boxed_str());
    }
    if reader.at != words.len() {
        return Err(WordsError::Trailing);
    }
    let sections = sections
        .as_chunks::<SECTION_WORDS>()
        .0
        .iter()
        .enumerate()
        .map(|(index, words)| {
            let section = index as u32;
            if words[0] > LAST_SECTION_CODE {
                return Err(WordsError::SectionCode { section });
            }
            let size = float(words[1], words[2]);
            let length = float(words[3], words[4]);
            if !size.is_finite() || !length.is_finite() || length < 0.0 {
                return Err(WordsError::SectionSize { section });
            }
            Ok(FaceSection {
                code: words[0] as u8,
                size,
                length,
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    faces
        .as_chunks::<FACE_WORDS>()
        .0
        .iter()
        .enumerate()
        .map(|(index, words)| {
            let face = index as u32;
            let [connector, gender, axis, x, y, z, caps, slide, group, start, count] = *words;
            let gender = Gender::from_code(gender).ok_or(WordsError::Gender { face })?;
            let axis = u8::try_from(axis)
                .ok()
                .and_then(Axis::from_code)
                .ok_or(WordsError::Axis { face })?;
            if caps > LAST_CAPS {
                return Err(WordsError::Caps { face });
            }
            if slide > 1 {
                return Err(WordsError::Slide { face });
            }
            let group = match group {
                NO_GROUP => None,
                index => Some(
                    groups
                        .get(index as usize - 1)
                        .ok_or(WordsError::Group { face })?
                        .as_ref(),
                ),
            };
            let span = (start as usize)
                .checked_add(count as usize)
                .filter(|&end| count > 0 && end <= sections.len())
                .ok_or(WordsError::Sections { face })?;
            let shape = SnapShape::new(
                caps as u8,
                slide == 1,
                group,
                &sections[start as usize..span],
            )
            .map_err(|_| WordsError::Sections { face })?;
            let origin = [x as i32, y as i32, z as i32];
            if origin
                .iter()
                .any(|along| along.unsigned_abs() >= REACH_SIXTEENTHS.unsigned_abs())
            {
                return Err(WordsError::Origin { face });
            }
            Ok(RecordFace {
                connector: ConnectorId(connector),
                gender,
                axis,
                origin,
                shape,
            })
        })
        .collect()
}

pub fn encode(faces: &[RecordFace]) -> Vec<u32> {
    let mut groups: Vec<&str> = Vec::new();
    let mut face_words = Vec::with_capacity(faces.len() * FACE_WORDS);
    let mut section_words = Vec::new();
    let mut sections = 0u32;
    for face in faces {
        let group = match face.shape.group() {
            None => NO_GROUP,
            Some(name) => match groups.iter().position(|known| *known == name) {
                Some(at) => at as u32 + 1,
                None => {
                    groups.push(name);
                    groups.len() as u32
                }
            },
        };
        let [x, y, z] = face.origin;
        face_words.extend_from_slice(&[
            face.connector.0,
            face.gender.code(),
            u32::from(face.axis.code()),
            x as u32,
            y as u32,
            z as u32,
            u32::from(face.shape.caps()),
            u32::from(face.shape.slides()),
            group,
            sections,
            face.shape.sections().len() as u32,
        ]);
        for section in face.shape.sections() {
            let size = section.size.to_bits();
            let length = section.length.to_bits();
            section_words.extend_from_slice(&[
                u32::from(section.code),
                size as u32,
                (size >> 32) as u32,
                length as u32,
                (length >> 32) as u32,
            ]);
            sections += 1;
        }
    }
    let mut words = vec![
        CONNECTOR_WORDS_FORMAT,
        faces.len() as u32,
        sections,
        groups.len() as u32,
    ];
    words.extend(face_words);
    words.extend(section_words);
    for group in groups {
        words.push(group.len() as u32);
        words.extend(group.as_bytes().chunks(BYTES_PER_WORD).map(|chunk| {
            let mut word = [0u8; BYTES_PER_WORD];
            word[..chunk.len()].copy_from_slice(chunk);
            u32::from_le_bytes(word)
        }));
    }
    words
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Seeded(u64);

    impl Seeded {
        fn next(&mut self, below: u32) -> u32 {
            self.0 = self
                .0
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((self.0 >> 33) % u64::from(below)) as u32
        }
    }

    const SIZES: [f64; 6] = [6.0, 8.0, 4.0, 6.25, 9.85, 2.66];
    const GROUPS: [Option<&str>; 3] = [None, Some("clip"), Some("bar-holder")];

    fn faces(seed: u64) -> Vec<RecordFace> {
        let mut random = Seeded(seed);
        (0..random.next(12))
            .map(|n| RecordFace {
                connector: ConnectorId(n * 3 + random.next(3)),
                gender: Gender::from_code(random.next(2)).unwrap_or(Gender::Male),
                axis: Axis::ALL[random.next(6) as usize],
                origin: [
                    random.next(4000) as i32 - 2000,
                    random.next(4000) as i32 - 2000,
                    random.next(4000) as i32 - 2000,
                ],
                shape: SnapShape::new(
                    random.next(4) as u8,
                    random.next(2) == 1,
                    GROUPS[random.next(3) as usize],
                    &(0..1 + random.next(3))
                        .map(|_| FaceSection {
                            code: random.next(7) as u8,
                            size: SIZES[random.next(6) as usize],
                            length: f64::from(random.next(40)) / 4.0,
                        })
                        .collect::<Vec<_>>(),
                )
                .unwrap(),
            })
            .collect()
    }

    #[test]
    fn decodes_exactly_what_it_encodes_for_any_record() {
        for seed in 0..500 {
            let record = faces(seed);
            assert_eq!(decode(&encode(&record)), Ok(record), "seed {seed}");
        }
    }

    #[test]
    fn refuses_another_format_a_short_or_long_record_a_header_count_past_the_words_and_every_out_of_range_field(
    ) {
        let record = (0..)
            .map(faces)
            .find(|record| !record.is_empty())
            .unwrap_or_default();
        let words = encode(&record);
        let mut other = words.clone();
        other[0] = CONNECTOR_WORDS_FORMAT + 1;
        assert_eq!(
            decode(&other),
            Err(WordsError::Format(CONNECTOR_WORDS_FORMAT + 1))
        );
        assert_eq!(
            decode(&words[..words.len() - 1]),
            Err(WordsError::Truncated)
        );
        let mut longer = words.clone();
        longer.push(0);
        assert_eq!(decode(&longer), Err(WordsError::Trailing));
        for groups in [1, 0x1000_0000, u32::MAX] {
            assert_eq!(
                decode(&[CONNECTOR_WORDS_FORMAT, 0, 0, groups]),
                Err(WordsError::Truncated),
                "{groups} groups in no words"
            );
        }
        let field = |offset: usize, value: u32| {
            let mut changed = words.clone();
            changed[HEADER_WORDS + offset] = value;
            decode(&changed)
        };
        assert_eq!(field(1, 2), Err(WordsError::Gender { face: 0 }));
        assert_eq!(field(2, 6), Err(WordsError::Axis { face: 0 }));
        assert_eq!(field(6, 4), Err(WordsError::Caps { face: 0 }));
        assert_eq!(field(7, 2), Err(WordsError::Slide { face: 0 }));
        assert_eq!(field(8, 99), Err(WordsError::Group { face: 0 }));
        assert_eq!(field(10, 0), Err(WordsError::Sections { face: 0 }));
        assert_eq!(field(9, 1000), Err(WordsError::Sections { face: 0 }));
        let reach = REACH_SIXTEENTHS as u32;
        assert_eq!(field(3, reach), Err(WordsError::Origin { face: 0 }));
        assert_eq!(
            field(4, reach.wrapping_neg()),
            Err(WordsError::Origin { face: 0 })
        );
        assert_eq!(
            field(5, i32::MIN as u32),
            Err(WordsError::Origin { face: 0 })
        );
        assert!(field(5, reach - 1).is_ok());
    }
}
