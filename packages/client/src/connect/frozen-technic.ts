import { modelTechnic, type PartInstances, type TechnicSet } from "@brr/domain";
import type { PartTechnic } from "@brr/schema/bundle";
import { boxesInLdu, type PartBoxes } from "./part-boxes.ts";

export type FrozenTechnic = TechnicSet;

export const FrozenTechnic = {
  ofParts(
    parts: ReadonlyArray<PartTechnic | null>,
    instances: PartInstances,
    boxes: PartBoxes,
  ): FrozenTechnic {
    return modelTechnic(parts, instances, boxesInLdu(boxes));
  },
};
