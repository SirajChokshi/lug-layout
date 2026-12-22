import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { streetSides } from "@brr/domain";
import { SCENE_BACKEND } from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import type { CameraSnapshot } from "../camera/editor-camera.ts";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, EDITOR_CAMERA, MODEL_IMPORTER } from "../tokens.ts";
import { AimedBackend, NO_LOOK } from "./aimed-backend.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor, type IEditor } from "./editor.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { HeldStreetFacing, type FacingCamera, type StreetFacing } from "./street-facing.ts";
import { MY_MODULAR_SHOP, MY_WALK_THROUGH_SHOP } from "./user-module-files.test-support.ts";
import { layoutEngine } from "../layout/layout-module.test-support.ts";

const AIM_LDU = 4000;
const SETTLE_FRAMES = 10_000;
const WINDOW_FRAMES = 4000;
const FRAME_WARM_WINDOWS = 1;
const FRAME_WINDOWS = 5;
const REREAD_WINDOW_CALLS = 1000;
const REREAD_WARM_WINDOWS = 4;
const REREAD_WINDOWS = 5;
const TURN_RADIANS = 0.01;
const TURN_COS = Math.cos(TURN_RADIANS);
const TURN_SIN = Math.sin(TURN_RADIANS);
const ORBIT_STEP_PX = 1;
const FRAME_TICK_MS = 16;
const HALF_TURN_ORBIT_PX = 628;
const FACING_READ_WINDOWS = 5;
const FACING_READ_WINDOW_CALLS = 1000;
const FACING_READ_WARM_WINDOWS = 4;
const NO_BYTES: HeapAllocation = { young: 0, old: 0, collections: 0 };

function noBytesIn(windows: number): ReadonlyArray<HeapAllocation> {
  return Array.from({ length: windows }, () => NO_BYTES);
}

function windowByWindow(
  shop: ReadonlyArray<HeapAllocation>,
  twin: ReadonlyArray<HeapAllocation>,
): ReadonlyArray<HeapAllocation> {
  return shop.map((window, k) => {
    const other = twin[k];
    if (!other) throw new Error(`the twin has no window ${k} to set the shop's against`);
    return {
      young: window.young - other.young,
      old: window.old - other.old,
      collections: window.collections + other.collections,
    };
  });
}

class TurningCamera implements FacingCamera {
  private turned = false;

  constructor(private readonly view: FacingCamera) {}

  turn(): void {
    this.turned = !this.turned;
  }

  groundDirectionInto(rightPx: number, downPx: number, out: Float64Array, at: number): void {
    this.view.groundDirectionInto(rightPx, downPx, out, at);
    if (!this.turned) return;
    const x = out[at] ?? 0;
    const z = out[at + 1] ?? 0;
    out[at] = TURN_COS * x - TURN_SIN * z;
    out[at + 1] = TURN_SIN * x + TURN_COS * z;
  }

  snapshot(): CameraSnapshot {
    return this.view.snapshot();
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(performance, "now");
});

function macrotask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function startEditor() {
  let scheduled: FrameRequestCallback | null = null;
  let tickMs = 0;
  Object.defineProperty(performance, "now", { configurable: true, value: () => tickMs });
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    scheduled = callback;
    return 1;
  });
  const backend = new AimedBackend();
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
      engine: await layoutEngine(),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const loader = container.get(PART_BUNDLE_LOADER);
  const records = { read: (partId: string) => loader.readPartConnectors("standard", partId) };
  container.rebind(MODEL_IMPORTER).toConstantValue(new InThreadModelImporter(loader, records));
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  const step = (): void => {
    const callback = scheduled;
    if (!callback) throw new Error("no frame is scheduled");
    tickMs += FRAME_TICK_MS;
    callback(tickMs);
  };
  const held = async (item: string): Promise<void> => {
    await chosen(editor, item);
    backend.aim(AIM_LDU, AIM_LDU);
    editor.pointerMove(0, 0);
    for (let frame = 0; frame < SETTLE_FRAMES; frame++) {
      const placement = editor.snapshot().hover?.placement;
      if (placement?.settled && placement.turnSettled) return;
      step();
      await macrotask();
    }
    throw new Error(`the hover holding ${item} is still unsettled after ${SETTLE_FRAMES} frames`);
  };
  return { editor, camera: container.get(EDITOR_CAMERA), step, held };
}

async function imported(editor: IEditor, name: string, bytes: Uint8Array): Promise<string> {
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}

