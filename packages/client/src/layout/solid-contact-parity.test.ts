import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import {
  SOLID_BOX_FLOATS,
  SOLID_MATRIX_FLOATS,
  SOLID_TRIANGLE_FLOATS,
  invertAffine,
  solidsCross,
  type LayoutKernel,
  type PartSolid,
} from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import { expect, it } from "vitest";
import type { IPartSolids } from "../catalog/part-solids.ts";
import { mainThreadModules } from "../client.module.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";
import { PLACEABLE_CATALOG } from "../tokens.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

const TRACK_PARTS: ReadonlyArray<string> = ["ldraw:74746", "ldraw:53401"];
const MODEL = "omr:10133-1";
const MODEL_PARTS = 10;
const STUD = 20;
const PLATE = 8;
const LATTICE_POSES_PER_PAIR = 24;
const TURNED_POSES_PER_PAIR = 8;
const SOUP_PAIRS = 120;
const SOUP_TRIANGLES = 40;
const BLOCK_PAIRS = 400;
const INNER_PROBES_PER_PART = 24;
const PROBE_HALF_LDU = 1;
const CUBOID_CORNERS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 2, 1],
  [1, 2, 3],
  [4, 5, 6],
  [5, 7, 6],
  [0, 1, 4],
  [1, 5, 4],
  [2, 6, 3],
  [3, 6, 7],
  [0, 4, 2],
  [2, 4, 6],
  [1, 3, 5],
  [3, 7, 5],
];
const RIGID_SHIFT_LDU = 640;
const SEED = 0x5eed_0989;

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

async function realSolids(): Promise<{ solids: IPartSolids; parts: ReadonlyArray<number> }> {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  const bundle = await container.get(PART_BUNDLE_LOADER).loadIndex("standard");
  const catalog = container.get(PLACEABLE_CATALOG);
  await catalog.start(bundle);
  const model = await catalog.load(catalog.itemRefId(MODEL) ?? -1);
  const ids = catalog.parts().map((part) => part.id);
  const track = TRACK_PARTS.map((id) => {
    const index = ids.indexOf(id);
    if (index < 0) throw new Error(`the standard bundle has no ${id}`);
    return index;
  });
  const own = [...new Set(Array.from(model.partTransforms.partIndex))].slice(0, MODEL_PARTS);
  const parts = [...track, ...own];
  await catalog.loadPartSolids(new Set(parts));
  return { solids: catalog.partSolids(), parts };
}

function latticePose(rot: number, x: number, y: number, z: number): Float64Array {
  const cos = [1, 0, -1, 0][rot] ?? 1;
  const sin = [0, 1, 0, -1][rot] ?? 0;
  return Float64Array.of(cos, 0, sin, x, 0, 1, 0, y, -sin, 0, cos, z);
}

function turnedPose(random: () => number, x: number, y: number, z: number): Float64Array {
  const [qw, qx, qy, qz] = [random() - 0.5, random() - 0.5, random() - 0.5, random() - 0.5];
  const norm = Math.hypot(qw, qx, qy, qz);
  const [w, a, b, c] = [qw / norm, qx / norm, qy / norm, qz / norm];
  return Float64Array.of(
    1 - 2 * (b * b + c * c),
    2 * (a * b - w * c),
    2 * (a * c + w * b),
    x,
    2 * (a * b + w * c),
    1 - 2 * (a * a + c * c),
    2 * (b * c - w * a),
    y,
    2 * (a * c - w * b),
    2 * (b * c + w * a),
    1 - 2 * (a * a + b * b),
    z,
  );
}

function shiftedBy(pose: Float64Array, dx: number, dz: number): Float64Array {
  const moved = Float64Array.from(pose);
  moved[3] = (moved[3] ?? 0) + dx;
  moved[11] = (moved[11] ?? 0) + dz;
  return moved;
}

function boxOf(triangles: Float64Array): Float64Array {
  const box = new Float64Array(SOLID_BOX_FLOATS);
  box.fill(Number.POSITIVE_INFINITY, 0, 3);
  box.fill(Number.NEGATIVE_INFINITY, 3, SOLID_BOX_FLOATS);
  for (let k = 0; k < triangles.length; k++) {
    const axis = k % 3;
    box[axis] = Math.min(box[axis] ?? 0, triangles[k] ?? 0);
    box[3 + axis] = Math.max(box[3 + axis] ?? 0, triangles[k] ?? 0);
  }
  return box;
}

function bare(triangles: Float64Array, template: PartSolid): PartSolid {
  return {
    box: boxOf(triangles),
    triangles,
    bodyTriangles: triangles.length / SOLID_TRIANGLE_FLOATS,
    studFrames: new Float64Array(0),
    studPrimitive: new Uint8Array(0),
    primitives: template.primitives,
  };
}

