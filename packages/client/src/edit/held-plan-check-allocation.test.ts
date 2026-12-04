import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import type { PlanRegionContext } from "@brr/domain";
import {
  SCENE_BACKEND,
  type BackendInfo,
  type ISceneBackend,
  type LookSettings,
} from "@brr/render";
import { Container } from "inversify";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLACEABLE_CATALOG, PLAN_SERVICE, TRACK_WORLD } from "../tokens.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { HeldPlanCheck } from "./held-plan-check.ts";
import { measureSteady } from "./steady-allocation.test-support.ts";

const ALLOCATION_FLAGS: ReadonlyArray<string> = [
  "--expose-gc",
  "--no-turbo-inlining",
  "--no-maglev-inlining",
];
const WINDOW_MOVES = 1000;
const MAX_WINDOWS = 400;
const MY_COTTAGE = [
  "0 Custom cottage built from official parts",
  "0 Name: my-cottage.ldr",
  "0 Author: lug-layout tests, after the experience audit's custom cottage",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
  "1 15 -40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 -40 -24 60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 40 -24 -60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 40 -24 60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 -60 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "1 15 60 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "1 4 -40 -48 -60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 -40 -48 60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 40 -48 -60 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 40 -48 60 1 0 0 0 1 0 0 0 1 3001.dat",
  "",
].join("\n");
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const STARTED: BackendInfo = {
  requestedApi: "webgl2",
  activeApi: "webgl2",
  adapter: "none",
  backgroundSrgb: 0,
  look: NO_LOOK,
};

function startingBackend(): ISceneBackend {
  return new Proxy(new RecordingBackend(), {
    get: (target, key) =>
      key === "init" ? () => Promise.resolve(STARTED) : Reflect.get(target, key, target),
  });
}

const NO_REGIONS: ReadonlyArray<PlanRegionContext> = [];
const IN_THE_MIDDLE = [0, 40] as const;
const ACROSS_THE_EDGE = [0, 500] as const;

it("checks a user's own cottage held across a table's edge and in its middle, move after move, allocating nothing beyond the same moves with no plan to check, with inlining off", async () => {
  expect(ALLOCATION_FLAGS.filter((flag) => !process.execArgv.includes(flag))).toEqual([]);
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(startingBackend());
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
  const bytes = new TextEncoder().encode(MY_COTTAGE);
  const imported = await editor.importModelFile({ name: "my-cottage.ldr", bytes });
  expect(imported).toBe(true);
  const item = editor.snapshot().modelImport?.item;
  const placeable = container
    .get(PLACEABLE_CATALOG)
    .placeables()
    .find((candidate) => candidate?.id === item);
  if (!placeable) throw new Error("my-cottage.ldr didn't import");
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -640, minZ: -640, maxX: 640, maxZ: 640 });
  plans.updatePlan(planId, { roomWidthMm: 2048, roomDepthMm: 2048 });
  const regions = plans.tableRegions();
  const trackWorld = container.get(TRACK_WORLD);
  const check = new HeldPlanCheck(
    (held, at) => trackWorld.carriedTrackAt(held, at),
    (held) => trackWorld.carriedInstances(held),
  );
  let move = 0;
  const moving =
    (xs: readonly [number, number], planned: ReadonlyArray<PlanRegionContext>) => () => {
      move++;
      check.hintsFor(placeable, xs[move & 1] ?? 0, 0, 0, 0, planned);
    };
  const perMove = (xs: readonly [number, number], planned: ReadonlyArray<PlanRegionContext>) =>
    measureSteady(moving(xs, planned), { windowCalls: WINDOW_MOVES, maxWindows: MAX_WINDOWS });
  const hintsAt = (x: number) => check.hintsFor(placeable, x, 0, 0, 0, regions);

  const off = {
    middle: perMove(IN_THE_MIDDLE, NO_REGIONS),
    edge: perMove(ACROSS_THE_EDGE, NO_REGIONS),
  };
  const on = { middle: perMove(IN_THE_MIDDLE, regions), edge: perMove(ACROSS_THE_EDGE, regions) };

  expect({
    off,
    added: { middle: on.middle - off.middle, edge: on.edge - off.edge },
    overTheEdge: hintsAt(500),
    inTheMiddle: hintsAt(40),
  }).toEqual({
    off: { middle: 0, edge: 0 },
    added: { middle: 0, edge: 0 },
    overTheEdge: [{ kind: "overhang", mm: 8 }],
    inTheMiddle: [],
  });
}, 240_000);
