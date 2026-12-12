import { describe, expect, it } from "vitest";
import { type AppRatchet } from "./app-code.ts";
import { type KernelPolicy } from "./crate-graph.ts";
import {
  linesMovedOutOfFrozen,
  policyLoosening,
  ratchetLoosening,
  type BasePolicy,
} from "./ratchet.ts";

const VEHICLE = "crates/brick-compile/src/vehicle.rs";
const GLYPH = "crates/brick-compile/src/glyph/mod.rs";
const base: AppRatchet = { appLines: { "brick-compile": 14922 }, frozen: [GLYPH, VEHICLE] };
const everything = (): boolean => true;
const noMoves = new Map<string, string>();
const oddLinesAreCode = (_path: string, line: number): boolean => line % 2 === 1;

describe("ratchetLoosening", () => {
  it.each<[string, AppRatchet, (path: string) => boolean, ReadonlyMap<string, string>]>([
    ["the same ratchet", base, everything, noMoves],
    ["a lower budget", { ...base, appLines: { "brick-compile": 14000 } }, everything, noMoves],
    ["a deleted file dropped", { ...base, frozen: [VEHICLE] }, (path) => path !== GLYPH, noMoves],
    [
      "a frozen file ported to a plugin crate",
      { ...base, frozen: [GLYPH] },
      (path) => path !== VEHICLE,
      new Map([[VEHICLE, "crates/brick-rolling/src/vehicle.rs"]]),
    ],
    [
      "a frozen file moved inside the importer and listed",
      { ...base, frozen: [GLYPH, "crates/brick-compile/src/vehicle/mod.rs"] },
      (path) => path !== VEHICLE,
      new Map([[VEHICLE, "crates/brick-compile/src/vehicle/mod.rs"]]),
    ],
  ])("accepts %s", (_, head, exists, renames) => {
    expect(ratchetLoosening(base, head, exists, renames)).toEqual([]);
  });

  it.each<[string, AppRatchet, (path: string) => boolean, ReadonlyMap<string, string>, string]>([
    [
      "a raised budget",
      { ...base, appLines: { "brick-compile": 14923 } },
      everything,
      noMoves,
      "raises brick-compile's app lines from 14922 to 14923",
    ],
    [
      "a budget for a crate that had none",
      { ...base, appLines: { ...base.appLines, "brick-studio": 1 } },
      everything,
      noMoves,
      "raises brick-studio's app lines from 0 to 1",
    ],
    [
      "a newly frozen file",
      { ...base, frozen: [...base.frozen, "crates/brick-compile/src/couplers.rs"] },
      everything,
      noMoves,
      "adds crates/brick-compile/src/couplers.rs to the frozen files",
    ],
    [
      "a dropped file",
      { ...base, frozen: [VEHICLE] },
      everything,
      noMoves,
      `drops ${GLYPH} from the frozen files while it still exists`,
    ],
    [
      "a frozen file moved inside the importer without its entry",
      { ...base, frozen: [GLYPH] },
      (path) => path !== VEHICLE,
      new Map([[VEHICLE, "crates/brick-compile/src/vehicle/mod.rs"]]),
      `moves frozen ${VEHICLE} to crates/brick-compile/src/vehicle/mod.rs without listing it there`,
    ],
  ])("refuses %s", (_, head, exists, renames, problem) => {
    expect(ratchetLoosening(base, head, exists, renames)).toEqual([problem]);
  });
});

