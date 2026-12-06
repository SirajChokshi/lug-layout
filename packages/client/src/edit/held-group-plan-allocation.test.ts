import { PART_BUNDLE_LOADER, ASSET_FETCHER } from "@brr/catalog";
import { allocationWindows } from "@brr/config/allocation";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLACEABLE_CATALOG, PLAN_SERVICE, TRACK_WORLD } from "../tokens.ts";
import { AimedBackend, NO_LOOK } from "./aimed-backend.test-support.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { HeldPlanCheck } from "./held-plan-check.ts";
import type { PlanPose } from "./placed-chunks.ts";

const MY_SIGNAL_BOX = [
  "0 My signal box, a user's own model built from official parts",
  "0 Name: my-signal-box.ldr",
  "0 Author: lug-layout tests",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 0 -48 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "",
].join("\n");
const TABLE = { minX: -640, minZ: -640, maxX: 640, maxZ: 640 } as const;
const ROOM_MM = 2048;
const SECOND_MEMBER_Z = 120;
const ACROSS_THE_EDGE = [620, 640] as const;
const IN_THE_MIDDLE = [0, 40] as const;
const WARM_UP_WINDOWS = 2;
const WINDOW_MOVES = 10_000;
const WINDOWS = 6;

afterEach(() => {
  vi.unstubAllGlobals();
});

async function movedGroup() {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(new AimedBackend());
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
  const bytes = new TextEncoder().encode(MY_SIGNAL_BOX);
  expect(await editor.importModelFile({ name: "my-signal-box.ldr", bytes })).toBe(true);
  const item = editor.snapshot().modelImport?.item;
  const placeable = container
    .get(PLACEABLE_CATALOG)
    .placeables()
    .find((candidate) => candidate?.id === item);
  if (!placeable) throw new Error("my-signal-box.ldr didn't import");
  const trackWorld = container.get(TRACK_WORLD);
  const check = new HeldPlanCheck(
    (held, at) => trackWorld.carriedTrackAt(held, at),
    (held) => trackWorld.carriedInstances(held),
  );
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable(TABLE);
  plans.updatePlan(planId, { roomWidthMm: ROOM_MM, roomDepthMm: ROOM_MM });
  return { check, models: [{ placeable }, { placeable }], regions: plans.tableRegions() };
}

function groupAt(x: number): ReadonlyArray<PlanPose> {
  return [
    { x, z: 0, yPlates: 0, rot: 0 },
    { x, z: SECOND_MEMBER_Z, yPlates: 0, rot: 0 },
  ];
}

it("checks a selection of a user's own models moved together across a table's edge and in its middle, move after move, allocating nothing in either generation and collecting nothing, with inlining off", async () => {
  const { check, models, regions } = await movedGroup();
  const windowsAlong = (xs: readonly [number, number]) => {
    const spots = [groupAt(xs[0]), groupAt(xs[1])] as const;
    let move = 0;
    return allocationWindows(
      () => {
        move++;
        check.hintsForGroup(models, spots[move & 1] ?? spots[0], regions);
      },
      { windowCalls: WINDOW_MOVES, warmWindows: WARM_UP_WINDOWS, windows: WINDOWS },
    );
  };
  const noBytes = Array.from({ length: WINDOWS }, () => ({ young: 0, old: 0, collections: 0 }));

  expect({
    acrossTheEdge: windowsAlong(ACROSS_THE_EDGE),
    inTheMiddle: windowsAlong(IN_THE_MIDDLE),
    overTheEdge: check.hintsForGroup(models, groupAt(ACROSS_THE_EDGE[1]), regions),
    middle: check.hintsForGroup(models, groupAt(IN_THE_MIDDLE[0]), regions),
  }).toEqual({
    acrossTheEdge: noBytes,
    inTheMiddle: noBytes,
    overTheEdge: [{ kind: "overhang", mm: 16 }],
    middle: [],
  });
}, 240_000);
