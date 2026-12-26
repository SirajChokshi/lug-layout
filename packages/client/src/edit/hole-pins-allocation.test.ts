import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { measureSteady } from "@brr/config/allocation";
import {
  ConnectorTable,
  ModelConnectors,
  SnapMating,
  type LatticePose,
  type LayoutKernel,
  type SnapWindow,
} from "@brr/domain";
import { CHUNK_LDU, STUD_LDU, type Rot90 } from "@brr/math";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { beforeAll, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { typedArraysConstructedDuring } from "../connect/typed-arrays.test-support.ts";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import {
  TestLayoutKernelLoader,
  layoutKernelForTests,
} from "../layout/layout-module.test-support.ts";
import { HOLE_PINS, LAYOUT_KERNEL_LOADER, SNAP_SHAPES } from "../tokens.ts";
import type { IHolePins } from "./hole-pins.ts";

const tableKernel = await layoutKernelForTests();

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const PIN_HOLE_MODULE = "pin-hole-module.ldr";
const PIN_HOLE_MODULE_TEXT = [
  "0 Module with empty Technic holes at two edges",
  `0 Name: ${PIN_HOLE_MODULE}`,
  "0 Author: Brick Railroad tests",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 0 310 -24 -240 0 0 1 0 1 0 -1 0 0 3701.dat",
  "1 0 310 -24 240 0 0 1 0 1 0 -1 0 0 3701.dat",
  "1 0 -310 -24 -240 0 0 1 0 1 0 -1 0 0 3701.dat",
  "1 0 -310 -24 240 0 0 1 0 1 0 -1 0 0 3701.dat",
  "",
].join("\n");
const CONSTRUCTION_CALLS = 1_000;
const WINDOW_CALLS = 2_000;
const WARM_WINDOWS = 2;
const MAX_WINDOWS = 64;
const BUDGET_MS = 60_000;
const STEADY = {
  windowCalls: WINDOW_CALLS,
  warmWindows: WARM_WINDOWS,
  maxWindows: MAX_WINDOWS,
  budgetMs: BUDGET_MS,
};
const PLACED_COPY = 1;
const AT_ORIGIN: LatticePose = { x: 0, z: 0, yPlates: 0, rot: 0 };
const BESIDE_ITS_COPY: LatticePose = { x: CHUNK_LDU, z: 0, yPlates: 0, rot: 0 };
const ACROSS_THE_WALK: SnapWindow = {
  ...BESIDE_ITS_COPY,
  cells: 3,
  plates: 5,
  turns: 4,
};

const ROUNDS_TO_COLLECT = 100;

interface BesideAPlacedCopy {
  readonly holes: IHolePins;
  readonly model: ModelConnectors;
  readonly kernel: LayoutKernel;
  readonly builtAgain: () => ModelConnectors;
}

class BundleFiles implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

async function holesBesideAPlacedCopy(): Promise<BesideAPlacedCopy> {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleFiles());
  container.rebind(LAYOUT_KERNEL_LOADER).toConstantValue(new TestLayoutKernelLoader());
  const loader = container.get(PART_BUNDLE_LOADER);
  const imported = await new InThreadModelImporter(loader, servedConnectors(loader)).importText(
    PIN_HOLE_MODULE,
    PIN_HOLE_MODULE_TEXT,
  );
  const shapes = container.get(SNAP_SHAPES);
  const builtAgain = (): ModelConnectors =>
    ModelConnectors.fromParts(
      imported.partIds.map((part, index) => {
        const connectors = imported.connectors[index];
        return connectors ? ConnectorTable.fromColumns(connectors, shapes, part) : null;
      }),
      {
        count: imported.instanceCount,
        partIndex: imported.partIndex,
        matrices: imported.partTransforms,
      },
      { kernel: tableKernel, shapes: new SnapMating(shapes).shapes },
    );
  const model = builtAgain();
  const holes = container.get(HOLE_PINS);
  expect(await holes.start()).toBe(true);
  holes.insert(PLACED_COPY, model, AT_ORIGIN);
  const kernel = await container.get(LAYOUT_KERNEL_LOADER).load();
  if (kernel === null) throw new Error("the layout module didn't load");
  return { holes, model, kernel, builtAgain };
}

function hoveredThenDropped({ holes, builtAgain }: BesideAPlacedCopy): {
  readonly part: number;
  readonly collected: () => boolean;
} {
  const model = new WeakRef(builtAgain());
  const hovered = model.deref();
  const pins = hovered ? holes.heldPins(hovered, BESIDE_ITS_COPY, null) : null;
  if (pins === null) throw new Error("the module's holes aren't in the layout module");
  return { part: pins.part, collected: () => model.deref() === undefined };
}

function pinsOffered({ holes, model }: BesideAPlacedCopy): number {
  return holes.pairs(model, BESIDE_ITS_COPY).reduce((sum, pair) => sum + pair.choices.length, 0);
}

function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

let besideItsCopy: BesideAPlacedCopy;

