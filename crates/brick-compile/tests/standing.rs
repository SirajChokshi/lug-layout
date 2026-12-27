use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::{sink, Read};
use std::path::Path;

use brick_compile::bake::{LatticeShape, ModelBaker};
use brick_compile::compile::stud_primitives_from_table;
use brick_connect::{FaceSection, SnapShape, CAP_FAR, ROUND};
use brick_extract::{
    verified_patch_paths, ConnectorExtractor, InferredFeatures, PrimitiveConnectors,
    PrimitiveTable, SectionVocabulary, ShadowPatches, ShadowSnaps,
};
use brick_ldraw::colors::ColourTable;
use brick_ldraw::flatten::Flattener;
use brick_ldraw::model::{bake_model, bake_model_with, BakeOptions, ModelInstance};
use brick_ldraw::{Library, Lod};
use brick_math::exact::Exact;
use brick_math::identify::sixteenths;
use brick_math::units;
use brick_solid::cover::{CoverShard, ModelCells};
use brick_solid::lattice::lattice_receptors;
use brick_solid::lattice::{LatticeError, LatticeReceptor, ModelLattice};
use brick_solid::seat::Seating;
use brick_solid::table::{table_footing, TableFooting};
use miniz_oxide::inflate::stream::{inflate, InflateState};
use miniz_oxide::{DataFormat, MZFlush, MZStatus};

struct Pinned(HashMap<String, String>);

impl Library for Pinned {
    fn source(&self, path: &str) -> Option<&str> {
        self.0.get(path).map(String::as_str)
    }
}

fn repo(path: &str) -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(path)
}

fn pinned(folder: &str) -> Pinned {
    under(&repo(".cache").join(folder))
}

fn under(root: &Path) -> Pinned {
    let root = root.to_path_buf();
    let mut files = HashMap::new();
    let mut stack = vec![root.clone()];
    while let Some(dir) = stack.pop() {
        for entry in fs::read_dir(&dir).expect(
            "pinned inputs are restored; run `pnpm --filter @brr/asset-pipeline restore-ldraw`",
        ) {
            let path = entry.expect("readable entry").path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            let key = path
                .strip_prefix(&root)
                .expect("under root")
                .to_string_lossy()
                .replace('\\', "/")
                .to_lowercase();
            let bytes = fs::read(&path).expect("readable file");
            files.insert(key, String::from_utf8_lossy(&bytes).into_owned());
        }
    }
    Pinned(files)
}

const TAR_BLOCK: usize = 512;
const GZIP_MAGIC: [u8; 3] = [0x1f, 0x8b, 8];
const GZIP_HEADER_LEN: usize = 10;
const GZIP_HEADER_CRC: u8 = 2;
const GZIP_EXTRA: u8 = 4;
const GZIP_NAME: u8 = 8;
const GZIP_COMMENT: u8 = 16;
const INFLATE_CHUNK: usize = 1 << 20;

struct Gunzip {
    compressed: Vec<u8>,
    at: usize,
    state: Box<InflateState>,
    out: Vec<u8>,
    start: usize,
    end: usize,
    done: bool,
}

impl Gunzip {
    fn open(path: &Path) -> Gunzip {
        let compressed = fs::read(path).unwrap_or_else(|e| {
            panic!(
                "{} is a pinned input; run `pnpm --filter @brr/asset-pipeline restore-ldraw`: {e}",
                path.display()
            )
        });
        let at = gzip_body_start(&compressed);
        Gunzip {
            compressed,
            at,
            state: InflateState::new_boxed(DataFormat::Raw),
            out: vec![0; INFLATE_CHUNK],
            start: 0,
            end: 0,
            done: false,
        }
    }
}

fn gzip_body_start(bytes: &[u8]) -> usize {
    assert!(bytes.starts_with(&GZIP_MAGIC), "a gzip stream");
    let flags = bytes[3];
    let mut at = GZIP_HEADER_LEN;
    if flags & GZIP_EXTRA != 0 {
        at += 2 + usize::from(u16::from_le_bytes([bytes[at], bytes[at + 1]]));
    }
    for field in [GZIP_NAME, GZIP_COMMENT] {
        if flags & field != 0 {
            at += bytes[at..]
                .iter()
                .position(|byte| *byte == 0)
                .expect("a terminated field")
                + 1;
        }
    }
    if flags & GZIP_HEADER_CRC != 0 {
        at += 2;
    }
    at
}

impl Read for Gunzip {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        while self.start == self.end && !self.done {
            let result = inflate(
                &mut self.state,
                &self.compressed[self.at..],
                &mut self.out,
                MZFlush::None,
            );
            self.at += result.bytes_consumed;
            self.start = 0;
            self.end = result.bytes_written;
            match result.status {
                Ok(MZStatus::StreamEnd) => self.done = true,
                Ok(_) => {}
                Err(error) => return Err(std::io::Error::other(format!("{error:?}"))),
            }
            if result.bytes_consumed == 0 && result.bytes_written == 0 {
                self.done = true;
            }
        }
        let count = buffer.len().min(self.end - self.start);
        buffer[..count].copy_from_slice(&self.out[self.start..self.start + count]);
        self.start += count;
        Ok(count)
    }
}

fn tar_text(field: &[u8]) -> String {
    let end = field
        .iter()
        .position(|byte| *byte == 0)
        .unwrap_or(field.len());
    String::from_utf8_lossy(&field[..end]).into_owned()
}

fn tar_size(header: &[u8; TAR_BLOCK]) -> usize {
    let digits = tar_text(&header[124..136]);
    usize::from_str_radix(digits.trim(), 8).expect("an octal tar size")
}

fn tar_name(header: &[u8; TAR_BLOCK]) -> String {
    let name = tar_text(&header[0..100]);
    let prefix = tar_text(&header[345..500]);
    if prefix.is_empty() {
        name
    } else {
        format!("{prefix}/{name}")
    }
}

fn pax_path(records: &[u8]) -> Option<String> {
    String::from_utf8_lossy(records).lines().find_map(|record| {
        record
            .split_once(" path=")
            .map(|(_, path)| path.to_string())
    })
}

