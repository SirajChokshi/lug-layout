import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { pose16, zeta16, type Pose16 } from "@brr/math";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER, TRACK_WORLD } from "../tokens.ts";
import type { IEditor } from "./editor.ts";
import { PartClash } from "../trains/part-clash.ts";
import { chosen } from "./editor-choice.test-support.ts";
import {
  BundleDirectoryFetcher,
  HeadlessBackend,
  NO_LOOK,
} from "./headless-editor.test-support.ts";
import { TRACK_PIECE_PREFIX, trackToolId } from "./track-edit-session.ts";
import type { TrackDrawing } from "./track-drawing.ts";
import type { ITrackWorld } from "./track-world.ts";
import { layoutEngine } from "../layout/layout-module.test-support.ts";

const STRAIGHT = "ldraw:74746";
const EAST_HEADING = 0;
const STUD_LDU = 20;
const STRAIGHT_LDU = 320;
const GANTRY_TRACK = [
  "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
];
const PLATE_BESIDE_THE_RAILS = "1 4 320 -8 90 0 0 1 0 1 0 -1 0 0 3021.dat";
const PLATE_BEHIND_THE_SIDING = "1 4 320 -8 -400 0 0 1 0 1 0 -1 0 0 3021.dat";
const BRICK_ON_THE_RAIL_LINE = "1 4 -350 -24 50 1 0 0 0 1 0 0 0 1 3004.dat";
const DRAG_STRAIGHTS = 3;
const DRAG_STEPS = 6;
const ASKS = 20;
const DRAGS = 5;
const TIMEOUT_MS = 120_000;
const CANVAS = { clientWidth: 640, clientHeight: 480, dataset: {} } as unknown as HTMLCanvasElement;

afterEach(() => {
  vi.unstubAllGlobals();
});

function gantrySiding(name: string, plateBeside: boolean): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 ${name}, a user's own model`,
      `0 Name: ${name}`,
      "0 Author: lug-layout test",
      ...GANTRY_TRACK,
      plateBeside ? PLATE_BESIDE_THE_RAILS : PLATE_BEHIND_THE_SIDING,
      BRICK_ON_THE_RAIL_LINE,
      "",
    ].join("\n"),
  );
}

interface PlacedSiding {
  readonly editor: IEditor;
  readonly backend: HeadlessBackend;
  readonly world: ITrackWorld;
  readonly drawing: TrackDrawing;
  readonly eastX: number;
  readonly eastZ: number;
}

type ModelFile = { readonly name: string; readonly bytes: Uint8Array };