function cuboid(
  centre: readonly [number, number, number],
  half: readonly [number, number, number],
  template: PartSolid,
): PartSolid {
  const triangles = new Float64Array(CUBOID_CORNERS.length * SOLID_TRIANGLE_FLOATS);
  CUBOID_CORNERS.forEach((corners, t) => {
    corners.forEach((corner, k) => {
      for (let axis = 0; axis < 3; axis++) {
        const sign = ((corner >> axis) & 1) === 1 ? 1 : -1;
        triangles[t * SOLID_TRIANGLE_FLOATS + k * 3 + axis] =
          (centre[axis] ?? 0) + sign * (half[axis] ?? 0);
      }
    });
  });
  return bare(triangles, template);
}

function studCentres(solid: PartSolid): ReadonlyArray<readonly [number, number, number]> {
  const centres: Array<readonly [number, number, number]> = [];
  const toPart = new Float64Array(SOLID_MATRIX_FLOATS);
  for (let s = 0; s < solid.studPrimitive.length; s++) {
    const primitive = solid.primitives[solid.studPrimitive[s] ?? 0];
    if (!primitive || !invertAffine(solid.studFrames, s * SOLID_MATRIX_FLOATS, toPart)) continue;
    const local = [0, 1, 2].map(
      (axis) => ((primitive.box[axis] ?? 0) + (primitive.box[3 + axis] ?? 0)) / 2,
    );
    const [x = 0, y = 0, z = 0] = local;
    centres.push([
      (toPart[0] ?? 0) * x + (toPart[1] ?? 0) * y + (toPart[2] ?? 0) * z + (toPart[3] ?? 0),
      (toPart[4] ?? 0) * x + (toPart[5] ?? 0) * y + (toPart[6] ?? 0) * z + (toPart[7] ?? 0),
      (toPart[8] ?? 0) * x + (toPart[9] ?? 0) * y + (toPart[10] ?? 0) * z + (toPart[11] ?? 0),
    ]);
  }
  return centres;
}

function soup(random: () => number, template: PartSolid): PartSolid {
  const triangles = new Float64Array(SOUP_TRIANGLES * SOLID_TRIANGLE_FLOATS);
  for (let t = 0; t < SOUP_TRIANGLES; t++) {
    const o = t * SOLID_TRIANGLE_FLOATS;
    const flat = random() < 0.2;
    for (let k = 0; k < SOLID_TRIANGLE_FLOATS; k++) {
      const grid = Math.round(random() * 8 - 4) * 5;
      triangles[o + k] = flat && k % 3 === 1 ? (triangles[o + 1] ?? 0) : grid;
    }
  }
  return bare(triangles, template);
}

interface Case {
  readonly label: string;
  readonly a: number;
  readonly solidA: PartSolid;
  readonly ma: Float64Array;
  readonly b: number;
  readonly solidB: PartSolid;
  readonly mb: Float64Array;
}

function judged(kernel: LayoutKernel, cases: ReadonlyArray<Case>) {
  const mismatches: string[] = [];
  let crossing = 0;
  for (const { label, a, solidA, ma, b, solidB, mb } of cases) {
    const expected = solidsCross(solidA, ma, 0, solidB, mb, 0);
    const first = kernel.solidsCross(a, solidA, ma, 0, b, solidB, mb, 0);
    const again = kernel.solidsCross(a, solidA, ma, 0, b, solidB, mb, 0);
    const movedA = shiftedBy(ma, RIGID_SHIFT_LDU, -RIGID_SHIFT_LDU);
    const movedB = shiftedBy(mb, RIGID_SHIFT_LDU, -RIGID_SHIFT_LDU);
    const movedExpected = solidsCross(solidA, movedA, 0, solidB, movedB, 0);
    const moved = kernel.solidsCross(a, solidA, movedA, 0, b, solidB, movedB, 0);
    if (first !== expected || again !== expected || moved !== movedExpected) {
      mismatches.push(`${label}: ${expected} ${movedExpected} vs ${first} ${again} ${moved}`);
    }
    if (expected) crossing++;
  }
  return { mismatches, crossing, clear: cases.length - crossing };
}

