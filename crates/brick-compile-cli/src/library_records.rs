use std::path::{Path, PathBuf};

use brick_connect::{constants, FaceSection, SnapShape};
use brick_layout::{Axis, ConnectorId, Gender, RecordFace};
use serde_json::Value;

use crate::read_json;

const PACKAGES: [&str; 2] = ["connectivity", "connectors"];
const PART_ID_PREFIX: &str = "ldraw:";
const FEMALE: i64 = constants::gender::FEMALE as i64;
const AXIS_FREE: i64 = constants::free::AXIS;

#[derive(Default)]
pub struct LibraryFaces {
    pub on_axis: Vec<RecordFace>,
    pub free: usize,
}

pub struct LibraryRecords {
    root: PathBuf,
    indexes: Vec<Value>,
}

impl LibraryRecords {
    pub fn open(root: &Path) -> Result<LibraryRecords, String> {
        let index = read_json(&root.join("library-connectors.json"))?;
        let indexes = PACKAGES
            .iter()
            .map(|package| {
                let file = index[*package]["file"]
                    .as_str()
                    .ok_or(format!("library-connectors.json names no {package} index"))?;
                read_json(&root.join(file))
            })
            .collect::<Result<Vec<_>, String>>()?;
        Ok(LibraryRecords {
            root: root.to_path_buf(),
            indexes,
        })
    }

    pub fn faces(&self, part: &str) -> Result<LibraryFaces, String> {
        let id = format!("{PART_ID_PREFIX}{part}");
        let mut out = LibraryFaces::default();
        for index in &self.indexes {
            let Some(file) = index["parts"][&id]["file"].as_str() else {
                continue;
            };
            let record = read_json(&self.root.join(file))?;
            read_faces(&record["faces"], &mut out);
        }
        Ok(out)
    }
}

fn int(value: &Value) -> i64 {
    value.as_i64().unwrap_or(0)
}

fn read_faces(faces: &Value, out: &mut LibraryFaces) {
    let Some(axes) = faces["axis"].as_array() else {
        return;
    };
    for (k, axis) in axes.iter().enumerate() {
        if int(axis) == AXIS_FREE {
            out.free += 1;
            continue;
        }
        let Some(axis) = Axis::from_code(int(axis) as u8) else {
            continue;
        };
        let from = int(&faces["sectionStart"][k]) as usize;
        let count = int(&faces["sectionCount"][k]) as usize;
        let sections: Vec<FaceSection> = (from..from + count)
            .map(|s| FaceSection {
                code: int(&faces["sectionCode"][s]) as u8,
                size: faces["sectionSize"][s].as_f64().unwrap_or(0.0),
                length: faces["sectionLength"][s].as_f64().unwrap_or(0.0),
            })
            .collect();
        let group = faces["group"][k].as_str().filter(|g| !g.is_empty());
        let caps = int(&faces["caps"][k]) as u8;
        let slide = faces["slide"][k].as_bool().unwrap_or(false);
        if let Ok(shape) = SnapShape::new(caps, slide, group, &sections) {
            out.on_axis.push(RecordFace {
                connector: ConnectorId((out.on_axis.len() + out.free) as u32),
                gender: if int(&faces["gender"][k]) == FEMALE {
                    Gender::Female
                } else {
                    Gender::Male
                },
                axis,
                origin: [0, 1, 2].map(|i| int(&faces["origin"][k * 3 + i]) as i32),
                shape,
            });
        }
    }
}
