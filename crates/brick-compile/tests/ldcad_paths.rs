use brick_ldraw::ldcad_path::{
    DonorPiece, FlexibleDonor, FlexibleDonors, MAX_FILE_PATH_PIECES, MAX_PATH_CAPS, MAX_PATH_PIECES,
};
use brick_ldraw::model::{path_sources, BakeOptions, BakedModel, ModelSource, PATH_PART_META};
use brick_math::affine::Affine;

const MY_HOSE_YARD: &str = include_str!("../../../packages/import/test-data/my-hose-yard.mpd");

fn donor(donor: &str, part: &str, placement: [f64; 12]) -> FlexibleDonor {
    FlexibleDonor {
        donor: donor.into(),
        pieces: vec![DonorPiece {
            part: part.into(),
            placement: Affine { m: placement },
            inverted: false,
        }],
        donor_from: 0.0,
        donor_to: 1.0,
        provenance: format!("{donor} from {part}"),
        unverified: true,
    }
}

const SAME: [f64; 12] = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];

fn donors() -> FlexibleDonors {
    FlexibleDonors {
        donors: vec![
            donor("ldcrigid3mmhosecap.dat", "u9053.dat", SAME),
            donor("ldcrigid3mmhoseseg.dat", "77.dat", SAME),
            donor("ldctechflexsyscableseg.dat", "343.dat", SAME),
            donor(
                "ldcrubberbandsqseg.dat",
                "box4o8a.dat",
                [2.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 2.0, 0.0],
            ),
        ],
        fallback_primitives: vec!["4-4cyli.dat".into(), "box4o8a.dat".into()],
        private_donor_prefixes: vec!["ldc".into()],
    }
}

fn bake(text: &str, donors: &FlexibleDonors) -> BakedModel {
    ModelSource::read(text, Some(donors))
        .bake(BakeOptions::default())
        .expect("the model reads")
}

struct Piece {
    part: String,
    ends: [[f64; 3]; 2],
}

fn pieces(source: &str) -> Vec<Piece> {
    source
        .lines()
        .filter_map(|line| {
            let words: Vec<&str> = line.split_whitespace().collect();
            if words.first() != Some(&"1") {
                return None;
            }
            let n: Vec<f64> = words[2..14]
                .iter()
                .map(|w| w.parse().expect("a number"))
                .collect();
            let start = [n[0], n[1], n[2]];
            let end = [n[0] + n[4], n[1] + n[7], n[2] + n[10]];
            Some(Piece {
                part: words[14].to_string(),
                ends: [start, end],
            })
        })
        .collect()
}