async function placedSiding(plateBeside: boolean, model?: ModelFile): Promise<PlacedSiding> {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const backend = new HeadlessBackend();
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
      engine: await layoutEngine(),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  const editor = container.get(EDITOR);
  await editor.start(CANVAS, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  const name =
    model?.name ??
    (plateBeside ? "my-gantry-siding.ldr" : "my-gantry-siding-with-the-plate-behind.ldr");
  expect(
    await editor.importModelFile({ name, bytes: model?.bytes ?? gantrySiding(name, plateBeside) }),
  ).toBe(true);
  await expectWhenNotified(editor, () => expect(editor.snapshot().studChecks).toBe(0));
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  await chosen(editor, item);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  const east =
    editor.dump().trackEnds.find((end) => end.heading === EAST_HEADING) ??
    (model ? { xLdu: 0, zLdu: 0 } : undefined);
  if (!east) throw new Error(`${name} has no open end facing east`);
  await chosen(editor, trackToolId(STRAIGHT));
  backend.aim(east.xLdu, east.zLdu);
  editor.pointerMove(0, 0);
  await vi.waitFor(
    () => {
      const { detailedPartMeshes } = editor.snapshot().meshes;
      expect(detailedPartMeshes.loaded).toBe(detailedPartMeshes.wanted);
    },
    { timeout: 60_000 },
  );
  await Promise.resolve();
  const world = container.get(TRACK_WORLD);
  world.ensureObstacles();
  const drawing = world.drawing();
  if (!drawing) throw new Error(`${name} left no track drawing`);
  return { editor, backend, world, drawing, eastX: east.xLdu, eastZ: east.zLdu };
}

function straightPastTheEnd({ eastX, eastZ }: PlacedSiding, studsOn: number): Pose16 {
  const x = BigInt(eastX / STUD_LDU + studsOn);
  const z = BigInt(eastZ / STUD_LDU);
  return pose16(zeta16([x, 0n, 0n, 0n, z, 0n, 0n, 0n]), EAST_HEADING);
}

it(
  "asks whether a 9V straight held past the end of a user's gantry siding is blocked over the box of a plate its exact solids clear: every ask runs one exact solid test and nothing blocks, and with the plate behind the siding none runs",
  async () => {
    const exactSolidTests = vi.spyOn(PartClash.prototype, "first");
    const asked = [];
    for (const siding of [await placedSiding(true), await placedSiding(false)]) {
      const straight = siding.drawing.kitParts().find((part) => part.piece.id === STRAIGHT);
      if (!straight) throw new Error(`${STRAIGHT} isn't in the track kit`);
      const poses = [straightPastTheEnd(siding, 0), straightPastTheEnd(siding, 1)] as const;
      const testsPerAsk = [];
      const blocked = [];
      for (let ask = 0; ask < ASKS; ask++) {
        const before = exactSolidTests.mock.calls.length;
        blocked.push(
          siding.drawing.pieceBlock(straight.catalogIndex, ask % 2 === 0 ? poses[0] : poses[1]),
        );
        testsPerAsk.push(exactSolidTests.mock.calls.length - before);
      }
      asked.push({ testsPerAsk: [...new Set(testsPerAsk)], blocked: [...new Set(blocked)] });
    }

    expect(asked).toEqual([
      { testsPerAsk: [1], blocked: [null] },
      { testsPerAsk: [0], blocked: [null] },
    ]);
  },
  TIMEOUT_MS,
);

it(
  "drags track out from a user's gantry siding past a plate whose exact solids clear it: every drag runs exact solid tests and lays 3 straights, and with the plate behind the siding none runs",
  async () => {
    const exactSolidTests = vi.spyOn(PartClash.prototype, "first");
    const dragged = [];
    for (const { drawing, eastX, eastZ } of [await placedSiding(true), await placedSiding(false)]) {
      const tested = [];
      const pieces = [];
      for (let drag = 0; drag < DRAGS; drag++) {
        const before = exactSolidTests.mock.calls.length;
        drawing.beginDrag(eastX, eastZ, eastX, eastZ);
        for (let step = 1; step <= DRAG_STEPS; step++) {
          drawing.moveDrag(eastX + (step * DRAG_STRAIGHTS * STRAIGHT_LDU) / DRAG_STEPS, eastZ);
        }
        tested.push(exactSolidTests.mock.calls.length > before);
        pieces.push(drawing.dragView()?.pieces);
        drawing.cancelDrag();
      }
      dragged.push({ tested: [...new Set(tested)], pieces: [...new Set(pieces)] });
    }

    expect(dragged).toEqual([
      { tested: [true], pieces: [DRAG_STRAIGHTS] },
      { tested: [false], pieces: [DRAG_STRAIGHTS] },
    ]);
  },
  TIMEOUT_MS,
);

const CROSSING = "ldraw:32087";
const CLEARING_BAND_Z = -100;
const LINE_HALF = 800;

function signalFile(blocksRoute: boolean): ModelFile {
  const name = blocksRoute ? "my-signal-in-the-way.ldr" : "my-signal-beside-the-line.ldr";
  return {
    name,
    bytes: new TextEncoder().encode(
      [
        `0 ${name}, a user's own model`,
        `0 Name: ${name}`,
        "0 Author: lug-layout test",
        "1 4 0 -8 0 0 0 1 0 1 0 -1 0 0 3021.dat",
        "1 15 -60 -8 0 1 0 0 0 1 0 0 0 1 3005.dat",
        ...(blocksRoute ? ["1 15 -40 -8 -120 1 0 0 0 1 0 0 0 1 3003.dat"] : []),
        "",
      ].join("\n"),
    ),
  };
}

type Point = readonly [number, number];

function editorDrag({ editor, backend }: PlacedSiding, from: Point, to: Point): void {
  backend.aim(from[0], from[1]);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  for (let step = 1; step <= DRAG_STEPS; step++) {
    const t = step / DRAG_STEPS;
    backend.aim(from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
}

async function smartAcross(model: ModelFile, lineX: number, fromX: number, toX: number) {
  const siding = await placedSiding(true, model);
  editorDrag(siding, [lineX, -LINE_HALF], [lineX, LINE_HALF]);
  editorDrag(siding, [fromX, CLEARING_BAND_Z], [toX, CLEARING_BAND_Z]);
  const { drawing } = siding;
  const pieces = Array.from({ length: drawing.pieceCount }, (_, at) => drawing.laidPieceView(at));
  return {
    crossings: pieces.filter((piece) => piece.piece === CROSSING).length,
    beside: pieces.filter((piece) => piece.xLdu !== lineX && piece.xLdu > -200 && piece.xLdu < 200)
      .length,
    west: pieces.filter((piece) => piece.xLdu < lineX - 200).length,
    east: pieces.filter((piece) => piece.xLdu > lineX + 200).length,
  };
}

it(
  "routes Smart track across laid track and past a user's own signal whose box it overlaps but whose parts it clears, before and after the crossing, and still stops at that signal when one of its bricks stands in the way",
  async () => {
    const after = [];
    for (const blocks of [false, true]) {
      after.push({
        exit: await smartAcross(signalFile(blocks), -640, -1340, 600),
        lead: await smartAcross(signalFile(blocks), 320, -900, 700),
      });
    }
    const stoppedAtTheSignal = { crossings: 1, beside: 0, west: 2, east: 1 };
    expect(after).toEqual([
      {
        exit: { crossings: 1, beside: 1, west: 2, east: 3 },
        lead: { crossings: 1, beside: 1, west: 3, east: 1 },
      },
      {
        exit: stoppedAtTheSignal,
        lead: { crossings: 0, beside: 0, west: 2, east: 0 },
      },
    ]);
  },
  TIMEOUT_MS,
);

const LINE_BESIDE_SIGNAL = 200;

it(
  "holds a crossing beside a builder's own signal while its solids are waiting, and once they arrive with no track change the held crossing is no longer blocked",
  async () => {
    const siding = await placedSiding(true, signalFile(false));
    const { editor, backend, world } = siding;
    editorDrag(siding, [LINE_BESIDE_SIGNAL, -LINE_HALF], [LINE_BESIDE_SIGNAL, LINE_HALF]);
    await chosen(editor, null);
    await chosen(editor, `${TRACK_PIECE_PREFIX}${CROSSING}`);
    const held = () => {
      backend.aim(LINE_BESIDE_SIGNAL, CLEARING_BAND_Z);
      editor.pointerMove(0, 0);
      const view = editor.snapshot().track?.held;
      if (!view) throw new Error("no crossing is held");
      return { item: view.item, replaces: view.replaces, blocked: view.blocked?.code ?? null };
    };
    const clash = world.heldClash.bind(world);
    const waiting = vi.spyOn(world, "heldClash").mockImplementation((...args) => {
      clash(...args);
      args[7].kind = "waiting";
    });
    const whileWaiting = held();
    waiting.mockRestore();
    world.solidsArrived();
    const afterArrival = held();
    expect({ whileWaiting, afterArrival }).toEqual({
      whileWaiting: { item: CROSSING, replaces: 1, blocked: "brick-track:runs-into" },
      afterArrival: { item: CROSSING, replaces: 1, blocked: null },
    });
  },
  TIMEOUT_MS,
);
