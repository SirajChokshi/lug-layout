import { describe, expect, it } from "vitest";
import { appCodeViolations, type AppRatchet, type ScannedCrate } from "./app-code.ts";
import { nonTestCode } from "./scan.ts";

const POLICY = { app: ["brick-track", "brick-compile-cli"], partNumbers: ["brick-compile-cli"] };
const FROZEN = "crates/brick-compile/src/vehicle.rs";
const NO_RATCHET: AppRatchet = { appLines: {}, frozen: [] };
const RATCHET: AppRatchet = { appLines: { "brick-compile": 3 }, frozen: [FROZEN] };
const noData = (_path: string): string | null => null;
const part = (path: string, line: number, text: string) => ({
  kind: "part-number",
  path,
  line,
  text,
});

function crate(name: string, files: Record<string, string>): ScannedCrate {
  return {
    name,
    files: Object.entries(files).map(([path, source]) => ({ path, ...nonTestCode(source) })),
  };
}

function violations(crates: ReadonlyArray<ScannedCrate>, ratchet = NO_RATCHET, read = noData) {
  return appCodeViolations(POLICY, ratchet, crates, read);
}

const COMPILER = crate("brick-compile", {
  [FROZEN]:
    "pub struct Vehicle;\n\npub fn bogies() {}\n#[cfg(test)]\nmod tests {\n    fn wagon() {}\n}\n",
  "crates/brick-compile/src/lib.rs": "pub mod vehicle;\npub mod record;\n",
});