beforeAll(async () => {
  besideItsCopy = await holesBesideAPlacedCopy();
});

it("counts what my own module's empty Technic holes join beside a placed copy, one pose at a time, without allocating, with inlining off", async () => {
  const { holes, model } = besideItsCopy;
  let joined = 0;
  const count = (): void => {
    joined = holes.count(model, BESIDE_ITS_COPY, null);
  };

  const perCall = measureSteady(count, STEADY);
  const constructed = await typedArraysConstructedDuring(() => {
    for (let i = 0; i < CONSTRUCTION_CALLS; i++) count();
  });

  expect({ perCall, constructed, joins: joined > 0 }).toEqual({
    perCall: { young: 0, old: 0 },
    constructed: 0,
    joins: true,
  });
}, 120_000);

it("stages my own module's empty Technic holes across a walk's whole window beside a placed copy, every turn and reach the walk visits, flushing the hole world once for the window, without allocating, with inlining off", async () => {
  const { holes, model } = besideItsCopy;
  let staged = 0;
  const stage = (): void => {
    if (holes.heldPinsAcross(model, ACROSS_THE_WALK, null)) staged++;
  };

  const perCall = measureSteady(stage, STEADY);
  const constructed = await typedArraysConstructedDuring(() => {
    for (let i = 0; i < CONSTRUCTION_CALLS; i++) stage();
  });

  expect({ perCall, constructed, staged: staged > 0 }).toEqual({
    perCall: { young: 0, old: 0 },
    constructed: 0,
    staged: true,
  });
}, 120_000);

it("unloads the holes of my own module once a later build replaces it, and still offers every pin that joins the build I hold", async () => {
  const offered = pinsOffered(besideItsCopy);
  const { part, collected } = hoveredThenDropped(besideItsCopy);
  for (let round = 0; round < ROUNDS_TO_COLLECT && !collected(); round++) {
    await nextTask();
    globalThis.gc?.();
  }
  await nextTask();
  await nextTask();

  expect({
    collected: collected(),
    holes: besideItsCopy.kernel.partUnload(part),
    pins: pinsOffered(besideItsCopy),
  }).toEqual({ collected: true, holes: "unknown", pins: offered });
  expect(offered).toBeGreaterThan(0);
}, 120_000);

function reachAcross({ holes, model }: BesideAPlacedCopy, window: SnapWindow) {
  const near = holes.heldPinsAcross(model, window, null)?.near;
  return near && { min: [...near.min], max: [...near.max] };
}

function reachPoseByPose({ holes, model }: BesideAPlacedCopy, window: SnapWindow) {
  const reach = window.cells * STUD_LDU;
  const reaches = Array.from({ length: window.turns }, (_, turn) =>
    [-reach, reach].flatMap((dx) =>
      [-reach, reach].flatMap((dz) =>
        [-window.plates, window.plates].map((dy) => {
          const rot = ((window.rot + turn) % 4) as Rot90;
          const pose = {
            x: window.x + dx,
            z: window.z + dz,
            yPlates: window.yPlates + dy,
            rot,
          };
          const near = holes.heldPins(model, pose, null)?.near;
          if (!near) throw new Error(`no pins held at ${JSON.stringify(pose)}`);
          return { min: [...near.min], max: [...near.max] };
        }),
      ),
    ),
  ).flat();
  return {
    min: [0, 1, 2].map((axis) => Math.min(...reaches.map(({ min }) => min[axis] ?? Infinity))),
    max: [0, 1, 2].map((axis) => Math.max(...reaches.map(({ max }) => max[axis] ?? -Infinity))),
  };
}

it("reaches, for a walk's whole window, exactly as far as its farthest poses do one at a time, for my own module alone and carrying a second copy off to one side", () => {
  const { holes, model } = besideItsCopy;
  const windows: ReadonlyArray<SnapWindow> = [
    ACROSS_THE_WALK,
    { ...ACROSS_THE_WALK, x: -140, z: 60, yPlates: 3, rot: 1, turns: 1 },
    { ...ACROSS_THE_WALK, x: 20, z: -380, rot: 3, cells: 0, plates: 0, turns: 2 },
  ];
  const across = () => windows.map((window) => reachAcross(besideItsCopy, window));
  const poseByPose = () => windows.map((window) => reachPoseByPose(besideItsCopy, window));

  const alone = { across: across(), poseByPose: poseByPose() };
  const anchor = { model, pose: { x: 40, z: 0, yPlates: 0, rot: 1 } as const };
  const beside = { model, pose: { x: 40, z: CHUNK_LDU, yPlates: 6, rot: 2 } as const };
  holes.carry(anchor, [anchor, beside]);
  const carrying = { across: across(), poseByPose: poseByPose() };
  holes.uncarry();

  expect(alone.across).toEqual(alone.poseByPose);
  expect(carrying.across).toEqual(carrying.poseByPose);
  expect(carrying.across).not.toEqual(alone.across);
});
