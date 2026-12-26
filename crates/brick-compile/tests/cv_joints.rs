mod common;

use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use brick_connect::{
    mating_faces, Gender, Mate, MatingFace, SnapShape, Source, Status, CAP_DIRECTED, SPHERE,
};
use brick_extract::{
    ConnectorExtractor, GeometryCopy, InferredFeatures, PrimitiveConnectors, PrimitiveTable,
    SectionVocabulary, ShadowPatches, ShadowSnaps,
};
use brick_ldraw::library::{resolve_reference, Lod};
use brick_ldraw::model::bake_model;
use brick_math::identify::sixteenths;
use common::{fixture_library, library_at, restored_library, MemoryLibrary};
use serde_json::Value;

const SEATED: i32 = 0;
const CV_MALE_SHADOW: &str = "0 !LDCAD SNAP_CLEAR\n0 !LDCAD SNAP_GEN [group=nudge2] [gender=M] [bounding=sph 10]\n0 !LDCAD SNAP_CYL [gender=F] [caps=one] [secs=A 6 70] [pos=0 0 90] [ori=1 0 0 0 0 -1 0 1 0]\n";

fn repo(path: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../..")
        .join(path)
}

fn pipeline_json(file: &str) -> Value {
    let path = repo("tools/asset-pipeline").join(file);
    serde_json::from_slice(&fs::read(&path).expect("pipeline input is readable"))
        .expect("pipeline input is JSON")
}

fn users_cv_joints() -> String {
    fs::read_to_string(repo("packages/test-fixtures/user-files/my-cv-joints.mpd"))
        .expect("the user's file is readable")
}

fn library_with_users_parts() -> MemoryLibrary {
    let mut library = fixture_library();
    let source = users_cv_joints();
    let mut current: Option<String> = None;
    for line in source.lines() {
        if let Some(name) = line.strip_prefix("0 FILE ") {
            let name = name.trim().replace('\\', "/").to_lowercase();
            current = name.ends_with(".dat").then(|| format!("parts/{name}"));
            if let Some(path) = &current {
                library.0.insert(path.clone(), String::new());
            }
        } else if line.starts_with("0 NOFILE") {
            current = None;
        } else if let Some(path) = &current {
            let text = library.0.get_mut(path).expect("an embedded part");
            text.push_str(line);
            text.push('\n');
        }
    }
    library
}

fn shadow_library() -> MemoryLibrary {
    let mut shadow = restored_library("ldcad-shadow-bundle");
    let mirror = fs::read_dir(repo(".cache"))
        .expect("pinned inputs are restored")
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .find(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with("ldcad-shadow-library"))
        });
    let declared = match mirror {
        Some(root) => fs::read_to_string(root.join("parts/77590.dat")).expect("77590's shadow"),
        None => CV_MALE_SHADOW.to_string(),
    };
    shadow.0.insert("parts/77590.dat".to_string(), declared);
    shadow
}

struct Inputs {
    library: MemoryLibrary,
    shadow: MemoryLibrary,
    patches: MemoryLibrary,
    verified: HashSet<String>,
    copies: Vec<GeometryCopy>,
}

impl Inputs {
    fn committed() -> Inputs {
        Inputs {
            library: library_with_users_parts(),
            shadow: shadow_library(),
            patches: library_at(&repo("tools/asset-pipeline/shadow-patches")),
            verified: HashSet::new(),
            copies: GeometryCopy::of_manifest(
                &serde_json::from_str(
                    &fs::read_to_string(repo("tools/asset-pipeline/shadow-patches/manifest.json"))
                        .expect("the shadow patch manifest"),
                )
                .expect("the shadow patch manifest parses"),
            ),
        }
    }

    fn upstream() -> Inputs {
        Inputs {
            patches: MemoryLibrary(HashMap::new()),
            copies: Vec::new(),
            ..Inputs::committed()
        }
    }