it("judges real part solids against each other at lattice and turned poses, against themselves coincident and against small boxes in their studs and bounds, and boxes and triangle soups against each other, each pair again from its cache and moved rigidly together, exactly as the TypeScript test does", async () => {
  const [{ solids, parts }, kernel] = await Promise.all([
    realSolids(),
    engineModuleBytes("layout").then((bytes) => layoutKernelOf(new WebAssembly.Module(bytes))),
  ]);
  const random = seeded(SEED);
  const cases: Case[] = [];
  for (const a of parts) {
    for (const b of parts) {
      const solidA = solids.solid(a);
      const solidB = solids.solid(b);
      const reach = Math.max(
        (solidA.box[3] ?? 0) - (solidA.box[0] ?? 0),
        (solidA.box[5] ?? 0) - (solidA.box[2] ?? 0),
      );
      const ma = latticePose(Math.floor(random() * 4), STUD * 3, 0, -STUD * 2);
      for (let k = 0; k < LATTICE_POSES_PER_PAIR; k++) {
        const mb = latticePose(
          Math.floor(random() * 4),
          (ma[3] ?? 0) + Math.round((random() - 0.5) * (reach / (STUD / 2))) * (STUD / 2),
          Math.round((random() - 0.5) * 8) * PLATE,
          (ma[11] ?? 0) + Math.round((random() - 0.5) * (reach / (STUD / 2))) * (STUD / 2),
        );
        cases.push({ label: `lattice ${a}/${b} #${k}`, a, solidA, ma, b, solidB, mb });
      }
      for (let k = 0; k < TURNED_POSES_PER_PAIR; k++) {
        const mb = turnedPose(
          random,
          (ma[3] ?? 0) + (random() - 0.5) * reach,
          (random() - 0.5) * 4 * PLATE,
          (ma[11] ?? 0) + (random() - 0.5) * reach,
        );
        cases.push({ label: `turned ${a}/${b} #${k}`, a, solidA, ma, b, solidB, mb });
      }
    }
  }
  const template = solids.solid(parts[0] ?? 0);
  let synthetic = Math.max(...parts) + 1;
  const identity = latticePose(0, 0, 0, 0);
  for (const a of parts) {
    const solidA = solids.solid(a);
    cases.push({
      label: `coincident ${a}`,
      a,
      solidA,
      ma: identity,
      b: a,
      solidB: solidA,
      mb: identity,
    });
    const probes = studCentres(solidA).map((centre, k) => ({
      label: `in stud ${a} #${k}`,
      centre,
    }));
    for (let k = 0; k < INNER_PROBES_PER_PART; k++) {
      const centre = [0, 1, 2].map((axis) => {
        const lo = solidA.box[axis] ?? 0;
        const hi = solidA.box[3 + axis] ?? 0;
        return Math.round(lo + random() * (hi - lo));
      });
      const [x = 0, y = 0, z = 0] = centre;
      probes.push({ label: `inside box ${a} #${k}`, centre: [x, y, z] });
    }
    for (const { label, centre } of probes) {
      const solidB = cuboid(centre, [PROBE_HALF_LDU, PROBE_HALF_LDU, PROBE_HALF_LDU], template);
      cases.push({ label, a, solidA, ma: identity, b: synthetic++, solidB, mb: identity });
    }
  }
  for (let k = 0; k < BLOCK_PAIRS; k++) {
    const half = (): [number, number, number] => [
      (1 + Math.floor(random() * 4)) * 5,
      (1 + Math.floor(random() * 3)) * 4,
      (1 + Math.floor(random() * 4)) * 5,
    ];
    const solidA = cuboid([0, 0, 0], half(), template);
    const solidB = k % 4 === 0 ? solidA : cuboid([0, 0, 0], half(), template);
    const mb = latticePose(
      Math.floor(random() * 4),
      Math.round((random() - 0.5) * 12) * 5,
      Math.round((random() - 0.5) * 2) * 4,
      Math.round((random() - 0.5) * 12) * 5,
    );
    cases.push({
      label: `blocks #${k}`,
      a: synthetic++,
      solidA,
      ma: identity,
      b: synthetic++,
      solidB,
      mb,
    });
  }
  for (let k = 0; k < SOUP_PAIRS; k++) {
    const solidA = soup(random, template);
    const solidB = soup(random, template);
    const mb = latticePose(
      Math.floor(random() * 4),
      Math.round((random() - 0.5) * 8) * 5,
      Math.round((random() - 0.5) * 8) * 5,
      Math.round((random() - 0.5) * 8) * 5,
    );
    cases.push({
      label: `soup #${k}`,
      a: synthetic++,
      solidA,
      ma: identity,
      b: synthetic++,
      solidB,
      mb,
    });
  }

  const { mismatches, crossing, clear } = judged(kernel, cases);

  expect(mismatches).toEqual([]);
  expect(Math.min(crossing, clear)).toBeGreaterThan(cases.length / 10);
}, 120_000);
