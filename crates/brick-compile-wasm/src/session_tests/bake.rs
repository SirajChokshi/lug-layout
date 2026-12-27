use brick_compile::record::RECORD_MAGIC;
use serde_json::{json, Value};

use super::harness::{
    face_segments, stud_primitives, table_depth, words, Compiler, Face, Records, Reply,
};

const BRICK: &str = "3001.dat";
const SLOPE: &str = "3040b.dat";
const STACKED_BESIDE_A_SLOPE: &[u8] = b"0 two stacked bricks beside a slope\n\
1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n\
1 1 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat\n\
1 2 80 0 0 1 0 0 0 1 0 0 0 1 3040b.dat\n";
const INSTANCES: usize = 3;
const DISTINCT_PARTS: u64 = 2;

fn bake(extra: &Value) -> Value {
    let mut request = json!({
        "op": "bake",
        "studPrimitives": stud_primitives(),
        "unofficialAllowlist": [],
        "colors": [],
        "tableDepthLdu": table_depth(),
        "vehicles": null,
        "shard": null,
    });
    for (key, value) in extra.as_object().expect("extra fields") {
        request[key] = value.clone();
    }
    request
}

fn model(faces: Vec<(&'static str, Vec<u8>)>) -> Vec<(&'static str, Vec<u8>)> {
    let mut segments = vec![
        ("source", STACKED_BESIDE_A_SLOPE.to_vec()),
        ("drawn", vec![1; INSTANCES]),
    ];
    segments.extend(faces);
    segments
}

fn no_faces() -> Vec<(&'static str, Vec<u8>)> {
    face_segments(&[0; INSTANCES], &[Vec::new()])
}

fn one_male_face() -> Vec<(&'static str, Vec<u8>)> {
    face_segments(
        &[0, 0, 1],
        &[
            vec![Face {
                origin: [0, 0, 0],
                direction: 2,
                gender: 0,
                caps: 0,
                slide: 0,
                group: String::new(),
                sections: Vec::new(),
                piece: 0,
            }],
            Vec::new(),
        ],
    )
}

fn baked(reply: &Reply) -> &Reply {
    assert_eq!(reply.status(), "baked", "{}", reply.header);
    reply
}

fn refused(reply: &Reply, expected: &str) {
    assert_eq!(reply.status(), "error", "{expected}: {}", reply.header);
    assert!(reply.message().contains(expected), "{}", reply.message());
}

fn compiled_records(compiler: &mut Compiler) -> Vec<Vec<u8>> {
    let request = json!({
        "op": "compile",
        "lod": "standard",
        "studPrimitives": stud_primitives(),
        "unofficialAllowlist": [],
        "connectors": {
            "primitives": null,
            "sectionVocabulary": { "sizes": [], "lengths": [] },
            "cavityProbe": "stud.dat",
            "infer": [],
            "shadowPatchManifest": null,
        },
        "parts": [BRICK, SLOPE],
        "inlineChecks": [],
        "records": true,
    });
    let reply = compiler.served(&request, &[("source", Vec::new())], None);
    assert_eq!(reply.status(), "compiled", "{}", reply.header);
    reply.header["parts"]
        .as_array()
        .expect("part outcomes")
        .iter()
        .map(|part| reply.range(&part["record"]).to_vec())
        .collect()
}

#[test]
fn bake_records_are_shelved_under_their_key_and_a_reference_never_sent_is_refused() {
    let mut compiler = Compiler::new("pinned");
    let records = compiled_records(&mut compiler);
    let both = [BRICK, SLOPE];
    let sent = Records {
        key: "records",
        files: vec![(BRICK, &records[0]), (SLOPE, &records[1])],
        references: both.to_vec(),
    };
    let shelved = Records {
        key: "records",
        files: Vec::new(),
        references: both.to_vec(),
    };
    let rekeyed = Records {
        key: "newer records",
        files: Vec::new(),
        references: both.to_vec(),
    };
    let mut corrupt = records[0].clone();
    corrupt.truncate(corrupt.len() / 2);
    let truncated = Records {
        key: "newer records",
        files: vec![(BRICK, &corrupt), (SLOPE, &records[1])],
        references: both.to_vec(),
    };
    let request = bake(&json!({}));

    let first = compiler.served(&request, &model(no_faces()), Some(&sent));
    let from_shelf = compiler.served(&request, &model(no_faces()), Some(&shelved));
    let after_new_key = compiler.call(&request, &model(no_faces()), Some(&rekeyed));
    let after_bad_record = compiler.call(&request, &model(no_faces()), Some(&truncated));

    assert_eq!(baked(&first).count("recordedParts"), DISTINCT_PARTS);
    assert_eq!(baked(&from_shelf).count("recordedParts"), DISTINCT_PARTS);
    refused(
        &after_new_key,
        "the bake record for 3001.dat was never sent",
    );
    refused(&after_bad_record, "bake record for 3001.dat");
}

fn in_another_format(record: &[u8]) -> Vec<u8> {
    let version = RECORD_MAGIC.len() - 1;
    let mut other = record.to_vec();
    other[version] = RECORD_MAGIC[version].wrapping_add(1);
    other
}

#[test]
fn a_part_whose_record_is_in_another_format_is_compiled_and_the_rest_bake_from_their_records() {
    let records = compiled_records(&mut Compiler::new("pinned"));
    let slope_from_another_compiler = in_another_format(&records[1]);
    let mixed = Records {
        key: "records",
        files: vec![(BRICK, &records[0]), (SLOPE, &slope_from_another_compiler)],
        references: vec![BRICK, SLOPE],
    };
    let mut compiler = Compiler::new("pinned");

    let reply = compiler.served(&bake(&json!({})), &model(no_faces()), Some(&mixed));

    assert_eq!(baked(&reply).count("recordedParts"), DISTINCT_PARTS - 1);
    let requested: Vec<&str> = compiler
        .requested
        .iter()
        .flatten()
        .map(String::as_str)
        .collect();
    assert!(
        requested.contains(&format!("parts/{SLOPE}").as_str()),
        "{requested:?}"
    );
    assert!(
        !requested.contains(&format!("parts/{BRICK}").as_str()),
        "{requested:?}"
    );
}

type Segments = Vec<(&'static str, Vec<u8>)>;

fn replaced(segments: &Segments, name: &str, bytes: Vec<u8>) -> Segments {
    segments
        .iter()
        .map(|(segment, old)| {
            (
                *segment,
                if *segment == name {
                    bytes.clone()
                } else {
                    old.clone()
                },
            )
        })
        .collect()
}

fn without(segments: &Segments, name: &str) -> Segments {
    segments
        .iter()
        .filter(|(segment, _)| *segment != name)
        .cloned()
        .collect()
}

#[test]
fn connector_face_segments_are_all_or_nothing_and_each_malformed_column_is_refused_by_name() {
    let mut compiler = Compiler::new("pinned");
    let request = bake(&json!({}));
    let faces = one_male_face();
    let cases: Vec<(&str, Segments, &str)> = vec![
        (
            "one segment left out",
            without(&faces, "faceCaps"),
            "got 12 of the 13 connector face segments",
        ),
        (
            "a gender that is neither male nor female",
            replaced(&faces, "faceGenders", vec![2]),
            "face 0 has gender 2, not 0 or 1",
        ),
        (
            "a direction past the six axis directions",
            replaced(&faces, "faceDirections", vec![6]),
            "face 0 has direction 6, not 0 to 5",
        ),
        (
            "a slide that is not a flag",
            replaced(&faces, "faceSlides", vec![2]),
            "face 0 has slide 2, not 0 or 1",
        ),
        (
            "a column a value short",
            replaced(&faces, "faceCaps", Vec::new()),
            "the faceCaps segment has 0 values for 1 faces",
        ),
        (
            "coordinates that are not whole words",
            replaced(&faces, "faceSixteenths", vec![0; 5]),
            "the faceSixteenths segment is not whole 4-byte values",
        ),
        (
            "pieces that are not whole half-words",
            replaced(&faces, "facePieces", vec![0; 3]),
            "the facePieces segment is not whole 2-byte values",
        ),
        (
            "a piece for each of two faces when there is one",
            replaced(&faces, "facePieces", vec![0; 4]),
            "the facePieces segment has 2 values for 1 faces",
        ),
        (
            "groups that are not a list of strings",
            replaced(&faces, "faceGroups", b"{}".to_vec()),
            "the faceGroups segment is not a list of strings",
        ),
        (
            "part starts that run backwards",
            replaced(&faces, "faceStarts", words(&[0, 2, 1])),
            "face part starts range 2..1 runs backwards",
        ),
        (
            "part starts that leave a face out",
            replaced(&faces, "faceStarts", words(&[0, 0, 0])),
            "the face part starts must run from 0 to the 1 faces",
        ),
        (
            "faces for fewer instances than are drawn",
            replaced(&faces, "faceParts", words(&[0, 0])),
            "connector faces for 2 instances, but 3 are drawn",
        ),
        (
            "an instance naming a face part the bake didn't get",
            replaced(&faces, "faceParts", words(&[0, 0, 2])),
            "an instance names face part 2, but the bake got 2",
        ),
    ];

    let placed = compiler.served(&request, &model(faces.clone()), None);

    assert!(
        baked(&placed).header["lattice"].is_object(),
        "{}",
        placed.header
    );
    for (case, segments, expected) in cases {
        let reply = compiler.call(&request, &model(segments), None);
        assert_eq!(reply.status(), "error", "{case}: {}", reply.header);
        assert!(
            reply.message().contains(expected),
            "{case}: {}",
            reply.message()
        );
    }
}

#[test]
fn bake_inputs_that_do_not_fit_the_model_are_refused() {
    let mut compiler = Compiler::new("pinned");
    let shard = |from: usize, to: usize, of: usize| {
        bake(&json!({ "shard": { "from": from, "to": to, "of": of, "visibilityOnly": true } }))
    };
    let whole_mask = model(Vec::new());
    let short_mask = replaced(&whole_mask, "drawn", vec![1; INSTANCES - 1]);
    let cases: Vec<(&str, Value, &Segments, &str)> = vec![
        (
            "a drawn mask for fewer instances than the model has",
            shard(0, 1, 1),
            &short_mask,
            "drawn mask for 2 instances, but the model has 3",
        ),
        (
            "a shard that runs backwards",
            shard(2, 1, 3),
            &whole_mask,
            "bake shard 2..1 of 3 is not a slice of the candidates",
        ),
        (
            "a shard past the candidates",
            shard(0, 4, 3),
            &whole_mask,
            "bake shard 0..4 of 3 is not a slice of the candidates",
        ),
        (
            "a shard of no candidates",
            shard(0, 0, 0),
            &whole_mask,
            "bake shard 0..0 of 0 is not a slice of the candidates",
        ),
    ];

    let whole = compiler.served(&shard(0, 1, 1), &whole_mask, None);

    baked(&whole);
    for (case, request, segments, expected) in cases {
        let reply = compiler.call(&request, segments, None);
        assert_eq!(reply.status(), "error", "{case}: {}", reply.header);
        assert!(
            reply.message().contains(expected),
            "{case}: {}",
            reply.message()
        );
    }
}

#[test]
fn kept_parts_resume_only_under_the_library_they_were_baked_with() {
    let mut compiler = Compiler::new("first");
    let placement = bake(&json!({
        "shard": { "from": 0, "to": 0, "of": 1, "visibilityOnly": false },
        "keepParts": true,
    }));
    let cover = bake(&json!({ "shard": { "from": 0, "to": 1, "of": 1, "visibilityOnly": true } }));

    baked(&compiler.served(&placement, &model(no_faces()), None));
    let resumed = compiler.served(&cover, &model(Vec::new()), None);
    baked(&compiler.served(&placement, &model(no_faces()), None));
    compiler.rekey("second");
    let recompiled = compiler.served(&cover, &model(Vec::new()), None);

    assert_eq!(baked(&resumed).count("resumedParts"), DISTINCT_PARTS);
    assert_eq!(baked(&recompiled).count("resumedParts"), 0);
    assert_eq!(recompiled.header["cover"], resumed.header["cover"]);
    assert_eq!(
        recompiled.range(&recompiled.header["blobs"]["visibleBits"]),
        resumed.range(&resumed.header["blobs"]["visibleBits"])
    );
}

#[test]
fn kept_parts_resume_only_under_the_records_they_were_baked_from() {
    let mut compiler = Compiler::new("pinned");
    let records = compiled_records(&mut compiler);
    let sent = |key: &'static str| Records {
        key,
        files: vec![(BRICK, &records[0]), (SLOPE, &records[1])],
        references: vec![BRICK, SLOPE],
    };
    let placement = bake(&json!({
        "shard": { "from": 0, "to": 0, "of": 1, "visibilityOnly": false },
        "keepParts": true,
    }));
    let cover = bake(&json!({ "shard": { "from": 0, "to": 1, "of": 1, "visibilityOnly": true } }));

    let resumed_under = ["first records", "second records"].map(|key| {
        baked(&compiler.served(&placement, &model(no_faces()), Some(&sent("first records"))));
        let reply = compiler.served(&cover, &model(Vec::new()), Some(&sent(key)));
        baked(&reply).count("resumedParts")
    });

    assert_eq!(resumed_under, [DISTINCT_PARTS, 0]);
}