fn gap(a: [f64; 3], b: [f64; 3]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

fn joined(a: &Piece, b: &Piece) -> bool {
    a.ends
        .iter()
        .flat_map(|x| b.ends.iter().map(move |y| gap(*x, *y)))
        .fold(f64::INFINITY, f64::min)
        < 1e-4
}

fn chained(pieces: &[Piece]) -> bool {
    pieces.windows(2).all(|pair| joined(&pair[0], &pair[1]))
}

fn path_instances(model: &BakedModel) -> Vec<&str> {
    model
        .instances
        .iter()
        .filter_map(|instance| instance.inline.as_deref())
        .filter(|name| name.starts_with("my-"))
        .collect()
}

#[test]
fn each_ldcad_path_is_one_element_whose_part_holds_the_rebuilt_mesh() {
    let donors = donors();
    let model = bake(MY_HOSE_YARD, &donors);

    assert_eq!(
        path_instances(&model),
        ["my-curved-hose.ldr", "my-cable.ldr", "my-band.ldr"]
    );
    assert_eq!(model.instances.len(), 8);
    assert!(model
        .instances
        .iter()
        .all(|i| !["u9053.dat", "77.dat", "343.dat", "box4o8a.dat"].contains(&i.part.as_str())));
    assert_eq!(model.lsynth.labels.len(), 3);
    assert_eq!(model.lsynth.unverified, [true, false, true]);
    assert!(!model.lsynth.provenance[0].is_empty());
    let tagged: Vec<i32> = model
        .instances
        .iter()
        .zip(&model.lsynth.instance_element)
        .filter(|(instance, _)| instance.inline.is_some())
        .map(|(_, element)| *element)
        .collect();
    assert_eq!(tagged, [0, 1, 2]);
    assert!(model.loose_geometry.is_empty());

    let sources = path_sources(MY_HOSE_YARD, &donors);
    let hose = pieces(&sources["my-curved-hose.ldr"]);
    let parts: Vec<&str> = hose.iter().map(|p| p.part.as_str()).collect();
    assert_eq!(parts.first(), Some(&"u9053.dat"));
    assert_eq!(parts.last(), Some(&"u9053.dat"));
    assert!(parts[1..parts.len() - 1].iter().all(|p| *p == "77.dat"));
    assert!(chained(&hose));
    let start = hose[0].ends;
    assert!(gap(start[0], [0.0, 0.0, 0.0]).min(gap(start[1], [0.0, 0.0, 0.0])) < 1e-6);
    let finish = hose[hose.len() - 1].ends;
    assert!(gap(finish[0], [200.0, 0.0, 0.0]).min(gap(finish[1], [200.0, 0.0, 0.0])) < 1e-6);

    let band = pieces(&sources["my-band.ldr"]);
    assert!(band.len() > 2);
    assert!(band.iter().all(|p| p.part == "box4o8a.dat"));
    assert!(chained(&band));
    assert!(joined(&band[0], &band[band.len() - 1]));

    for source in sources.values() {
        assert!(source.lines().any(|line| line == PATH_PART_META));
    }
}

#[test]
fn a_builders_own_ldcad_mesh_is_drawn_as_authored() {
    let donors = donors();
    let sources = path_sources(MY_HOSE_YARD, &donors);
    let cable = &sources["my-cable.ldr"];
    assert!(pieces(cable).is_empty());
    assert!(cable.contains("4 16 0 -2 -2 0 -2 2 200 -2 2 200 -2 -2"));
    assert!(cable.contains("4 16 0 2 -2 0 2 2 200 2 2 200 2 -2"));
}

#[test]
fn an_ldcad_path_whose_sections_are_already_placed_keeps_them() {
    let placed = MY_HOSE_YARD
        .replace("donPlace=deform", "donPlace=refsStat")
        .replace(
            "0 !LDCAD GENERATED [generator=LDCad 1.6c]\n4 16 0 -2 -2 0 -2 2 200 -2 2 200 -2 -2\n4 16 0 2 -2 0 2 2 200 2 2 200 2 -2\n",
            "0 !LDCAD GENERATED [generator=LDCad 1.6c]\n1 16 0 0 0 0 200 0 1 0 0 0 0 1 343.dat\n",
        );
    let donors = donors();
    let model = bake(&placed, &donors);
    let cable = path_sources(&placed, &donors);
    let kept = cable.get("my-cable.ldr").map(|source| pieces(source));
    if let Some(kept) = kept {
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].part, "343.dat");
    } else {
        assert_eq!(
            model
                .instances
                .iter()
                .filter(|i| i.part == "343.dat")
                .count(),
            1
        );
    }
}

fn path_model(points: &str, extra: &str) -> String {
    format!(
        "0 FILE yard.ldr\n0 Yard\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 my-path.ldr\n0 FILE my-path.ldr\n0 My path\n0 !COLOUR Mine CODE 300 VALUE #123456 EDGE #000000\n0 !LDCAD CONTENT [type=path] [looped=false]\n{points}0 !LDCAD PATH_SKIN [donCol=300] [donPart=ldcRigid3mmHoseSeg.dat] [donPlace=deform]\n{extra}"
    )
}

const STRAIGHT: &str = "0 !LDCAD PATH_POINT [type=bezier] [posOri=0 0 0 0 -1 0 1 0 0 0 0 1] [prevCPDist=10] [nextCPDist=10]\n0 !LDCAD PATH_POINT [type=bezier] [posOri=100 0 0 0 -1 0 1 0 0 0 0 1] [prevCPDist=10] [nextCPDist=10]\n";

