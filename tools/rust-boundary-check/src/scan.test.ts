import { describe, expect, it } from "vitest";
import {
  boundaryViolations,
  crateViolations,
  stringLiterals,
  testOnlyModules,
  type BoundaryViolation,
  type RustFile,
  type RustFileRole,
} from "./scan.ts";

const CRATES = "/repo/crates";
const CRATE = "/repo/crates/brick-example";
const LIB = `${CRATE}/src/lib.rs`;
const BUILD = `${CRATE}/build.rs`;
const MANIFEST_DIR_OUTSIDE_INCLUDE =
  "CARGO_MANIFEST_DIR outside include!, include_str! and include_bytes!";

function file(role: RustFileRole, source: string, path = LIB): RustFile {
  return { path, crateDir: CRATE, role, source };
}

function described(violation: BoundaryViolation): string {
  return `${violation.line} ${violation.through} ${violation.reads}`;
}

function reads(role: RustFileRole, source: string, path?: string): string[] {
  return boundaryViolations(file(role, source, path), CRATES).map(described);
}

function crateReads(files: Record<string, string>): string[] {
  return crateViolations(
    {
      dir: CRATE,
      buildScript: BUILD,
      files: new Map(Object.entries(files).map(([path, source]) => [`${CRATE}/${path}`, source])),
    },
    CRATES,
  ).map((violation) => `${violation.path.slice(CRATE.length + 1)}:${described(violation)}`);
}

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
    [
      "a path joined from pieces that each stay inside crates/",
      'fn main() {\n    let _ = fs::read(Path::new("..").join("..").join("docs").join("table.json"));\n}\n',
      ["2 build script /repo/crates"],
    ],
    [
      "a path split across concat!",
      'const TABLE: &str = concat!("../", "../docs/table.json");\n',
      ["1 build script /repo/docs/table.json"],
    ],
    [
      "a path from CARGO_MANIFEST_DIR read at run time",
      'fn main() {\n    let root = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap()).join("..").join("..").join("docs");\n}\n',
      [`2 CARGO_MANIFEST_DIR ${MANIFEST_DIR_OUTSIDE_INCLUDE}`, "2 build script /repo/crates"],
    ],
    [
      "a climb out of OUT_DIR",
      'fn main() {\n    let root = Path::new(&env::var("OUT_DIR").unwrap()).ancestors().nth(6).unwrap().join("docs/table.json");\n}\n',
      ["2 build script a climb with .ancestors()"],
    ],
    [
      "a climb from its own directory",
      'fn main() {\n    let root = fs::canonicalize("codes.json").unwrap().parent().unwrap().parent().unwrap().join("docs");\n}\n',
      ["2 build script a climb with .parent()"],
    ],
  ])("refuses a build script that reads %s", (_, source, expected) => {
    expect(reads("build-script", source, BUILD)).toEqual(expected);
  });

  it.each([
    [
      "a variable read at run time",
      'fn main() {\n    let _ = std::fs::read(std::env::var("SOMEWHERE").unwrap_or_default());\n}\n',
      ["2 environment a lookup of SOMEWHERE"],
    ],
    [
      "a variable read at compile time",
      'const ROOT: &str = env!("SOMEWHERE");\nconst MAYBE: Option<&str> = option_env!("ELSEWHERE");\n',
      ["1 environment a lookup of SOMEWHERE", "2 environment a lookup of ELSEWHERE"],
    ],
    [
      "an imported lookup",
      'use std::env::var;\nfn main() {\n    let _ = std::fs::read(var("SOMEWHERE").unwrap());\n}\n',
      ["3 environment a lookup of SOMEWHERE"],
    ],
    [
      "a lookup passed as a function",
      'fn main() {\n    let roots: Vec<_> = ["SOMEWHERE"].iter().map(std::env::var).collect();\n}\n',
      ["2 environment a lookup it can't follow: env::var"],
    ],
    [
      "every variable",
      "fn main() {\n    let all: Vec<_> = std::env::vars_os().collect();\n}\n",
      ["2 environment a lookup it can't follow: env::vars_os()"],
    ],
    [
      "a variable named at run time",
      'fn main() {\n    let name = "SOMEWHERE";\n    let _ = std::env::var(name);\n}\n',
      ["3 environment a lookup it can't follow: env::var(name)"],
    ],
    [
      "a renamed lookup",
      'use std::env::var as getenv;\nfn main() {\n    let _ = getenv("SOMEWHERE");\n}\n',
      ["1 environment a renamed environment lookup: var as getenv"],
    ],
  ])("refuses a build script that reads a path from %s", (_, source, expected) => {
    expect(reads("build-script", source, BUILD)).toEqual(expected);
  });

  it("lets a build script read OUT_DIR, and run-time code read its own settings", () => {
    const build =
      'fn main() {\n    let out = PathBuf::from(std::env::var("OUT_DIR").unwrap()).join("codes.rs");\n    std::fs::write(out, "").unwrap();\n}\n';
    expect(reads("build-script", build, BUILD)).toEqual([]);
    const runtime =
      'pub fn threads() -> Option<String> {\n    std::env::var("BRR_THREADS").ok()\n}\n';
    expect(reads("source", runtime)).toEqual([]);
  });

  it("refuses a build helper that reads another variable beside OUT_DIR", () => {
    const helper =
      'pub fn generate(file: &str) {\n    let out = PathBuf::from(env::var("OUT_DIR").unwrap()).join(file);\n    let root = PathBuf::from(env::var("SOMEWHERE").unwrap());\n    let _ = (out, root);\n}\n';
    expect(reads("source", helper)).toEqual(["3 environment a lookup of SOMEWHERE"]);
  });

  it("leaves code that reads OUT_DIR only through an include out of the build-time rules", () => {
    const library = [
      'pub mod constants { include!(concat!(env!("OUT_DIR"), "/constants.rs")); }',
      'pub fn home() -> Option<String> { std::env::var("HOME").ok() }',
      "pub fn up(path: &Path) -> Option<&Path> { path.parent() }",
      "",
    ].join("\n");
    expect(reads("source", library)).toEqual([]);
  });

  it("lets a build script read its own crate and its sibling crates", () => {
    const source = [
      'const OWN: &str = "codes.json";',
      'const SIBLING: &str = "../brick-connect/codes.json";',
      'const NESTED: &str = "tables/axis/codes.json";',
      'const JOINED: &str = concat!("tables/", "axis.json");',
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
    [
      "concat! whose first piece stays inside",
      'const TEXT: &str = include_str!(concat!("../", "../../docs/facts.json"));\n',
      "/repo/docs/facts.json",
    ],
    [
      "concat! split inside a path segment",
      'const TEXT: &str = include_str!(concat!("..", "/../../docs/facts.json"));\n',
      "/repo/docs/facts.json",
    ],
    [
      "a bracketed include_str!",
      'const TEXT: &str = include_str!["../../../docs/facts.json"];\n',
      "/repo/docs/facts.json",
    ],
    [
      "a path-qualified include_str! and concat!",
      'const TEXT: &str = std::include_str!(core::concat!("../../../docs/", "facts.json"));\n',
      "/repo/docs/facts.json",
    ],
  ])("refuses library code that includes a file outside crates/ with %s", (_, source, outside) => {
    expect(reads("source", source)).toEqual([`1 include ${outside}`]);
  });

  it.each([
    [
      "a non-literal piece",
      'const TEXT: &str = include_str!(concat!(env!("HOME"), "/facts.json"));\n',
      ['1 include a path it can\'t resolve: concat!(env!("HOME"), "/facts.json")'],
    ],
    [
      "a macro of its own",
      "const TEXT: &str = include_str!(facts_path!());\n",
      ["1 include a path it can't resolve: facts_path!()"],
    ],
    [
      "a climb out of OUT_DIR",
      'include!(concat!(env!("OUT_DIR"), "/../../../../../../docs/wire.rs"));\n',
      ["1 OUT_DIR a path that climbs out of OUT_DIR: /../../../../../../docs/wire.rs"],
    ],
  ])("refuses an include built from %s", (_, source, expected) => {
    expect(reads("source", source)).toEqual(expected);
  });

  it("lets library code include its own files and its build output", () => {
    const source = [
      '#![doc = include_str!("../README.md")]',
      'pub mod wire { include!(concat!(env!("OUT_DIR"), "/wire.rs")); }',
      'const CODES: &str = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/codes.json"));',
      'const SEPARATORS: [&str; 2] = ["/", "//"];',
      "",
    ].join("\n");
    expect(reads("source", source)).toEqual([]);
  });

  it.each([
    [
      "joins",
      'pub fn ldraw() -> PathBuf {\n    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..").join(".cache/ldraw")\n}\n',
      [`2 CARGO_MANIFEST_DIR ${MANIFEST_DIR_OUTSIDE_INCLUDE}`, "2 path literal /repo"],
    ],
    [
      ".parent()",
      'pub fn facts() -> PathBuf {\n    Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().parent().unwrap().join("docs/facts.json")\n}\n',
      [`2 CARGO_MANIFEST_DIR ${MANIFEST_DIR_OUTSIDE_INCLUDE}`],
    ],
    [
      ".ancestors()",
      'pub fn facts() -> PathBuf {\n    Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(2).unwrap().join("docs/facts.json")\n}\n',
      [`2 CARGO_MANIFEST_DIR ${MANIFEST_DIR_OUTSIDE_INCLUDE}`],
    ],
    [
      "a joined constant",
      'const UP: &str = "../..";\npub fn facts() -> PathBuf {\n    Path::new(env!("CARGO_MANIFEST_DIR")).join(UP).join("docs/facts.json")\n}\n',
      ["1 path literal /repo", `3 CARGO_MANIFEST_DIR ${MANIFEST_DIR_OUTSIDE_INCLUDE}`],
    ],
    [
      "env::var",
      'pub fn facts() -> PathBuf {\n    PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("../../docs/facts.json")\n}\n',
      [
        `2 CARGO_MANIFEST_DIR ${MANIFEST_DIR_OUTSIDE_INCLUDE}`,
        "2 path literal /repo/docs/facts.json",
      ],
    ],
    [
      "a name spelled with concat!",
      'pub fn root() -> String {\n    std::env::var(concat!("CARGO_", "MANIFEST_DIR")).unwrap()\n}\n',
      [`2 CARGO_MANIFEST_DIR ${MANIFEST_DIR_OUTSIDE_INCLUDE}`],
    ],
  ])(
    "refuses library code that builds a path from CARGO_MANIFEST_DIR with %s",
    (_, source, expected) => {
      expect(reads("source", source)).toEqual(expected);
    },
  );

  it("refuses library code that climbs out of OUT_DIR", () => {
    const source =
      'pub fn facts() -> PathBuf {\n    Path::new(&std::env::var("OUT_DIR").unwrap()).parent().unwrap().join("facts.json")\n}\n';
    expect(reads("source", source)).toEqual(["2 OUT_DIR a climb with .parent()"]);
  });

  it("refuses a renamed include macro and a module placed with #[path]", () => {
    const source = [
      "use std::include_str as text;",
      'const FACTS: &str = text!("../../../docs/facts.json");',
      '#[path = "../../../docs/facts.rs"]',
      "mod facts;",
      "",
    ].join("\n");
    expect(reads("source", source)).toEqual([
      "1 macro alias a renamed include macro: include_str as text",
      "2 path literal /docs/facts.json",
      "3 path attribute a module placed with #[path]",
      "3 path literal /docs/facts.rs",
    ]);
  });

  it("ignores paths in comments", () => {
    const source = [
      '// const FACTS: &str = include_str!("../../../docs/facts.json");',
      '/* const ROOT: &str = env!("CARGO_MANIFEST_DIR"); */',
      "pub fn kernel() {}",
      "",
    ].join("\n");
    expect(reads("source", source)).toEqual([]);
  });

  it("lets tests read their inputs from anywhere", () => {
    const outside =
      'const WAGONS: &str = include_str!("../../../packages/import/test-data/wagons.ldr");\n';
    const manifest =
      'fn root() -> PathBuf { Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.cache/ldraw") }\n';
    expect(reads("test", outside + manifest, `${CRATE}/tests/wagons.rs`)).toEqual([]);
    const inTestModule = `pub fn kernel() {}\n\n#[cfg(test)]\nmod tests {\n    ${outside}    ${manifest}}\n`;
    expect(reads("source", inTestModule)).toEqual([]);
    const inTestFunction = `#[cfg(test)]\n#[allow(dead_code)]\n${manifest}`;
    expect(reads("source", inTestFunction)).toEqual([]);
  });

  it.each([
    [
      "a test module declared in the file",
      '#[cfg(test)]\nmod session_tests;\n\nconst FACTS: &str = include_str!("../../../docs/facts.json");\n',
      ["4 include /repo/docs/facts.json"],
    ],
    [
      "a test function",
      '#[cfg(test)]\nfn helper() {}\n\nconst FACTS: &str = include_str!("../../../docs/facts.json");\n',
      ["4 include /repo/docs/facts.json"],
    ],
    [
      "a test function holding a brace character",
      "#[cfg(test)]\nfn brace() -> char { '{' }\n\nconst FACTS: &str = include_str!(\"../../../docs/facts.json\");\n",
      ["4 include /repo/docs/facts.json"],
    ],
    [
      "a test field in a struct expression",
      'const PAIR: Pair = Pair {\n    #[cfg(test)] probe: 1,\n    facts: include_str!("../../../docs/facts.json"),\n};\n',
      ["3 include /repo/docs/facts.json"],
    ],
  ])("scans library code after %s", (_, source, expected) => {
    expect(reads("source", source)).toEqual(expected);
  });
});

