import { describe, expect, it } from "vitest";
import { type AppRatchet } from "./app-code.ts";
import { policyLoosening, ratchetLoosening } from "./ratchet.ts";

const VEHICLE = "crates/brick-compile/src/vehicle.rs";
const GLYPH = "crates/brick-compile/src/glyph/mod.rs";
const base: AppRatchet = {
  appLines: { "brick-compile": 101 },
  files: { [VEHICLE]: 3224, [GLYPH]: 150 },
};
const everything = (): boolean => true;
const noMoves = new Map<string, string>();

describe("ratchetLoosening", () => {
  it.each<[string, AppRatchet, (path: string) => boolean, ReadonlyMap<string, string>]>([
    ["the same ratchet", base, everything, noMoves],
    [
      "lower budgets",
      { appLines: { "brick-compile": 90 }, files: { [VEHICLE]: 3000, [GLYPH]: 150 } },
      everything,
      noMoves,
    ],
    [
      "a deleted file's entry removed",
      { ...base, files: { [VEHICLE]: 3224 } },
      (path) => path !== GLYPH,
      noMoves,
    ],
    [
      "a frozen file ported to a plugin crate",
      { ...base, files: { [GLYPH]: 150 } },
      (path) => path !== VEHICLE,
      new Map([[VEHICLE, "crates/brick-rolling/src/vehicle.rs"]]),
    ],
    [
      "a frozen file moved inside the importer and listed at its budget",
      { ...base, files: { "crates/brick-compile/src/vehicle/mod.rs": 3224, [GLYPH]: 150 } },
      (path) => path !== VEHICLE,
      new Map([[VEHICLE, "crates/brick-compile/src/vehicle/mod.rs"]]),
    ],
  ])("accepts %s", (_, head, exists, renames) => {
    expect(ratchetLoosening(base, head, exists, renames)).toEqual([]);
  });

  it.each<[string, AppRatchet, (path: string) => boolean, ReadonlyMap<string, string>, string]>([
    [
      "a raised budget",
      { ...base, files: { [VEHICLE]: 3225, [GLYPH]: 150 } },
      everything,
      noMoves,
      `raises ${VEHICLE} from 3224 to 3225 lines`,
    ],
    [
      "more app lines",
      { ...base, appLines: { "brick-compile": 102 } },
      everything,
      noMoves,
      "raises brick-compile's app lines from 101 to 102",
    ],
    [
      "app lines for a crate that had none",
      { ...base, appLines: { ...base.appLines, "brick-studio": 1 } },
      everything,
      noMoves,
      "raises brick-studio's app lines from 0 to 1",
    ],
    [
      "a newly frozen file",
      { ...base, files: { ...base.files, "crates/brick-compile/src/couplers.rs": 40 } },
      everything,
      noMoves,
      "adds crates/brick-compile/src/couplers.rs to the frozen files",
    ],
    [
      "a dropped entry",
      { ...base, files: { [VEHICLE]: 3224 } },
      everything,
      noMoves,
      `drops ${GLYPH} while it still exists`,
    ],
    [
      "a frozen file moved inside the importer without its entry",
      { ...base, files: { [GLYPH]: 150 } },
      (path) => path !== VEHICLE,
      new Map([[VEHICLE, "crates/brick-compile/src/vehicle/mod.rs"]]),
      `moves ${VEHICLE} to crates/brick-compile/src/vehicle/mod.rs without listing it: give crates/brick-compile/src/vehicle/mod.rs at most 3224 lines`,
    ],
  ])("refuses %s", (_, head, exists, renames, problem) => {
    expect(ratchetLoosening(base, head, exists, renames)).toEqual([problem]);
  });
});

describe("policyLoosening", () => {
  const before = { kernel: ["brick-math", "brick-layout"], importer: ["brick-compile"] };

  it("accepts lists that keep every crate the workspace still has, and drop deleted ones", () => {
    const head = {
      kernel: ["brick-math", "brick-plugin"],
      other: ["brick-compile"],
      importer: ["brick-compile"],
    };
    expect(policyLoosening(before, head)).toEqual([]);
  });

  it("refuses moving a kernel or importer crate out of its list while the workspace still has it", () => {
    const head = { kernel: ["brick-math"], other: ["brick-layout", "brick-compile"], importer: [] };
    expect(policyLoosening(before, head)).toEqual([
      "drops brick-layout from kernel while the workspace still has it",
      "drops brick-compile from importer while the workspace still has it",
    ]);
  });
});
