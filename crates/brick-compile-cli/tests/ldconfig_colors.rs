use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

use serde_json::Value;

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/test-fixtures/ldconfig")
        .join(name)
}

fn ldconfig_colors(source: &str) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_ldconfig-colors"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("ldconfig-colors starts");
    child
        .stdin
        .take()
        .expect("ldconfig-colors reads stdin")
        .write_all(source.as_bytes())
        .expect("LDConfig text reaches ldconfig-colors");
    child.wait_with_output().expect("ldconfig-colors finishes")
}

#[test]
fn reads_each_edge_case_line_as_the_expected_bundle_colours() {
    let source = fs::read_to_string(fixture("edge-cases.ldr")).expect("edge-case LDConfig");
    let expected: Value = serde_json::from_str(
        &fs::read_to_string(fixture("edge-cases.colors.json")).expect("expected colours"),
    )
    .expect("expected colours are JSON");

    let output = ldconfig_colors(&source);

    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let colours: Value = serde_json::from_slice(&output.stdout).expect("colours are JSON");
    assert_eq!(colours, expected);
}

#[test]
fn refuses_a_colour_whose_edge_code_names_no_colour() {
    let output = ldconfig_colors("0 !COLOUR Lost_Edge CODE 1 VALUE #000000 EDGE 2\n");

    assert!(!output.status.success());
    assert_eq!(
        String::from_utf8_lossy(&output.stderr).trim(),
        "ldconfig-colors: LDConfig colour 1 (Lost_Edge) has no EDGE that resolves to a colour"
    );
}