fn each_archive_file(archive: &Path, mut visit: impl FnMut(&str, Option<String>) -> bool) {
    let mut reader = Gunzip::open(archive);
    let mut header = [0u8; TAR_BLOCK];
    let mut long_name: Option<String> = None;
    while reader.read_exact(&mut header).is_ok() && header.iter().any(|byte| *byte != 0) {
        let size = tar_size(&header);
        let padded = size.div_ceil(TAR_BLOCK) * TAR_BLOCK;
        let kind = header[156];
        let name = long_name.take().unwrap_or_else(|| tar_name(&header));
        let regular = kind == b'0' || kind == 0;
        if kind == b'x' || (regular && visit(&name, None)) {
            let mut body = vec![0; padded];
            reader.read_exact(&mut body).expect("a whole tar member");
            body.truncate(size);
            if kind == b'x' {
                long_name = pax_path(&body);
            } else {
                visit(&name, Some(String::from_utf8_lossy(&body).into_owned()));
            }
        } else {
            let skipped = std::io::copy(&mut (&mut reader).take(padded as u64), &mut sink())
                .expect("a skippable tar member");
            assert_eq!(skipped, padded as u64, "{name} is whole");
        }
    }
}

fn references(text: &str) -> Vec<String> {
    text.lines()
        .filter_map(|line| {
            let fields: Vec<&str> = line.split_whitespace().collect();
            (fields.first() == Some(&"1") && fields.len() >= 15)
                .then(|| fields[14..].join(" ").replace('\\', "/").to_lowercase())
        })
        .collect()
}

fn search_paths(name: &str) -> [String; 2] {
    [format!("parts/{name}"), format!("p/{name}")]
}

fn with_library_closure(mut library: Pinned, parts: &[&str]) -> Pinned {
    let pinned = &json("tools/asset-pipeline/ldraw.lock.json")["catalog"]["ldraw-library"];
    let root = format!(
        "{}/",
        pinned["source"]["root"].as_str().expect("the library root")
    );
    let file = pinned["files"]
        .as_object()
        .and_then(|files| files.keys().next())
        .expect("the pinned library archive");
    let archive = repo(".cache/catalog/ldraw-library").join(file);
    let mut names: Vec<String> = parts.iter().map(|part| part.to_lowercase()).collect();
    loop {
        let unresolved: Vec<String> = names
            .iter()
            .filter(|name| {
                !search_paths(name)
                    .iter()
                    .any(|path| library.0.contains_key(path))
            })
            .cloned()
            .collect();
        if unresolved.is_empty() {
            return library;
        }
        let mut wanted: HashSet<String> = unresolved
            .iter()
            .flat_map(|name| search_paths(name))
            .collect();
        let mut fetched = 0;
        each_archive_file(&archive, |member, text| {
            let Some(path) = member
                .split_once('/')
                .and_then(|(_, inside)| inside.strip_prefix(root.as_str()))
                .map(str::to_lowercase)
            else {
                return false;
            };
            let Some(text) = text else {
                return wanted.contains(&path) && !library.0.contains_key(&path);
            };
            for name in references(&text) {
                if !search_paths(&name)
                    .iter()
                    .any(|path| library.0.contains_key(path))
                {
                    wanted.extend(search_paths(&name));
                    names.push(name);
                }
            }
            library.0.insert(path, text);
            fetched += 1;
            true
        });
        assert!(
            fetched > 0,
            "the pinned library has none of {unresolved:?}, which {parts:?} refer to"
        );
    }
}

fn json(path: &str) -> serde_json::Value {
    serde_json::from_slice(&fs::read(repo(path)).expect("readable repo file")).expect("JSON")
}

const DOWNWARD_SLACK: f64 = 1e-9;
const CELL_LDU: f64 = 20.0;

struct StandingCells {
    cells: ModelCells,
    stands_on: BTreeSet<(usize, usize)>,
}

fn cell_under(cells: &ModelCells, at: [f64; 3]) -> usize {
    let index = |axis: usize, origin: f64| {
        let offset = at[axis] - origin - CELL_LDU / 2.0;
        let step = sixteenths(offset).expect("a receptor on the sixteenth grid");
        assert_eq!(
            step % sixteenths(CELL_LDU).expect("a whole cell"),
            0,
            "a receptor at a cell centre"
        );
        (offset / CELL_LDU) as usize
    };
    index(2, cells.origin[1]) * cells.width + index(0, cells.origin[0])
}

struct Bench {
    library: Pinned,
    shadow: Pinned,
    patches: Pinned,
    verified: HashSet<String>,
    table: serde_json::Value,
    vocabulary: SectionVocabulary,
    probe: String,
    table_depth: f64,
}

impl Bench {
    fn new() -> Bench {
        let inferred = json("tools/asset-pipeline/inferred-connectors.json");
        Bench {
            library: pinned("ldraw"),
            shadow: pinned("ldcad-shadow-bundle"),
            patches: under(&repo("tools/asset-pipeline/shadow-patches")),
            verified: verified_patch_paths(&json(
                "tools/asset-pipeline/shadow-patches/manifest.json",
            )),
            table: json("tools/asset-pipeline/primitive-connectors.json"),
            vocabulary: SectionVocabulary::from_json(&json(
                "tools/asset-pipeline/section-vocabulary.json",
            ))
            .expect("the section vocabulary reads"),
            probe: inferred["cavityProbe"]
                .as_str()
                .expect("a cavity probe")
                .to_string(),
            table_depth: json("docs/verified-facts/geometry.json")["tablePlane"]
                ["depthBelowTopLdu"]
                .as_f64()
                .expect("the table plane depth"),
        }
    }

    fn with_library_parts(self, parts: &[&str]) -> Bench {
        Bench {
            library: with_library_closure(self.library, parts),
            ..self
        }
    }

    fn seating(&self, text: &str) -> Seating {
        self.seating_with(text, |receptors| receptors)
    }

