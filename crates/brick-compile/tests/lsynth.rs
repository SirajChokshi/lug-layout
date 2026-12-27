use brick_ldraw::lsynth::{LsynthGroups, LONGEST_LABEL, NO_ELEMENT};
use brick_ldraw::model::bake_model;

const FREIGHT_LOADING_STATION: &str = include_str!("../../../packages/import/test-data/4557-1.mpd");
const MY_FUEL_PUMP: &str = include_str!("../../../packages/import/test-data/my-fuel-pump.ldr");
const BLACK: u32 = 0;

fn placed(color: u32, part: &str) -> String {
    format!("1 {color} 0 0 0 1 0 0 0 1 0 0 0 1 {part}")
}

fn lsynth_part(name: &str, title: &str) -> Vec<String> {
    vec![
        format!("0 FILE {name}"),
        format!("0 {title}"),
        format!("0 Name: {name}"),
        "0 !LDRAW_ORG Unofficial_Part".to_string(),
        "0 !KEYWORDS LSynth".to_string(),
        "3 16 0 0 0 1 0 0 0 0 1".to_string(),
    ]
}

fn groups(lines: &[String]) -> LsynthGroups {
    bake_model(&lines.join("\n"))
        .expect("the model reads")
        .lsynth
}

fn labels(names: &[&str]) -> Vec<String> {
    names.iter().map(|name| name.to_string()).collect()
}

#[test]
fn a_closed_synth_block_is_one_hose_however_many_synthesized_runs_it_holds_and_a_block_left_open_counts_nothing(
) {
    let found = groups(&[
        "0 FILE main.ldr".to_string(),
        placed(4, "3003.dat"),
        "0 SYNTH BEGIN TECHNIC_RIBBED_HOSE 0".to_string(),
        "0 SYNTH SYNTHESIZED BEGIN".to_string(),
        placed(16, "79.dat"),
        placed(16, "80.dat"),
        "0 SYNTH SYNTHESIZED END".to_string(),
        "0 SYNTH SYNTHESIZED BEGIN".to_string(),
        placed(16, "80.dat"),
        "0 SYNTH SYNTHESIZED END".to_string(),
        "0 SYNTH END".to_string(),
        "0 SYNTH BEGIN HOSE_FLEXIBLE_8.5L 0".to_string(),
        "0 SYNTH SYNTHESIZED BEGIN".to_string(),
        placed(16, "756.dat"),
        placed(4, "3001.dat"),
    ]);

    assert_eq!(
        found,
        LsynthGroups {
            labels: labels(&["TECHNIC_RIBBED_HOSE"]),
            colors: vec![BLACK],
            unverified: vec![false],
            provenance: vec![Vec::new()],
            instance_element: vec![NO_ELEMENT, 0, 0, 0, NO_ELEMENT, NO_ELEMENT],
        }
    );
}

#[test]
fn a_run_of_the_files_own_lsynth_parts_is_one_string_a_real_part_ends_a_run_and_a_submodel_placed_twice_is_two(
) {
    let mut lines = vec![
        "0 FILE main.ldr".to_string(),
        placed(16, "crane.ldr"),
        placed(16, "crane.ldr"),
        "0 FILE crane.ldr".to_string(),
        placed(0, "set - ls60.dat"),
        placed(0, "set - ls60.dat"),
        placed(7, "3001.dat"),
        placed(0, "set - ls60.dat"),
    ];
    lines.extend(lsynth_part(
        "set - ls60.dat",
        "~LSynth Short Straight String Segment",
    ));

    assert_eq!(
        groups(&lines),
        LsynthGroups {
            labels: labels(&["Short Straight String Segment"; 4]),
            colors: vec![BLACK; 4],
            unverified: vec![false; 4],
            provenance: vec![Vec::new(); 4],
            instance_element: vec![0, 0, NO_ELEMENT, 1, 2, 2, NO_ELEMENT, 3],
        }
    );
}

#[test]
fn a_string_takes_its_label_from_the_quoted_name_in_its_parts_lsynth_description() {
    let mut lines = vec!["0 FILE main.ldr".to_string(), placed(0, "set - ls51.dat")];
    lines.extend(lsynth_part(
        "set - ls51.dat",
        "LSynth Synthesis Part - \"Hose middle piece\"",
    ));

    assert_eq!(groups(&lines).labels, labels(&["Hose middle piece"]));
}

