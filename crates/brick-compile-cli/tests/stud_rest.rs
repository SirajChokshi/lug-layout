use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use brick_compile::{compile_part, CompileOptions};
use brick_compile_cli::layout_inputs::{model_faces, part_faces};
use brick_connect::{Gender as SnapGender, SnapShape};
use brick_layout::bodies::{Body, BodyWorld};
use brick_layout::edit_checks::{EditChecks, EditWorlds, NoJoints};
use brick_layout::rest::RestFaces;
use brick_layout::solver::{ConnectionSolver, FamilyKind, Placed, SolverConnector};
use brick_layout::stud_clearance::{BodyConnectors, StudSolids};
use brick_layout::support::{SupportChains, SupportVerdict};
use brick_layout::technic_fit::TechnicSet;
use brick_layout::turn::QuarterTurn;
use brick_layout::volume::{CellParts, LocalVolumes, VolumePose};
use brick_layout::{Gender, LatticePose, PartKey};
use brick_ldraw::library::Library;
use brick_ldraw::model::{bake_model, mpd_sections};
use brick_math::affine::Affine;
use brick_math::units::{PLATE_LDU, STUD_LDU};
use brick_solid::cover::{
    model_cover, CellLattice, CoverInstance, CoverShard, Opacity, PartSolid, EMPTY_COLUMN,
};
use brick_solid::cover::{BOX_BOTTOM, BOX_TOP, BOX_X0, BOX_X1, BOX_Z0, BOX_Z1, PART_BOX_INTS};
use brick_solid::stud_fit::StudShape;

const FIXTURE: &str = "packages/test-fixtures/user-files/my-stacked-yard.mpd";
fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

struct PinnedLibrary(HashMap<String, String>);

impl PinnedLibrary {
    fn load() -> Self {
        let dir = root().join(".cache/ldraw");
        let mut files = HashMap::new();
        let mut pending = vec![dir.clone()];
        while let Some(folder) = pending.pop() {
            for entry in fs::read_dir(&folder).expect("the pinned library is restored") {
                let path = entry.expect("a library entry").path();
                if path.is_dir() {
                    pending.push(path);
                } else if path.extension().is_some_and(|ext| ext == "dat") {
                    let name = path
                        .strip_prefix(&dir)
                        .expect("inside the library")
                        .to_string_lossy()
                        .replace('\\', "/")
                        .to_lowercase();
                    files.insert(name, fs::read_to_string(&path).unwrap_or_default());
                }
            }
        }
        Self(files)
    }
}

impl Library for PinnedLibrary {
    fn source(&self, path: &str) -> Option<&str> {
        self.0.get(path).map(String::as_str)
    }
}

struct Piece {
    name: String,
    connectors: Vec<SolverConnector>,
    volumes: LocalVolumes,
    pose: LatticePose,
}

struct Compiled {
    solids: Vec<PartSolid>,
    studs: Vec<Vec<Affine>>,
    slot_of: BTreeMap<String, usize>,
}

impl Compiled {
    fn slot(&mut self, library: &PinnedLibrary, part: &str) -> usize {
        if let Some(&slot) = self.slot_of.get(part) {
            return slot;
        }
        let options = CompileOptions {
            stud_primitives: vec!["stud.dat".to_string(), "stud2.dat".to_string()],
            ..CompileOptions::default()
        };
        let compiled = compile_part(library, part, &options).expect("the pinned part compiles");
        self.solids.push(PartSolid::from_mesh(&compiled.mesh));
        self.studs
            .push(compiled.studs.iter().map(|stud| stud.matrix).collect());
        self.slot_of.insert(part.to_string(), self.solids.len() - 1);
        self.solids.len() - 1
    }
}