    fn extractor(&self) -> ConnectorExtractor<'_, Pinned, Pinned> {
        ConnectorExtractor::new(
            ShadowSnaps::new(&self.library, &self.shadow).patched(ShadowPatches {
                files: &self.patches,
                verified: &self.verified,
                copies: &[],
            }),
            PrimitiveConnectors::new(
                &self.library,
                PrimitiveTable::from_json(&self.table).expect("the primitive table reads"),
            ),
            InferredFeatures::new(&self.library, self.vocabulary.clone(), &self.probe)
                .expect("the cavity probe measures"),
        )
    }

    fn footing(&self, part: &str) -> TableFooting {
        let studs = stud_primitives_from_table(&self.table).expect("stud primitives");
        let path = format!("parts/{part}");
        let flattened = Flattener::new(&self.library, Lod::Standard, &studs)
            .exact_geometry_and_stud_origins()
            .flatten(&path)
            .unwrap_or_else(|e| panic!("{part} flattens: {e:?}"));
        let receptors = lattice_receptors(&self.extractor().extract(&path));
        table_footing(&flattened, &receptors).unwrap_or_else(|e| panic!("{part} is exact: {e}"))
    }

    fn baker(&self) -> ModelBaker<'_, Pinned> {
        ModelBaker::new(
            &self.library,
            stud_primitives_from_table(&self.table).expect("stud primitives"),
            Vec::new(),
            ColourTable::default(),
            self.table_depth,
        )
        .expect("the stud primitives compile")
    }

    fn receptors(
        &self,
        baker: &mut ModelBaker<'_, Pinned>,
        instances: &[ModelInstance],
    ) -> Vec<Vec<LatticeReceptor>> {
        let mut extractor = self.extractor();
        instances
            .iter()
            .map(|instance| {
                let path = baker
                    .standard_part(&instance.part)
                    .unwrap_or_else(|e| panic!("{} compiles: {e}", instance.part))
                    .path
                    .clone();
                lattice_receptors(&extractor.extract(&path))
            })
            .collect()
    }

    fn shapes(
        baker: &mut ModelBaker<'_, Pinned>,
        instances: &[ModelInstance],
        receptors: Vec<Vec<LatticeReceptor>>,
    ) -> Vec<LatticeShape> {
        instances
            .iter()
            .zip(receptors)
            .map(|(instance, receptors)| {
                baker
                    .lattice_shape(&instance.part)
                    .expect("shape")
                    .with_receptors(receptors)
            })
            .collect()
    }

    fn seating_with(
        &self,
        text: &str,
        receptors_of: impl Fn(Vec<LatticeReceptor>) -> Vec<LatticeReceptor>,
    ) -> Seating {
        let model = bake_model(text).expect("the model reads");
        let mut baker = self.baker();
        let receptors = self.receptors(&mut baker, &model.instances);
        let receptors = receptors.into_iter().map(&receptors_of).collect();
        let shapes = Bench::shapes(&mut baker, &model.instances, receptors);
        let drawn: Vec<&LatticeShape> = shapes.iter().collect();
        baker
            .seating(&model.instances, &drawn)
            .expect("every part compiles")
    }

    fn standing_cells(&self, text: &str) -> StandingCells {
        let model = bake_model(text).expect("the model reads");
        let mut baker = self.baker();
        let receptors = self.receptors(&mut baker, &model.instances);
        let shapes = Bench::shapes(&mut baker, &model.instances, receptors.clone());
        let drawn: Vec<&LatticeShape> = shapes.iter().collect();
        let lattice = baker
            .lattice(&model.instances, &drawn)
            .expect("every part compiles");
        let cells = baker
            .cover(
                &model.instances,
                &drawn,
                lattice.as_ref(),
                CoverShard::WHOLE,
            )
            .expect("the cover fits")
            .cells
            .expect("a lattice gives cells");
        let underside = model
            .instances
            .iter()
            .zip(&shapes)
            .flat_map(|(instance, shape)| {
                let [low, high] = shape.bounds;
                (0..8).map(move |corner| {
                    let pick = |axis: usize| {
                        if corner >> axis & 1 == 0 {
                            low[axis]
                        } else {
                            high[axis]
                        }
                    };
                    instance.matrix.apply([pick(0), pick(1), pick(2)])[1]
                })
            })
            .fold(f64::INFINITY, f64::min);
        let mut stands_on = BTreeSet::new();
        for (index, (instance, receptors)) in model.instances.iter().zip(&receptors).enumerate() {
            for receptor in receptors {
                let axis = instance.matrix.rotate(receptor.pose.axis);
                let at = instance.matrix.apply(receptor.pose.origin);
                if axis[1] > -1.0 + DOWNWARD_SLACK || sixteenths(at[1]) != sixteenths(underside) {
                    continue;
                }
                stands_on.insert((index, cell_under(&cells, at)));
            }
        }
        StandingCells { cells, stands_on }
    }

    fn seated(&self, text: &str, options: BakeOptions) -> SeatedSummary {
        let mut extractor = self.extractor();
        let model = bake_model_with(text, options).expect("the model reads");
        let mut baker = ModelBaker::new(
            &self.library,
            stud_primitives_from_table(&self.table).expect("stud primitives"),
            Vec::new(),
            ColourTable::default(),
            self.table_depth,
        )
        .expect("the stud primitives compile");
        let shapes: Vec<LatticeShape> = model
            .instances
            .iter()
            .map(|instance| {
                let path = baker
                    .standard_part(&instance.part)
                    .unwrap_or_else(|e| panic!("{} compiles: {e}", instance.part))
                    .path
                    .clone();
                baker
                    .lattice_shape(&instance.part)
                    .expect("shape")
                    .with_receptors(lattice_receptors(&extractor.extract(&path)))
            })
            .collect();
        let drawn: Vec<&LatticeShape> = shapes.iter().collect();
        let exact = baker
            .seating(&model.instances, &drawn)
            .expect("every part compiles")
            .lattice;
        let seated = baker
            .seated(&model.instances, &drawn)
            .expect("every part compiles");
        let lattice = seated.seating.lattice.clone();
        let cells = baker
            .cover(
                &seated.instances,
                &drawn,
                lattice.as_ref().ok(),
                CoverShard::WHOLE,
            )
            .expect("the cover bakes")
            .cells
            .map(|cells| (cells.width, cells.depth, cells.footprint.len()));
        SeatedSummary {
            exact,
            lattice,
            cells,
        }
    }

    fn lattice(&self, text: &str) -> Option<([u32; 2], f64)> {
        self.lattice_with(text, |receptors| receptors)
    }

    fn lattice_with(
        &self,
        text: &str,
        receptors_of: impl Fn(Vec<LatticeReceptor>) -> Vec<LatticeReceptor>,
    ) -> Option<([u32; 2], f64)> {
        match self.seating_with(text, receptors_of).lattice {
            Ok(lattice) => Some((lattice.phase, lattice.phase_layer_y)),
            Err(LatticeError::NoIntegerPhase) => None,
            Err(error) => panic!("no tied stud layer: {error}"),
        }
    }
}

struct SeatedSummary {
    exact: Result<ModelLattice, LatticeError>,
    lattice: Result<ModelLattice, LatticeError>,
    cells: Option<(usize, usize, usize)>,
}

fn on_phase(value: f64, phase: u32) -> bool {
    let stud = f64::from(units::STUD_LDU);
    let gap = (value - f64::from(phase)).rem_euclid(stud);
    gap.min(stud - gap) <= 0.0005
}

