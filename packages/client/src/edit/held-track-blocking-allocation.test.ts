import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { attachPose16, STUD_LDU } from "@brr/math";
import { SCENE_BACKEND, type LookSettings } from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { setFlagsFromString } from "node:v8";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import type { HeldTrackPose } from "../connect/held-track-turn.ts";
import { catalogPieceOf, chainedPoses } from "../connect/track-instances.test-support.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLACEABLE_CATALOG, TRACK_WORLD } from "../tokens.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { youngAllocatedBy } from "./young-allocation.test-support.ts";

setFlagsFromString("--no-turbo-inlining");
setFlagsFromString("--no-maglev-inlining");

const CRANE_YARD = new URL(
  "../../../import/test-data/my-wagon-in-a-crane-yard.ldr",
  import.meta.url,
);
const STRAIGHT = "ldraw:74746";
const RUN_STRAIGHTS = 3;
const EAST_HEADING = 0;
const SWEEP_STEPS = 24;
const WARM_SWEEPS = 150;
const WINDOWS = 5;
const FAR_STUDS = 200;
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const NO_PLACEMENTS: ReadonlySet<number> = new Set();

function nothing(): void {}

function unseated(): boolean {
  return false;
}

function leastPerCall(sweep: () => void, calls: number): number {
  for (let warm = 0; warm < WARM_SWEEPS; warm++) sweep();
  const windows = Array.from(
    { length: WINDOWS },
    () => youngAllocatedBy(sweep).bytes - youngAllocatedBy(nothing).bytes,
  );
  return Math.max(Math.min(...windows), 0) / calls;
}

it("checks a user's crane yard held over a laid run it can join for blocking track, step after step, building nothing per check with inlining off", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(new RecordingBackend());
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  const bytes = new Uint8Array(await readFile(CRANE_YARD));
  expect(await editor.importModelFile({ name: "my-wagon-in-a-crane-yard.ldr", bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  const placeable = container
    .get(PLACEABLE_CATALOG)
    .placeables()
    .find((candidate) => candidate?.id === item);
  const trackWorld = container.get(TRACK_WORLD);
  const drawing = trackWorld.drawing();
  const east = placeable
    ? trackWorld.modelTrack(placeable)?.openEnds.find((end) => end.pose.heading === EAST_HEADING)
    : undefined;
  if (!placeable || !drawing || !east)
    throw new Error("the crane yard has no open end facing east");

  const bundle = await container
    .get(PART_BUNDLE_LOADER)
    .load("standard", (part) => part.role === "track");
  const entry = catalogPieceOf(bundle, STRAIGHT).connectors[0]?.pose;
  if (!entry) throw new Error(`${STRAIGHT} has no entry connector`);
  const run = chainedPoses(
    bundle,
    attachPose16(entry, east.pose),
    Array.from({ length: RUN_STRAIGHTS }, () => STRAIGHT),
  );
  for (const [partId, placement] of run) {
    const catalogIndex = bundle.trackCatalog.pieces.indexOf(catalogPieceOf(bundle, partId));
    drawing.applyTrack(
      drawing.arrangementChange(drawing.arrangementOfPiece(catalogIndex), placement, east.yPlates),
    );
  }
  trackWorld.ensureObstacles();

  const { box } = placeable;
  const held: HeldTrackPose = { turn: null, xStuds: 0, zStuds: 0, yPlates: 0 };
  const rects = new Float64Array(4);
  const solids = { rects, floats: rects.length };
  const heldSolids = () => {
    rects[0] = box.min[0] + held.xStuds * STUD_LDU;
    rects[1] = box.min[2] + held.zStuds * STUD_LDU;
    rects[2] = box.max[0] + held.xStuds * STUD_LDU;
    rects[3] = box.max[2] + held.zStuds * STUD_LDU;
    return solids;
  };
  let blocked = 0;
  let clear = 0;
  const sweepingFrom = (xStuds: number, zStuds: number) => () => {
    for (let step = 0; step <= SWEEP_STEPS; step++) {
      held.turn = trackWorld.heldTrackTurn(placeable, 0);
      held.xStuds = xStuds + (step % 5) - 2;
      held.zStuds = zStuds + (step % 3) - 1;
      const block = drawing.modelBlocker(heldSolids, held, NO_PLACEMENTS, NO_PLACEMENTS, unseated);
      if (block === null) clear++;
      else blocked++;
    }
  };
  const calls = SWEEP_STEPS + 1;

  expect({
    overTheRun: leastPerCall(sweepingFrom(0, 0), calls),
    awayFromIt: leastPerCall(sweepingFrom(FAR_STUDS, FAR_STUDS), calls),
    blockedSomewhere: blocked > 0,
    clearSomewhere: clear > 0,
  }).toEqual({ overTheRun: 0, awayFromIt: 0, blockedSomewhere: true, clearSomewhere: true });
}, 240_000);