#[test]
fn the_pinned_4557_1_crane_string_is_one_black_string_of_89_segments() {
    let found = bake_model(FREIGHT_LOADING_STATION)
        .expect("4557-1 reads")
        .lsynth;
    let segments = found
        .instance_element
        .iter()
        .filter(|&&element| element == 0)
        .count();
    let others = found
        .instance_element
        .iter()
        .filter(|&&element| element != 0 && element != NO_ELEMENT)
        .count();

    assert_eq!(
        (found.labels, found.colors, segments, others),
        (
            labels(&["Short Straight String Segment"]),
            vec![BLACK],
            89,
            0
        )
    );
}

#[test]
fn my_fuel_pumps_lsynth_hose_is_its_block_of_50_segments_and_its_hose_ends_stay_parts() {
    let found = bake_model(MY_FUEL_PUMP)
        .expect("my-fuel-pump.ldr reads")
        .lsynth;
    let mut expected = vec![NO_ELEMENT; 5];
    expected.extend([0; 50]);

    assert_eq!(
        found,
        LsynthGroups {
            labels: labels(&["HOSE_FLEXIBLE_8.5L"]),
            colors: vec![BLACK],
            unverified: vec![false],
            provenance: vec![Vec::new()],
            instance_element: expected,
        }
    );
}

#[test]
fn a_title_of_thousands_of_letters_is_not_kept_whole_for_each_time_its_hose_is_placed() {
    let title = |letters: usize| "é".repeat(letters);
    let named = |letters: usize| {
        let mut lines = vec!["0 FILE main.ldr".to_string()];
        for part in [
            "string.dat",
            "3001.dat",
            "string.dat",
            "hose.ldr",
            "hose.ldr",
        ] {
            lines.push(placed(BLACK, part));
        }
        lines.extend(lsynth_part(
            "string.dat",
            &format!("LSynth {}", title(letters)),
        ));
        lines.extend([
            "0 FILE hose.ldr".to_string(),
            format!("0 {}", title(letters)),
            "0 !LDCAD CONTENT [type=path] [looped=false]".to_string(),
            "0 !LDCAD PATH_POINT [posOri=0 0 0 0 -1 0 1 0 0 0 0 1]".to_string(),
            "0 !LDCAD PATH_POINT [posOri=100 0 0 0 -1 0 1 0 0 0 0 1]".to_string(),
            format!("0 !LDCAD PATH_SKIN [donPart={}]", title(letters)),
        ]);
        groups(&lines)
    };
    assert_eq!(named(LONGEST_LABEL).labels, vec![title(LONGEST_LABEL); 4]);
    let long = named(LONGEST_LABEL * 50);
    assert_eq!(long.labels, vec![format!("{}…", title(LONGEST_LABEL)); 4]);
    let notes: Vec<usize> = long
        .provenance
        .iter()
        .flatten()
        .map(|note| note.chars().count())
        .collect();
    assert_eq!(notes, [LONGEST_LABEL + 1; 2]);
}

#[test]
fn a_hose_of_two_hundred_thousand_differently_named_segments_is_grouped_without_comparing_them_all()
{
    let segments = 200_000;
    let mut lines = vec![
        "0 FILE main.ldr".to_string(),
        "0 SYNTH BEGIN".to_string(),
        "0 SYNTH SYNTHESIZED BEGIN".to_string(),
    ];
    lines.extend((0..segments).map(|at| placed(BLACK, &format!("segment-{at:06}.dat"))));
    lines.push("0 SYNTH SYNTHESIZED END".to_string());
    lines.push("0 SYNTH END".to_string());
    for _ in 0..segments {
        lines.push("0 SYNTH BEGIN BAND 0".to_string());
        lines.push(placed(BLACK, "string.dat"));
        lines.push("0 SYNTH END".to_string());
    }
    lines.extend(lsynth_part("string.dat", "LSynth string"));
    let found = groups(&lines);
    assert_eq!(found.labels.len(), segments + 1);
    let expected: Vec<i32> = std::iter::repeat_n(0, segments)
        .chain(1..=segments as i32)
        .collect();
    assert_eq!(found.instance_element, expected);
}