fn section(file: &str, name: &str) -> String {
    let text = fs::read_to_string(repo(file)).expect("readable test file");
    let start = text
        .find(&format!("0 FILE {name}"))
        .expect("the section is in the file");
    let rest = &text[start + 1..];
    let end = rest
        .find("\n0 FILE ")
        .map_or(text.len(), |at| start + 1 + at);
    text[start..end].to_string()
}

fn one(part: &str) -> String {
    format!("1 16 0 0 0 1 0 0 0 1 0 0 0 1 {part}\n")
}

const TABLE_ON_ROUND_PLATES: &str = "0 Custom table standing on four 1 x 1 round plates
1 4 -10 0 -10 1 0 0 0 1 0 0 0 1 6141.dat
1 4 10 0 -10 1 0 0 0 1 0 0 0 1 6141.dat
1 4 -10 0 10 1 0 0 0 1 0 0 0 1 6141.dat
1 4 10 0 10 1 0 0 0 1 0 0 0 1 6141.dat
1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3022.dat
";

const JUMPER_BENCH: &str = "0 Custom bench of two jumpers under a tile
1 4 -30 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 4 10 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 15 0 -8 0 1 0 0 0 1 0 0 0 1 2431.dat
";

const JUMPER_BESIDE_A_PLATE: &str = "0 Custom jumper beside a 1 x 1 plate, whose two studs tie
1 4 0 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 15 10 0 20 1 0 0 0 1 0 0 0 1 3024.dat
";

const JUMPER_BENCH_BESIDE_A_MACARONI_BRICK: &str =
    "0 Custom bench beside a 2 x 2 corner round brick with stud notch
1 4 -30 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 4 10 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 15 0 -8 0 1 0 0 0 1 0 0 0 1 2431.dat
1 14 0 -16 -60 1 0 0 0 1 0 0 0 1 3063b.dat
";

const JUMPER_BENCH_BESIDE_A_CORNER_TILE: &str = "0 Custom bench beside a 2 x 2 corner round tile
1 4 -30 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 4 10 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 15 0 -8 0 1 0 0 0 1 0 0 0 1 2431.dat
1 14 0 0 -60 1 0 0 0 1 0 0 0 1 27925.dat
";

const HINGE_INDEX: usize = 5;
const FRAMED_BY_ITS_ORIGIN: ([u32; 2], f64) = ([10, 10], 0.0);

const BASE_WITH_A_LOW_ARM: &str =
    "0 Custom base whose arm hangs two LDU above the ground beside it, like an open crossing gate's counterweight
1 4 0 -8 0 1 0 0 0 1 0 0 0 1 3069b.dat
1 15 0 -10 50 1 0 0 0 1 0 0 0 1 3069b.dat
";

const JUMPER_ROW_BESIDE_A_LOCKING_HINGE: &str =
    "0 Custom row of jumpers beside a locking hinge plate whose anti-studs share their frame
1 4 -70 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 4 -30 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 4 10 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 4 50 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 4 90 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 7 10 0 -60 1 0 0 0 1 0 0 0 1 44568.dat
";

const TURNTABLE_ON_ITS_BASE: &str = "0 Custom turntable, top on base
1 16 0 0 0 1 0 0 0 1 0 0 0 1 3680.dat
1 7 0 0 0 1 0 0 0 1 0 0 0 1 3679.dat
";

#[test]
fn a_model_keeps_its_stud_phase_where_its_studs_seat_on_a_stud_field_and_takes_the_receptors_it_stands_on_where_only_they_do(
) {
    let bench = Bench::new();
    let phase = |text: &str| bench.lattice(text).map(|(phase, _)| phase);

    let kept = [
        ("3001.dat", [10, 10]),
        ("3811.dat", [10, 10]),
        ("6141.dat", [0, 0]),
        ("3062b.dat", [0, 0]),
        ("43722a.dat", [10, 0]),
        ("3679.dat", [10, 10]),
        ("2429.dat", [10, 10]),
        ("2430.dat", [10, 10]),
    ]
    .map(|(part, stud_phase)| (part, phase(&one(part)), Some(stud_phase)));
    let switched = [
        ("3794b.dat", [10, 0]),
        ("15573.dat", [10, 0]),
        ("87580.dat", [10, 10]),
    ]
    .map(|(part, receptor_phase)| (part, phase(&one(part)), Some(receptor_phase)));
    let studless = [
        ("3069b.dat", [10, 0]),
        ("3070b.dat", [0, 0]),
        ("3680.dat", [10, 10]),
        ("27925.dat", [0, 0]),
    ]
    .map(|(part, receptor_phase)| (part, phase(&one(part)), Some(receptor_phase)));
    let custom = [
        (
            "table on round plates",
            phase(TABLE_ON_ROUND_PLATES),
            Some([10, 10]),
        ),
        ("jumper bench", phase(JUMPER_BENCH), Some([0, 0])),
        (
            "jumper beside a plate",
            phase(JUMPER_BESIDE_A_PLATE),
            Some([10, 0]),
        ),
        (
            "turntable on its base",
            phase(TURNTABLE_ON_ITS_BASE),
            Some([10, 10]),
        ),
        (
            "jumper bench beside a macaroni brick",
            phase(JUMPER_BENCH_BESIDE_A_MACARONI_BRICK),
            Some([0, 0]),
        ),
        (
            "jumper bench beside a corner round tile",
            phase(JUMPER_BENCH_BESIDE_A_CORNER_TILE),
            Some([0, 0]),
        ),
        (
            "jumper row beside a locking hinge",
            phase(JUMPER_ROW_BESIDE_A_LOCKING_HINGE),
            Some([10, 0]),
        ),
    ];

    for (model, found, expected) in kept
        .into_iter()
        .chain(switched)
        .chain(studless)
        .chain(custom)
    {
        assert_eq!(found, expected, "{model}");
    }
}

#[test]
fn a_jumper_framed_by_its_receptors_keeps_its_stud_layer_as_its_height_and_a_tile_takes_its_underside(
) {
    let bench = Bench::new();
    assert_eq!(bench.lattice(&one("3794b.dat")), Some(([10, 0], 0.0)));
    assert_eq!(bench.lattice(&one("3069b.dat")), Some(([10, 0], -8.0)));
}

const JUMPER_BENCH_BESIDE_A_CURVED_WEDGE: &str =
    "0 Custom bench of two jumpers under a tile, beside a 4 x 4 curved wedge
