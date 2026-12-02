import { describe, expect, it } from "vitest";
import { boundaryViolations, stringLiterals, type RustFile, type RustFileRole } from "./scan.ts";

const CRATES = "/repo/crates";
const CRATE = "/repo/crates/brick-example";

function file(role: RustFileRole, source: string, path = `${CRATE}/src/lib.rs`): RustFile {
  return { path, crateDir: CRATE, role, source };
}

function reads(role: RustFileRole, source: string, path?: string): string[] {
  return boundaryViolations(file(role, source, path), CRATES).map(
    (violation) => `${violation.line} ${violation.through} ${violation.reads}`,
  );
}

const BUILD = `${CRATE}/build.rs`;

describe("boundaryViolations", () => {
  it.each([
    [
      "a table in the TypeScript workspace",
      'const TABLE: &str = "../../packages/schema/src/compiler-wire/wire-constants.json";\n',
      ["1 build script /repo/packages/schema/src/compiler-wire/wire-constants.json"],
    ],
    [
      "a rerun-if-changed path outside crates/",
      'fn main() {\n    println!("cargo:rerun-if-changed=../../package.json");\n}\n',
      ["2 build script /repo/package.json"],
    ],
    [
      "a raw string path outside crates/",
      'const TABLE: &str = r#"../../docs/table.json"#;\n',
      ["1 build script /repo/docs/table.json"],
    ],
    [
      "an absolute path",
      'const TABLE: &str = "/etc/codes.json";\n',
      ["1 build script /etc/codes.json"],
    ],
  ])("refuses a build script that reads %s", (_, source, expected) => {
    expect(reads("build-script", source, BUILD)).toEqual(expected);
  });

  it("lets a build script read its own crate and its sibling crates", () => {
    const source = [
      'const OWN: &str = "codes.json";',
      'const SIBLING: &str = "../brick-connect/codes.json";',
      'const NESTED: &str = "tables/axis/codes.json";',
      'fn main() { println!("cargo:rerun-if-changed=codes.json"); panic!("a/b is not a path {}", OWN); }',
      "",
    ].join("\n");
    expect(reads("build-script", source, BUILD)).toEqual([]);
  });

  it.each([
    [
      "include_str!",
      'const TEXT: &str = include_str!("../../../packages/test.txt");\n',
      "/repo/packages/test.txt",
    ],
    [
      "include_bytes!",
      'const DATA: &[u8] = include_bytes!("../../../.cache/x.bin");\n',
      "/repo/.cache/x.bin",
    ],
    [
      "include! from the manifest directory",
      'include!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../docs/wire.rs"));\n',
      "/repo/docs/wire.rs",
    ],
  ])("refuses library code that includes a file outside crates/ with %s", (_, source, outside) => {
    expect(reads("source", source)).toEqual([`1 include ${outside}`]);
  });

  it("lets library code include its own files and its build output", () => {
    const source = [
      '#![doc = include_str!("../README.md")]',
      'pub mod wire { include!(concat!(env!("OUT_DIR"), "/wire.rs")); }',
      'const CODES: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/codes.json"));',
      "",
    ].join("\n");
    expect(reads("source", source)).toEqual([]);
  });

  it("refuses library code that reads outside crates/ from the manifest directory", () => {
    const source = [
      "use std::path::Path;",
      "pub fn ldraw() -> std::path::PathBuf {",
      '    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..").join(".cache/ldraw")',
      "}",
      "",
    ].join("\n");
    expect(reads("source", source)).toEqual(["3 CARGO_MANIFEST_DIR /repo/.cache/ldraw"]);
  });

  it("lets tests read their inputs from anywhere", () => {
    const outside =
      'const WAGONS: &str = include_str!("../../../packages/import/test-data/wagons.ldr");\n';
    const manifest =
      'fn root() -> PathBuf { Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.cache/ldraw") }\n';
    expect(reads("test", outside + manifest, `${CRATE}/tests/wagons.rs`)).toEqual([]);
    const inTestModule = `pub fn kernel() {}\n\n#[cfg(test)]\nmod tests {\n    ${outside}    ${manifest}}\n`;
    expect(reads("source", inTestModule)).toEqual([]);
  });
});

describe("stringLiterals", () => {
  it.each([
    ["escaped quotes", 'let s = "a \\" b"; let t = "c";', ['a " b', "c"]],
    ["raw strings with hashes", 'let s = r#"a "quoted" b"#;', ['a "quoted" b']],
    ["byte strings", 'let s = b"ab"; let r = br"cd";', ["ab", "cd"]],
    ["a quote char literal", 'let q = \'"\'; let s = "x";', ["x"]],
    ["a lifetime before a string", "fn f<'a>(x: &'a str) -> &'a str { \"y\" }", ["y"]],
  ])("reads %s the way Rust does", (_, source, expected) => {
    expect(stringLiterals(source).map((literal) => literal.value)).toEqual(expected);
  });
});
