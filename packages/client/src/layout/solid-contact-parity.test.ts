import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import {
  PROBE_RAYS,
  SOLID_BOX_FLOATS,
  SOLID_MATRIX_FLOATS,
  SOLID_TRIANGLE_FLOATS,
  invertAffine,
  type LayoutKernel,
  type PartSolid,
  type StudSolid,
} from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { expect, it } from "vitest";
import { layoutKernelOf } from "./layout-module.test-support.ts";

const RECORDED = new URL(
  "../../../test-fixtures/solid-contact/typescript-solid-answers.json.gz",
  import.meta.url,
);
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
const ALONG_FIRST_RAY = 8;
const RAY_AIMS_PER_PART = 6;
const AIM_TRIANGLE: Face = [
  [-0.125, -0.125, 0],
  [0.25, -0.125, 0],
  [-0.125, 0.25, 0],
];
const ASIDE_LO = -5;
const ASIDE_HI = -4;
const SHEET_HALF_LDU = 0.5;
const SEED = 0x5eed_0989;
const CROSSES = "1";
const CLEAR = "0";

type Vec3 = readonly [number, number, number];
type Face = readonly [Vec3, Vec3, Vec3];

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

interface RecordedStud {
  readonly box: ReadonlyArray<number>;
  readonly triangles: ReadonlyArray<number>;
}

interface RecordedPart extends RecordedStud {
  readonly id: string;
  readonly bodyTriangles: number;
  readonly studFrames: ReadonlyArray<number>;
  readonly studPrimitive: ReadonlyArray<number>;
}

interface Recorded {
  readonly primitives: ReadonlyArray<RecordedStud>;
  readonly parts: ReadonlyArray<RecordedPart>;
  readonly answers: ReadonlyArray<string>;
  readonly corrected: ReadonlyArray<number>;
}

interface RealSolids {
  readonly names: ReadonlyArray<string>;
  readonly parts: ReadonlyArray<number>;
  readonly answers: ReadonlyArray<string>;
  solid(part: number): PartSolid;
}