#[test]
fn a_circle_hands_its_path_to_a_point_along_its_travel() {
    let points = "0 !LDCAD PATH_POINT [type=circle] [posOri=0 0 0 1 0 0 0 1 0 0 0 1] [prevCPDist=10] [nextCPDist=10] [cirR=20] [cirDir=xyCW]\n0 !LDCAD PATH_POINT [type=bezier] [posOri=100 0 0 0 -1 0 1 0 0 0 0 1] [prevCPDist=10] [nextCPDist=10]\n";
    let sources = path_sources(&path_model(points, ""), &donors());
    let hose = pieces(&sources["my-path.ldr"]);
    assert!(hose.len() > 1);
    assert!(chained(&hose));
    let radius = |p: [f64; 3]| gap(p, [0.0, 0.0, 0.0]);
    let mut from = [-20.0, 0.0, 0.0];
    let mut leaving = None;
    for piece in &hose {
        let to = if gap(piece.ends[0], from) < 1e-3 {
            piece.ends[1]
        } else {
            piece.ends[0]
        };
        if radius(from) < 20.5 && radius(to) > 20.5 {
            leaving = Some((from, to));
            break;
        }
        from = to;
    }
    let (exit, next) = leaving.expect("a piece leaves the ring");
    let travel = [exit[1] / 20.0, -exit[0] / 20.0, 0.0];
    let step = [next[0] - exit[0], next[1] - exit[1], next[2] - exit[2]];
    let along = step[0] * travel[0] + step[1] * travel[1] + step[2] * travel[2];
    assert!(
        along > 0.0,
        "the piece leaving the ring runs against xyCW travel: exit {exit:?} next {next:?}"
    );
    let last = hose[hose.len() - 1].ends;
    assert!(gap(last[0], [100.0, 0.0, 0.0]).min(gap(last[1], [100.0, 0.0, 0.0])) < 1e-3);
    let lengths: f64 = hose.iter().map(|p| gap(p.ends[0], p.ends[1])).sum();
    assert!(lengths < 100.0 + 2.0 * std::f64::consts::PI * 20.0);
}

#[test]
fn my_cable_yard_lists_its_cap_once_beside_one_hose_element() {
    let text = include_str!("../../../packages/import/test-data/my-cable-yard.mpd");
    let model = bake(text, &donors());
    let caps: Vec<_> = model
        .instances
        .iter()
        .zip(&model.lsynth.instance_element)
        .filter(|(i, _)| i.part == "3005.dat")
        .collect();
    assert_eq!(caps.len(), 1);
    assert_eq!(caps[0].0.color, 14);
    assert_eq!(*caps[0].1, -1);
    assert_eq!(model.lsynth.labels, ["Twisted yard cable"]);
}

#[test]
fn caps_are_drawn_once_whether_or_not_the_path_is_marked_generated() {
    let cap = "0 !LDCAD PATH_CAP [part=u9053.dat] [color=16] [posOri=0 0 0 1 0 0 0 1 0 0 0 1] [group=start]\n";
    let placed = "1 16 0 0 0 1 0 0 0 1 0 0 0 1 u9053.dat\n";
    for extra in [
        cap.to_string(),
        format!("{cap}0 !LDCAD GENERATED [generator=LDCad 1.6c]\n"),
        format!("{cap}{placed}"),
        format!("{cap}0 !LDCAD GENERATED [generator=LDCad 1.6c]\n{placed}"),
    ] {
        let text = path_model(STRAIGHT, &extra);
        let sources = path_sources(&text, &donors());
        let inside = pieces(&sources["my-path.ldr"])
            .iter()
            .filter(|p| p.part == "u9053.dat")
            .count();
        let model = bake(&text, &donors());
        let placed: Vec<_> = model
            .instances
            .iter()
            .zip(&model.lsynth.instance_element)
            .filter(|(i, _)| i.part == "u9053.dat")
            .collect();
        assert_eq!(inside, 0, "{extra}");
        assert_eq!(placed.len(), 1, "{extra}");
        assert_eq!(*placed[0].1, -1, "{extra}");
        assert_eq!(model.lsynth.labels.len(), 1, "{extra}");
    }
}

#[test]
fn placed_sections_named_by_their_library_copy_are_kept() {
    let placed = "0 !LDCAD GENERATED [generator=LDCad 1.6c]\n1 16 0 0 0 0 100 0 1 0 0 0 0 1 42057-1 - 77.dat\n";
    let model = bake(&path_model(STRAIGHT, placed), &donors());
    let sources = path_sources(&path_model(STRAIGHT, placed), &donors());
    let rebuilt = sources
        .get("my-path.ldr")
        .map_or(0, |source| pieces(source).len());
    let kept = model
        .instances
        .iter()
        .filter(|i| i.part.ends_with("77.dat"))
        .count();
    assert_eq!(rebuilt + kept, 1);
}

