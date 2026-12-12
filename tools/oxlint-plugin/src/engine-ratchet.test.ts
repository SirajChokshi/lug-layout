import { describe, expect, it } from "vitest";
import {
  engineRuleScope,
  filesMoved,
  hasLintDirective,
  primitiveWord,
  ratchetLoosening,
  ruleEnabled,
  type EngineRatchet,
} from "./engine-ratchet.ts";

const SEARCH = "packages/client/src/connect/placement-search.ts";
const SOLIDS = "packages/domain/src/solid-contact.ts";
const EDITOR = "packages/client/src/edit/editor.ts";
const MATING = "packages/domain/src/connect/mating.ts#SnapMating";
const CROSSES = `${SOLIDS}#solidsCross`;
const KERNEL_FINDER =
  "packages/domain/src/connect/kernel-lattice-stud-finder.ts#KernelLatticeStudFinder";

const base: EngineRatchet = {
  engineDirectories: ["packages/client/src/connect"],
  files: { [SEARCH]: 1721, [SOLIDS]: 656 },
  imports: { [EDITOR]: [MATING, CROSSES] },
};
const everything = (): boolean => true;

describe("ratchetLoosening", () => {
  it.each<[string, EngineRatchet, (path: string) => boolean]>([
    ["the same ratchet", base, everything],
    ["a lower budget", { ...base, files: { [SEARCH]: 1500, [SOLIDS]: 656 } }, everything],
    ["an import that's gone", { ...base, imports: { [EDITOR]: [MATING] } }, everything],
    [
      "a deleted file's entry removed",
      { ...base, files: { [SEARCH]: 1721 } },
      (path) => path !== SOLIDS,
    ],
    [
      "a new engine directory",
      { ...base, engineDirectories: [...base.engineDirectories, "x"] },
      everything,
    ],
    [
      "imports moved onto a kernel driver while their number goes down",
      { ...base, imports: { [EDITOR]: [KERNEL_FINDER] } },
      everything,
    ],
  ])("accepts %s", (_, head, exists) => {
    expect(ratchetLoosening(base, head, exists)).toEqual([]);
  });

  it.each<[string, EngineRatchet, (path: string) => boolean, string]>([
    [
      "a raised budget",
      { ...base, files: { [SEARCH]: 1722, [SOLIDS]: 656 } },
      everything,
      `raises ${SEARCH} from 1721 to 1722 lines`,
    ],
    [
      "a new engine file",
      { ...base, files: { ...base.files, "packages/client/src/edit/x.ts": 10 } },
      everything,
      "adds packages/client/src/edit/x.ts as a TypeScript engine file",
    ],
    [
      "an existing file dropped",
      { ...base, files: { [SEARCH]: 1721 } },
      everything,
      `drops ${SOLIDS} while it still exists`,
    ],
    [
      "an entry for a deleted file",
      base,
      (path) => path !== SOLIDS,
      `lists ${SOLIDS}, which no longer exists: remove its entry`,
    ],
    [
      "a new import",
      {
        ...base,
        imports: { [EDITOR]: [MATING, CROSSES, "packages/domain/src/volume-index.ts#VolumeIndex"] },
      },
      everything,
      `lets ${EDITOR} import packages/domain/src/volume-index.ts#VolumeIndex`,
    ],
    [
      "a new importer",
      { ...base, imports: { ...base.imports, "packages/ui/src/p.tsx": [MATING] } },
      everything,
      `lets packages/ui/src/p.tsx import ${MATING}`,
    ],
    [
      "an import moved onto a kernel driver one for one",
      { ...base, imports: { [EDITOR]: [KERNEL_FINDER, CROSSES] } },
      everything,
      `lets ${EDITOR} import ${KERNEL_FINDER} while the number of engine imports doesn't go down`,
    ],
    [
      "an engine directory dropped",
      { ...base, engineDirectories: [] },
      everything,
      "stops treating packages/client/src/connect as an engine directory",
    ],
  ])("refuses %s", (_, head, exists, problem) => {
    expect(ratchetLoosening(base, head, exists)).toEqual([problem]);
  });

  const MOVED = "packages/domain/src/solid-overlap.ts";
  const renamed = new Map([[SOLIDS, MOVED]]);
  const afterMove = (path: string): boolean => path !== SOLIDS;

  it("accepts a moved file listed under its new path, with its imports following it", () => {
    const head: EngineRatchet = {
      ...base,
      files: { [SEARCH]: 1721, [MOVED]: 650 },
      imports: { [EDITOR]: [MATING, `${MOVED}#solidsCross`] },
    };
    expect(ratchetLoosening(base, head, afterMove, renamed)).toEqual([]);
  });

  it.each<[string, EngineRatchet, string]>([
    [
      "a moved file whose entry is deleted",
      { ...base, files: { [SEARCH]: 1721 }, imports: { [EDITOR]: [MATING] } },
      `moves ${SOLIDS} to ${MOVED} without listing it: give ${MOVED} at most 656 lines`,
    ],
    [
      "a moved file listed with a higher budget",
      { ...base, files: { [SEARCH]: 1721, [MOVED]: 700 }, imports: { [EDITOR]: [MATING] } },
      `raises ${MOVED} from 656 to 700 lines`,
    ],
  ])("refuses %s", (_, head, problem) => {
    expect(ratchetLoosening(base, head, afterMove, renamed)).toEqual([problem]);
  });

  const SHELL = "packages/client/src/edit/editor-shell.ts";
  const editorMoved = new Map([[EDITOR, SHELL]]);
  const afterEditorMove = (path: string): boolean => path !== EDITOR;

  it("carries a moved importer's imports to its new path", () => {
    const head: EngineRatchet = { ...base, imports: { [SHELL]: [MATING, CROSSES] } };
    expect(ratchetLoosening(base, head, afterEditorMove, editorMoved)).toEqual([]);
  });

  it("refuses a new import on a moved importer", () => {
    const head: EngineRatchet = {
      ...base,
      imports: { [SHELL]: [MATING, CROSSES, "packages/domain/src/volume-index.ts#VolumeIndex"] },
    };
    expect(ratchetLoosening(base, head, afterEditorMove, editorMoved)).toEqual([
      `lets ${SHELL} import packages/domain/src/volume-index.ts#VolumeIndex`,
    ]);
  });

  const OLD_DRIVER = "packages/client/src/connect/kernel-body-index.ts";
  const NEW_DRIVER = "packages/client/src/layout/kernel-body-index.ts";
  const driverBase: EngineRatchet = { ...base, files: { ...base.files, [OLD_DRIVER]: 433 } };
  const driverMove = filesMoved(`D\t${OLD_DRIVER}\nA\t${NEW_DRIVER}\nM\t${EDITOR}`);
  const afterDriverMove = (path: string): boolean => path !== OLD_DRIVER;

  it.each<[string, Readonly<Record<string, number>>, ReadonlyArray<string>]>([
    ["carried at its budget", { ...base.files, [NEW_DRIVER]: 433 }, []],
    ["carried lower", { ...base.files, [NEW_DRIVER]: 400 }, []],
    [
      "carried higher",
      { ...base.files, [NEW_DRIVER]: 538 },
      [`raises ${NEW_DRIVER} from 433 to 538 lines`],
    ],
    [
      "not carried",
      base.files,
      [
        `moves ${OLD_DRIVER} to ${NEW_DRIVER} without listing it: give ${NEW_DRIVER} at most 433 lines`,
      ],
    ],
  ])(
    "treats a listed driver moved out of an engine directory, too changed for git to pair, %s",
    (_, files, problems) => {
      expect(ratchetLoosening(driverBase, { ...base, files }, afterDriverMove, driverMove)).toEqual(
        problems,
      );
    },
  );
});

