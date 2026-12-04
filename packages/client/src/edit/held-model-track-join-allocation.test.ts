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
import { catalogPieceOf, chainedPoses } from "../connect/track-instances.test-support.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLACEABLE_CATALOG, TRACK_WORLD } from "../tokens.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { measureSteady } from "./steady-allocation.test-support.ts";

const TEST_DATA = new URL("../../../import/test-data/", import.meta.url);
const QUARTER_TURN_STEPS = ZETA16_ORDER / 4;
const RUN_STRAIGHTS = 3;
const SWEEP_STEPS = 24;
const WINDOW_SWEEPS = 40;
const JOINING_WINDOW_SWEEPS = 160;
const MAX_WINDOWS = 400;
const AWAY_STUDS = 200;
const TWO_STUDS_LDU = 2 * STUD_LDU;
const INLINING_OFF: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];
const RAY_HEIGHT_LDU = 10_000;
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};

function usersFile(name: string, lines: ReadonlyArray<string>): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 ${name}`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test (a user's file written at test time from official parts)",
      ...lines,
      "",
    ].join("\n"),
  );
}

const WIDE_HALT = usersFile("my-wide-halt.ldr", [
  "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 53401.dat",
  "1 16 160 0 0 1 0 0 0 1 0 0 0 1 53401.dat",
  ...[-240, -80, 80, 240].flatMap((x) => [
    `1 71 ${x} 0 -110 1 0 0 0 1 0 0 0 1 3460.dat`,
    `1 71 ${x} 0 -130 1 0 0 0 1 0 0 0 1 3460.dat`,
  ]),
]);

type HeldItem = (editor: Editor) => Promise<string>;

function usersImport(file: string, bytes: () => Promise<Uint8Array>): HeldItem {
  return async (editor) => {
    expect(await editor.importModelFile({ name: file, bytes: await bytes() })).toBe(true);
    await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
    const item = editor.snapshot().modelImport?.item;
    if (!item) throw new Error(`${file} didn't import`);
    return item;
  };
}

function fromThePalette(item: string): HeldItem {
  return async () => item;
}

const HELD_MODELS = [
  {
    model: "a user's my-wide-halt.ldr",
    item: usersImport("my-wide-halt.ldr", async () => WIDE_HALT),
    straight: "ldraw:53401",
    rot: 0,
  },
  {
    model: "a user's my-twin-line-yard.ldr",
    item: usersImport(
      "my-twin-line-yard.ldr",
      async () => new Uint8Array(await readFile(new URL("my-twin-line-yard.ldr", TEST_DATA))),
    ),
    straight: "ldraw:74746",
    rot: 1,
  },
  {
    model: "palette 7936-1, a level crossing with road of its own,",
    item: fromThePalette("omr:7936-1"),
    straight: "ldraw:53401",
    rot: 0,
  },
] as const;

class DownAtTheOrigin extends RecordingBackend {
  override rayThrough(_ndcX?: number, _ndcY?: number, out?: Float64Array): void {
    out?.set([0, RAY_HEIGHT_LDU, 0, 0, -1, 0]);
  }
}

interface HeldPose {
  x: number;
  z: number;
  yPlates: number;
  rot: number;
}

function steadyBytesPerFrame(
  sweep: () => void,
  framesPerSweep: number,
  windowSweeps = WINDOW_SWEEPS,
): number {
  return (
    measureSteady(sweep, { windowCalls: windowSweeps, maxWindows: MAX_WINDOWS }) / framesPerSweep
  );
}

