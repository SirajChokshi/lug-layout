import { describe, expect, it } from "vitest";
import { modelAssemblies } from "./model-assemblies.ts";

const NONE = -1;

function tree(
  submodels: ReadonlyArray<{ readonly name: string; readonly parent: number }>,
  ofPart: ReadonlyArray<number>,
) {
  return {
    instances: { part: ofPart.map(() => 0) },
    submodels: {
      parent: submodels.map((submodel) => submodel.parent),
      names: submodels.map((submodel) => submodel.name),
      ofPart: [...ofPart],
    },
  };
}

describe("model assemblies", () => {
  it("lists each named sub-model the main model places directly once, with the parts it holds, and none it places inside another", () => {
    const station = tree(
      [
        { name: "station - minifig 1.ldr", parent: NONE },
        { name: "station - luggage car.ldr", parent: NONE },
        { name: "station - wheels.ldr", parent: 1 },
        { name: "station - minifig 1.ldr", parent: NONE },
      ],
      [NONE, NONE, 0, 0, 0, 1, 2, 2, 3, 3, 3],
    );

    expect(modelAssemblies("station", station)).toEqual([
      { name: "station - minifig 1.ldr", parts: 3 },
      { name: "station - luggage car.ldr", parts: 3 },
    ]);
  });

  it("lists no sub-model that holds the whole model, and nothing for a model without sub-models", () => {
    const wrapped = tree([{ name: "loco - body.ldr", parent: NONE }], [0, 0, 0]);
    const flat = tree([], [NONE, NONE]);

    expect([modelAssemblies("loco", wrapped), modelAssemblies("flat", flat)]).toEqual([[], []]);
  });
});