#[test]
fn a_path_part_keeps_the_colours_its_section_defines() {
    let sources = path_sources(&path_model(STRAIGHT, ""), &donors());
    let source = &sources["my-path.ldr"];
    assert!(source.contains("0 !COLOUR Mine CODE 300 VALUE #123456 EDGE #000000"));
    assert!(source.lines().any(|line| line.starts_with("1 0x2123456 ")));
    assert!(!source.lines().any(|line| line.starts_with("1 300 ")));
}

#[test]
fn authored_roll_twists_the_rebuilt_path() {
    let twisted = STRAIGHT.replacen(
        "[prevCPDist=10] [nextCPDist=10]\n0 !LDCAD PATH_POINT [type=bezier] [posOri=100",
        "[prevCPDist=10] [nextCPDist=10] [nextYRoll=0]\n0 !LDCAD PATH_POINT [type=bezier] [posOri=100",
        1,
    );
    let twisted = twisted.replace(
        "[posOri=100 0 0 0 -1 0 1 0 0 0 0 1] [prevCPDist=10] [nextCPDist=10]",
        "[posOri=100 0 0 0 -1 0 1 0 0 0 0 1] [prevCPDist=10] [nextCPDist=10] [prevYRoll=90]",
    );
    let plain = path_sources(&path_model(STRAIGHT, ""), &donors());
    let rolled = path_sources(&path_model(&twisted, ""), &donors());
    let last_line = |source: &str| {
        source
            .lines()
            .rfind(|line| line.starts_with("1 "))
            .expect("a piece")
            .to_string()
    };
    assert_ne!(
        last_line(&plain["my-path.ldr"]),
        last_line(&rolled["my-path.ldr"])
    );
}

#[test]
fn part_uses_name_the_path_by_its_placement() {
    let model = path_model(STRAIGHT, "").replace(
        "1 16 0 0 0 1 0 0 0 1 0 0 0 1 my-path.ldr",
        "1 4 0 0 0 1 0 0 0 1 0 0 0 1 my-path.ldr",
    );
    let uses = brick_ldraw::model::model_part_uses_with(&model, &donors()).expect("uses");
    assert_eq!(uses.len(), 1);
    assert_eq!(uses[0].part, "my-path.ldr");
    assert_eq!(uses[0].lines, [3]);
}

#[test]
fn a_path_with_hundreds_of_caps_drops_thousands_of_fallback_lines_without_rereading_them() {
    let caps: String = (0..900)
        .map(|at| {
            format!("0 !LDCAD PATH_CAP [part=3005.dat] [posOri={at} 90 0 1 0 0 0 1 0 0 0 1]\n")
        })
        .collect();
    let fallback: String = (0..20_000)
        .map(|at| format!("1 16 {at} 5 0 1 0 0 0 1 0 0 0 1 4-4cyli.dat\n"))
        .collect();
    let text = path_model(
        STRAIGHT,
        &format!("{caps}0 !LDCAD GENERATED [generator=LDCad 1.6c]\n{fallback}"),
    );
    let sources = path_sources(&text, &donors());
    let hose = pieces(&sources["my-path.ldr"]);
    assert_eq!(hose.len(), 100);
    assert!(hose.iter().all(|piece| piece.part == "77.dat"));
    let model = bake(&text, &donors());
    let placed = |part: &str| model.instances.iter().filter(|i| i.part == part).count();
    assert_eq!(placed("3005.dat"), 900);
    assert_eq!(placed("my-path.ldr"), 1);
    assert_eq!(model.instances.len(), 901);
}

const AS_IS: &str = "1 0 0 0 1 0 0 0 1";

fn told(model: &BakedModel) -> Vec<(&str, &str)> {
    model
        .lsynth
        .labels
        .iter()
        .zip(&model.lsynth.provenance)
        .map(|(label, notes)| (label.as_str(), notes[0].as_str()))
        .collect()
}

fn beside_a_brick(text: &str) -> String {
    text.replacen(
        "0 Yard\n",
        &format!("0 Yard\n1 4 0 0 0 {AS_IS} 3001.dat\n"),
        1,
    )
}

