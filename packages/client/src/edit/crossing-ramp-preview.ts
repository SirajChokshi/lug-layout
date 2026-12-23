import type { PartShapeAsset } from "@brr/catalog";
import { rot90Cos, rot90Sin } from "@brr/math";
import { INSTANCE_MATRIX_FLOATS, type ChunkInstances } from "@brr/render";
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

export function crossingRampPreview(
  ramps: ReadonlyArray<SeatedRamp>,
  { parts, colors, rampPart }: RampPreviewSource,
): ChunkInstances | null {
  const drawn = ramps.flatMap((ramp) => {
    const partIndex = parts.findIndex((part) => part.id === ramp.part);
    const facts = rampPart(ramp.part);
    return partIndex < 0 || facts === null ? [] : [{ ramp, partIndex, facts }];
  });
  if (drawn.length === 0) return null;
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
    matrices[at + X_ROW + ORIGIN] = ramp.x;
    matrices[at + Y_ROW + 1] = 1;
    matrices[at + Y_ROW + ORIGIN] = ramp.y;
    matrices[at + Z_ROW] = -sin;
    matrices[at + Z_ROW + 2] = cos;
    matrices[at + Z_ROW + ORIGIN] = ramp.z;
  });
  return withStuds(
    { originX: 0, originZ: 0, count: drawn.length, partIndex, colorIndex, matrices },
    parts,
    colors,
  );
}
