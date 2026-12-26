#![forbid(unsafe_code)]

use brick_compile::vehicle::PartFace;
use brick_solid::lattice::{AxisPose, LatticeReceptor};

use crate::frame::Request;
use crate::wire;
use brick_compile::unseatable::{unseatable, ConnectorSite, Unseatable};
use brick_connect::{constants, FaceSection, Gender, SnapShape};
use brick_ldraw::model::ModelInstance;
use brick_math::units::SIXTEENTHS_PER_LDU;

use crate::request::FreeConnector;

const INSTANCE_PARTS: &str = wire::face_segment::INSTANCE_PARTS;
const PART_STARTS: &str = wire::face_segment::PART_STARTS;
const SIXTEENTHS: &str = wire::face_segment::SIXTEENTHS;
const DIRECTIONS: &str = wire::face_segment::DIRECTIONS;
const GENDERS: &str = wire::face_segment::GENDERS;
const CAPS: &str = wire::face_segment::CAPS;
const SLIDES: &str = wire::face_segment::SLIDES;
const GROUPS: &str = wire::face_segment::GROUPS;
const SECTION_STARTS: &str = wire::face_segment::SECTION_STARTS;
const SECTION_CODES: &str = wire::face_segment::SECTION_CODES;
const SECTION_SIZES: &str = wire::face_segment::SECTION_SIZES;
const SECTION_LENGTHS: &str = wire::face_segment::SECTION_LENGTHS;
const PIECES: &str = wire::face_segment::PIECES;
const SEGMENTS: [&str; 13] = wire::face_segment::ALL;
const HALF_WORD_BYTES: usize = 2;
const WORD_BYTES: usize = 4;
const DOUBLE_BYTES: usize = 8;
const COORDINATES: usize = 3;
const DIRECTION_CODES: u8 = constants::axis::ALL.len() as u8;
const MALE: u8 = constants::gender::MALE;
const FEMALE: u8 = constants::gender::FEMALE;

fn site_of(face: &PartFace) -> ConnectorSite {
    let pose = AxisPose::of_face(face.origin, face.direction);
    ConnectorSite {
        gender: face.gender,
        origin: face
            .origin
            .map(|c| f64::from(c) / f64::from(SIXTEENTHS_PER_LDU)),
        axis: pose.map_or([0.0; 3], |pose| pose.axis),
        caps: face.caps,
        slide: face.slide,
        group: face.group.clone(),
        sections: face.sections.clone(),
    }
}

pub struct DrawnFaces {
    instance_parts: Vec<usize>,
    parts: Vec<Vec<PartFace>>,
}

fn chunks<const N: usize>(name: &str, bytes: &[u8]) -> Result<Vec<[u8; N]>, String> {
    let (chunks, rest) = bytes.as_chunks::<N>();
    if !rest.is_empty() {
        return Err(format!("the {name} segment is not whole {N}-byte values"));
    }
    Ok(chunks.to_vec())
}

fn indices(name: &str, bytes: &[u8]) -> Result<Vec<usize>, String> {
    chunks::<WORD_BYTES>(name, bytes)?
        .into_iter()
        .map(|word| usize::try_from(u32::from_le_bytes(word)).map_err(|e| e.to_string()))
        .collect()
}

fn doubles(name: &str, bytes: &[u8]) -> Result<Vec<f64>, String> {
    Ok(chunks::<DOUBLE_BYTES>(name, bytes)?
        .into_iter()
        .map(f64::from_le_bytes)
        .collect())
}

fn starts_cover(name: &str, starts: &[usize], count: usize, of: &str) -> Result<(), String> {
    if starts.first() != Some(&0) || starts.last() != Some(&count) {
        return Err(format!(
            "the {name} must run from 0 to the {count} {of}, but are {starts:?}"
        ));
    }
    if let Some(range) = starts.windows(2).find(|range| range[0] > range[1]) {
        return Err(format!(
            "{name} range {}..{} runs backwards",
            range[0], range[1]
        ));
    }
    Ok(())
}

fn one_each(name: &str, found: usize, wanted: usize, of: &str) -> Result<(), String> {
    if found == wanted {
        Ok(())
    } else {
        Err(format!(
            "the {name} segment has {found} values for {wanted} {of}"
        ))
    }
}