fn baked_volumes(library: &PinnedLibrary, compiled: &mut Compiled, source: &str) -> LocalVolumes {
    let model = bake_model(source).expect("the piece bakes");
    let slots: Vec<usize> = model
        .instances
        .iter()
        .map(|instance| compiled.slot(library, &instance.part.to_lowercase()))
        .collect();
    let instances: Vec<CoverInstance> = model
        .instances
        .iter()
        .zip(&slots)
        .map(|(instance, &part)| CoverInstance {
            matrix: &instance.matrix,
            color: instance.color,
            part,
            studs: &compiled.studs[part],
        })
        .collect();
    let first = instances
        .iter()
        .find(|instance| !instance.studs.is_empty())
        .expect("the piece has studs");
    let stud = first.matrix.then(&first.studs[0]);
    let lattice = CellLattice::phased(
        [stud.m[3], stud.m[11]].map(|at| at.rem_euclid(f64::from(STUD_LDU)) as u32),
        stud.m[7],
    );
    let cells = model_cover(
        &instances,
        &compiled.solids,
        &Opacity::new([]),
        Some(lattice),
        StudShape {
            height: 4.0,
            radius: 6.0,
            inscribed_radius: 6.0,
        },
        CoverShard::WHOLE,
        table_depth(),
    )
    .expect("the piece's cover is allocated")
    .cells
    .expect("a lattice phase gives cells");
    let origin = cells.origin.map(|at| (at / f64::from(STUD_LDU)) as i32);
    let count = cells.width * cells.depth;
    let mut start = vec![0u32; count + 1];
    for &cell in &cells.part_cells.cell {
        start[cell as usize + 1] += 1;
    }
    for c in 0..count {
        start[c + 1] += start[c];
    }
    let boxes = cells.part_cells.boxes.as_chunks::<PART_BOX_INTS>().0;
    let parts = CellParts {
        start,
        instance: cells
            .part_cells
            .instance
            .iter()
            .map(|&i| i as i32)
            .collect(),
        cell_box: boxes
            .iter()
            .map(|b| [b[BOX_X0], b[BOX_Z0], b[BOX_X1], b[BOX_Z1]])
            .collect(),
        height_box: boxes.iter().map(|b| [b[BOX_BOTTOM], b[BOX_TOP]]).collect(),
        ..CellParts::default()
    };
    let mut volumes = LocalVolumes {
        cell_x: Vec::new(),
        cell_z: Vec::new(),
        bottom_ldu: Vec::new(),
        top_ldu: Vec::new(),
        parts_at: Vec::new(),
        parts: Rc::new(parts),
        turn: 0,
        sixteenths_up: 0,
    };
    for c in 0..count {
        if cells.column_top[c] == EMPTY_COLUMN {
            continue;
        }
        volumes.cell_x.push(origin[0] + (c % cells.width) as i32);
        volumes.cell_z.push(origin[1] + (c / cells.width) as i32);
        volumes.bottom_ldu.push(cells.column_bottom[c] * PLATE_LDU);
        volumes.top_ldu.push(cells.column_top[c] * PLATE_LDU);
        volumes.parts_at.push(c as i32);
    }
    volumes
}

fn table_depth() -> f64 {
    let path = root().join("docs/verified-facts/geometry.json");
    let geometry: serde_json::Value =
        serde_json::from_slice(&fs::read(path).expect("geometry facts are readable"))
            .expect("geometry facts are JSON");
    geometry["tablePlane"]["depthBelowTopLdu"]
        .as_f64()
        .expect("geometry facts record the table plane depth")
}

fn piece(
    library: &PinnedLibrary,
    compiled: &mut Compiled,
    shapes: &mut Vec<SnapShape>,
    name: &str,
    source: &str,
    pose: LatticePose,
) -> Piece {
    let model = bake_model(source).expect("the piece bakes");
    let parts: BTreeSet<String> = model
        .instances
        .iter()
        .map(|instance| instance.part.to_lowercase())
        .collect();
    let faces = model_faces(
        source,
        &part_faces(&root(), parts.iter().map(String::as_str)).expect("the pinned parts extract"),
    )
    .expect("the piece's faces place exactly");
    let connectors = faces
        .iter()
        .filter_map(|face| {
            let at = face.sixteenths?;
            let direction = face.direction?;
            shapes.push(SnapShape::of_face(face).expect("the face's shape reads"));
            Some(SolverConnector {
                origin: at,
                axis: direction,
                gender: match face.gender {
                    SnapGender::Male => Gender::Male,
                    SnapGender::Female => Gender::Female,
                },
                source: 1,
                status: 0,
                instance: 0,
                shape: (shapes.len() - 1) as u16,
            })
        })
        .collect();
    Piece {
        name: name.to_string(),
        connectors,
        volumes: baked_volumes(library, compiled, source),
        pose,
    }
}