1 4 -30 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 4 10 0 0 1 0 0 0 1 0 0 0 1 3794b.dat
1 15 0 -8 0 1 0 0 0 1 0 0 0 1 2431.dat
1 1 90 -8 0 1 0 0 0 1 0 0 0 1 45677.dat
";

#[test]
fn a_receptor_that_takes_the_stud_seats_it_by_its_connector_data_where_the_drawn_cavity_is_tighter_than_the_stud(
) {
    let bench = Bench::new();
    let phase = |text: &str| bench.lattice(text).map(|(phase, _)| phase);

    assert_eq!(bench.lattice(&one("91501.dat")), Some(([0, 0], -24.0)));
    assert_eq!(phase(JUMPER_BENCH_BESIDE_A_CURVED_WEDGE), Some([0, 0]));
}

#[test]
fn a_receptor_too_narrow_for_the_stud_still_votes_but_never_vouches_for_its_parts_mesh() {
    let bench = Bench::new();
    let bar_holder = SnapShape::new(
        CAP_FAR,
        false,
        None,
        &[FaceSection {
            code: ROUND,
            size: 4.0,
            length: 4.0,
        }],
    )
    .expect("a bar holder reads");
    let narrowed = |receptors: Vec<LatticeReceptor>| {
        receptors
            .into_iter()
            .map(|receptor| LatticeReceptor {
                shape: bar_holder.clone(),
                ..receptor
            })
            .collect()
    };

    assert_eq!(bench.lattice(&one("91501.dat")), Some(([0, 0], -24.0)));
    assert_eq!(
        bench.lattice_with(&one("91501.dat"), narrowed),
        Some(FRAMED_BY_ITS_ORIGIN)
    );
    assert_eq!(
        bench.lattice_with(&one("3069b.dat"), narrowed),
        Some(([10, 0], -8.0))
    );
}

#[test]
fn a_shipped_part_stands_only_on_the_table_where_its_receptorless_underside_covers_its_plan_and_its_studs_sit_off_the_plate_lattice_above_it(
) {
    let bench = Bench::new();
    let h = |ldu: i64| Exact::integer(ldu);
    let footings = [
        "3811.dat",
        "44336p01.dat",
        "30225b.dat",
        "3001.dat",
        "69958.dat",
        "99781.dat",
        "6019.dat",
        "44728.dat",
        "74746.dat",
        "3068b.dat",
    ]
    .map(|part| (part, bench.footing(part)));

    assert_eq!(
        footings,
        [
            ("3811.dat", TableFooting::TableOnly { phase: h(4) }),
            ("44336p01.dat", TableFooting::TableOnly { phase: h(4) }),
            ("30225b.dat", TableFooting::TableOnly { phase: h(4) }),
            ("3001.dat", TableFooting::StandsOnReceptors),
            ("69958.dat", TableFooting::StandsOnReceptors),
            ("99781.dat", TableFooting::PartlyFlat { phase: h(4) }),
            ("6019.dat", TableFooting::PartlyFlat { phase: h(2) }),
            ("44728.dat", TableFooting::OnPlateLattice),
            ("74746.dat", TableFooting::StandsOnReceptors),
            ("3068b.dat", TableFooting::NoUprightStuds),
        ]
    );
}

#[test]
fn a_receptor_frame_refused_by_a_part_drawn_into_the_studs_reports_each_stud_that_part_reaches_into(
) {
    let seating = Bench::new().seating(JUMPER_ROW_BESIDE_A_LOCKING_HINGE);
    let refused = seating
        .refused
        .iter()
        .find(|refused| refused.phase == [0, 0])
        .expect("the anti-studs' frame was tried and refused");
    assert!(!refused.intrusions.is_empty());
    for intrusion in &refused.intrusions {
        assert_eq!(intrusion.instance, HINGE_INDEX, "{intrusion:?}");
        assert!(intrusion.depth > 0.0, "{intrusion:?}");
    }
}

const MY_CAPPED_WALL_TURNED: &str =
    "0 My 1 x 6 x 5 wall turned half round, capped with a 1 x 6 plate
0 Name: my-capped-wall-turned.ldr
0 Author: lug-layout tests
1 4 0 0 0 -1 0 0 0 1 0 0 0 -1 3754.dat
1 15 0 -8 0 -1 0 0 0 1 0 0 0 -1 3666.dat
";

const MY_TWO_BRICK_PIER: &str = "0 My pier of two 1 x 2 x 5 bricks under a 2 x 2 plate
0 Name: my-two-brick-pier.ldr
0 Author: lug-layout tests
1 4 0 0 -10 1 0 0 0 1 0 0 0 1 2454.dat
1 4 0 0 10 1 0 0 0 1 0 0 0 1 2454.dat
1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3022.dat
";

#[test]
fn tall_bricks_whose_anti_studs_open_through_their_studs_stand_on_every_anti_stud_and_leave_those_under_open_studs_unenclosed(
) {
    let bench = Bench::new();
    let models = [
        ("2453.dat", one("2453.dat"), vec![0]),
        ("2453a.dat", one("2453a.dat"), vec![0]),
        ("2454.dat", one("2454.dat"), vec![0, 1]),
        ("3754.dat", one("3754.dat"), vec![1, 3, 5]),
        ("3755.dat", one("3755.dat"), vec![0, 2]),
        (
            "my two-brick pier",
            MY_TWO_BRICK_PIER.to_string(),
            vec![0, 1, 2, 3],
        ),
        (
            "my capped wall, turned",
            MY_CAPPED_WALL_TURNED.to_string(),
            vec![0, 2, 4],
        ),
    ];
    for (model, text, under_open_studs) in models {
        let StandingCells { cells, stands_on } = bench.standing_cells(&text);
        assert!(
            !stands_on.is_empty(),
            "{model}: its anti-studs are at its underside"
        );
        let anti_studs: BTreeSet<usize> = stands_on.iter().map(|&(_, cell)| cell).collect();
        let footprint: BTreeSet<usize> = cells.footprint.iter().copied().collect();
        assert_eq!(footprint, anti_studs, "{model}: footprint");
        let footing: BTreeSet<(usize, usize)> = cells
            .footing
            .instance
            .iter()
            .copied()
            .zip(cells.footing.cell.iter().copied())
            .collect();
        assert_eq!(
            footing, stands_on,
            "{model}: each part stands on its own anti-studs"
        );
        assert!(cells.flat.is_empty(), "{model}: hollow undersides");
        assert_eq!(
            cells.unenclosed, under_open_studs,
            "{model}: no part encloses the cells under its open studs on every ray"
        );
    }
}

