import { describe, expect, it } from "vitest";
import {
  ASSEMBLY_ROOT,
  ModelAssembly,
  NO_NODE,
  type AssemblySource,
  type AssemblyVehicle,
} from "./model-assembly.ts";

const ROOT = -1;

function source(
  parent: ReadonlyArray<number>,
  ofPart: ReadonlyArray<number>,
  vehicles: ReadonlyArray<AssemblyVehicle> = [],
): AssemblySource {
  return {
    name: "station.mpd",
    instanceCount: ofPart.length,
    submodels: {
      count: parent.length,
      parent,
      ofPart,
      names: parent.map((_, s) => `piece ${s}.ldr`),
    },
    vehicles,
  };
}

interface Shape {
  readonly kind: string;
  readonly name: string;
  readonly instances: ReadonlyArray<number>;
  readonly children: ReadonlyArray<Shape>;
}

function shape(assembly: ModelAssembly, node = ASSEMBLY_ROOT): Shape {
  return {
    kind: assembly.kindOf(node),
    name: assembly.nameOf(node),
    instances: [...assembly.instances(node)].toSorted((a, b) => a - b),
    children: assembly.children(node).map((child) => shape(assembly, child)),
  };
}

function tokens(assembly: ModelAssembly): ReadonlyArray<string> {
  return Array.from({ length: assembly.size }, (_, node) => assembly.tokenOf(node));
}

function leaf(kind: string, name: string, instances: ReadonlyArray<number>): Shape {
  return { kind, name, instances, children: [] };
}

describe("ModelAssembly", () => {
  it("gives a set its sub-models as pieces, nested as the file nests them, with its own loose parts as one more piece", () => {
    const assembly = ModelAssembly.of(source([ROOT, 0, ROOT], [1, 0, 0, 2, ROOT, ROOT]));
    expect(shape(assembly)).toEqual({
      kind: "model",
      name: "station.mpd",
      instances: [0, 1, 2, 3, 4, 5],
      children: [
        {
          kind: "submodel",
          name: "piece 0.ldr",
          instances: [0, 1, 2],
          children: [leaf("submodel", "piece 1.ldr", [0]), leaf("loose", "", [1, 2])],
        },
        leaf("submodel", "piece 2.ldr", [3]),
        leaf("loose", "", [4, 5]),
      ],
    });
  });

  it("holds every drawn instance in exactly one deepest piece, and names the piece under any ancestor that holds it", () => {
    const assembly = ModelAssembly.of(source([ROOT, 0, ROOT], [1, 0, 0, 2, ROOT, ROOT]));
    const station = assembly.children(ASSEMBLY_ROOT)[0] ?? NO_NODE;
    const figure = assembly.children(station)[0] ?? NO_NODE;
    expect(assembly.holderOf(0)).toBe(figure);
    expect(assembly.path(figure)).toEqual([ASSEMBLY_ROOT, station, figure]);
    expect(assembly.childHolding(ASSEMBLY_ROOT, 0)).toBe(station);
    expect(assembly.childHolding(station, 0)).toBe(figure);
    expect(assembly.childHolding(figure, 0)).toBe(NO_NODE);
    expect(assembly.childHolding(station, 3)).toBe(NO_NODE);
    expect(assembly.holds(station, 2)).toBe(true);
    expect(assembly.holds(figure, 2)).toBe(false);
    const leaves = Array.from({ length: assembly.size }, (_, node) => node).filter(
      (node) => assembly.children(node).length === 0,
    );
    const held = leaves.flatMap((node) => [...assembly.instances(node)]);
    expect(held.toSorted((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("leaves out a sub-model with nothing drawn, opens a file that wraps everything in one sub-model onto that sub-model's own pieces, and keeps a plain file whole", () => {
    expect(shape(ModelAssembly.of(source([ROOT, ROOT, ROOT], [1, 1, 2])))).toEqual({
      kind: "model",
      name: "station.mpd",
      instances: [0, 1, 2],
      children: [leaf("submodel", "piece 1.ldr", [0, 1]), leaf("submodel", "piece 2.ldr", [2])],
    });
    expect(shape(ModelAssembly.of(source([ROOT, 0, 0], [1, 2, 2])))).toEqual({
      kind: "model",
      name: "station.mpd",
      instances: [0, 1, 2],
      children: [leaf("submodel", "piece 1.ldr", [0]), leaf("submodel", "piece 2.ldr", [1, 2])],
    });
    expect(shape(ModelAssembly.of(source([], [ROOT, ROOT, ROOT])))).toEqual(
      leaf("model", "station.mpd", [0, 1, 2]),
    );
  });

  it("marks a sub-model the train detection found to be one vehicle as that vehicle", () => {
    const assembly = ModelAssembly.of(
      source([ROOT, 0, ROOT], [0, 1, 1, 2], [{ instances: [0, 1, 2] }]),
    );
    expect(assembly.children(ASSEMBLY_ROOT).map((node) => assembly.kindOf(node))).toEqual([
      "vehicle",
      "submodel",
    ]);
  });

  it("carves a vehicle out of a file's loose parts, or out of whole pieces beside them, and leaves the rest loose", () => {
    const plain = ModelAssembly.of(source([], [ROOT, ROOT, ROOT, ROOT], [{ instances: [1, 2] }]));
    expect(shape(plain).children).toEqual([leaf("vehicle", "", [1, 2]), leaf("loose", "", [0, 3])]);
    const bogied = ModelAssembly.of(
      source([ROOT, ROOT], [0, 1, ROOT, ROOT], [{ instances: [0, 2] }]),
    );
    expect(shape(bogied).children).toEqual([
      leaf("submodel", "piece 1.ldr", [1]),
      {
        kind: "vehicle",
        name: "",
        instances: [0, 2],
        children: [leaf("submodel", "piece 0.ldr", [0]), leaf("loose", "", [2])],
      },
      leaf("loose", "", [3]),
    ]);
  });

  it("makes no vehicle piece when the detected vehicle takes only part of a sub-model beside other pieces", () => {
    const assembly = ModelAssembly.of(source([ROOT, ROOT], [0, 0, 1], [{ instances: [0, 2] }]));
    expect(shape(assembly).children.map((child) => child.kind)).toEqual(["submodel", "submodel"]);
  });

  it("names every piece by where the file puts it, the same whichever pieces are drawn", () => {
    const whole = ModelAssembly.of(
      source([ROOT, 0, ROOT, ROOT], [1, 0, 0, 2, ROOT, 3, ROOT], [{ instances: [5, 6] }]),
    );
    expect(tokens(whole)).toEqual(["", "s0", "s1", "ls0", "s2", "v0", "s3", "lv0", "l"]);
    const piece = ModelAssembly.of(source([ROOT, 0, ROOT, ROOT], [1, 0, 0]));
    expect(tokens(piece)).toEqual(["", "s1", "ls0"]);
    expect(piece.nodeWithToken("s1")).toBe(1);
    expect(whole.nodeWithToken("s1")).toBe(2);
    expect(whole.nodeWithToken("s9")).toBe(NO_NODE);
  });

  it("refuses names that don't match the sub-models and instances that name no sub-model", () => {
    expect(() =>
      ModelAssembly.of({
        ...source([ROOT], [0]),
        submodels: { ...source([ROOT], [0]).submodels, names: [] },
      }),
    ).toThrow(RangeError);
    expect(() => ModelAssembly.of(source([ROOT], [1]))).toThrow(RangeError);
  });
});