describe("crateViolations", () => {
  const outsideInclude = 'pub const FACTS: &str = include_str!("../../../docs/facts.json");\n';

  it("exempts the files of test targets and test-only modules", () => {
    expect(
      crateReads({
        "src/lib.rs": "#[cfg(test)]\nmod session_tests;\npub fn kernel() {}\n",
        "src/session_tests.rs": "mod harness;\n",
        "src/session_tests/harness.rs": outsideInclude,
        "tests/wagons.rs": outsideInclude,
        "benches/bake.rs": outsideInclude,
      }),
    ).toEqual([]);
  });

  it("scans a test-only module placed with #[path], and a test file included as code", () => {
    expect(
      crateReads({
        "src/lib.rs": [
          '#[cfg(test)]\n#[path = "helpers.rs"]\nmod probes;',
          'include!("../tests/escape.rs");',
          "",
        ].join("\n"),
        "src/probes.rs": outsideInclude,
        "src/helpers.rs": outsideInclude,
        "tests/escape.rs": outsideInclude,
      }),
    ).toEqual([
      "src/probes.rs:1 include /repo/docs/facts.json",
      "src/helpers.rs:1 include /repo/docs/facts.json",
      "tests/escape.rs:1 include /repo/docs/facts.json",
    ]);
  });
});