it("re-reads a held modular's street facing on every frame as the view orbits for no bytes in either generation, builds nothing through the frame loop's own step or on pointer moves that leave its hover unchanged beyond its twin with no street side, window by window, and turns it over a half-turn orbit: a user's shop against its twin, through the shared allocation probe on a whole-number clock the test owns, with inlining off", async () => {
  const { editor, camera, step, held } = await startEditor();
  const shop = await imported(editor, "my-modular-shop.ldr", MY_MODULAR_SHOP);
  const twin = await imported(editor, "my-walk-through-shop.ldr", MY_WALK_THROUGH_SHOP);
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  const sides = () => editor.snapshot().hover?.streetFacing?.sides ?? null;
  let sign = 1;
  const oneFrame = (): void => {
    camera.orbit(sign * ORBIT_STEP_PX, 0);
    sign = -sign;
    step();
  };
  const frameWindows = () =>
    allocationWindows(oneFrame, {
      windowCalls: WINDOW_FRAMES,
      warmWindows: FRAME_WARM_WINDOWS,
      windows: FRAME_WINDOWS,
    });
  const moveWindows = () =>
    allocationWindows(
      () => {
        editor.pointerMove(0, 0);
      },
      { windowCalls: WINDOW_FRAMES, warmWindows: FRAME_WARM_WINDOWS, windows: FRAME_WINDOWS },
    );
  const reread: { facing: StreetFacing | null } = { facing: null };
  const rereadWindows = () => {
    const placeable = editor["active"];
    if (placeable === null) throw new Error("nothing is held");
    const streets = streetSides(placeable.road);
    const rot = editor.snapshot().hover?.placement?.pose.rot ?? 0;
    const facings = new HeldStreetFacing();
    const turning = new TurningCamera(camera);
    return allocationWindows(
      () => {
        turning.turn();
        reread.facing = facings.of(streets, rot, turning);
      },
      {
        windowCalls: REREAD_WINDOW_CALLS,
        warmWindows: REREAD_WARM_WINDOWS,
        windows: REREAD_WINDOWS,
      },
    );
  };
  await held(twin);
  const twinRereads = rereadWindows();
  const twinReread = reread.facing;
  const twinFrames = frameWindows();
  const twinMoves = moveWindows();
  const twinFacing = sides();
  await held(shop);
  const shopRereads = rereadWindows();
  const shopReread = reread.facing?.sides ?? null;
  const shopFrames = frameWindows();
  const shopMoves = moveWindows();
  const before = sides();
  for (let frame = 0; frame < HALF_TURN_ORBIT_PX; frame++) {
    camera.orbit(ORBIT_STEP_PX, 0);
    step();
  }

  expect({
    twinRereads,
    shopRereads,
    shopApartFromTwin: windowByWindow(shopFrames, twinFrames),
    shopMovesApartFromTwin: windowByWindow(shopMoves, twinMoves),
    twinReread,
    shopReread,
    twinFacing,
    before,
    orbited: sides(),
  }).toEqual({
    twinRereads: noBytesIn(REREAD_WINDOWS),
    shopRereads: noBytesIn(REREAD_WINDOWS),
    shopApartFromTwin: noBytesIn(FRAME_WINDOWS),
    shopMovesApartFromTwin: noBytesIn(FRAME_WINDOWS),
    twinReread: null,
    shopReread: ["right"],
    twinFacing: null,
    before: ["right"],
    orbited: ["left"],
  });
}, 240_000);

it("reads a held modular's street facing for no bytes in either generation while its sides, turn and view are unchanged, handing back the very facing the hover shows: a user's shop held, its facing read on its own through the shared probe", async () => {
  const { editor, held } = await startEditor();
  const shop = await imported(editor, "my-modular-shop.ldr", MY_MODULAR_SHOP);
  await held(shop);
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  const shown = editor.snapshot().hover?.streetFacing ?? null;
  const rot = editor.snapshot().hover?.placement?.pose.rot ?? 0;
  const last: { facing: StreetFacing | null } = { facing: null };
  const windows = allocationWindows(
    () => {
      last.facing = editor["heldStreetFacing"](rot);
    },
    {
      windowCalls: FACING_READ_WINDOW_CALLS,
      warmWindows: FACING_READ_WARM_WINDOWS,
      windows: FACING_READ_WINDOWS,
    },
  );

  expect({ sides: shown?.sides, sameFacing: last.facing === shown, windows }).toEqual({
    sides: ["right"],
    sameFacing: true,
    windows: noBytesIn(FACING_READ_WINDOWS),
  });
}, 240_000);