struct Columns<'a> {
    sixteenths: Vec<i32>,
    directions: &'a [u8],
    genders: &'a [u8],
    caps: &'a [u8],
    slides: &'a [u8],
    groups: Vec<String>,
    section_starts: Vec<usize>,
    codes: &'a [u8],
    sizes: Vec<f64>,
    lengths: Vec<f64>,
    pieces: Vec<u16>,
}

impl<'a> Columns<'a> {
    fn read(request: &Request<'a>) -> Result<Columns<'a>, String> {
        let columns = Columns {
            sixteenths: chunks::<WORD_BYTES>(SIXTEENTHS, request.segment(SIXTEENTHS)?)?
                .into_iter()
                .map(i32::from_le_bytes)
                .collect(),
            directions: request.segment(DIRECTIONS)?,
            genders: request.segment(GENDERS)?,
            caps: request.segment(CAPS)?,
            slides: request.segment(SLIDES)?,
            groups: serde_json::from_slice(request.segment(GROUPS)?)
                .map_err(|e| format!("the {GROUPS} segment is not a list of strings: {e}"))?,
            section_starts: indices(SECTION_STARTS, request.segment(SECTION_STARTS)?)?,
            codes: request.segment(SECTION_CODES)?,
            sizes: doubles(SECTION_SIZES, request.segment(SECTION_SIZES)?)?,
            lengths: doubles(SECTION_LENGTHS, request.segment(SECTION_LENGTHS)?)?,
            pieces: chunks::<HALF_WORD_BYTES>(PIECES, request.segment(PIECES)?)?
                .into_iter()
                .map(u16::from_le_bytes)
                .collect(),
        };
        let faces = columns.directions.len();
        let sections = columns.codes.len();
        one_each(
            SIXTEENTHS,
            columns.sixteenths.len(),
            COORDINATES * faces,
            "face coordinates",
        )?;
        one_each(GENDERS, columns.genders.len(), faces, "faces")?;
        one_each(CAPS, columns.caps.len(), faces, "faces")?;
        one_each(SLIDES, columns.slides.len(), faces, "faces")?;
        one_each(PIECES, columns.pieces.len(), faces, "faces")?;
        one_each(GROUPS, columns.groups.len(), faces, "faces")?;
        one_each(
            SECTION_SIZES,
            columns.sizes.len(),
            sections,
            "face sections",
        )?;
        one_each(
            SECTION_LENGTHS,
            columns.lengths.len(),
            sections,
            "face sections",
        )?;
        one_each(
            SECTION_STARTS,
            columns.section_starts.len(),
            faces + 1,
            "face bounds",
        )?;
        starts_cover(
            "face section starts",
            &columns.section_starts,
            sections,
            "face sections",
        )?;
        Ok(columns)
    }

    fn face(&self, at: usize) -> Result<PartFace, String> {
        let gender = match self.genders[at] {
            MALE => Gender::Male,
            FEMALE => Gender::Female,
            other => {
                return Err(format!(
                    "face {at} has gender {other}, not {MALE} or {FEMALE}"
                ))
            }
        };
        let direction = self.directions[at];
        if direction >= DIRECTION_CODES {
            return Err(format!(
                "face {at} has direction {direction}, not 0 to {}",
                DIRECTION_CODES - 1
            ));
        }
        let slide = match self.slides[at] {
            0 => false,
            1 => true,
            other => return Err(format!("face {at} has slide {other}, not 0 or 1")),
        };
        let sections: Vec<FaceSection> = (self.section_starts[at]..self.section_starts[at + 1])
            .map(|s| FaceSection {
                code: self.codes[s],
                size: self.sizes[s],
                length: self.lengths[s],
            })
            .collect();
        let group = Some(self.groups[at].clone()).filter(|token| !token.is_empty());
        if gender == Gender::Female {
            SnapShape::new(self.caps[at], slide, group.as_deref(), &sections)
                .map_err(|e| format!("face {at}: {e}"))?;
        }
        let origin = COORDINATES * at;
        Ok(PartFace {
            gender,
            origin: [
                self.sixteenths[origin],
                self.sixteenths[origin + 1],
                self.sixteenths[origin + 2],
            ],
            direction,
            caps: self.caps[at],
            slide,
            group,
            sections,
            piece: self.pieces[at],
        })
    }
}

fn receptor(face: &PartFace) -> Option<LatticeReceptor> {
    if face.gender != Gender::Female {
        return None;
    }
    Some(LatticeReceptor {
        pose: AxisPose::of_face(face.origin, face.direction)?,
        shape: SnapShape::new(face.caps, face.slide, face.group.as_deref(), &face.sections).ok()?,
    })
}

impl DrawnFaces {
    pub fn read(request: &Request, drawn: usize) -> Result<DrawnFaces, String> {
        let sent = SEGMENTS
            .iter()
            .filter(|name| request.has_segment(name))
            .count();
        if sent == 0 {
            return Ok(DrawnFaces::unsent(drawn));
        }
        if sent < SEGMENTS.len() {
            return Err(format!(
                "the bake got {sent} of the {} connector face segments",
                SEGMENTS.len()
            ));
        }
        let instance_parts = indices(INSTANCE_PARTS, request.segment(INSTANCE_PARTS)?)?;
        let starts = indices(PART_STARTS, request.segment(PART_STARTS)?)?;
        if instance_parts.len() != drawn {
            return Err(format!(
                "the bake got connector faces for {} instances, but {drawn} are drawn",
                instance_parts.len()
            ));
        }
        let columns = Columns::read(request)?;
        starts_cover(
            "face part starts",
            &starts,
            columns.directions.len(),
            "faces",
        )?;
        let parts = starts
            .windows(2)
            .map(|range| (range[0]..range[1]).map(|at| columns.face(at)).collect())
            .collect::<Result<Vec<Vec<PartFace>>, String>>()?;
        if let Some(&part) = instance_parts.iter().find(|&&part| part >= parts.len()) {
            return Err(format!(
                "an instance names face part {part}, but the bake got {}",
                parts.len()
            ));
        }
        Ok(DrawnFaces {
            instance_parts,
            parts,
        })
    }

