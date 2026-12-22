import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MANIFEST_FILE } from "../publish.ts";
import { attachModelAssemblies } from "./model-assemblies.ts";

const NONE = -1;

function modelFile(
  submodels: ReadonlyArray<{ readonly name: string; readonly parent: number }>,
  ofPart: ReadonlyArray<number>,
): string {
  return JSON.stringify({
    instances: { part: ofPart.map(() => 0) },
    submodels: {
      parent: submodels.map((submodel) => submodel.parent),
      names: submodels.map((submodel) => submodel.name),
      ofPart,
    },
  });
}

describe("model assemblies", () => {
  let bundle = "";

  beforeEach(async () => {
    bundle = await mkdtemp(join(tmpdir(), "model-assemblies-"));
  });

  afterEach(async () => {
    await rm(bundle, { recursive: true, force: true });
  });

  it("writes each bundle model's direct sub-models into the manifest as its assemblies, and leaves a model without any and the rest of the manifest as they were", async () => {
    await writeFile(
      join(bundle, "station.json"),
      modelFile(
        [
          { name: "station - minifig 1.ldr", parent: NONE },
          { name: "station - luggage car.ldr", parent: NONE },
        ],
        [NONE, 0, 0, 1, 1, 1],
      ),
    );
    await writeFile(join(bundle, "flat.json"), modelFile([], [NONE, NONE]));
    const manifest = {
      version: "bundle",
      models: [
        { name: "station", file: "station.json", sha256: "a" },
        { name: "flat", file: "flat.json", sha256: "b" },
      ],
    };
    await writeFile(join(bundle, MANIFEST_FILE), JSON.stringify(manifest));

    await attachModelAssemblies(bundle);

    expect(JSON.parse(await readFile(join(bundle, MANIFEST_FILE), "utf8"))).toEqual({
      version: "bundle",
      models: [
        {
          name: "station",
          file: "station.json",
          sha256: "a",
          assemblies: [
            { name: "station - minifig 1.ldr", parts: 2 },
            { name: "station - luggage car.ldr", parts: 3 },
          ],
        },
        { name: "flat", file: "flat.json", sha256: "b" },
      ],
    });
  });
});