const SKIN: &str = "[donPart=ldcRigid3mmHoseSeg.dat]";

#[test]
fn a_path_of_endless_pieces_is_left_as_saved_and_the_report_says_so() {
    let hose = beside_a_brick(&path_model(STRAIGHT, ""));
    let second = format!("0 !LDCAD PATH_SKIN {SKIN} [segsGrp=1] [segsCnt=1e19]\n");
    let too_many = format!("its path takes more than {MAX_PATH_PIECES} pieces");
    for endless in [
        hose.replace(SKIN, &format!("{SKIN} [segsCnt=1e9]")),
        hose.replace(SKIN, &format!("{SKIN} [segsCnt=1e19]")),
        hose.replace(SKIN, &format!("{SKIN} [segsGrp=1] [segsCnt=1e19]")) + &second,
        hose.replace(SKIN, &format!("{SKIN} [segSize=0.001]")),
        hose.replace(SKIN, &format!("{SKIN} [donYSize=0.001]")),
        hose.replace("posOri=100 0 0", "posOri=60000 0 0"),
        hose.replace(STRAIGHT, &STRAIGHT.repeat(MAX_PATH_PIECES)),
    ] {
        let model = bake(&endless, &donors());
        assert_eq!(
            told(&model),
            [("My path", format!("left out: {too_many}").as_str())]
        );
        assert_eq!(model.instances.len(), 1);
        assert!(path_sources(&endless, &donors()).is_empty());

        let saved = format!(
            "{endless}0 !LDCAD GENERATED [generator=LDCad 1.6c]\n1 16 0 0 0 {AS_IS} 4-4cyli.dat\n"
        );
        let model = bake(&saved, &donors());
        assert_eq!(
            told(&model),
            [(
                "My path",
                format!("drawn as saved in the file: {too_many}").as_str()
            )]
        );
        assert_eq!(model.instances[1].part, "4-4cyli.dat");
    }
    let longest = hose.replace(SKIN, &format!("{SKIN} [segsCnt={MAX_PATH_PIECES}]"));
    let sources = path_sources(&longest, &donors());
    assert_eq!(pieces(&sources["my-path.ldr"]).len(), MAX_PATH_PIECES);
}

#[test]
fn a_path_of_more_caps_than_ends_is_left_as_saved_and_the_report_says_so() {
    let cap = "0 !LDCAD PATH_CAP [part=3005.dat] [posOri=0 0 0 1 0 0 0 1 0 0 0 1]\n";
    let capped = beside_a_brick(&path_model(STRAIGHT, &cap.repeat(MAX_PATH_CAPS + 1)));
    let too_many = format!("its path has more than {MAX_PATH_CAPS} end caps");
    let model = bake(&capped, &donors());
    assert_eq!(
        told(&model),
        [("My path", format!("left out: {too_many}").as_str())]
    );

    let mesh = "0 !LDCAD GENERATED [generator=LDCad 1.6c]\n4 16 0 -2 0 0 2 0 100 2 0 100 -2 0\n";
    let model = bake(&format!("{capped}{mesh}"), &donors());
    assert_eq!(model.instances.len(), 2);
    assert_eq!(
        model.lsynth.provenance,
        [[
            "drawn as the builder's own mesh".to_string(),
            format!("only the end caps the file holds shapes for are drawn: {too_many}"),
        ]]
    );
}

