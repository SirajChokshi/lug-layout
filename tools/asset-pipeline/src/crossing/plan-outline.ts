import { decode, decodedOrThrow } from "@brr/schema/decode";
import { OUTLINE_UNITS_PER_LDU, PlanOutline } from "@brr/schema/bundle";
import * as v from "valibot";
import type { PlacedPolygon } from "../ldraw/walk.ts";
import { nativeTrack } from "../track/native-track.ts";

type PlanPoint = readonly [number, number];
export type PlanRing = ReadonlyArray<PlanPoint>;

export interface BakedOutline {
  readonly rings: PlanOutline;
  readonly roundedLdu: number;
}

const NativeOutlines = v.array(
  v.object({
    rings: v.union([
      PlanOutline,
      v.pipe(v.array(v.array(v.tuple([v.number(), v.number()]))), v.length(0)),
    ]),
    roundedLdu: v.number(),
  }),
);

function encodeOutlines(inputs: ReadonlyArray<ReadonlyArray<PlacedPolygon>>): string {
  let size = 4;
  for (const polygons of inputs) {
    size += 4;
    for (const { vertices } of polygons) size += 4 + vertices.length * 16;
  }
  const buffer = Buffer.allocUnsafe(size);
  let offset = 0;
  const count = (value: number): void => {
    offset = buffer.writeUInt32LE(value, offset);
  };
  count(inputs.length);
  for (const polygons of inputs) {
    count(polygons.length);
    for (const { vertices } of polygons) {
      count(vertices.length);
      for (const [x, , z] of vertices) {
        offset = buffer.writeDoubleLE(x, offset);
        offset = buffer.writeDoubleLE(z, offset);
      }
    }
  }
  return buffer.toString("base64");
}

export function batchedPlanOutlines(
  inputs: ReadonlyArray<ReadonlyArray<PlacedPolygon>>,
): BakedOutline[] {
  if (inputs.length === 0) return [];
  const outlines = decodedOrThrow(
    decode(NativeOutlines, nativeTrack({ op: "plan-outlines", outlines: encodeOutlines(inputs) })),
    "track-geometry plan-outlines",
  );
  if (outlines.length !== inputs.length) {
    throw new Error(
      `track-geometry plan-outlines returned ${outlines.length} outlines for ${inputs.length} inputs`,
    );
  }
  return outlines;
}

export function planOutline(polygons: ReadonlyArray<PlacedPolygon>): BakedOutline {
  const [outline] = batchedPlanOutlines([polygons]);
  if (!outline) throw new Error("track-geometry plan-outlines returned no outline");
  return outline;
}

function signedArea(ring: PlanRing): number {
  let twice = 0;
  for (let i = 0; i < ring.length; i++) {
    const [ax, az] = ring[i] ?? [0, 0];
    const [bx, bz] = ring[(i + 1) % ring.length] ?? [0, 0];
    twice += ax * bz - bx * az;
  }
  return twice / 2;
}

export function outlineAreaLdu2(rings: ReadonlyArray<PlanRing>): number {
  return rings.reduce((sum, ring) => sum + signedArea(ring), 0) / OUTLINE_UNITS_PER_LDU ** 2;
}