describe("testOnlyModules", () => {
  it("names the modules a #[cfg(test)] declaration brings in, unless #[path] places them", () => {
    const source = [
      "#[cfg(test)]",
      "mod session_tests;",
      "#[cfg(test)] pub(crate) mod probes;",
      '#[cfg(test)] #[path = "elsewhere.rs"] mod placed;',
      "#[cfg(test)] mod inline { }",
      "mod kernel;",
      "",
    ].join("\n");
    expect(testOnlyModules(source)).toEqual(["session_tests", "probes"]);
  });
});

describe("stringLiterals", () => {
  it.each([
    ["escaped quotes", 'let s = "a \\" b"; let t = "c";', ['a " b', "c"]],
    [
      "line continuations",
      'let s = "../\\\n\n    ../docs"; let t = "a\\\r\n\tb";',
      ["../../docs", "ab"],
    ],
    [
      "character codes",
      'let s = "\\x2e\\u{2e}/\\u{1F6E4}"; let t = "\\\\x2e";',
      ["../\u{1F6E4}", "\\x2e"],
    ],
    ["raw strings with hashes", 'let s = r#"a "quoted" b"#;', ['a "quoted" b']],
    ["byte strings", 'let s = b"ab"; let r = br"cd";', ["ab", "cd"]],
    ["a quote char literal", 'let q = \'"\'; let s = "x";', ["x"]],
    ["a lifetime before a string", "fn f<'a>(x: &'a str) -> &'a str { \"y\" }", ["y"]],
    ["strings in comments", '// "a"\n/* "b" /* "c" */ */ let s = "d";', ["d"]],
  ])("reads %s the way Rust does", (_, source, expected) => {
    expect(stringLiterals(source).map((literal) => literal.value)).toEqual(expected);
  });
});
