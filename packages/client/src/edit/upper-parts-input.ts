import { ASSEMBLY_ROOT, type ModelAssembly } from "@brr/domain";
import { BOX_FLOATS } from "./local-box.ts";
import type { PlacedModel } from "./placed-chunks.ts";

export interface UpperPartsModel {
  readonly model: PlacedModel;
  readonly assembly: ModelAssembly;
}

const HEADER = 3;
const NODE_VALUES = 2;
const PART_VALUES = BOX_FLOATS + 1;

export function upperPartsInput(models: ReadonlyArray<UpperPartsModel>): Float64Array<ArrayBuffer> {
  const combined = models.length > 1;
  let nodes = combined ? 1 : 0;
  let parts = 0;
  for (const { model, assembly } of models) {
    nodes += assembly.size;
    parts += model.placeable.parts.count;
  }
  const input = new Float64Array(HEADER + nodes * NODE_VALUES + parts * PART_VALUES);
  input[0] = nodes;
  input[1] = parts;
  input[2] = ASSEMBLY_ROOT;
  let nodeOffset = 0;
  if (combined) {
    input[HEADER] = -1;
    nodeOffset = 1;
  }
  let partAt = HEADER + nodes * NODE_VALUES;
  for (const { model, assembly } of models) {
    for (let node = 0; node < assembly.size; node++) {
      const at = HEADER + (nodeOffset + node) * NODE_VALUES;
      const parent = assembly.parentOf(node);
      input[at] = parent >= 0 ? nodeOffset + parent : combined ? ASSEMBLY_ROOT : -1;
      input[at + 1] = assembly.kindOf(node) === "loose" ? 1 : 0;
    }
    const boxes = combined ? model.worldPartBoxes() : model.placeable.partBoxes;
    for (let i = 0; i < model.placeable.parts.count; i++) {
      for (let k = 0; k < BOX_FLOATS; k++) input[partAt++] = boxes[i * BOX_FLOATS + k] ?? 0;
      input[partAt++] = nodeOffset + assembly.holderOf(i);
    }
    nodeOffset += assembly.size;
  }
  return input;
}
