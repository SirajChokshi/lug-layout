import { issueText } from "@brr/schema/decode";
import { WORLD_REPOSITORY } from "@brr/storage";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { importedModel, startAimedEditor } from "../edit/aimed-editor.test-support.ts";
import { chosen } from "../edit/editor-choice.test-support.ts";
import {
  ALLOCATES_NOTHING,
  collectOrThrow,
  warmedThenMeasured,
} from "../edit/young-allocation.test-support.ts";
import { PLAN_SERVICE } from "../tokens.ts";

const CUSTOM_PILE = "custom-pile.ldr";
const CUSTOM_PILE_FILE = new URL(`../../../import/test-data/${CUSTOM_PILE}`, import.meta.url);
const PILE_SPACING_LDU = 320;
const UNRESOLVED_PART = "ldraw:3811m";
const TABLE = { minX: -640, minZ: -640, maxX: 960, maxZ: 640 };

afterEach(() => {
  vi.unstubAllGlobals();
});

async function aPlanAroundAPileAndAPlacementItsWorldCouldNotLoad() {
  const { editor, backend, container } = await startAimedEditor();
  const pile = await importedModel(editor, CUSTOM_PILE, await readFile(CUSTOM_PILE_FILE));
  for (const x of [0, PILE_SPACING_LDU]) {
    await chosen(editor, pile);
    backend.aim(x, 0);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
  }
  const repository = container.get(WORLD_REPOSITORY);
  const archive = await repository.readArchive((await editor.exportWorld()).bytes);
  if (!archive.ok) throw new Error(issueText(archive.issues));
  const farthest = Math.max(
    ...archive.value.shards.flatMap((shard) => shard.placements.map((placement) => placement.x)),
  );
  const shards = archive.value.shards.map((shard) => ({
    ...shard,
    placements: shard.placements.map((placement) =>
      placement.x === farthest ? { ...placement, ref: UNRESOLVED_PART } : placement,
    ),
  }));
  expect(await editor.importWorld(repository.packArchive({ ...archive.value, shards }))).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  editor.chooseItem(null);
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable(TABLE);
  return { placements: editor.snapshot().placements, plans, planId };
}

it("reads a plan region's rows around a user's model built from official parts and a placement its world couldn't load, as the plan panel does on each version, without allocating once warm, with inlining off", async () => {
  const collect = collectOrThrow();
  const { placements, plans, planId } = await aPlanAroundAPileAndAPlacementItsWorldCouldNotLoad();
  const issues = plans.issues(planId);
  const issuesAt = plans.issueVersion(planId);
  const inside = plans.insideCount(planId);
  const unloaded = plans.unloadedCount(planId);
  const tables = plans.regionView(planId).tables;
  let unchanged = true;
  const read = (calls: number): void => {
    for (let call = 0; call < calls; call++) {
      const same =
        plans.insideCount(planId) === inside &&
        plans.unloadedCount(planId) === unloaded &&
        plans.issueCount(planId) === issues.length &&
        plans.regionView(planId).tables === tables &&
        plans.issueVersion(planId) === issuesAt &&
        plans.issues(planId) === issues;
      if (!same) unchanged = false;
    }
  };

  expect({
    placements,
    inside,
    unloaded,
    unloadedIssues: issues.filter((issue) => issue.rule === "unloaded").length,
    ...warmedThenMeasured(read, collect),
    unchanged,
  }).toEqual({
    placements: 1,
    inside: 1,
    unloaded: 1,
    unloadedIssues: 1,
    ...ALLOCATES_NOTHING,
    unchanged: true,
  });
}, 240_000);
