import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import {
  attachPose16,
  normalizeHeading16,
  pose16,
  rotateZeta16,
  STUD_LDU,
  ZETA16_ORDER,
} from "@brr/math";
import { SCENE_BACKEND, type LookSettings } from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import type { HeldTrackPose } from "../connect/held-track-turn.ts";
import { catalogPieceOf, chainedPoses } from "../connect/track-instances.test-support.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLACEABLE_CATALOG, TRACK_WORLD } from "../tokens.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { BOX_FLOATS } from "./local-box.ts";
import { writePosedPartBoxes } from "./placed-chunks.ts";
import { measureSteady } from "./steady-allocation.test-support.ts";

const TEST_DATA = new URL("../../../import/test-data/", import.meta.url);
const STRAIGHT = "ldraw:74746";
const RUN_STRAIGHTS = 3;
const QUARTER_TURN_STEPS = ZETA16_ORDER / 4;
const SWEEP_STEPS = 24;
const WINDOW_SWEEPS = 40;
const MAX_WINDOWS = 400;
const INLINING_OFF: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];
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
const USERS_YARDS = [
  { file: "my-wagon-in-a-crane-yard.ldr", rot: 0 },
  { file: "my-twin-line-yard.ldr", rot: 1 },
] as const;

function unseated(): boolean {
  return false;
}

function steadyBytesPerCheck(sweep: () => void, checksPerSweep: number): number {
  return (
    measureSteady(sweep, { windowCalls: WINDOW_SWEEPS, maxWindows: MAX_WINDOWS }) / checksPerSweep
  );
}

it.each(USERS_YARDS)(
  "checks a user's yard ($file, $rot quarter turns) held over a laid run it can join for blocking track, step after step, building nothing per check once its windows read steady, with inlining off",
  async ({ file, rot }) => {
    expect(INLINING_OFF.filter((flag) => !process.execArgv.includes(flag))).toEqual([]);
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
    const bytes = new Uint8Array(await readFile(new URL(file, TEST_DATA)));
    expect(await editor.importModelFile({ name: file, bytes })).toBe(true);
    await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
    const item = editor.snapshot().modelImport?.item;
    const placeable = container
      .get(PLACEABLE_CATALOG)
      .placeables()
      .find((candidate) => candidate?.id === item);
    const trackWorld = container.get(TRACK_WORLD);
    const drawing = trackWorld.drawing();
    const end = placeable ? trackWorld.modelTrack(placeable)?.openEnds[0] : undefined;
    if (!placeable || !drawing || !end) throw new Error(`${file} has no open end`);
    const turn = normalizeHeading16(-QUARTER_TURN_STEPS * rot);
    const turnedEnd = pose16(rotateZeta16(end.pose.position, turn), turn + end.pose.heading);

    const bundle = await container
      .get(PART_BUNDLE_LOADER)
      .load("standard", (part) => part.role === "track");
    const entry = catalogPieceOf(bundle, STRAIGHT).connectors[0]?.pose;
    if (!entry) throw new Error(`${STRAIGHT} has no entry connector`);
    const run = chainedPoses(
      bundle,
      attachPose16(entry, turnedEnd),
      Array.from({ length: RUN_STRAIGHTS }, () => STRAIGHT),
    );
    for (const [partId, placement] of run) {
      const catalogIndex = bundle.trackCatalog.pieces.indexOf(catalogPieceOf(bundle, partId));
      drawing.applyTrack(
        drawing.arrangementChange(drawing.arrangementOfPiece(catalogIndex), placement, end.yPlates),
      );
    }
    trackWorld.ensureObstacles();

    const { min, max } = placeable.box;
    const turnedBox = writePosedPartBoxes(
      Float32Array.of(min[0], min[1], min[2], max[0], max[1], max[2]),
      0,
      0,
      0,
      rot,
      new Float64Array(BOX_FLOATS),
    );
    const held: HeldTrackPose = { turn: null, xStuds: 0, zStuds: 0, yPlates: 0 };
    const rects = new Float64Array(4);
    const solids = { rects, floats: rects.length };
    const heldSolids = () => {
      rects[0] = (turnedBox[0] ?? 0) + held.xStuds * STUD_LDU;
      rects[1] = (turnedBox[2] ?? 0) + held.zStuds * STUD_LDU;
      rects[2] = (turnedBox[3] ?? 0) + held.xStuds * STUD_LDU;
      rects[3] = (turnedBox[5] ?? 0) + held.zStuds * STUD_LDU;
      return solids;
    };
    let blocked = 0;
    let clear = 0;
    const sweepingFrom = (xStuds: number, zStuds: number) => () => {
      for (let step = 0; step <= SWEEP_STEPS; step++) {
        held.turn = trackWorld.heldTrackTurn(placeable, rot);
        held.xStuds = xStuds + (step % 5) - 2;
        held.zStuds = zStuds + (step % 3) - 1;
        const block = drawing.modelBlocker(
          heldSolids,
          held,
          NO_PLACEMENTS,
          NO_PLACEMENTS,
          unseated,
        );
        if (block === null) clear++;
        else blocked++;
      }
    };
    const calls = SWEEP_STEPS + 1;

    expect({
      overTheRun: steadyBytesPerCheck(sweepingFrom(0, 0), calls),
      awayFromIt: steadyBytesPerCheck(sweepingFrom(FAR_STUDS, FAR_STUDS), calls),
      blockedSomewhere: blocked > 0,
      clearSomewhere: clear > 0,
    }).toEqual({ overTheRun: 0, awayFromIt: 0, blockedSomewhere: true, clearSomewhere: true });
  },
  240_000,
);
