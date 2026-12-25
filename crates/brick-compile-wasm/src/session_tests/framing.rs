use serde_json::json;

use super::harness::{face_segments, framed, stud_primitives, table_depth, Frame, Reply};
use crate::session::Session;

const ONE_BRICK: &[u8] = b"0 one brick\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n";

fn read_model() -> Vec<u8> {
    Frame::default()
        .segment("source", ONE_BRICK)
        .encode(&json!({ "op": "readModel" }))
}

#[test]
fn malformed_frames_come_back_as_error_replies_and_the_session_keeps_serving() {
    let valid = read_model();
    let header_length = usize::try_from(u32::from_le_bytes(
        valid[..4].try_into().expect("a length prefix"),
    ))
    .expect("a small header");
    let source_past_the_end =
        json!({ "request": { "op": "readModel" }, "segments": { "source": [0, 999] } });
    let source_at_the_address_limit =
        json!({ "request": { "op": "readModel" }, "segments": { "source": [usize::MAX, 1] } });
    let cases: Vec<(&str, Vec<u8>, &str)> = vec![
        (
            "an empty request",
            Vec::new(),
            "shorter than its length prefix",
        ),
        (
            "three bytes",
            vec![1, 0, 0],
            "shorter than its length prefix",
        ),
        (
            "a header cut one byte short",
            valid[..4 + header_length - 1].to_vec(),
            "shorter than its header",
        ),
        (
            "the largest length prefix",
            [&u32::MAX.to_le_bytes()[..], &valid[4..]].concat(),
            "shorter than its header",
        ),
        (
            "a header that is not JSON",
            framed(b"{not json", b""),
            "request header",
        ),
        (
            "an envelope field the compiler doesn't know",
            framed(
                br#"{"request":{"op":"readModel"},"segments":{},"since":1}"#,
                b"",
            ),
            "unknown field `since`",
        ),
        (
            "an operation the compiler doesn't know",
            framed(br#"{"request":{"op":"paint"},"segments":{}}"#, b""),
            "unknown variant `paint`",
        ),
        (
            "an operation field the compiler doesn't know",
            framed(
                br#"{"request":{"op":"readModel","someNewFlag":true},"segments":{}}"#,
                b"",
            ),
            "unknown field `someNewFlag`",
        ),
        (
            "a field the compiler doesn't know on an operation that takes none",
            framed(
                br#"{"request":{"op":"readStudio","password":"x"},"segments":{}}"#,
                b"",
            ),
            "unknown field `password`",
        ),
        (
            "a field the compiler doesn't know on the other operation that takes none",
            framed(
                br#"{"request":{"op":"readBlueBrick","version":9},"segments":{}}"#,
                b"",
            ),
            "unknown field `version`",
        ),
        (
            "a request without the segment its operation reads",
            Frame::default().encode(&json!({ "op": "readModel" })),
            "has no source segment",
        ),
        (
            "a segment that runs past the payload",
            framed(
                &serde_json::to_vec(&source_past_the_end).expect("JSON"),
                ONE_BRICK,
            ),
            "runs past the request",
        ),
        (
            "a segment at the end of the address space",
            framed(
                &serde_json::to_vec(&source_at_the_address_limit).expect("JSON"),
                ONE_BRICK,
            ),
            "runs past the request",
        ),
        (
            "a model that is not UTF-8",
            Frame::default()
                .segment("source", &[0xff, 0xfe])
                .encode(&json!({ "op": "readModel" })),
            "source segment is not UTF-8",
        ),
        (
            "a library file that is not UTF-8",
            Frame::default()
                .segment("source", ONE_BRICK)
                .library("pinned", &[("parts/3001.dat", &[0xff, 0xfe])], &[])
                .encode(&json!({ "op": "readModel" })),
            "library file parts/3001.dat is not UTF-8",
        ),
    ];
    let mut session = Session::default();
    for (case, input, expected) in cases {
        let reply = Reply::parse(&session.handle(&input));
        assert_eq!(reply.status(), "error", "{case}: {}", reply.header);
        assert!(
            reply.message().contains(expected),
            "{case}: {}",
            reply.message()
        );
    }
    let reply = Reply::parse(&session.handle(&valid));
    assert_eq!(reply.status(), "read", "{}", reply.header);
    assert_eq!(reply.count("instances"), 1);
}

#[test]
fn every_truncation_of_a_bake_request_is_refused_without_trapping() {
    let request = json!({
        "op": "bake",
        "studPrimitives": stud_primitives(),
        "unofficialAllowlist": [],
        "colors": [],
        "tableDepthLdu": table_depth(),
        "vehicles": null,
        "shard": null,
    });
    let whole = Frame::default()
        .segment("source", ONE_BRICK)
        .segment("drawn", &[1])
        .segments(&face_segments(&[0], &[Vec::new()]))
        .library(
            "pinned",
            &[("custom.dat", b"0 custom\n")],
            &["parts/none.dat"],
        )
        .encode(&request);
    let reply = Reply::parse(&Session::default().handle(&whole));
    assert_eq!(reply.status(), "need", "{}", reply.header);
    for end in 0..whole.len() {
        let reply = Reply::parse(&Session::default().handle(&whole[..end]));
        assert_eq!(
            reply.status(),
            "error",
            "cut at byte {end}: {}",
            reply.header
        );
    }
}

#[cfg(feature = "studio")]
#[test]
fn a_studio_file_whose_text_outgrows_the_reply_header_is_refused_as_too_large() {
    let sent = |header_bytes: usize| {
        let archive = brick_studio::StudioArchive {
            entry: "model.ldr".to_string(),
            ldraw: "\u{1}".repeat(100),
            studio_version: None,
            converted_lines: 0,
            unconverted_lines: Vec::new(),
            bricklink_ids: std::collections::BTreeMap::new(),
            custom_parts: Vec::new(),
            custom_files: Vec::new(),
        };
        Reply::parse(&crate::frame::respond(
            &crate::session::studio_read(archive, header_bytes),
            &[],
        ))
    };
    let read = sent(1024);
    assert_eq!(read.status(), "read", "{}", read.header);
    let refused = sent(512);
    assert_eq!(refused.status(), "rejected", "{}", refused.header);
    assert_eq!(
        refused.header["reason"]["code"], "brick-studio:too-large",
        "{}",
        refused.header
    );
}
