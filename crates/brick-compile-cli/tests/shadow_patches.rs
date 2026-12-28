use std::collections::HashSet;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use brick_compile_cli::LazyLibrary;
use brick_connect::{mating_faces, Gender};
use brick_extract::{ShadowPatches, ShadowSnaps};
use serde_json::{json, Value};

const MALE_UNDERSIDE: &str =
    "0 !LDCAD SNAP_CYL [gender=M] [caps=one] [secs=S 6 4] [pos=0 24 0] [grid=C 2 1 20 0]";
const FEMALE_UNDERSIDE: &str =
    "0 !LDCAD SNAP_CYL [gender=F] [caps=one] [secs=S 6 4] [pos=0 24 0] [grid=C 2 1 20 0]";
const HOLLOW: &str =
    "0 Custom Hollow Slope\n0 BFC CERTIFY CCW\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 3048a.dat\n";
const PLUG: &str = "1 16 10 20 0 6 0 0 0 4 0 0 0 6 box5.dat\n";

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

struct Scenario {
    root: PathBuf,
}

impl Scenario {
    fn new(name: &str) -> Self {
        Scenario::linking(name, |_| true)
    }

    fn linking(name: &str, keep: impl Fn(&str) -> bool) -> Self {
        let root =
            std::env::temp_dir().join(format!("shadow-patches-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let pinned = repo().join(".cache/ldraw");
        let parts = root.join("ldraw/parts");
        fs::create_dir_all(&parts).expect("scratch parts folder");
        symlink(pinned.join("p"), root.join("ldraw/p")).expect("link primitives");
        for entry in fs::read_dir(pinned.join("parts")).expect(
            "pinned inputs are restored; run `pnpm --filter @brr/asset-pipeline restore-ldraw`",
        ) {
            let entry = entry.expect("readable entry");
            if keep(&entry.file_name().to_string_lossy()) {
                symlink(entry.path(), parts.join(entry.file_name())).expect("link part");
            }
        }
        fs::create_dir_all(root.join("shadow/parts")).expect("scratch shadow folder");
        fs::create_dir_all(root.join("patches/parts")).expect("scratch patches folder");
        Scenario { root }
    }

    fn part(&self, name: &str, geometry: &str, upstream: &str) -> &Self {
        fs::write(self.root.join(format!("ldraw/parts/{name}.dat")), geometry).expect("part");
        fs::write(
            self.root.join(format!("shadow/parts/{name}.dat")),
            format!("{upstream}\n"),
        )
        .expect("upstream shadow");
        self
    }

    fn manifest(&self, patches: Value, refusals: Value) -> &Self {
        let manifest = json!({ "ldraw": {}, "patches": patches, "refusals": refusals });
        fs::write(
            self.root.join("patches/manifest.json"),
            serde_json::to_string_pretty(&manifest).expect("manifest json"),
        )
        .expect("manifest");
        self
    }

    fn run(&self) -> Output {
        self.run_with(&[])
    }

    fn run_with(&self, extra: &[&str]) -> Output {
        let tool = repo().join("tools/asset-pipeline");
        Command::new(env!("CARGO_BIN_EXE_shadow-patches"))
            .arg("--ldraw")
            .arg(self.root.join("ldraw"))
            .arg("--shadow")
            .arg(self.root.join("shadow"))
            .arg("--patches")
            .arg(self.root.join("patches"))
            .arg("--lock")
            .arg(tool.join("ldraw.lock.json"))
            .arg("--vocabulary")
            .arg(tool.join("section-vocabulary.json"))
            .arg("--inferred")
            .arg(tool.join("inferred-connectors.json"))
            .arg("--primitives")
            .arg(tool.join("primitive-connectors.json"))
            .args(extra)
            .output()
            .expect("shadow-patches runs")
    }

    fn written(&self, path: &str) -> String {
        fs::read_to_string(self.root.join("patches").join(path)).expect("written file")
    }
}

impl Drop for Scenario {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn drawn_entry(part: &str) -> Value {
    json!({ "added": "2026-12-04", "feature": "drawnReceptors", "part": part, "status": "unverified" })
}

fn gender_entry(part: &str) -> Value {
    json!({ "added": "2026-11-18", "feature": "measuredGender", "part": part, "snap": 0, "status": "unverified" })
}

fn refusal(part: &str) -> Value {
    json!({ "added": "2026-11-18", "feature": "measuredGender", "part": part, "snap": 0 })
}

fn failure(output: &Output) -> String {
    assert!(!output.status.success(), "the run should fail");
    String::from_utf8_lossy(&output.stderr).into_owned()
}

#[test]
fn a_male_over_an_open_receptor_is_patched_female_and_cannot_be_recorded_as_a_refusal() {
    let patched = Scenario::new("patched");
    patched
        .part("hollow", HOLLOW, MALE_UNDERSIDE)
        .manifest(json!([gender_entry("hollow")]), json!([]));
    let output = patched.run();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let text = patched.written("parts/hollow.dat");
    assert!(text.contains(&format!("0 !LDCAD SNAP_CLEAR\n{FEMALE_UNDERSIDE}\n")));
    assert!(!text.contains("[gender=M]"));

    let refused = Scenario::new("refused-hollow");
    refused
        .part("hollow", HOLLOW, MALE_UNDERSIDE)
        .manifest(json!([]), json!([refusal("hollow")]));
    assert!(failure(&refused.run()).contains("now measures as a male its geometry contradicts"));
}

#[test]
fn a_male_its_geometry_matches_is_refused_and_cannot_be_patched() {
    let plugged = Scenario::new("plugged");
    plugged
        .part("plugged", &format!("{HOLLOW}{PLUG}"), MALE_UNDERSIDE)
        .manifest(json!([]), json!([refusal("plugged")]));
    let output = plugged.run();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let manifest: Value =
        serde_json::from_str(&plugged.written("manifest.json")).expect("manifest json");
    assert_eq!(
        manifest["refusals"][0]["measured"]["reason"],
        "parts/plugged.dat: snap 0's female counterpart isn't an open receptor, so its geometry doesn't contradict the male"
    );
    assert_eq!(
        manifest["refusals"][0]["upstream"]["snaps"],
        json!([MALE_UNDERSIDE])
    );

    let patched = Scenario::new("patched-plugged");
    patched
        .part("plugged", &format!("{HOLLOW}{PLUG}"), MALE_UNDERSIDE)
        .manifest(json!([gender_entry("plugged")]), json!([]));
    assert!(failure(&patched.run()).contains("isn't an open receptor"));
}

#[test]
fn a_patch_file_left_behind_after_its_manifest_entry_is_removed_fails_the_check_and_the_run() {
    let scenario = Scenario::new("left-behind");
    scenario
        .part("hollow", HOLLOW, MALE_UNDERSIDE)
        .manifest(json!([gender_entry("hollow")]), json!([]));
    succeeds(&scenario.run());
    succeeds(&scenario.run_with(&["--check"]));
    scenario.manifest(json!([]), json!([]));
    for extra in [&["--check"][..], &[]] {
        assert!(
            failure(&scenario.run_with(extra)).contains("no manifest entry for parts/hollow.dat")
        );
    }
    assert!(!scenario.written("parts/hollow.dat").is_empty());
}

fn fails_as_patch_and_as_refusal(label: &str, geometry: &str, upstream: &str, expected: &str) {
    for (name, patches, refusals) in [
        ("as-patch", json!([gender_entry("measured")]), json!([])),
        ("as-refusal", json!([]), json!([refusal("measured")])),
    ] {
        let scenario = Scenario::new(&format!("{label}-{name}"));
        scenario
            .part("measured", geometry, upstream)
            .manifest(patches, refusals);
        assert!(failure(&scenario.run()).contains(expected), "{name}");
    }
}

#[test]
fn a_snap_that_is_not_one_male_snap_cyl_is_neither_patched_nor_refused() {
    fails_as_patch_and_as_refusal(
        "female",
        HOLLOW,
        FEMALE_UNDERSIDE,
        "isn't one male SNAP_CYL",
    );
}

#[test]
fn an_unmeasurable_receptor_is_neither_patched_nor_refused() {
    let tube = "0 Custom Open Tube\n0 BFC CERTIFY CCW\n1 16 0 24 0 20 0 0 0 -24 0 0 0 10 box4o4a.dat\n0 BFC INVERTNEXT\n1 16 0 24 0 16 0 0 0 -24 0 0 0 6 box4o4a.dat\n";
    fails_as_patch_and_as_refusal("tube", tube, MALE_UNDERSIDE, "can't be probed");
}

#[test]
fn open_receptors_off_the_sixteenth_grid_are_neither_patched_nor_refused() {
    let off_grid = MALE_UNDERSIDE.replace("[pos=0 24 0]", "[pos=0 24.01 0]");
    fails_as_patch_and_as_refusal(
        "off-grid",
        HOLLOW,
        &off_grid,
        "don't identify on the 1/16-LDU grid",
    );
}

const MIRRORED_ROCK: &str =
    "0 My Rock Mirrored\n0 BFC CERTIFY CCW\n1 16 0 0 0 -1 0 0 0 1 0 0 0 1 70880.dat\n";
const BRICK: &str = "0 My Brick\n0 BFC CERTIFY CCW\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 3005.dat\n";
const MIRRORED_ROCK_RECEPTOR: &str =
    "0 !LDCAD SNAP_CYL [gender=F] [caps=one] [secs=R 6 28] [pos=30 48 0] [ori=1 0 0 0 1 0 0 0 1]";

fn succeeds(output: &Output) {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn a_drawn_receptor_the_mesh_intrudes_on_is_patched_where_a_users_own_part_puts_it() {
    let scenario = Scenario::new("drawn-mirrored-rock");
    scenario
        .part("my-rock", MIRRORED_ROCK, "")
        .manifest(json!([drawn_entry("my-rock")]), json!([]));
    succeeds(&scenario.run());
    let patch = scenario.written("parts/my-rock.dat");
    let snaps: Vec<&str> = patch
        .lines()
        .filter(|line| line.starts_with("0 !LDCAD"))
        .collect();
    assert_eq!(snaps, [MIRRORED_ROCK_RECEPTOR]);
    let manifest: Value =
        serde_json::from_str(&scenario.written("manifest.json")).expect("manifest json");
    let receptor = &manifest["patches"][0]["measured"]["receptors"][0];
    assert_eq!(receptor["snap"], MIRRORED_ROCK_RECEPTOR);
    assert!(receptor["intrusion"].as_f64().is_some_and(|i| i > 0.0));
    let walls: Vec<&Value> = receptor["walls"]
        .as_array()
        .expect("walls")
        .iter()
        .map(|wall| &wall["primitive"])
        .collect();
    assert_eq!(walls, [&json!("p/1-4cyli.dat"), &json!("p/1-4cyli.dat")]);
}

#[test]
fn a_part_whose_stud_receptors_a_tier_holds_takes_no_drawn_receptor_patch() {
    let scenario = Scenario::new("drawn-brick");
    scenario
        .part("my-brick", BRICK, "")
        .manifest(json!([drawn_entry("my-brick")]), json!([]));
    assert!(failure(&scenario.run())
        .contains("circle primitives draw no stud receptor that every tier leaves empty"));
}

fn surveyed(scenario: &Scenario) -> Vec<String> {
    let out = scenario.root.join("survey.json");
    succeeds(&scenario.run_with(&["--survey", &out.to_string_lossy()]));
    let listed: Value =
        serde_json::from_str(&fs::read_to_string(out).expect("survey written")).expect("json");
    listed
        .as_array()
        .expect("a list")
        .iter()
        .map(|row| row["part"].as_str().expect("a part").to_string())
        .collect()
}

#[test]
fn the_survey_lists_every_part_with_a_drawn_receptor_no_tier_holds_until_it_is_patched() {
    let scenario = Scenario::linking("drawn-survey", |name| {
        ["s", "70880.dat", "3005.dat"].contains(&name)
    });
    scenario
        .part("my-rock", MIRRORED_ROCK, "")
        .part("my-brick", BRICK, "")
        .manifest(json!([]), json!([]));
    assert_eq!(surveyed(&scenario), ["70880", "my-rock"]);

    scenario.manifest(json!([drawn_entry("my-rock")]), json!([]));
    succeeds(&scenario.run());
    assert_eq!(surveyed(&scenario), ["70880"]);
}

#[test]
fn a_drawn_receptor_patch_reads_back_as_its_own_receptors_when_its_part_places_a_patched_part() {
    let scenario = Scenario::new("drawn-rock-on-patched-part");
    let rock_and_hollow = format!("{MIRRORED_ROCK}1 16 0 0 200 1 0 0 0 1 0 0 0 1 hollow.dat\n");
    scenario
        .part("hollow", HOLLOW, MALE_UNDERSIDE)
        .part("my-rock", &rock_and_hollow, "")
        .manifest(
            json!([gender_entry("hollow"), drawn_entry("my-rock")]),
            json!([]),
        );
    succeeds(&scenario.run());
    let snaps: Vec<String> = scenario
        .written("parts/my-rock.dat")
        .lines()
        .filter(|line| line.starts_with("0 !LDCAD"))
        .map(str::to_string)
        .collect();
    assert_eq!(snaps, [MIRRORED_ROCK_RECEPTOR]);
}

const PICTURE: &str = "4 4 -4 0 -4 4 0 -4 4 0 4 -4 0 4\n";
const CUP: &str = "1 16 0 0 0 6 0 0 0 4 0 0 0 6 4-4cyli.dat\n";
const CUP_SEAT: &str = "0 !LDCAD SNAP_CYL [id=cup] [gender=F] [caps=one] [secs=R 6 4]";

fn same_seats_entry(part: &str) -> Value {
    json!({ "added": "2026-12-27", "feature": "sameSeats", "from": "hollow", "part": part, "status": "unverified" })
}

fn holes_underneath(scenario: &Scenario, part: &str) -> Vec<[f64; 3]> {
    let [ldraw, shadow, patches] =
        ["ldraw", "shadow", "patches"].map(|folder| LazyLibrary::new(scenario.root.join(folder)));
    let verified = HashSet::new();
    let mut reader = ShadowSnaps::new(&ldraw, &shadow).patched(ShadowPatches {
        files: &patches,
        verified: &verified,
        copies: &[],
    });
    let read = reader.snaps(&format!("parts/{part}.dat"));
    read.connectors
        .iter()
        .flat_map(|connector| mating_faces(connector).expect("readable holes"))
        .filter(|face| face.gender == Gender::Female && face.axis == [0.0, -1.0, 0.0])
        .map(|face| face.origin)
        .collect()
}

#[test]
fn a_part_takes_the_holes_of_the_file_it_is_drawn_like() {
    let scenario = Scenario::new("same-seats");
    let drawn = format!("{HOLLOW}1 16 0 0 0 1 0 0 0 1 0 0 0 1 cup.dat\n");
    let curated = format!("0 !LDCAD SNAP_CLEAR [id=cup]\n{FEMALE_UNDERSIDE}");
    scenario
        .part("cup", CUP, CUP_SEAT)
        .part("hollow", &drawn, &curated)
        .part("renamed", &format!("{drawn}{PICTURE}"), "")
        .manifest(json!([]), json!([]));
    assert_eq!(holes_underneath(&scenario, "renamed"), [[0.0, 0.0, 0.0]]);

    scenario.manifest(json!([same_seats_entry("renamed")]), json!([]));
    succeeds(&scenario.run());
    succeeds(&scenario.run_with(&["--check"]));
    assert_eq!(
        holes_underneath(&scenario, "renamed"),
        [[-10.0, -24.0, 0.0], [10.0, -24.0, 0.0]]
    );
}

#[test]
fn a_part_that_fills_a_hole_or_already_has_them_all_takes_none_from_another_file() {
    for (name, geometry, upstream, expected) in [
        (
            "filled",
            format!("{HOLLOW}{PLUG}"),
            "",
            "doesn't draw parts/hollow.dat's seat at [10.0, -24.0, 0.0] the same",
        ),
        (
            "holed",
            HOLLOW.to_string(),
            FEMALE_UNDERSIDE,
            "already has every seat of parts/hollow.dat",
        ),
    ] {
        let scenario = Scenario::new(name);
        scenario
            .part("hollow", HOLLOW, FEMALE_UNDERSIDE)
            .part("other", &geometry, upstream)
            .manifest(json!([same_seats_entry("other")]), json!([]));
        assert!(failure(&scenario.run()).contains(expected), "{name}");
    }
}

#[test]
fn the_survey_lists_every_print_without_the_holes_of_the_plain_part_until_it_is_patched() {
    let scenario = Scenario::linking("print-survey", |name| ["s", "3048a.dat"].contains(&name));
    scenario
        .part("hollow", HOLLOW, FEMALE_UNDERSIDE)
        .part("hollowp01", &format!("{HOLLOW}{PICTURE}"), "")
        .part("hollowp02", &format!("{HOLLOW}{PLUG}"), "")
        .part("hollowp03", HOLLOW, FEMALE_UNDERSIDE)
        .manifest(json!([]), json!([]));
    assert_eq!(surveyed(&scenario), ["hollowp01"]);

    scenario.manifest(json!([same_seats_entry("hollowp01")]), json!([]));
    succeeds(&scenario.run());
    assert!(surveyed(&scenario).is_empty());
}

const SOCKET_OFF_CENTRE: &str =
    "0 !LDCAD SNAP_CYL [gender=F] [caps=one] [secs=S 6 5] [pos=10 28 -1.2]";
const SOCKET_CENTRED: &str =
    "0 !LDCAD SNAP_CYL [gender=F] [caps=one] [secs=S 6 5] [pos=10 28 -1.25]";
const SOCKET_CENTRED_OFF_THE_GRID_ALONG_ITS_AXIS: &str =
    "0 !LDCAD SNAP_CYL [gender=F] [caps=one] [secs=S 6 5] [pos=10 28.1 -1.25]";

fn socket(x0: f64, x1: f64) -> String {
    let (z0, z1, top, rim) = (-7.25, 4.75, 23.0, 28.0);
    [
        "0 Custom Foot Socket".to_string(),
        "0 BFC CERTIFY CCW".to_string(),
        format!("4 16 {x0} {top} {z0} {x0} {top} {z1} {x0} {rim} {z1} {x0} {rim} {z0}"),
        format!("4 16 {x1} {top} {z0} {x1} {rim} {z0} {x1} {rim} {z1} {x1} {top} {z1}"),
        format!("4 16 {x0} {top} {z0} {x0} {rim} {z0} {x1} {rim} {z0} {x1} {top} {z0}"),
        format!("4 16 {x0} {top} {z1} {x1} {top} {z1} {x1} {rim} {z1} {x0} {rim} {z1}"),
        format!("4 16 {x0} {top} {z0} {x1} {top} {z0} {x1} {top} {z1} {x0} {top} {z1}"),
    ]
    .join("\n")
        + "\n"
}

fn position_entry(part: &str) -> Value {
    json!({ "added": "2026-12-02", "feature": "measuredPosition", "part": part, "snap": 0, "status": "unverified" })
}

#[test]
fn a_square_socket_off_its_measured_centre_is_patched_to_the_centre_its_walls_measure() {
    let scenario = Scenario::new("socket");
    scenario
        .part("socket", &socket(4.0, 16.0), SOCKET_OFF_CENTRE)
        .manifest(json!([position_entry("socket")]), json!([]));
    let output = scenario.run();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let text = scenario.written("parts/socket.dat");
    assert!(text.contains(&format!("0 !LDCAD SNAP_CLEAR\n{SOCKET_CENTRED}\n")));
    let manifest: Value =
        serde_json::from_str(&scenario.written("manifest.json")).expect("manifest json");
    assert_eq!(
        manifest["patches"][0]["measured"]["walls"],
        json!({ "x": [4.0, 16.0], "z": [-7.25, 4.75] })
    );
    assert_eq!(
        manifest["patches"][0]["measured"]["replacedPos"],
        "10 28 -1.2"
    );
}

#[test]
fn a_square_socket_already_centred_off_the_grid_along_its_axis_or_wider_than_its_section_is_not_patched(
) {
    let centred = Scenario::new("socket-centred");
    centred
        .part("socket", &socket(4.0, 16.0), SOCKET_CENTRED)
        .manifest(json!([position_entry("socket")]), json!([]));
    assert!(failure(&centred.run()).contains("is centred where its position says"));

    let off_along = Scenario::new("socket-off-along");
    off_along
        .part(
            "socket",
            &socket(4.0, 16.0),
            SOCKET_CENTRED_OFF_THE_GRID_ALONG_ITS_AXIS,
        )
        .manifest(json!([position_entry("socket")]), json!([]));
    assert!(failure(&off_along.run()).contains(
        "position 28.1 along y isn't on the 1/16 LDU grid, and its walls measure it only across"
    ));

    let wide = Scenario::new("socket-wide");
    wide.part("socket", &socket(3.0, 17.0), SOCKET_OFF_CENTRE)
        .manifest(json!([position_entry("socket")]), json!([]));
    assert!(failure(&wide.run()).contains("socket is 14 LDU wide along x, not 12"));
}

fn cv_scenario(name: &str) -> Scenario {
    let scenario = Scenario::new(name);
    let parts = scenario.root.join("ldraw/parts");
    let linked = parts.join("s");
    let bundle = fs::read_link(&linked).expect("linked bundle subparts");
    fs::remove_file(&linked).expect("unlink bundle subparts");
    fs::create_dir_all(&linked).expect("scratch subparts");
    for entry in fs::read_dir(bundle).expect("bundle subparts") {
        let entry = entry.expect("readable entry");
        symlink(entry.path(), linked.join(entry.file_name())).expect("link subpart");
    }
    let model =
        fs::read_to_string(repo().join("packages/test-fixtures/user-files/my-cv-joints.mpd"))
            .expect("the user's CV joints");
    for section in model.split("0 FILE ").skip(1) {
        let (name, body) = section.split_once('\n').expect("a section name");
        let name = name.trim().replace('\\', "/");
        if !name.ends_with(".dat") {
            continue;
        }
        let body = body.split("0 NOFILE").next().unwrap_or_default();
        fs::write(parts.join(name), body).expect("copy CV joint part");
    }
    fs::write(
        scenario.root.join("shadow/parts/77590.dat"),
        "0 !LDCAD SNAP_CLEAR\n0 !LDCAD SNAP_GEN [group=nudge2] [gender=M] [bounding=sph 10]\n",
    )
    .expect("77590's declared CV joint snap");
    scenario
}

#[test]
fn a_users_own_cv_socket_is_patched_where_its_drawn_cup_is_centred() {
    let scenario = cv_scenario("cv-socket");
    let own = "0 My CV Socket\n0 BFC CERTIFY CCW\n1 16 20 0 40 1 0 0 0 1 0 0 0 1 4192.dat\n";
    scenario.part("my-cv-socket", own, "").manifest(
        json!([{ "added": "2026-12-22", "feature": "measuredSpheres", "part": "my-cv-socket", "status": "unverified" }]),
        json!([]),
    );
    succeeds(&scenario.run());
    let snaps: Vec<String> = scenario
        .written("parts/my-cv-socket.dat")
        .lines()
        .filter(|line| line.starts_with("0 !LDCAD"))
        .map(str::to_string)
        .collect();
    assert_eq!(
        snaps,
        ["0 !LDCAD SNAP_GEN [group=nudge2] [gender=F] [bounding=sph 10] [pos=20 0 40] [ori=1 0 0 0 1 0 0 0 1]"]
    );
    let manifest: Value =
        serde_json::from_str(&scenario.written("manifest.json")).expect("manifest json");
    let sphere = &manifest["patches"][0]["measured"]["spheres"][0];
    assert_eq!(sphere["declared"]["part"], "parts/77590.dat");
    assert_eq!(manifest["patches"][0]["status"], "unverified");
    let held = cv_scenario("cv-held");
    held.manifest(
        json!([{ "added": "2026-12-22", "feature": "measuredSpheres", "part": "77590", "status": "unverified" }]),
        json!([]),
    );
    assert!(failure(&held.run()).contains("already holds a sphere"));
}
