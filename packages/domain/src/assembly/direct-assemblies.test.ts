import { describe, expect, it } from "vitest";
import { directAssemblies } from "./direct-assemblies.ts";
import { ModelAssembly } from "./model-assembly.ts";

const NONE = -1;

describe("direct assemblies", () => {
  it("lists each named sub-model the main model places directly once, with the parts it holds, and none it places inside another", () => {
    const names = [
      "station - minifig 1.ldr",
      "station - luggage car.ldr",
      "station - wheels.ldr",
      "station - minifig 1.ldr",
    ];
    const ofPart = [NONE, NONE, 0, 0, 0, 1, 2, 2, 3, 3, 3];
    const station = ModelAssembly.of({
      name: "station",
      instanceCount: ofPart.length,
      submodels: { count: names.length, parent: [NONE, NONE, 1, NONE], ofPart, names },
      vehicles: [],
    });

    expect(directAssemblies(station)).toEqual([
      { name: "station - minifig 1.ldr", parts: 3 },
      { name: "station - luggage car.ldr", parts: 3 },
    ]);
  });
});