#[test]
fn a_file_of_long_paths_keeps_the_ones_that_fit_its_limit() {
    let section = |name: &str, count: usize| {
        path_model(STRAIGHT, "")
            .split_once("0 FILE my-path.ldr\n0 My path\n")
            .map(|(_, path)| {
                let path = path.replace(SKIN, &format!("{SKIN} [segsCnt={count}]"));
                format!("0 FILE {name}.ldr\n0 {name}\n{path}")
            })
            .expect("a path section")
    };
    let mut paths = vec![("long", MAX_PATH_PIECES); MAX_FILE_PATH_PIECES / MAX_PATH_PIECES + 1];
    paths[1] = ("short", 5);
    paths.push(("short", 5));
    let names: Vec<String> = (0..)
        .zip(&paths)
        .map(|(at, (name, _))| format!("{name}{at}"))
        .collect();
    let placed: String = names
        .iter()
        .map(|name| format!("1 16 0 0 0 {AS_IS} {name}.ldr\n"))
        .collect();
    let sections: String = names
        .iter()
        .zip(&paths)
        .map(|(name, (_, count))| section(name, *count))
        .collect();
    let model = bake(
        &format!("0 FILE yard.ldr\n0 Yard\n{placed}{sections}"),
        &donors(),
    );
    let over =
        format!("left out: the file's paths take more than {MAX_FILE_PATH_PIECES} pieces together");
    let left_out: Vec<(&str, &str)> = told(&model)
        .into_iter()
        .filter(|(_, note)| note.starts_with("left out"))
        .collect();
    let last = format!("long{}", MAX_FILE_PATH_PIECES / MAX_PATH_PIECES);
    assert_eq!(left_out, [(last.as_str(), over.as_str())]);
    assert_eq!(model.instances.len(), paths.len() - 1);
}

#[test]
fn a_path_that_can_not_be_followed_is_told_where_it_would_leave_nothing_to_draw() {
    let hose = beside_a_brick(&path_model(STRAIGHT, ""));
    let unreadable = "left out: its path lines can't be read";
    let no_length = "left out: its path or its sections have no length";
    let huge_cap =
        "0 !LDCAD PATH_CAP [part=3005.dat] [extraLen=1e300] [posOri=0 0 0 1 0 0 0 1 0 0 0 1]\n";
    let huge_circle = STRAIGHT.replace("type=bezier] ", "type=circle] [cirR=1e300] ");
    for (text, note) in [
        (hose.replace("posOri=0 0 0", "posOri=0 zero 0"), unreadable),
        (hose.replace("posOri=0 0 0", "posOri=1e300 0 0"), unreadable),
        (
            hose.replace("nextCPDist=10", "nextCPDist=1e300"),
            unreadable,
        ),
        (hose.replace(STRAIGHT, &huge_circle), unreadable),
        (hose.clone() + huge_cap, unreadable),
        (hose.replace(STRAIGHT, ""), no_length),
        (
            hose.replace("PATH_SKIN", "PATH_NOTE"),
            "left out: it names no section to draw along its path",
        ),
        (
            hose.replace(SKIN, "[donPart=my-rope.dat]"),
            "left out: no shape is known for its section my-rope.dat",
        ),
        (
            hose.replace("posOri=100 0 0", "posOri=0 0 0")
                .replace("=10", "=0"),
            no_length,
        ),
        (
            hose.replace(SKIN, &format!("{SKIN} [segSize=1e-300]")),
            no_length,
        ),
    ] {
        let model = bake(&text, &donors());
        assert_eq!(told(&model), [("My path", note)], "{text}");
        assert_eq!(model.instances.len(), 1, "{text}");

        let model = bake(&format!("{text}1 4 0 0 0 {AS_IS} 3005.dat\n"), &donors());
        assert_eq!(
            model.instances.last().map(|i| i.part.as_str()),
            Some("3005.dat")
        );
        assert!(
            told(&model)
                .iter()
                .all(|(_, note)| !note.starts_with("left out")),
            "{text}"
        );
    }
}

#[test]
fn a_path_whose_turn_is_not_a_number_is_still_drawn_without_it() {
    let straight = path_sources(&path_model(STRAIGHT, ""), &donors());
    let turned = STRAIGHT.replace("[nextCPDist", "[nextYRoll=-nan] [nextCPDist");
    assert_ne!(turned, STRAIGHT);
    assert_eq!(path_sources(&path_model(&turned, ""), &donors()), straight);
}

#[test]
fn a_line_that_does_not_parse_inside_a_rebuilt_path_is_still_reported() {
    let damaged = "1 4 0 0 0 1 0 0 0 1 0 0 0 oops 3005.dat\n";
    let text = beside_a_brick(&path_model(STRAIGHT, damaged));
    let line = text
        .lines()
        .position(|line| line == damaged.trim_end())
        .map(|at| at + 1);
    let model = bake(&text, &donors());
    assert_eq!(model.instances[1].part, "my-path.ldr");
    assert_eq!(model.damaged_lines.iter().copied().max(), line);
    assert_eq!(model.damaged_lines.len(), 1);
    assert_eq!(model.sections.len(), 1);
}
