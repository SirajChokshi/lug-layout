import type { PartShapeAsset } from "@brr/catalog";
import { offLatticeInstances, type ConnectorTable } from "@brr/domain";
import type { ImportReport } from "@brr/import";
import { INSTANCE_MATRIX_FLOATS } from "@brr/render";
import type { Placeable } from "./placeable.ts";

export type FileCoordinates = readonly [x: number, y: number, z: number];

export interface OffLatticePart {
  readonly part: string;
  readonly at: FileCoordinates;
}

export interface ImportedReferences {
  readonly report: Pick<ImportReport, "parts">;
  readonly instanceReference: Uint32Array;
}

export const NO_OFF_LATTICE_PARTS: ReadonlyArray<OffLatticePart> = [];

const TRANSLATION_X = 3;
const TRANSLATION_Y = 7;
const TRANSLATION_Z = 11;

function fileAxes(x: number, y: number, z: number): FileCoordinates {
  return [x + 0, -y + 0, -z + 0];
}

function referenceOf(
  { report, instanceReference }: ImportedReferences,
  instance: number,
): string | undefined {
  return report.parts[instanceReference[instance] ?? -1]?.reference;
}

export function offLatticeParts(
  placeable: Pick<Placeable, "partTransforms" | "frameShift">,
  tables: ReadonlyArray<ConnectorTable | null>,
  parts: ReadonlyArray<Pick<PartShapeAsset, "id">>,
  imported: ImportedReferences,
): ReadonlyArray<OffLatticePart> {
  const off = offLatticeInstances(tables, placeable.partTransforms);
  if (off.length === 0) return NO_OFF_LATTICE_PARTS;
  const { matrices, partIndex } = placeable.partTransforms;
  const [shiftX, shiftY, shiftZ] = placeable.frameShift;
  return Array.from(off, (instance) => {
    const o = instance * INSTANCE_MATRIX_FLOATS;
    return {
      part: referenceOf(imported, instance) ?? parts[partIndex[instance] ?? -1]?.id ?? "",
      at: fileAxes(
        (matrices[o + TRANSLATION_X] ?? 0) - shiftX,
        (matrices[o + TRANSLATION_Y] ?? 0) - shiftY,
        (matrices[o + TRANSLATION_Z] ?? 0) - shiftZ,
      ),
    };
  });
}
