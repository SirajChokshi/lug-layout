import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { measureSteady } from "@brr/config/allocation";
import { ConnectorTable, ModelConnectors, SnapMating, type LatticePose } from "@brr/domain";
import { CHUNK_LDU, STUD_LDU } from "@brr/math";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { beforeAll, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { typedArraysConstructedDuring } from "../connect/typed-arrays.test-support.ts";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import { TestLayoutKernelLoader } from "../layout/layout-module.test-support.ts";
import { HOLE_PINS, LAYOUT_KERNEL_LOADER, SNAP_SHAPES } from "../tokens.ts";
import type { IHolePins } from "./hole-pins.ts";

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
const POSE_WORDS = 4;
const CLEAR_OF_ITS_COPY_STUDS = -8;
const BESIDE_WITH_NO_HOLE_LINED_UP_STUDS = -3;
const ONE_HOLE_OF_EACH_BRICK_LINED_UP_STUDS = -2;
const EVERY_HOLE_LINED_UP_STUDS = 0;
const SLIDES_ALONG_ITS_COPY_STUDS: ReadonlyArray<number> = [
  CLEAR_OF_ITS_COPY_STUDS,
  BESIDE_WITH_NO_HOLE_LINED_UP_STUDS,
  ONE_HOLE_OF_EACH_BRICK_LINED_UP_STUDS,
  EVERY_HOLE_LINED_UP_STUDS,
];
const POSES = SLIDES_ALONG_ITS_COPY_STUDS.length;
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

interface BesideAPlacedCopy {
  readonly holes: IHolePins;
  readonly model: ModelConnectors;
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
  const model = ModelConnectors.fromParts(
    imported.partIds.map((part, index) => {
      const connectors = imported.connectors[index];
      return connectors ? ConnectorTable.fromColumns(connectors, shapes, part) : null;
    }),
    {
      count: imported.instanceCount,
      partIndex: imported.partIndex,
      matrices: imported.partTransforms,
    },
    new SnapMating(shapes),
  );
  const holes = container.get(HOLE_PINS);
  expect(await holes.start()).toBe(true);
  holes.insert(PLACED_COPY, model, AT_ORIGIN);
  return { holes, model };
}

let besideItsCopy: BesideAPlacedCopy;

beforeAll(async () => {
  besideItsCopy = await holesBesideAPlacedCopy();
});

function posesAlongItsCopy(): Int32Array {
  const poses = new Int32Array(POSES * POSE_WORDS);
  SLIDES_ALONG_ITS_COPY_STUDS.forEach((slide, k) => {
    poses[k * POSE_WORDS] = CHUNK_LDU;
    poses[k * POSE_WORDS + 1] = slide * STUD_LDU;
  });
  return poses;
}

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

it("counts what my own module's empty Technic holes join at a batch of poses along a placed copy, as the search's vote does for each level of fresh cells, without allocating, with inlining off", async () => {
  const { holes, model } = besideItsCopy;
  const poses = posesAlongItsCopy();
  const count = (): void => {
    holes.countPoses(model, poses, POSES, null);
  };

  const perCall = measureSteady(count, STEADY);
  const constructed = await typedArraysConstructedDuring(() => {
    for (let i = 0; i < CONSTRUCTION_CALLS; i++) count();
  });
  const counts = holes.countPoses(model, poses, POSES, null);
  const joinedSomewhere = counts !== null && counts.some((joins) => joins > 0);

  expect({ perCall, constructed, joinedSomewhere }).toEqual({
    perCall: { young: 0, old: 0 },
    constructed: 0,
    joinedSomewhere: true,
  });
}, 120_000);