    fn unsent(drawn: usize) -> DrawnFaces {
        DrawnFaces {
            instance_parts: vec![0; drawn],
            parts: vec![Vec::new()],
        }
    }

    pub fn part_of(&self, instance: usize) -> usize {
        self.instance_parts[instance]
    }

    pub fn receptors_of_part(&self, part: usize) -> Vec<LatticeReceptor> {
        self.parts[part].iter().filter_map(receptor).collect()
    }

    pub fn connector_sites(
        &self,
        free: &[FreeConnector],
        geometry: &[ModelInstance],
        piece: Option<&[bool]>,
    ) -> Unseatable {
        let mut parts: Vec<Vec<ConnectorSite>> = self
            .parts
            .iter()
            .map(|faces| faces.iter().map(site_of).collect())
            .collect();
        for connector in free {
            if let Some(sites) = parts.get_mut(connector.part) {
                sites.push(ConnectorSite {
                    gender: if connector.male {
                        Gender::Male
                    } else {
                        Gender::Female
                    },
                    origin: connector.origin,
                    axis: connector.axis,
                    caps: connector.caps,
                    slide: connector.slide,
                    group: connector.group.clone().filter(|token| !token.is_empty()),
                    sections: connector
                        .sections
                        .iter()
                        .map(|section| FaceSection {
                            code: section.code,
                            size: section.size,
                            length: section.length,
                        })
                        .collect(),
                });
            }
        }
        let per_instance: Vec<&[ConnectorSite]> = self
            .instance_parts
            .iter()
            .enumerate()
            .filter(|(index, _)| {
                piece.is_none_or(|mask| mask.get(*index).copied().unwrap_or(false))
            })
            .map(|(_, &part)| parts[part].as_slice())
            .collect();
        unseatable(geometry, &per_instance)
    }

    pub fn of_instances(&self) -> Vec<&[PartFace]> {
        self.instance_parts
            .iter()
            .map(|&part| self.parts[part].as_slice())
            .collect()
    }
}
