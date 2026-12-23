import { testRoads } from "../layout/layout-module.test-support.ts";
import {
  IDENTIFICATION_ACCEPTED_DEVIATION_LDU,
  IDENTIFICATION_REPRESENTATION_GUARD_LDU,
} from "@brr/math";
import { expect, it } from "vitest";
import { ColorTable } from "../scene/viewer-scene.ts";
import { fixtureBundleLoader } from "./fixture-model.test-support.ts";
import { modelPlaceable } from "./placeable.ts";

const MODEL = "baseplate-row";
const MATRIX_FLOATS = 12;
const X_TRANSLATION = 3;

async function studsOnLatticeShiftedBy(shiftLdu: number) {
  const { bundle, model, entry } = await fixtureBundleLoader().loadModel("standard", MODEL);
  const partTransforms = Float64Array.from(model.partTransforms);
  for (let i = 0; i < model.instanceCount; i++) {
    partTransforms[i * MATRIX_FLOATS + X_TRANSLATION] =
      (partTransforms[i * MATRIX_FLOATS + X_TRANSLATION] ?? 0) + shiftLdu;
  }
  const { onLattice } = modelPlaceable(
    testRoads,
    `fixture:${MODEL}`,
    MODEL,
    MODEL,
    { ...model, partTransforms },
    { name: MODEL, source: entry.source, sections: model.sections },
    bundle.parts,
    new ColorTable(bundle),
    null,
  ).studLattice;
  return { on: onLattice.reduce((sum, stud) => sum + stud, 0), studs: onLattice.length };
}

it("counts a stud on the lattice within 0.0005 LDU of a sixteenth plus the 1e-9 representation guard, and not half a guard past it", async () => {
  const halfGuard = IDENTIFICATION_REPRESENTATION_GUARD_LDU / 2;
  const inside = await studsOnLatticeShiftedBy(IDENTIFICATION_ACCEPTED_DEVIATION_LDU - halfGuard);
  const past = await studsOnLatticeShiftedBy(IDENTIFICATION_ACCEPTED_DEVIATION_LDU + halfGuard);

  expect(inside.studs).toBeGreaterThan(0);
  expect({ inside: inside.on, past: past.on }).toEqual({ inside: inside.studs, past: 0 });
}, 60_000);
