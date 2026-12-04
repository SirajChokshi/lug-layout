import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { PlanDelta, type TrackChange } from "@brr/domain";
import { pose16, zeta16 } from "@brr/math";
import { SCENE_BACKEND } from "@brr/render";
import { issueText } from "@brr/schema/decode";
import { WORLD_REPOSITORY } from "@brr/storage";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { importedModel, startAimedEditor } from "../edit/aimed-editor.test-support.ts";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";
import { TrackDrawing } from "../edit/track-drawing.ts";
import { usersTrackInstances, usersTrackLaid } from "../edit/users-track.test-support.ts";
import {
  ALLOCATES_NOTHING,
  collectOrThrow,
  warmedThenMeasured,
} from "../edit/young-allocation.test-support.ts";
import { ColorTable } from "../scene/viewer-scene.ts";
import { PLAN_SERVICE } from "../tokens.ts";
import { writeFullRebuild, writeTrackChange, writeTrackLay } from "./plan-producer.ts";
import { RecordingBackend } from "./plan-sync.test-support.ts";

const CUSTOM_PILE = "custom-pile.ldr";
const CUSTOM_PILE_FILE = new URL(`../../../import/test-data/${CUSTOM_PILE}`, import.meta.url);
const PILE_SPACING_LDU = 320;
const UNRESOLVED_PART = "ldraw:3811m";
const TABLE = { minX: -640, minZ: -640, maxX: 960, maxZ: 640 };
const USERS_YARD = "my-twin-line-yard.ldr";
const USERS_YARD_FILE = new URL(`../../../import/test-data/${USERS_YARD}`, import.meta.url);
const YARD_TABLE = { minX: -640, minZ: -1920, maxX: 3840, maxZ: 1920 };
const STRAIGHT = "ldraw:74746";
const OUTSIDE_YARD_STUDS = { x: -120n, z: 20n } as const;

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

async function aPlanAroundAUsersYardAndAStraightLaidAndLiftedOutsideIt() {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(new RecordingBackend());
  const loader = container.get(PART_BUNDLE_LOADER);
  const bundle = await loader.load("standard", (part) => part.role === "track");
  const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle));
  const yard = await usersTrackInstances(
    loader,
    bundle,
    USERS_YARD,
    await readFile(USERS_YARD_FILE, "utf8"),
  );
  const yardPieces = usersTrackLaid(layout, bundle, yard);
  const plans = container.get(PLAN_SERVICE);
  const rebuild = new PlanDelta();
  writeFullRebuild(rebuild, [], layout);
  plans.apply(rebuild);
  const { planId } = plans.drawTable(YARD_TABLE);
  const straight = bundle.trackCatalog.pieces.findIndex((piece) => piece.id === STRAIGHT);
  const outside = layout.arrangementChange(
    layout.arrangementOfPiece(straight),
    pose16(zeta16([OUTSIDE_YARD_STUDS.x, 0n, 0n, 0n, OUTSIDE_YARD_STUDS.z, 0n, 0n, 0n]), 0),
    0,
  );
  layout.applyTrack(outside);
  const lay = new PlanDelta();
  writeTrackLay(lay, layout, outside.lay.length);
  const lift: TrackChange = { lift: outside.lay, lay: [] };
  layout.applyTrack(lift);
  const unlay = new PlanDelta();
  writeTrackChange(unlay, layout, lift);
  return { yardPieces, plans, planId, lay, unlay };
}

it("applies a straight laid and lifted outside a plan region around a user's own track layout, each apply rewriting the plan's track runs, without allocating once warm, with inlining off", async () => {
  const collect = collectOrThrow();
  const { yardPieces, plans, planId, lay, unlay } =
    await aPlanAroundAUsersYardAndAStraightLaidAndLiftedOutsideIt();
  const rows = () => ({
    placements: plans.placementCount(),
    inside: plans.insideCount(planId),
    sandbox: plans.sandboxCount(),
  });
  plans.apply(lay);
  const laid = rows();
  plans.apply(unlay);
  const lifted = rows();
  const applies = (calls: number): void => {
    for (let call = 0; call < calls; call++) plans.apply(call % 2 === 0 ? lay : unlay);
  };

  expect({
    yardPieces,
    laid,
    lifted,
    rewritesTrackRuns: [lay.trackRunsWritten, unlay.trackRunsWritten],
    ...warmedThenMeasured(applies, collect),
    placementsAfterward: plans.placementCount(),
  }).toEqual({
    yardPieces: 20,
    laid: { placements: 21, inside: 20, sandbox: 1 },
    lifted: { placements: 20, inside: 20, sandbox: 0 },
    rewritesTrackRuns: [true, true],
    ...ALLOCATES_NOTHING,
    placementsAfterward: 20,
  });
}, 240_000);