describe("appCodeViolations", () => {
  it("accepts a core crate whose app words sit only in tests, attributes, prose, longer words and generic uses", () => {
    const layout = crate("brick-layout", {
      "crates/brick-layout/src/lib.rs": [
        "#[track_caller]",
        "pub fn check(tracked: bool, railing: u32, roadmap: u32) { assert!(tracked); }",
        "pub fn rolling_sum(values: &[i64]) -> i64 { values.iter().sum() }",
        "pub fn track_visited(seen: &mut Vec<u32>, id: u32) { seen.push(id); }",
        "pub fn glyph_advance(width: f32) -> f32 { width }",
        '#[doc = "Keeps track of the lattice phase."]',
        "pub struct Phase;",
        'pub fn fail() -> String { String::from("lost track of the stud layer") }',
        "#[test]",
        "fn adds_rail_lengths() {}",
        '#[cfg(all(test, feature = "probe"))]',
        "pub mod probe {",
        "    pub fn road_probe() {}",
        "}",
        "#[cfg(test)]",
        "mod tests {",
        "    #[cfg(test)]",
        "    fn probe() {}",
        '    const ID: &str = "tracks";',
        "    fn wagon() {}",
        "}",
        "pub fn rest() {}",
        "",
      ].join("\n"),
    });
    const track = crate("brick-track", {
      "crates/brick-track/src/lib.rs": "pub struct TrackNetwork;\n",
    });
    expect(violations([layout, track, COMPILER], RATCHET)).toEqual([]);
  });

  it("names each line of a core crate that names an app concept, in code, in a one-word string, or as a compound", () => {
    const layout = crate("brick-layout", {
      "crates/brick-layout/src/snap.rs": [
        "pub fn snap() {}",
        "pub fn rail_heads() {}",
        'const KIND: &str = "wagon";',
        "pub struct BlueBrickMap;",
        "#[cfg(not(test))]",
        "pub fn rolling_stock_count(set: WheelSet) -> usize { 0 }",
        "pub fn plan_glyph_bytes() {}",
        "pub const MILS_MODULE_STUDS: u32 = 32;",
        "#[cfg(any(test, unix))]",
        "pub fn road_width() {}",
        "#[cfg(all(not(test), unix))]",
        "pub fn pier_height() {}",
        'const FAULT: &str = "the rail profile has no head band";',
        "pub fn track_speed() {}",
        "pub struct TrackBed;",
        "",
      ].join("\n"),
    });
    expect(violations([layout])).toEqual([
      {
        kind: "app-lines",
        crate: "brick-layout",
        allowed: 0,
        frozenLines: 0,
        found: [
          { path: "crates/brick-layout/src/snap.rs", line: 2, words: ["rail"] },
          { path: "crates/brick-layout/src/snap.rs", line: 3, words: ["wagon"] },
          { path: "crates/brick-layout/src/snap.rs", line: 4, words: ["bluebrick"] },
          { path: "crates/brick-layout/src/snap.rs", line: 6, words: ["rollingstock", "wheelset"] },
          { path: "crates/brick-layout/src/snap.rs", line: 7, words: ["planglyph"] },
          { path: "crates/brick-layout/src/snap.rs", line: 8, words: ["mils"] },
          { path: "crates/brick-layout/src/snap.rs", line: 10, words: ["road"] },
          { path: "crates/brick-layout/src/snap.rs", line: 12, words: ["pier"] },
          { path: "crates/brick-layout/src/snap.rs", line: 13, words: ["rail"] },
          { path: "crates/brick-layout/src/snap.rs", line: 14, words: ["track"] },
          { path: "crates/brick-layout/src/snap.rs", line: 15, words: ["track"] },
        ],
      },
    ]);
  });

  it("counts the importer's frozen code and its other app lines as one budget that refuses growth anywhere and asks to be lowered when it shrinks", () => {
    const moved = crate("brick-compile", {
      [FROZEN]: "pub struct Vehicle;\n",
      "crates/brick-compile/src/lib.rs": "pub mod vehicle;\npub fn bogies() {}\n",
    });
    expect(violations([moved], RATCHET)).toEqual([]);
    const grown = crate("brick-compile", {
      [FROZEN]: "pub struct Vehicle;\npub fn bogies() {}\n",
      "crates/brick-compile/src/lib.rs": "pub mod vehicle;\n",
      "crates/brick-compile/src/couplers.rs": "pub fn couple(train: u32) {}\n",
    });
    expect(violations([grown], RATCHET)).toEqual([
      {
        kind: "app-lines",
        crate: "brick-compile",
        allowed: 3,
        frozenLines: 2,
        found: [
          { path: "crates/brick-compile/src/lib.rs", line: 1, words: ["vehicle"] },
          { path: "crates/brick-compile/src/couplers.rs", line: 1, words: ["train"] },
        ],
      },
    ]);
    const shrunk = crate("brick-compile", {
      [FROZEN]: "pub struct Vehicle;\n",
      "crates/brick-compile/src/lib.rs": "pub mod record;\n",
    });
    expect(violations([shrunk], RATCHET)).toEqual([
      { kind: "app-lines-lower", crate: "brick-compile", allowed: 3, count: 1 },
    ]);
  });

  it("refuses part and set numbers in any crate but the exempt ones, app crates included, and leaves primitives, templates and plain numbers alone", () => {
    const layout = crate("brick-layout", {
      "crates/brick-layout/src/lib.rs": [
        'const NAMES: [&str; 4] = ["3626bpr0001.dat", "103671-f1.dat", "u9017.dat", "s/cog2.dat"];',
        'const IDS: [&str; 3] = ["ldraw:u9017", "10017-1", "973pb001"];',
        'const PRIMITIVES: [&str; 6] = ["stud4.dat", "48\\\\4-4cyli.dat", "1-16chrd.dat", "11-16cyli.dat", "t04i0625.dat", "box3#8p.dat"];',
        'const PLAIN: [&str; 9] = ["1024", "2026", "250ms", "1024x768", "1080p", "4096px", "100th", "{part}.dat", "ldraw:{}"];',
        "",
      ].join("\n"),
    });
    const track = crate("brick-track", {
      "crates/brick-track/src/lib.rs": '\nconst P: &str = "ldraw:2865";\n',
    });
    const cli = crate("brick-compile-cli", {
      "crates/brick-compile-cli/src/main.rs": 'const P: &str = "3701.dat";\n',
    });
    expect(violations([layout, track, cli])).toEqual([
      part("crates/brick-layout/src/lib.rs", 1, "3626bpr0001.dat"),
      part("crates/brick-layout/src/lib.rs", 1, "103671-f1.dat"),
      part("crates/brick-layout/src/lib.rs", 1, "u9017.dat"),
      part("crates/brick-layout/src/lib.rs", 1, "s/cog2.dat"),
      part("crates/brick-layout/src/lib.rs", 2, "ldraw:u9017"),
      part("crates/brick-layout/src/lib.rs", 2, "10017-1"),
      part("crates/brick-layout/src/lib.rs", 2, "973pb001"),
      part("crates/brick-track/src/lib.rs", 2, "ldraw:2865"),
    ]);
  });

  it.each([
    ["parentheses", 'include_str!("known-parts.json")'],
    ["brackets", 'include_str!["known-parts.json"]'],
    ["braces", 'include_bytes!{"known-parts.json"}'],
  ])(
    "reads the data files code includes with %s, but not documentation an attribute includes",
    (_, include) => {
      const geom = crate("brick-geom", {
        "crates/brick-geom/src/lib.rs": `#![doc = include_str!("../README.md")]\nconst KNOWN: &str = ${include};\n`,
      });
      const files = new Map([
        ["crates/brick-geom/README.md", "Rotates 3001.dat"],
        [
          "crates/brick-geom/src/known-parts.json",
          '[\n  "3001",\n  "ldraw:3811",\n  "10017-1"\n]\n',
        ],
      ]);
      expect(violations([geom], NO_RATCHET, (path) => files.get(path) ?? null)).toEqual([
        {
          kind: "part-number",
          path: "crates/brick-geom/src/known-parts.json",
          line: 3,
          text: "ldraw:3811",
        },
        {
          kind: "part-number",
          path: "crates/brick-geom/src/known-parts.json",
          line: 4,
          text: "10017-1",
        },
      ]);
    },
  );

  it("refuses a frozen file that's gone and app lines given to a crate that isn't there", () => {
    const ratchet = { appLines: { "brick-compiler": 3 }, frozen: [FROZEN] };
    expect(violations([], ratchet)).toEqual([
      { kind: "unknown-crate", crate: "brick-compiler" },
      { kind: "frozen-missing", path: FROZEN },
    ]);
  });
});