describe("linesMovedOutOfFrozen", () => {
  const RELAY = "crates/brick-compile/src/bluebrick/relay.rs";
  const PLACED = "crates/brick-compile/src/placed.rs";
  const block = [
    "fn placed_part(node: &Node) -> Option<Placed> {",
    "    let pose = node.pose()?;",
    "    let colour = node.colour.unwrap_or(DEFAULT_COLOUR);",
    "    Some(Placed { pose, colour })",
  ];
  const diff = (to: string, added: ReadonlyArray<string>) =>
    [
      `diff --git a/${RELAY} b/${RELAY}`,
      `--- a/${RELAY}`,
      `+++ b/${RELAY}`,
      "@@ -540,4 +539,0 @@",
      ...block.map((line) => `-${line}`),
      `diff --git a/${to} b/${to}`,
      "--- /dev/null",
      `+++ b/${to}`,
      `@@ -0,0 +1,${added.length} @@`,
      ...added.map((line) => `+${line}`),
    ].join("\n");
  const frozen = new Set([RELAY, VEHICLE]);

  it("finds a block moved from a frozen file into another compiler file, blank lines between its lines or not", () => {
    expect(linesMovedOutOfFrozen(diff(PLACED, block), frozen, everything)).toEqual([
      { path: PLACED, lines: 4 },
    ]);
    const spaced = block.flatMap((line) => [line, ""]);
    expect(linesMovedOutOfFrozen(diff(PLACED, spaced), frozen, oddLinesAreCode)).toEqual([
      { path: PLACED, lines: 4 },
    ]);
  });

  it("doesn't count short lines such as closing braces as moved", () => {
    const closers = ["}", "})?;", "Ok(())", "}"];
    const shortDiff = [
      `--- a/${RELAY}`,
      `+++ b/${RELAY}`,
      "@@ -540,4 +539,0 @@",
      ...closers.map((line) => `-${line}`),
      "--- /dev/null",
      `+++ b/${PLACED}`,
      "@@ -0,0 +1,4 @@",
      ...closers.map((line) => `+${line}`),
    ].join("\n");
    expect(linesMovedOutOfFrozen(shortDiff, frozen, everything)).toEqual([]);
  });

  it("leaves a block moved into another frozen file or into test code, and lines that match only one by one", () => {
    expect(linesMovedOutOfFrozen(diff(VEHICLE, block), frozen, everything)).toEqual([]);
    expect(linesMovedOutOfFrozen(diff(PLACED, block), frozen, () => false)).toEqual([]);
    const scattered = block.flatMap((line, i) => [line, `let unrelated_${i} = ${i};`]);
    expect(linesMovedOutOfFrozen(diff(PLACED, scattered), frozen, everything)).toEqual([]);
  });
});

describe("policyLoosening", () => {
  const before: BasePolicy = {
    kernel: ["brick-math", "brick-layout"],
    other: ["brick-compile", "brick-compile-cli", "brick-track"],
    app: ["brick-compile-cli", "brick-track"],
    importer: ["brick-compile"],
    partNumbers: ["brick-compile-cli"],
  };
  const head: KernelPolicy = {
    kernel: ["brick-math", "brick-layout"],
    other: ["brick-compile", "brick-compile-cli", "brick-track", "brick-mils"],
    allowed: [],
    app: ["brick-compile-cli", "brick-track", "brick-mils"],
    importer: ["brick-compile"],
    partNumbers: ["brick-compile-cli"],
  };

  it("accepts a new plugin crate joining app, and a deleted crate leaving its lists", () => {
    expect(policyLoosening(before, head)).toEqual([]);
    expect(policyLoosening(before, { ...head, kernel: ["brick-math"] })).toEqual([]);
  });

  it("refuses a crate leaving kernel or importer, any crate joining partNumbers, and an existing crate joining app", () => {
    const loosened: KernelPolicy = {
      ...head,
      kernel: ["brick-math"],
      other: [...head.other, "brick-layout"],
      app: [...head.app, "brick-compile"],
      importer: [],
      partNumbers: ["brick-compile-cli", "brick-compile"],
    };
    expect(policyLoosening(before, loosened)).toEqual([
      "drops brick-layout from kernel while the workspace still has it",
      "drops brick-compile from importer while the workspace still has it",
      "adds brick-compile to partNumbers",
      "adds brick-compile, a crate the base already has, to app",
    ]);
  });

  it("compares only the lists the base already has", () => {
    const older: BasePolicy = { ...before, app: null, importer: null, partNumbers: null };
    expect(policyLoosening(older, { ...head, partNumbers: ["brick-compile"] })).toEqual([]);
  });
});