    fn spheres(&self, path: &str) -> Vec<MatingFace> {
        let probe = pipeline_json("inferred-connectors.json")["cavityProbe"]
            .as_str()
            .expect("a cavity probe")
            .to_string();
        let mut extractor = ConnectorExtractor::new(
            ShadowSnaps::new(&self.library, &self.shadow).patched(ShadowPatches {
                files: &self.patches,
                verified: &self.verified,
                copies: &self.copies,
            }),
            PrimitiveConnectors::new(
                &self.library,
                PrimitiveTable::from_json(&pipeline_json("primitive-connectors.json"))
                    .expect("the primitive table parses"),
            ),
            InferredFeatures::new(
                &self.library,
                SectionVocabulary::from_json(&pipeline_json("section-vocabulary.json"))
                    .expect("the vocabulary parses"),
                &probe,
            )
            .expect("the probe measures"),
        );
        extractor
            .extract(path)
            .connectors
            .iter()
            .filter_map(|connector| mating_faces(connector).ok())
            .flatten()
            .filter(|face| face.sections.iter().any(|section| section.code == SPHERE))
            .collect()
    }
}

#[test]
fn the_eight_millimetre_cv_joints_read_as_measured_ball_joints() {
    let upstream = Inputs::upstream();
    let committed = Inputs::committed();
    let read = |inputs: &Inputs, part: &str| {
        inputs
            .spheres(&format!("parts/{part}.dat"))
            .into_iter()
            .map(|face| {
                (
                    face.gender,
                    face.origin,
                    face.sections[0].size,
                    face.group,
                    face.source,
                    face.status,
                )
            })
            .collect::<Vec<_>>()
    };
    let nudge = Some("nudge2".to_string());
    assert_eq!(
        read(&upstream, "77590"),
        vec![(
            Gender::Male,
            [0.0, 0.0, 0.0],
            10.0,
            nudge.clone(),
            Source::Shadow,
            Status::Verified
        )]
    );
    assert_eq!(
        read(&committed, "77590"),
        vec![(
            Gender::Male,
            [0.0, 0.0, 0.0],
            10.0,
            nudge.clone(),
            Source::Shadow,
            Status::Verified
        )]
    );
    for (part, gender) in [
        ("4192", Gender::Female),
        ("52730", Gender::Female),
        ("u9477", Gender::Female),
        ("52731", Gender::Male),
    ] {
        assert_eq!(read(&upstream, part), vec![], "{part}");
        assert_eq!(
            read(&committed, part),
            vec![(
                gender,
                [0.0, 0.0, 0.0],
                10.0,
                nudge.clone(),
                Source::Patch,
                Status::Unverified
            )],
            "{part}"
        );
    }
}

fn cv_joints(inputs: &Inputs, source: &str) -> BTreeSet<(usize, usize)> {
    let model = bake_model(source).expect("the user's model bakes");
    let placed: Vec<Vec<MatingFace>> = model
        .instances
        .iter()
        .map(|instance| {
            let path = resolve_reference(&inputs.library, Lod::Standard, &instance.part)
                .expect("the part is pinned");
            inputs.spheres(&path)
        })
        .collect();
    let mut joined = BTreeSet::new();
    for (m, males) in placed.iter().enumerate() {
        for (f, females) in placed.iter().enumerate().filter(|(f, _)| *f != m) {
            for male in males.iter().filter(|face| face.gender == Gender::Male) {
                for female in females.iter().filter(|face| face.gender == Gender::Female) {
                    let male_at = model.instances[m].matrix.apply(male.origin).map(sixteenths);
                    let female_at = model.instances[f]
                        .matrix
                        .apply(female.origin)
                        .map(sixteenths);
                    let male_shape = SnapShape::of_face(male).expect("the ball reads");
                    let female_shape = SnapShape::of_face(female).expect("the socket reads");
                    if male_at == female_at
                        && Mate::new(&male_shape, &female_shape)
                            .offsets()
                            .contains(SEATED)
                    {
                        joined.insert((m, f));
                    }
                }
            }
        }
    }
    joined
}

#[test]
fn measured_cv_joint_sockets_and_balls_turn_freely() {
    let committed = Inputs::committed();
    for part in ["4192", "52730", "u9477", "52731"] {
        let free: Vec<bool> = committed
            .spheres(&format!("parts/{part}.dat"))
            .iter()
            .map(|face| face.caps & CAP_DIRECTED == 0)
            .collect();
        assert_eq!(free, vec![true], "{part}");
    }
}

#[test]
fn a_users_own_cv_joints_connect_their_balls_into_their_sockets() {
    let source = users_cv_joints();
    assert_eq!(cv_joints(&Inputs::upstream(), &source), BTreeSet::new());
    assert_eq!(
        cv_joints(&Inputs::committed(), &source),
        BTreeSet::from([(0, 1), (2, 3), (4, 5)])
    );
}