const MY_FLOWER_BED: &str = "0 My flower bed: a bare flower stem and two with flowers, one turned
1 2 0 0 0 1 0 0 0 1 0 0 0 1 3741a.dat
1 2 40 0 0 1 0 0 0 1 0 0 0 1 3741ac01.dat
1 2 80 0 20 0 0 1 0 1 0 -1 0 0 3741ac01.dat
";
const STEM_UNDERSIDE_Y: f64 = -12.0;
const MY_BASEPLATE_WITH_A_STEM_BESIDE_IT: &str =
    "0 My baseplate with a flower stem on the table beside it
1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat
1 2 410 -8 10 1 0 0 0 1 0 0 0 1 3741a.dat
";
const BASEPLATE_TOP_Y: f64 = 0.0;

#[test]
fn flower_stems_whose_studs_sit_a_plate_and_a_half_up_rest_on_the_anti_studs_under_them_not_on_the_table_plane(
) {
    let bench = Bench::new();
    for (model, text) in [
        ("3741a.dat", one("3741a.dat")),
        ("3741ac01.dat", one("3741ac01.dat")),
        ("my flower bed", MY_FLOWER_BED.to_string()),
    ] {
        let StandingCells { cells, stands_on } = bench.standing_cells(&text);
        assert_eq!(cells.bottom_y, STEM_UNDERSIDE_Y, "{model}");
        let footing: BTreeSet<(usize, usize)> = cells
            .footing
            .instance
            .iter()
            .copied()
            .zip(cells.footing.cell.iter().copied())
            .collect();
        assert_eq!(
            footing, stands_on,
            "{model}: each stem stands on its anti-stud"
        );
    }
    let beside = bench
        .standing_cells(MY_BASEPLATE_WITH_A_STEM_BESIDE_IT)
        .cells;
    assert_eq!(
        beside.bottom_y, BASEPLATE_TOP_Y,
        "a baseplate at the underside still rests on the table plane with a stem beside it"
    );
}

#[test]
fn a_whole_minifig_seats_on_its_own_connectors_the_same_way_wherever_its_file_puts_its_origin() {
    let figure = section(
        "packages/import/test-data/4557-1.mpd",
        "4557 - minifig 1.ldr",
    );
    let bench = Bench::new();
    let origins = [
        (0.0, 0.0),
        (5.2707, 0.0),
        (0.3, -7.77),
        (13.5, 2.25),
        (-19.9996, 0.0004),
        (101.0625, -40.5),
    ];
    let seated: Vec<SeatedSummary> = origins
        .iter()
        .map(|(x, z)| {
            let text = format!(
                "0 FILE my-figure.ldr\n1 16 {x} 0 {z} 1 0 0 0 1 0 0 0 1 4557 - minifig 1.ldr\n{figure}"
            );
            bench.seated(&text, BakeOptions::default())
        })
        .collect();

    assert!(
        seated.iter().any(|summary| summary.exact.is_err()),
        "some origin is off the stud grid by its file alone"
    );
    let reference = seated[0].lattice.as_ref().expect("the figure seats");
    for (summary, origin) in seated.iter().zip(origins) {
        let lattice = summary
            .lattice
            .as_ref()
            .expect("the figure seats at every origin");
        assert_eq!(
            (
                lattice.phase_layer_votes,
                lattice.phase_layer_agreeing,
                lattice.phase_layer_y,
                summary.cells,
            ),
            (
                reference.phase_layer_votes,
                reference.phase_layer_agreeing,
                reference.phase_layer_y,
                seated[0].cells,
            ),
            "at {origin:?}"
        );
        for axis in [0, 2] {
            let size = lattice.aabb_max[axis] - lattice.aabb_min[axis];
            let reference_size = reference.aabb_max[axis] - reference.aabb_min[axis];
            assert!((size - reference_size).abs() <= 1e-9, "at {origin:?}");
        }
        assert!(
            on_phase(
                lattice.aabb_min[0] - reference.aabb_min[0] + f64::from(reference.phase[0]),
                lattice.phase[0]
            ) && on_phase(
                lattice.aabb_min[2] - reference.aabb_min[2] + f64::from(reference.phase[1]),
                lattice.phase[1]
            ),
            "the figure sits on its lattice as it does at the first origin, at {origin:?}"
        );
        assert!(lattice.seat_offset.iter().all(|offset| offset.abs() <= 0.5));
    }
}

#[test]
fn a_whole_model_on_two_phases_with_equal_votes_is_refused_not_seated_on_either() {
    let tied = "0 Two bricks a quarter stud apart\n1 4 0.3 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n1 1 5.3 0 40 1 0 0 0 1 0 0 0 1 3001.dat\n";
    let summary = Bench::new().seated(tied, BakeOptions::default());

    assert!(summary.exact.is_err());
    assert!(summary.lattice.is_err());
}

#[test]
fn the_open_freight_wagon_and_the_tanker_seat_by_their_own_studs_though_their_files_place_them_off_the_grid(
) {
    let bench = Bench::new();
    for set in ["10013-1", "10016-1"] {
        let text = fs::read_to_string(repo(&format!(".cache/omr/{set}.mpd")))
            .expect("the pinned OMR files are restored");
        let summary = bench.seated(&text, BakeOptions::default());
        assert!(
            summary.exact.is_err(),
            "{set} was refused by its file's origin"
        );
        let lattice = summary
            .lattice
            .as_ref()
            .unwrap_or_else(|error| panic!("{set}: {error}"));
        assert!(
            lattice.seat_offset.iter().all(|offset| offset.abs() <= 0.5)
                && lattice.seat_offset != [0.0, 0.0],
            "{set}: {:?}",
            lattice.seat_offset
        );
        assert!(summary.cells.is_some(), "{set} has cells on its seat frame");
    }
}

#[test]
fn a_part_that_takes_no_stud_is_framed_by_its_own_origin_and_a_base_that_takes_studs_seats_on_the_studs_it_takes(
) {
    let bench = Bench::new();
    for part in ["3742.dat", "2335.dat"] {
        let seating = bench.seating(&one(part));
        let lattice = seating.lattice.as_ref().expect("framed, not refused");
        assert!(lattice.framed, "{part}");
        assert_eq!(seating.issue(), None, "{part}");
    }

    let base = bench.seating(BASE_WITH_A_LOW_ARM);
    assert!(
        base.refused.iter().any(|refused| refused.phase == [10, 0]),
        "a full stud field under the arm refuses the base's frame"
    );
    let lattice = base.lattice.expect("seated on the studs its base takes");
    assert_eq!(
        (lattice.phase, lattice.phase_layer_y, lattice.framed),
        ([10, 0], 0.0, false)
    );
}