fn yard(library: &PinnedLibrary) -> (Vec<Piece>, Vec<SnapShape>) {
    let source = fs::read_to_string(root().join(FIXTURE)).expect("the builder's yard exists");
    let sections: HashMap<String, String> = mpd_sections(&source)
        .into_iter()
        .map(|(name, body)| (name.to_lowercase(), body))
        .collect();
    let main = sections
        .get("my-stacked-yard.mpd")
        .expect("the yard's main file");
    let mut compiled = Compiled {
        solids: Vec::new(),
        studs: Vec::new(),
        slot_of: BTreeMap::new(),
    };
    let mut shapes = Vec::new();
    let pieces = main
        .lines()
        .filter_map(|line| {
            let words: Vec<&str> = line.split_whitespace().collect();
            (words.len() == 15 && words[0] == "1").then_some(words)
        })
        .map(|words| {
            let number = |k: usize| words[k].parse::<f64>().expect("a placement number");
            let turn = if number(7) == 1.0 {
                QuarterTurn::R90
            } else {
                QuarterTurn::R0
            };
            let pose = LatticePose::new(
                number(2) as i32,
                number(4) as i32,
                (-number(3) as i32) / PLATE_LDU,
                turn,
            );
            let body = sections
                .get(&words[14].to_lowercase())
                .expect("each piece has its file");
            piece(library, &mut compiled, &mut shapes, words[14], body, pose)
        })
        .collect();
    (pieces, shapes)
}

fn verdicts(
    pieces: &[Piece],
    shapes: &[SnapShape],
    removed: Option<&str>,
) -> BTreeMap<String, SupportVerdict> {
    let mut solver = ConnectionSolver::new(&[FamilyKind::Studs, FamilyKind::Sparse]);
    let mut bodies = BodyWorld::default();
    bodies.name_item(0, &[]);
    let mut asked = Vec::new();
    for (k, piece) in pieces.iter().enumerate() {
        if Some(piece.name.as_str()) == removed {
            continue;
        }
        let owner = k as i32 + 1;
        let key = PartKey(k as u64 + 1);
        solver
            .load(
                key,
                &piece.connectors,
                &[0, piece.connectors.len() as u32],
                false,
                shapes,
            )
            .expect("the piece's connectors load");
        solver
            .insert(Placed {
                owner,
                part: key,
                pose: piece.pose,
            })
            .expect("the piece places");
        bodies
            .load_volumes(key.0, piece.volumes.clone())
            .expect("the piece's volumes load");
        bodies
            .load_body(
                key.0,
                Body {
                    volumes: key.0,
                    boxes: Vec::new(),
                    technic: TechnicSet {
                        feature_start: vec![0],
                        ..TechnicSet::default()
                    },
                    studs: StudSolids {
                        line_start: vec![0],
                        ..StudSolids::default()
                    },
                    connectors: BodyConnectors::new(Vec::new()),
                },
            )
            .expect("the piece's body loads");
        bodies
            .add(
                owner,
                key.0,
                VolumePose {
                    x: piece.pose.x,
                    z: piece.pose.z,
                    y_plates: piece.pose.y_plates,
                    rot: piece.pose.turn.index(),
                },
                0,
            )
            .expect("the piece's body places");
        asked.push((owner, piece.pose.y_plates == 0));
    }
    let mut rests = RestFaces::default();
    let mut joints = NoJoints;
    let mut chains = SupportChains::default();
    let mut checks = EditChecks::default();
    checks
        .support(
            &mut EditWorlds {
                solver: &mut solver,
                rests: &mut rests,
                bodies: &bodies,
                joints: &mut joints,
                shapes: &[],
            },
            &mut chains,
            &asked,
            &mut Vec::new(),
        )
        .expect("support is answered");
    let mut settled = Vec::new();
    chains.settle(&mut settled);
    settled
        .chunks(2)
        .map(|pair| {
            let verdict = match pair[1] {
                0 => SupportVerdict::Held,
                1 => SupportVerdict::NotHeld,
                _ => SupportVerdict::HeldByUnheld,
            };
            (pieces[pair[0] as usize - 1].name.clone(), verdict)
        })
        .collect()
}

#[test]
fn a_builders_yard_holds_every_baseplate_lying_on_the_stud_tops_below_it() {
    let library = PinnedLibrary::load();
    let (pieces, shapes) = yard(&library);
    let held = verdicts(&pieces, &shapes, None);
    for name in [
        "Lower.ldr",
        "Upper.ldr",
        "Turned.ldr",
        "Offset.ldr",
        "LowerDeck.ldr",
    ] {
        assert_eq!(held[name], SupportVerdict::Held, "{name}");
    }
    assert_eq!(held["Floating.ldr"], SupportVerdict::NotHeld);

    let without_lower = verdicts(&pieces, &shapes, Some("Lower.ldr"));
    for name in ["Upper.ldr", "Turned.ldr", "Offset.ldr"] {
        assert_eq!(without_lower[name], SupportVerdict::NotHeld, "{name}");
    }
}
