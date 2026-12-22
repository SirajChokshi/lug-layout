import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { allocationWindows } from "@brr/config/allocation";
import type { PlacementHandle } from "@brr/domain";
import { SCENE_BACKEND, type LookSettings } from "@brr/render";
import { Container } from "inversify";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLACEABLE_CATALOG } from "../tokens.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import type { Placeable } from "./placeable.ts";
import { NO_PART_HIT, PlacedChunks } from "./placed-chunks.ts";
import { RecordingPlanScene } from "./plan-scene.test-support.ts";
import { layoutEngine } from "../layout/layout-module.test-support.ts";

const WINDOW_PICKS = 200;
const WARM_WINDOWS = 20;
const MEASURED_WINDOWS = 20;
const BOX_FLOATS = 6;
const ABOVE_LDU = 400;
const BESIDE_LDU = 2000;
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const MY_SIGNAL_BOX = "my-signal-box.mpd";
const MY_SIGNAL_BOX_TEXT = `0 FILE ${MY_SIGNAL_BOX}
0 My signal box
0 Name: ${MY_SIGNAL_BOX}
0 Author: A Builder
1 16 0 0 0 1 0 0 0 1 0 0 0 1 my base.ldr
1 16 0 -24 0 1 0 0 0 1 0 0 0 1 my cabin.ldr
0 NOFILE
0 FILE my base.ldr
0 My base
1 7 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 7 40 0 0 1 0 0 0 1 0 0 0 1 3001.dat
0 NOFILE
0 FILE my cabin.ldr
0 My cabin
1 4 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat
1 4 0 -8 0 1 0 0 0 1 0 0 0 1 3068a.dat
0 NOFILE
`;

interface SetHandle extends PlacementHandle {
  readonly placeable: Placeable;
}

function downAt(x: number, y: number, z: number): Float64Array {
  return Float64Array.of(x, y, z, 0, -1, 0);
}

it("picks the part of a user's own set under a ray, as a click on the set does, without allocating: every window of picks over the set's cabin, over its base and beside it allocates nothing in either generation and runs no collection, even when V8 inlines nothing", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      engine: await layoutEngine(),
    }),
  );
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
  const catalog = container.get(PLACEABLE_CATALOG);
  const bytes = new TextEncoder().encode(MY_SIGNAL_BOX_TEXT);
  expect(await editor.importModelFile({ name: MY_SIGNAL_BOX, bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item ?? null;
  const set = catalog.placeables().find((candidate) => candidate?.id === item);
  const refId = item === null ? null : catalog.itemRefId(item);
  if (!set || refId === null) throw new Error(`${MY_SIGNAL_BOX} is not in the catalog`);
  const handle: SetHandle = {
    chunkKey: 0,
    slot: 0,
    generation: 0,
    live: true,
    refId,
    colorId: 0,
    x: 0,
    z: 0,
    yPlates: 0,
    rot: 0,
    layer: 0,
    group: null,
    owner: null,
    name: null,
    placeable: set,
  };
  const placed = new PlacedChunks(new RecordingBackend(), new RecordingPlanScene());
  placed.addAll([{ placement: { handle }, handle, placeable: set }]);
  const [model] = placed.models();
  if (!model) throw new Error(`${MY_SIGNAL_BOX} wasn't placed`);
  const boxes = set.partBoxes;
  const top = Math.max(...boxes.filter((_, at) => at % BOX_FLOATS === 4)) + ABOVE_LDU;
  const rays = [
    ...Array.from({ length: boxes.length / BOX_FLOATS }, (_, part) => {
      const b = part * BOX_FLOATS;
      const x = ((boxes[b] ?? 0) + (boxes[b + 3] ?? 0)) / 2;
      const z = ((boxes[b + 2] ?? 0) + (boxes[b + 5] ?? 0)) / 2;
      return downAt(handle.x + x, top, handle.z + z);
    }),
    downAt(BESIDE_LDU, top, BESIDE_LDU),
  ];
  const picked = rays.map((ray) => model.rayHitPart(ray));
  let call = 0;
  let hits = 0;
  const pick = () => {
    const ray = rays[call++ % rays.length];
    if (ray && model.rayHitPart(ray) !== NO_PART_HIT) hits++;
  };

  const windows = allocationWindows(pick, {
    windowCalls: WINDOW_PICKS,
    warmWindows: WARM_WINDOWS,
    windows: MEASURED_WINDOWS,
  });

  expect({
    windows,
    partsPicked: new Set(picked.filter((part) => part !== NO_PART_HIT)).size >= 2,
    besideTheSet: picked.at(-1),
    hit: hits > 0,
  }).toEqual({
    windows: Array.from({ length: MEASURED_WINDOWS }, () => ({ young: 0, old: 0, collections: 0 })),
    partsPicked: true,
    besideTheSet: NO_PART_HIT,
    hit: true,
  });
}, 240_000);