#[test]
fn a_model_whose_anti_studs_sit_a_quarter_ldu_off_the_studs_above_them_is_framed_by_the_anti_studs_it_stands_on(
) {
    let model = "0 Two 2 x 2 tiles, and a 2 x 2 plate lying on one a quarter LDU off it
1 15 0.25 0 0 1 0 0 0 1 0 0 0 1 3068b.dat
1 15 40.25 0 0 1 0 0 0 1 0 0 0 1 3068b.dat
1 4 40 -8 0 1 0 0 0 1 0 0 0 1 3022.dat
";
    let summary = Bench::new().seated(model, BakeOptions::default());

    assert!(
        summary.exact.is_ok(),
        "the plate's stud frames it by today's phases"
    );
    let lattice = summary.lattice.expect("its anti-studs frame it");
    assert!(
        (lattice.seat_offset[0] + 0.25).abs() < 1e-12 && lattice.seat_offset[1] == 0.0,
        "{:?}",
        lattice.seat_offset
    );
}

#[test]
fn new_style_minifig_legs_and_a_whole_figure_on_them_seat_on_both_foot_sockets_a_quarter_ldu_from_the_files_frame(
) {
    let bench = Bench::new().with_library_parts(&["73200bpn7.dat", "973.dat", "3626c.dat"]);
    let legs = bench.seated(&one("73200bpn7.dat"), BakeOptions::default());
    let figure = bench.seated(
        "0 A figure on new-style legs
1 14 0 -24 0 1 0 0 0 1 0 0 0 1 3626c.dat
1 1 0 0 0 1 0 0 0 1 0 0 0 1 973.dat
1 4 0 32 0 1 0 0 0 1 0 0 0 1 73200bpn7.dat
",
        BakeOptions::default(),
    );

    assert!(
        figure.exact.is_ok(),
        "the stud between the legs frames the figure by today's phases"
    );
    for (name, summary) in [("legs", &legs), ("figure", &figure)] {
        let lattice = summary.lattice.as_ref().expect("its feet seat it");
        assert_eq!(
            (
                lattice.seat_offset,
                lattice.phase_layer_votes,
                lattice.phase_layer_agreeing
            ),
            ([0.0, -0.25], 2, 2),
            "{name} stands on both foot sockets"
        );
        assert_eq!(lattice.phase_layer_y, lattice.aabb_min[1], "{name}");
    }
}

const MY_FIGURE_STATION: &str = "0 My figure station: a 6 x 6 plate and four bricks
1 2 0 0 0 1 0 0 0 1 0 0 0 1 3958.dat
1 4 -40 -24 -40 1 0 0 0 1 0 0 0 1 3003.dat
1 4 40 -24 -40 1 0 0 0 1 0 0 0 1 3003.dat
1 4 -40 -24 40 1 0 0 0 1 0 0 0 1 3003.dat
1 4 40 -24 40 1 0 0 0 1 0 0 0 1 3003.dat
";

fn figure_on_new_style_legs_at(z: &str) -> String {
    format!(
        "0 A figure on new-style legs where a user's layout puts it beside the station
1 14 0 -96 {z} 1 0 0 0 1 0 0 0 1 3626c.dat
1 1 0 -72 {z} 1 0 0 0 1 0 0 0 1 973.dat
1 4 0 -40 {z} 1 0 0 0 1 0 0 0 1 73200bpn7.dat
"
    )
}

#[test]
fn a_figure_on_new_style_legs_standing_on_a_stations_studs_in_a_users_layout_seats_as_the_station_does(
) {
    let bench = Bench::new().with_library_parts(&["73200bpn7.dat", "973.dat", "3626c.dat"]);
    let seat_offset = |text: &str| {
        bench
            .seated(text, BakeOptions::default())
            .lattice
            .expect("it seats")
            .seat_offset
    };

    assert_eq!(
        (
            seat_offset(MY_FIGURE_STATION),
            seat_offset(&figure_on_new_style_legs_at("11.25")),
        ),
        ([0.0, 0.0], [0.0, 0.0]),
        "the station, and the figure with its foot sockets on the station's studs"
    );
}

const OMR_FIGURE_WHOLE: &str = r#"0 R2 OMR whole minifig (off-grid origin)
0 Name: r2-omr-whole.ldr
0 Author: critic R2-03 from 4557-1 minifig 1
1 6 -5.2707 -96 0 0 0 -1 0 1 0 1 0 0 3901.dat
1 14 -5.2707 -96 0 0 0 -1 0 1 0 1 0 0 3626bp03.dat
1 1 -5.2707 -72 0 0 0 -1 0 1 0 1 0 0 973.dat
1 2 -5.2707 -40 0 0 0 -1 0 1 0 1 0 0 3815.dat
1 1 -5.2707 -64 15.5 0 0 -1 -0.17 0.99 0 0.99 0.17 0 3819.dat
1 1 -5.2707 -64 -15.5 0 0 -1 0.17 0.99 0 0.99 -0.17 0 3818.dat
1 14 4.7293 -46.13 23.66 0 -0.71 -0.71 -0.17 0.7 -0.7 0.99 0.12 -0.12 3820.dat
1 14 4.7293 -46.13 -23.66 0 -0.71 -0.71 0.17 0.7 -0.7 0.99 -0.12 0.12 3820.dat
1 2 -5.2707 -28 0 0 0 -1 0 1 0 1 0 0 3817.dat
1 2 -5.2707 -28 0 0 0 -1 0 1 0 1 0 0 3816.dat
"#;

const OMR_FIGURE_LEGS: &str = r#"0 R2 OMR legs (off-grid origin)
0 Name: r2-omr-legs.ldr
0 Author: critic R2-03
1 2 -5.2707 -40 0 0 0 -1 0 1 0 1 0 0 3815.dat
1 2 -5.2707 -28 0 0 0 -1 0 1 0 1 0 0 3817.dat
1 2 -5.2707 -28 0 0 0 -1 0 1 0 1 0 0 3816.dat
"#;

const OMR_FIGURE_HEAD: &str = r#"0 R2 OMR head with hair (off-grid origin)
0 Name: r2-omr-head.ldr
0 Author: critic R2-03
1 6 -5.2707 -96 0 0 0 -1 0 1 0 1 0 0 3901.dat
1 14 -5.2707 -96 0 0 0 -1 0 1 0 1 0 0 3626bp03.dat
"#;

