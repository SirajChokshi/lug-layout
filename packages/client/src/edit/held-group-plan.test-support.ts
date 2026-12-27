import { layoutKernelForTests, testLayoutVolumes } from "../layout/layout-module.test-support.ts";
import { PART_BUNDLE_LOADER, ASSET_FETCHER } from "@brr/catalog";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { expect, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLACEABLE_CATALOG, PLAN_SERVICE, TRACK_WORLD } from "../tokens.ts";
import { AimedBackend, NO_LOOK } from "./aimed-backend.test-support.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { HeldPlanCheck } from "./held-plan-check.ts";
import type { CarriedTrackSource, PlanPose } from "./placed-chunks.ts";
import { layoutConfig, type LoopbackLayout } from "../layout/layout-module.test-support.ts";

const planTestKernel = testLayoutVolumes(await layoutKernelForTests());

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

export function poseAt(x: number, z: number): PlanPose {
  return { x, z, yPlates: 0, rot: 0 };
}

export async function heldFile(name: string, text: string, layout?: LoopbackLayout) {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
      ...(await layoutConfig(layout)),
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
  const bytes = new TextEncoder().encode(text);
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  const item = editor.snapshot().modelImport?.item;
  const placeable = container
    .get(PLACEABLE_CATALOG)
    .placeables()
    .find((candidate) => candidate?.id === item);
  if (!placeable) throw new Error(`${name} didn't import`);
  const trackWorld = container.get(TRACK_WORLD);
  const carriedTrack: CarriedTrackSource = (held, at) => trackWorld.carriedTrackAt(held, at);
  const check = new HeldPlanCheck(
    carriedTrack,
    (held) => trackWorld.carriedInstances(held),
    planTestKernel,
  );
  return { check, placeable, carriedTrack, plans: container.get(PLAN_SERVICE) };
}

export async function twoSignalBoxesOnATable() {
  const { check, placeable, plans } = await heldFile("my-signal-box.ldr", MY_SIGNAL_BOX);
  const { planId } = plans.drawTable(TABLE);
  plans.updatePlan(planId, { roomWidthMm: ROOM_MM, roomDepthMm: ROOM_MM });
  return { check, models: [{ placeable }, { placeable }], regions: plans.tableRegions() };
}