describe("filesMoved", () => {
  it.each<[string, string, ReadonlyArray<readonly [string, string]>]>([
    ["keeps git's renames", "R087\ta/x.ts\tb/y.ts\nM\tc.ts", [["a/x.ts", "b/y.ts"]]],
    [
      "pairs a deleted and an added file of the same name",
      "D\ta/x.ts\nA\tb/x.ts",
      [["a/x.ts", "b/x.ts"]],
    ],
    ["leaves a name two deleted files share", "D\ta/x.ts\nD\tc/x.ts\nA\tb/x.ts", []],
    ["leaves a name two added files share", "D\ta/x.ts\nA\tb/x.ts\nA\tc/x.ts", []],
    ["leaves files with different names", "D\ta/x.ts\nA\tb/y.ts\nM\ta/z.ts", []],
  ])("%s", (_, nameStatus, moves) => {
    expect([...filesMoved(nameStatus)]).toEqual(moves);
  });
});

describe("hasLintDirective", () => {
  it.each([
    "/* oxlint-disable */\nexport const a = 1;\n",
    "export const a = 1; // eslint-disable-line\n",
    "/*eslint-enable brr/engine-in-rust*/\n",
  ])("finds a directive in %j", (text) => {
    expect(hasLintDirective(text)).toBe(true);
  });

  it("leaves code that only names the linters alone", () => {
    expect(hasLintDirective('export const tool = "oxlint-disable";\n')).toBe(false);
  });
});

