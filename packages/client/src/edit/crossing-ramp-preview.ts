import type { PartShapeAsset } from "@brr/catalog";
import { CHUNK_LDU, chunkKey, chunkOf, rot90Cos, rot90Sin } from "@brr/math";
import { INSTANCE_MATRIX_FLOATS, crossingRampPreviewChunk, type ChunkInstances } from "@brr/render";
import { withStuds } from "../scene/stud-stream.ts";
import type { ColorTable } from "../scene/viewer-scene.ts";
import type { RampPartFacts, SeatedRamp } from "./crossing-ramps.ts";

export interface RampPreviewSource {
  readonly parts: ReadonlyArray<PartShapeAsset>;
  readonly colors: ColorTable;
  readonly rampPart: (part: string) => RampPartFacts | null;
}

const X_ROW = 0;
const Y_ROW = 4;
const Z_ROW = 8;
const ORIGIN = 3;

interface DrawnRamp {
  readonly ramp: SeatedRamp;
  readonly partIndex: number;
  readonly facts: RampPartFacts;
}

export function crossingRampPreview(
  ramps: ReadonlyArray<SeatedRamp>,
  source: RampPreviewSource,
): ReadonlyMap<number, ChunkInstances> {
  const byChunk = new Map<number, DrawnRamp[]>();
  for (const ramp of ramps) {
    const partIndex = source.parts.findIndex((part) => part.id === ramp.part);
    const facts = source.rampPart(ramp.part);
    if (partIndex < 0 || facts === null) continue;
    const chunk = chunkKey(chunkOf(ramp.x), chunkOf(ramp.z));
    const drawn = byChunk.get(chunk);
    if (drawn) drawn.push({ ramp, partIndex, facts });
    else byChunk.set(chunk, [{ ramp, partIndex, facts }]);
  }
  const chunks = new Map<number, ChunkInstances>();
  for (const [chunk, drawn] of byChunk) {
    const [first] = drawn;
    if (!first) continue;
    const originX = chunkOf(first.ramp.x) * CHUNK_LDU;
    const originZ = chunkOf(first.ramp.z) * CHUNK_LDU;
    chunks.set(crossingRampPreviewChunk(chunk), chunkPreview(drawn, originX, originZ, source));
  }
  return chunks;
}

function chunkPreview(
  drawn: ReadonlyArray<DrawnRamp>,
  originX: number,
  originZ: number,
  { parts, colors }: RampPreviewSource,
): ChunkInstances {
  const partIndex = new Uint16Array(drawn.length);
  const colorIndex = new Uint16Array(drawn.length);
  const matrices = new Float32Array(drawn.length * INSTANCE_MATRIX_FLOATS);
  drawn.forEach(({ ramp, partIndex: index, facts }, slot) => {
    const at = slot * INSTANCE_MATRIX_FLOATS;
    const cos = rot90Cos(ramp.rot);
    const sin = rot90Sin(ramp.rot);
    partIndex[slot] = index;
    colorIndex[slot] = colors.indexOfCode(facts.colorCode);
    matrices[at + X_ROW] = cos;
    matrices[at + X_ROW + 2] = sin;
    matrices[at + X_ROW + ORIGIN] = ramp.x - originX;
    matrices[at + Y_ROW + 1] = 1;
    matrices[at + Y_ROW + ORIGIN] = ramp.y;
    matrices[at + Z_ROW] = -sin;
    matrices[at + Z_ROW + 2] = cos;
    matrices[at + Z_ROW + ORIGIN] = ramp.z - originZ;
  });
  return withStuds(
    { originX, originZ, count: drawn.length, partIndex, colorIndex, matrices },
    parts,
    colors,
  );
}