it.each(HELD_MODELS)(
  "draws $model held at $rot quarter turns, onto the exact join its track makes with a laid run, and asks it held away from the run, at the join and two studs off, where it's drawn onto the join, without building anything per assist frame, with inlining off",
  async ({ model, item: heldItem, straight, rot }) => {
    expect(INLINING_OFF.filter((flag) => !process.execArgv.includes(flag))).toEqual([]);
    vi.stubGlobal("requestAnimationFrame", () => 0);
    const container = new Container();
    container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
    container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
    container.rebind(SCENE_BACKEND).toConstantValue(new DownAtTheOrigin());
    container
      .rebind(MODEL_IMPORTER)
      .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
    const editor = container.get(EDITOR);
    if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
    const canvas = {
      clientWidth: 640,
      clientHeight: 480,
      dataset: {},
    } as unknown as HTMLCanvasElement;
    await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
    const item = await heldItem(editor);
    await chosen(editor, item);
    const placeable = container
      .get(PLACEABLE_CATALOG)
      .placeables()
      .find((candidate) => candidate?.id === item);
    const trackWorld = container.get(TRACK_WORLD);
    const drawing = trackWorld.drawing();
    const end = placeable ? trackWorld.modelTrack(placeable)?.openEnds[0] : undefined;
    if (!placeable || !drawing || !end) throw new Error(`${model} has no open end`);
    const turn = normalizeHeading16(-QUARTER_TURN_STEPS * rot);
    const turnedEnd = pose16(rotateZeta16(end.pose.position, turn), turn + end.pose.heading);

    const bundle = await container
      .get(PART_BUNDLE_LOADER)
      .load("standard", (part) => part.role === "track");
    const entry = catalogPieceOf(bundle, straight).connectors[0]?.pose;
    if (!entry) throw new Error(`${straight} has no entry connector`);
    const run = chainedPoses(
      bundle,
      attachPose16(entry, turnedEnd),
      Array.from({ length: RUN_STRAIGHTS }, () => straight),
    );
    for (const [partId, placement] of run) {
      const catalogIndex = bundle.trackCatalog.pieces.indexOf(catalogPieceOf(bundle, partId));
      drawing.applyTrack(
        drawing.arrangementChange(drawing.arrangementOfPiece(catalogIndex), placement, end.yPlates),
      );
    }
    trackWorld.ensureObstacles();
    editor.pointerMove(0, 0);

    const host = editor["assist"]["host"];
    const connected = editor["connectedOf"](placeable);
    const counts = { trackEnds: 0, trackJoins: 0 };
    const kept = { connectorJoints: 0, trackJoins: 0 };
    const spot = { x: 0, z: 0 };
    const held: HeldPose = { x: 0, z: 0, yPlates: 0, rot };
    const assistJoinFrame = (): boolean => {
      host.trackJoins(placeable, held, counts);
      kept.trackJoins = counts.trackJoins;
      return (
        counts.trackJoins < counts.trackEnds &&
        host.trackJoinPose(placeable, connected, held, held.yPlates, kept, spot)
      );
    };
    const heldAt = (x: number, z: number) => {
      held.x = x;
      held.z = z;
      const joined = assistJoinFrame();
      return { trackJoins: counts.trackJoins, joinedAt: joined ? { x: spot.x, z: spot.z } : null };
    };
    const sweepingAway = () => {
      for (let step = 0; step <= SWEEP_STEPS; step++) {
        held.x = (AWAY_STUDS + (step % 5) - 2) * STUD_LDU;
        held.z = (AWAY_STUDS + (step % 3) - 1) * STUD_LDU;
        assistJoinFrame();
      }
    };
    const heldStill = (x: number, z: number) => () => {
      held.x = x;
      held.z = z;
      for (let step = 0; step <= SWEEP_STEPS; step++) assistJoinFrame();
    };
    const frames = SWEEP_STEPS + 1;

    expect({
      away: heldAt(AWAY_STUDS * STUD_LDU, AWAY_STUDS * STUD_LDU),
      atTheJoin: heldAt(0, 0),
      twoStudsOff: heldAt(0, -TWO_STUDS_LDU),
    }).toEqual({
      away: { trackJoins: 0, joinedAt: null },
      atTheJoin: { trackJoins: 1, joinedAt: null },
      twoStudsOff: { trackJoins: 0, joinedAt: { x: 0, z: 0 } },
    });
    expect({
      away: steadyBytesPerFrame(sweepingAway, frames),
      atTheJoin: steadyBytesPerFrame(heldStill(0, 0), frames),
      twoStudsOff: steadyBytesPerFrame(heldStill(0, -TWO_STUDS_LDU), frames, JOINING_WINDOW_SWEEPS),
    }).toEqual({ away: 0, atTheJoin: 0, twoStudsOff: 0 });
  },
  240_000,
);