describe("engineRuleScope", () => {
  const scope = engineRuleScope({
    overrides: [
      { files: ["packages/**/src/**/*.{ts,mjs}"], rules: { "brr/engine-in-rust": ["error", {}] } },
      { files: ["apps/web/src/**/*.tsx"], rules: { "brr/layout-kernel-off-main-thread": "error" } },
      { files: ["**/*.test.ts"], rules: { "brr/engine-in-rust": "off" } },
      { files: ["tools/**/*.ts"], rules: { "brr/no-comments": "error" } },
    ],
  });
  const covered = (path: string): boolean => scope.some((glob) => glob.test(path));

  it.each([
    "packages/client/src/connect/finder.ts",
    "packages/workers/layout-worker/src/deep/host.mjs",
    "apps/web/src/main.tsx",
  ])("covers %s", (path) => {
    expect(covered(path)).toBe(true);
  });

  it.each(["packages/client/bench/finder.ts", "packages/client/src/a.json", "tools/e2e/src/x.ts"])(
    "leaves %s out",
    (path) => {
      expect(covered(path)).toBe(false);
    },
  );
});

describe("ruleEnabled", () => {
  const config = {
    rules: { "brr/no-comments": "error" },
    overrides: [
      { files: ["packages/domain/src/**/*.ts"], rules: { "brr/no-part-numbers": "error" } },
      { files: ["**/*.test.ts"], rules: { "brr/no-part-numbers": "off" } },
      { files: ["packages/render/src/**/*.ts"], rules: { "brr/no-mils": ["error"] } },
    ],
  };

  it.each<[string, string, boolean]>([
    ["brr/no-part-numbers", "packages/domain/src/plan/rest.ts", true],
    ["brr/no-part-numbers", "packages/domain/src/plan/rest.test.ts", false],
    ["brr/no-part-numbers", "packages/render/src/rest.ts", false],
    ["brr/no-mils", "packages/render/src/rest.ts", true],
    ["brr/no-comments", "tools/e2e/src/x.ts", true],
  ])("reads %s on %s as %s, later overrides winning", (rule, path, enabled) => {
    expect(ruleEnabled(config, rule, path)).toBe(enabled);
  });
});

describe("primitiveWord", () => {
  it.each<[string, string | null]>([
    ["packages/client/src/edit/held-clearance.ts", "clearance"],
    ["packages/domain/src/snap/index.ts", "snap"],
    ["packages/sim/src/partCollision.ts", "collision"],
    ["packages/client/src/edit/track-support.ts", "support"],
    ["packages/client/src/edit/plan-sheet.ts", null],
    ["packages/client/src/edit/supported-formats.ts", null],
    ["packages/clearance/src/sheet.ts", null],
  ])("reads %s as %s", (path, word) => {
    expect(primitiveWord(path)).toBe(word);
  });
});