#[test]
fn a_real_omr_figure_seats_whole_and_by_its_legs_and_head_alone_where_its_file_puts_it_off_the_grid(
) {
    let bench = Bench::new();
    let seated = |text: &str| {
        let summary = bench.seated(text, BakeOptions::default());
        assert!(summary.exact.is_err(), "the file's origin is off the grid");
        let lattice = summary.lattice.expect("it seats");
        assert!(
            (lattice.seat_offset[0] - 0.2707).abs() <= 1e-9 && lattice.seat_offset[1] == 0.0,
            "{:?}",
            lattice.seat_offset
        );
        (
            lattice.phase,
            lattice.phase_layer_votes,
            lattice.phase_layer_agreeing,
        )
    };

    let on_both_feet = ([16, 10], 2, 2);
    assert_eq!(seated(OMR_FIGURE_WHOLE), on_both_feet, "the whole figure");
    assert_eq!(seated(OMR_FIGURE_LEGS), on_both_feet, "its legs alone");
    assert_eq!(
        seated(OMR_FIGURE_HEAD),
        ([15, 0], 1, 1),
        "its head alone, by its stud"
    );
}

const LEG_OFF_THE_GRID: &str = "0 Custom leg its file puts off the grid, its foot taking a stud
1 2 -5.2707 0 0 1 0 0 0 1 0 0 0 1 3816.dat
";

#[test]
fn a_model_whose_receptors_take_studs_is_not_framed_by_its_origin_where_its_file_puts_them_off_the_grid(
) {
    let seating = Bench::new().seating(LEG_OFF_THE_GRID);
    assert!(
        seating.lattice.is_err(),
        "framed where its file puts it: {:?}",
        seating.lattice
    );
}

#[test]
fn a_model_whose_train_wheels_dip_below_its_track_rests_on_its_lowest_point() {
    let track = "0 main\n1 7 0 -24 800 1 0 0 0 1 0 0 0 1 3241ac04.dat\n1 7 -800 -24 0 0 0 -1 0 1 0 1 0 0 3241ac04.dat\n1 7 0 -24 -800 -1 0 0 0 1 0 0 0 -1 3241ac04.dat\n1 7 800 -24 0 0 0 1 0 1 0 -1 0 0 3241ac04.dat\n";
    let wheeled = format!("{track}1 0 0 -36 0 1 0 0 0 1 0 0 0 1 4180c02.dat\n");
    let bench = Bench::new().with_library_parts(&["3241ac04.dat", "4180c02.dat"]);
    let ring = bench.standing_cells(&wheeled);
    let wheel_only = bench.standing_cells(
        "0 wheel\n1 0 0 -36 800 1 0 0 0 1 0 0 0 1 4180c02.dat\n1 4 0 -60 800 1 0 0 0 1 0 0 0 1 3001.dat\n",
    );
    assert_eq!(ring.cells.bottom_y, -2.0);
    assert_eq!(wheel_only.cells.bottom_y, -2.0);
}

const FILE_CLEAR: u32 = 0x0800_0000;

#[test]
fn tiles_legs_and_torsos_of_a_users_file_stand_on_every_anti_stud_at_their_underside() {
    let bench = Bench::new();
    for (part, anti_studs) in [
        ("2412b.dat", 2),
        ("98138.dat", 1),
        ("3816b.dat", 1),
        ("3817b.dat", 1),
        ("3815c01.dat", 2),
        ("973.dat", 2),
        ("4070.dat", 1),
    ] {
        for colour in [7, FILE_CLEAR] {
            let text = format!(
                "0 My own part\n0 Name: my-part.ldr\n1 {colour} 0 0 0 1 0 0 0 1 0 0 0 1 {part}\n"
            );
            let StandingCells { cells, stands_on } = bench.standing_cells(&text);
            assert_eq!(
                stands_on.len(),
                anti_studs,
                "{part} in {colour}: its own anti-studs"
            );
            let footprint: BTreeSet<usize> = cells.footprint.iter().copied().collect();
            let receptors: BTreeSet<usize> = stands_on.iter().map(|&(_, cell)| cell).collect();
            assert_eq!(footprint, receptors, "{part} in {colour}: footprint");
            let footing: BTreeSet<(usize, usize)> = cells
                .footing
                .instance
                .iter()
                .copied()
                .zip(cells.footing.cell.iter().copied())
                .collect();
            assert_eq!(footing, stands_on, "{part} in {colour}: footing");
            assert!(
                cells.flat.is_empty(),
                "{part} in {colour}: hollow underside"
            );
        }
    }
}

#[test]
fn a_users_model_of_several_tiles_stands_only_on_the_anti_studs_at_its_underside() {
    let bench = Bench::new();
    for (name, text) in [
        (
            "as written",
            "0 My tile mosaic
1 4 0 0 0 1 0 0 0 1 0 0 0 1 2412b.dat
1 47 0 0 20 1 0 0 0 1 0 0 0 1 2412b.dat
1 1 30 0 0 1 0 0 0 1 0 0 0 1 98138.dat
1 2 0 -8 0 1 0 0 0 1 0 0 0 1 2412b.dat
",
        ),
        (
            "turned",
            "0 My tile mosaic, turned
1 4 40 0 -20 0 0 1 0 1 0 -1 0 0 2412b.dat
1 47 60 0 -20 0 0 1 0 1 0 -1 0 0 2412b.dat
1 1 40 0 -50 0 0 1 0 1 0 -1 0 0 98138.dat
1 2 40 -8 -20 0 0 1 0 1 0 -1 0 0 2412b.dat
",
        ),
    ] {
        let StandingCells { cells, stands_on } = bench.standing_cells(text);
        assert_eq!(stands_on.len(), 5, "{name}");
        let footing: BTreeSet<(usize, usize)> = cells
            .footing
            .instance
            .iter()
            .copied()
            .zip(cells.footing.cell.iter().copied())
            .collect();
        assert_eq!(footing, stands_on, "{name}: footing");
        let footprint: BTreeSet<usize> = cells.footprint.iter().copied().collect();
        let receptors: BTreeSet<usize> = stands_on.iter().map(|&(_, cell)| cell).collect();
        assert_eq!(footprint.len(), 5, "{name}");
        assert_eq!(footprint, receptors, "{name}: footprint");
        assert_eq!(
            cells.unenclosed.iter().copied().collect::<BTreeSet<_>>(),
            footprint,
            "{name}: open undersides"
        );
        assert!(cells.flat.is_empty(), "{name}");
    }
}