async function recordedSolids(): Promise<RealSolids> {
  const recorded: Recorded = JSON.parse(gunzipSync(await readFile(RECORDED)).toString("utf8"));
  const primitives: ReadonlyArray<StudSolid> = recorded.primitives.map((stud) => ({
    box: Float64Array.from(stud.box),
    triangles: Float64Array.from(stud.triangles),
  }));
  const solids: ReadonlyArray<PartSolid> = recorded.parts.map((part) => ({
    box: Float64Array.from(part.box),
    triangles: Float64Array.from(part.triangles),
    bodyTriangles: part.bodyTriangles,
    studFrames: Float64Array.from(part.studFrames),
    studPrimitive: Uint8Array.from(part.studPrimitive),
    primitives,
  }));
  const corrected = new Set(recorded.corrected);
  return {
    names: recorded.parts.map((part) => part.id),
    parts: solids.map((_, part) => part),
    answers: recorded.answers.map((answer, k) =>
      corrected.has(k) ? answered(answer.slice(0, answer.indexOf("\t")), false, false) : answer,
    ),
    solid: (part) => {
      const solid = solids[part];
      if (!solid) throw new Error(`the record holds no part ${part}`);
      return solid;
    },
  };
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

function exactSum(base: number, offset: number): number {
  const sum = base + offset;
  const back = sum - base;
  if (base - (sum - back) + (offset - back) !== 0) {
    throw new Error(`${base} + ${offset} isn't exact in binary64`);
  }
  return sum;
}

function soupOf(faces: ReadonlyArray<Face>, template: PartSolid): PartSolid {
  return bare(Float64Array.from(faces.flat(2)), template);
}

function rect(a: Vec3, b: Vec3, c: Vec3, d: Vec3): ReadonlyArray<Face> {
  return [
    [a, b, c],
    [a, c, d],
  ];
}

function cornered(corner: Vec3, next: Vec3, opposite: Vec3, previous: Vec3): ReadonlyArray<Face> {
  return [
    [corner, next, previous],
    [opposite, previous, next],
  ];
}

function boxFaces(
  [x0, y0, z0]: Vec3,
  [x1, y1, z1]: Vec3,
  minY: ReadonlyArray<Face>,
): ReadonlyArray<Face> {
  return [
    ...minY,
    ...rect([x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]),
    ...rect([x0, y0, z0], [x0, y1, z0], [x0, y1, z1], [x0, y0, z1]),
    ...rect([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]),
    ...rect([x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]),
    ...rect([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]),
  ];
}

function cube(lo: number, hi: number): ReadonlyArray<Face> {
  return boxFaces(
    [lo, lo, lo],
    [hi, hi, hi],
    rect([lo, lo, lo], [hi, lo, lo], [hi, lo, hi], [lo, lo, hi]),
  );
}

function sharedEdgeAcross(ray: number): ReadonlyArray<Face> {
  const at = (x: number, z: number): Vec3 => [
    exactSum(ALONG_FIRST_RAY * (PROBE_RAYS[ray * 3] ?? 0), x),
    ALONG_FIRST_RAY * (PROBE_RAYS[ray * 3 + 1] ?? 0),
    exactSum(ALONG_FIRST_RAY * (PROBE_RAYS[ray * 3 + 2] ?? 0), z),
  ];
  const below = at(0, -SHEET_HALF_LDU);
  const above = at(0, SHEET_HALF_LDU);
  return [
    [below, above, at(SHEET_HALF_LDU, -SHEET_HALF_LDU)],
    [below, at(-SHEET_HALF_LDU, -SHEET_HALF_LDU), above],
  ];
}

function rayPassings(): ReadonlyArray<{
  readonly label: string;
  readonly faces: ReadonlyArray<Face>;
}> {
  const [dx = 0, dy = 0, dz = 0, ex = 0, ey = 0, ez = 0] = PROBE_RAYS;
  const v: Vec3 = [ALONG_FIRST_RAY * dx, ALONG_FIRST_RAY * dy, ALONG_FIRST_RAY * dz];
  const at = (x: number, y: number, z: number): Vec3 => [
    exactSum(v[0], x),
    exactSum(v[1], y),
    exactSum(v[2], z),
  ];
  const aside = cube(ASIDE_LO, ASIDE_HI);
  const corner = [
    ...cornered(v, at(0, -2, 0), at(0, -2, 1), at(0, 0, 1)),
    ...cornered(v, at(1, 0, 0), at(1, 0, 1), at(0, 0, 1)),
    ...cornered(v, at(1, 0, 0), at(1, -2, 0), at(0, -2, 0)),
    ...rect(at(1, -2, 0), at(1, 0, 0), at(1, 0, 1), at(1, -2, 1)),
    ...rect(at(0, -2, 0), at(1, -2, 0), at(1, -2, 1), at(0, -2, 1)),
    ...rect(at(0, -2, 1), at(1, -2, 1), at(1, 0, 1), at(0, 0, 1)),
  ];
  const lo = at(-1, 0, -1);
  const hi = at(1, 0.5, 1);
  const fan = [-1, 1].flatMap((sx) =>
    [-1, 1].flatMap((sz) => cornered(v, at(sx, 0, 0), at(sx, 0, sz), at(0, 0, sz))),
  );
  const below = at(0, 0, -1);
  const above = at(0, 0, 1);
  const halves: ReadonlyArray<Face> = [
    [below, above, at(-1, 0, -1)],
    [at(-1, 0, 1), at(-1, 0, -1), above],
    [below, at(1, 0, -1), above],
    [at(1, 0, 1), above, at(1, 0, -1)],
  ];
  const twice: Vec3 = [2 * v[0], 2 * v[1], 2 * v[2]];
  const second: Vec3 = [ALONG_FIRST_RAY * ex, ALONG_FIRST_RAY * ey, ALONG_FIRST_RAY * ez];
  const acrossSecond: Face = [
    [second[0] - 2, second[1], second[2] - 2],
    [second[0] + 2, second[1], second[2] - 2],
    [second[0], second[1], second[2] + 2],
  ];
  return [
    { label: "ray through a convex corner of three triangles", faces: [...corner, ...aside] },
    {
      label: "ray into a face through a vertex four triangles share",
      faces: [...boxFaces(lo, hi, fan), ...aside],
    },
    {
      label: "ray into a face through an edge two triangles share",
      faces: [...boxFaces(lo, hi, halves), ...aside],
    },
    {
      label: "ray through a lone triangle's edge",
      faces: [[below, above, at(1, 0, -1)], ...aside],
    },
    { label: "ray along a fin's plane", faces: [[v, above, twice], acrossSecond, ...aside] },
    {
      label: "every probe ray through an edge two triangles share",
      faces: [0, 1, 2].flatMap((ray) => sharedEdgeAcross(ray)).concat(aside),
    },
  ];
}

function rayAims(solid: PartSolid): ReadonlyArray<{ readonly kind: string; readonly at: Vec3 }> {
  const [dx = 0, dy = 0, dz = 0] = PROBE_RAYS;
  const box = solid.box;
  const vertices: Vec3[] = [];
  const midpoints: Vec3[] = [];
  const inside = ([x, y, z]: Vec3): boolean =>
    x - ALONG_FIRST_RAY * dx > (box[0] ?? 0) &&
    y - ALONG_FIRST_RAY * dy > (box[1] ?? 0) &&
    z - ALONG_FIRST_RAY * dz > (box[2] ?? 0);
  for (let t = 0; t < solid.bodyTriangles; t++) {
    const o = t * SOLID_TRIANGLE_FLOATS;
    const a: Vec3 = [
      solid.triangles[o] ?? 0,
      solid.triangles[o + 1] ?? 0,
      solid.triangles[o + 2] ?? 0,
    ];
    const b: Vec3 = [
      solid.triangles[o + 3] ?? 0,
      solid.triangles[o + 4] ?? 0,
      solid.triangles[o + 5] ?? 0,
    ];
    const middle: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    if (vertices.length < RAY_AIMS_PER_PART && inside(a)) vertices.push(a);
    if (midpoints.length < RAY_AIMS_PER_PART && inside(middle)) midpoints.push(middle);
  }
  return [
    ...vertices.map((at) => ({ kind: "vertex", at })),
    ...midpoints.map((at) => ({ kind: "edge midpoint", at })),
  ];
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

function answered(label: string, crosses: boolean, movedCrosses: boolean): string {
  return `${label}\t${crosses ? CROSSES : CLEAR}${movedCrosses ? CROSSES : CLEAR}`;
}

function judged(kernel: LayoutKernel, cases: ReadonlyArray<Case>, answers: ReadonlyArray<string>) {
  const mismatches: string[] = [];
  let crossing = 0;
  cases.forEach(({ label, a, solidA, ma, b, solidB, mb }, k) => {
    const first = kernel.solidsCross(a, solidA, ma, 0, b, solidB, mb, 0);
    const again = kernel.solidsCross(a, solidA, ma, 0, b, solidB, mb, 0);
    const movedA = shiftedBy(ma, RIGID_SHIFT_LDU, -RIGID_SHIFT_LDU);
    const movedB = shiftedBy(mb, RIGID_SHIFT_LDU, -RIGID_SHIFT_LDU);
    const moved = kernel.solidsCross(a, solidA, movedA, 0, b, solidB, movedB, 0);
    const recorded = answers[k] ?? "no such case";
    if (answered(label, first, moved) !== recorded || again !== first) {
      mismatches.push(`${answered(label, first, moved)} and ${again} again, recorded ${recorded}`);
    }
    if (first) crossing++;
  });
  return { mismatches, crossing, clear: cases.length - crossing };
}

it("judges real part solids against each other at lattice and turned poses, against themselves coincident, against small boxes in their studs and bounds and along rays through their own vertices and edge midpoints, boxes and triangle soups against each other, and rays through a corner, a fan's vertex, shared and lone edges and along a fin's plane, each pair again from its cache and moved rigidly together, exactly as the TypeScript test recorded on main, except the poses it called crossing because a probe ray slipped through a gap in a part's surface, or because rounding put a face lying on the other part inside it", async () => {
  const [solids, kernel] = await Promise.all([
    recordedSolids(),
    engineModuleBytes("layout").then((bytes) => layoutKernelOf(new WebAssembly.Module(bytes))),
  ]);
  const { parts, names, answers } = solids;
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
        cases.push({
          label: `lattice ${names[a]}/${names[b]} #${k}`,
          a,
          solidA,
          ma,
          b,
          solidB,
          mb,
        });
      }
      for (let k = 0; k < TURNED_POSES_PER_PAIR; k++) {
        const mb = turnedPose(
          random,
          (ma[3] ?? 0) + (random() - 0.5) * reach,
          (random() - 0.5) * 4 * PLATE,
          (ma[11] ?? 0) + (random() - 0.5) * reach,
        );
        cases.push({ label: `turned ${names[a]}/${names[b]} #${k}`, a, solidA, ma, b, solidB, mb });
      }
    }
  }
  const template = solids.solid(parts[0] ?? 0);
  let synthetic = Math.max(...parts) + 1;
  const identity = latticePose(0, 0, 0, 0);
  for (const a of parts) {
    const solidA = solids.solid(a);
    cases.push({
      label: `coincident ${names[a]}`,
      a,
      solidA,
      ma: identity,
      b: a,
      solidB: solidA,
      mb: identity,
    });
    const probes = studCentres(solidA).map((centre, k) => ({
      label: `in stud ${names[a]} #${k}`,
      centre,
    }));
    for (let k = 0; k < INNER_PROBES_PER_PART; k++) {
      const centre = [0, 1, 2].map((axis) => {
        const lo = solidA.box[axis] ?? 0;
        const hi = solidA.box[3 + axis] ?? 0;
        return Math.round(lo + random() * (hi - lo));
      });
      const [x = 0, y = 0, z = 0] = centre;
      probes.push({ label: `inside box ${names[a]} #${k}`, centre: [x, y, z] });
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

  const aim = soupOf([AIM_TRIANGLE], template);
  for (const { label, faces } of rayPassings()) {
    cases.push({
      label,
      a: synthetic++,
      solidA: soupOf(faces, template),
      ma: identity,
      b: synthetic++,
      solidB: aim,
      mb: identity,
    });
  }
  const [dx = 0, dy = 0, dz = 0] = PROBE_RAYS;
  for (const a of parts) {
    const solidA = solids.solid(a);
    for (const { kind, at } of rayAims(solidA)) {
      const mb = latticePose(
        0,
        at[0] - ALONG_FIRST_RAY * dx,
        at[1] - ALONG_FIRST_RAY * dy,
        at[2] - ALONG_FIRST_RAY * dz,
      );
      cases.push({
        label: `ray at ${kind} of ${names[a]}`,
        a,
        solidA,
        ma: identity,
        b: synthetic++,
        solidB: aim,
        mb,
      });
    }
  }

  const { mismatches, crossing, clear } = judged(kernel, cases, answers);

  expect(mismatches).toEqual([]);
  expect(cases.length).toBe(answers.length);
  expect(Math.min(crossing, clear)).toBeGreaterThan(cases.length / 10);
}, 120_000);
