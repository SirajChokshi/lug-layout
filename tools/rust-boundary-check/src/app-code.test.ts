import { describe, expect, it } from "vitest";
import { appCodeViolations, appWordsIn, type AppRatchet, type ScannedCrate } from "./app-code.ts";
import { nonTestCode } from "./scan.ts";

const POLICY = { app: ["brick-track", "brick-compile-cli"], partNumbers: ["brick-compile-cli"] };
const FROZEN = "crates/brick-compile/src/vehicle.rs";
const NO_RATCHET: AppRatchet = { appLines: {}, files: {} };
const RATCHET: AppRatchet = { appLines: { "brick-compile": 1 }, files: { [FROZEN]: 2 } };

function crate(name: string, files: Record<string, string>): ScannedCrate {
  return {
    name,
    files: Object.entries(files).map(([path, source]) => ({ path, ...nonTestCode(source) })),
  };
}

const COMPILER = crate("brick-compile", {
  [FROZEN]:
    "pub struct Vehicle;\n\npub fn bogies() {}\n#[cfg(test)]\nmod tests {\n    fn wagon() {}\n}\n",
  "crates/brick-compile/src/lib.rs": "pub mod vehicle;\npub mod record;\n",
});

describe("appWordsIn", () => {
  it("finds app words in snake case, camel case, compounds and text, and not inside longer words", () => {
    expect(appWordsIn("fn rail_scan(t: TrackPiece) -> BlueBrick")).toEqual([
      "rail",
      "track",
      "bluebrick",
    ]);
    expect(appWordsIn("WheelSet wheelsets MILS road-cells")).toEqual([
      "wheelset",
      "wheelsets",
      "mils",
      "road",
    ]);
    expect(appWordsIn("tracked trainer railing roadmap crossing")).toEqual([]);
  });
});

describe("appCodeViolations", () => {
  it("accepts a core crate free of app words outside tests, an app crate that names them, and the importer within its frozen budgets", () => {
    const layout = crate("brick-layout", {
      "crates/brick-layout/src/lib.rs":
        'pub fn mate() {}\n#[cfg(test)]\nmod tests {\n    #[cfg(test)]\n    fn probe() {}\n    const ID: &str = "tracks";\n    fn road() {}\n}\npub fn rest() {}\n',
    });
    const track = crate("brick-track", {
      "crates/brick-track/src/lib.rs": "pub struct TrackNetwork;\n",
    });
    expect(appCodeViolations(POLICY, RATCHET, [layout, track, COMPILER])).toEqual([]);
  });

  it("names each line of a core crate that names an app concept, in code or in a string", () => {
    const layout = crate("brick-layout", {
      "crates/brick-layout/src/snap.rs":
        'pub fn snap() {}\npub fn rail_heads() {}\nconst KIND: &str = "wagon";\n',
    });
    expect(appCodeViolations(POLICY, NO_RATCHET, [layout])).toEqual([
      {
        kind: "app-words",
        crate: "brick-layout",
        allowed: 0,
        found: [
          { path: "crates/brick-layout/src/snap.rs", line: 2, words: ["rail"] },
          { path: "crates/brick-layout/src/snap.rs", line: 3, words: ["wagon"] },
        ],
      },
    ]);
  });

  it("refuses the importer's app code growing in a frozen file or in a new file, and asks for lower budgets when it shrinks", () => {
    const grown = crate("brick-compile", {
      [FROZEN]: "pub struct Vehicle;\npub fn bogies() {}\npub fn couple() {}\n",
      "crates/brick-compile/src/lib.rs": "pub mod vehicle;\n",
      "crates/brick-compile/src/couplers.rs": "pub fn couple(train: u32) {}\n",
    });
    expect(appCodeViolations(POLICY, RATCHET, [grown])).toEqual([
      {
        kind: "app-words",
        crate: "brick-compile",
        allowed: 1,
        found: [
          { path: "crates/brick-compile/src/lib.rs", line: 1, words: ["vehicle"] },
          { path: "crates/brick-compile/src/couplers.rs", line: 1, words: ["train"] },
        ],
      },
      { kind: "frozen-over", path: FROZEN, lines: 3, budget: 2 },
    ]);
    const shrunk = crate("brick-compile", {
      [FROZEN]: "pub struct Vehicle;\n",
      "crates/brick-compile/src/lib.rs": "pub mod record;\n",
    });
    expect(appCodeViolations(POLICY, RATCHET, [shrunk])).toEqual([
      { kind: "app-words-lower", crate: "brick-compile", allowed: 1, count: 0 },
      { kind: "frozen-under", path: FROZEN, lines: 1, budget: 2 },
    ]);
  });

  it("refuses a part number in any crate but the exempt ones, app crates included", () => {
    const crates = [
      crate("brick-layout", { "crates/brick-layout/src/lib.rs": 'const P: &str = "3001.dat";\n' }),
      crate("brick-track", {
        "crates/brick-track/src/lib.rs": '\nconst P: &str = "ldraw:2865";\n',
      }),
      crate("brick-compile-cli", {
        "crates/brick-compile-cli/src/main.rs": 'const P: &str = "3701.dat";\n',
      }),
    ];
    expect(appCodeViolations(POLICY, NO_RATCHET, crates)).toEqual([
      { kind: "part-number", path: "crates/brick-layout/src/lib.rs", line: 1, text: "3001.dat" },
      { kind: "part-number", path: "crates/brick-track/src/lib.rs", line: 2, text: "ldraw:2865" },
    ]);
  });

  it("refuses a frozen file that's gone and app lines given to a crate that isn't there", () => {
    const ratchet = { appLines: { "brick-compiler": 3 }, files: { [FROZEN]: 2 } };
    expect(appCodeViolations(POLICY, ratchet, [])).toEqual([
      { kind: "unknown-crate", crate: "brick-compiler" },
      { kind: "frozen-missing", path: FROZEN },
    ]);
  });
});
