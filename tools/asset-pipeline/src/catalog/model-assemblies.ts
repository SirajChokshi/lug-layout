import { directAssemblies } from "@brr/domain/direct-assemblies";
import { ModelAssembly } from "@brr/domain/model-assembly";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as v from "valibot";
import { MANIFEST_FILE } from "../publish.ts";

const Index = v.pipe(v.number(), v.integer(), v.minValue(-1));

const AssemblyInputs = v.object({
  models: v.array(v.looseObject({ name: v.string(), file: v.string() })),
});

const ModelSubmodelTree = v.object({
  instances: v.object({ part: v.array(Index) }),
  submodels: v.object({
    parent: v.array(Index),
    ofPart: v.array(Index),
    names: v.array(v.string()),
  }),
  undrawn: v.optional(v.object({ at: v.array(Index), submodel: v.array(Index) }), {
    at: [],
    submodel: [],
  }),
});

function wholeOfPart(tree: v.InferOutput<typeof ModelSubmodelTree>): number[] {
  const whole: number[] = [];
  let drawn = 0;
  let undrawn = 0;
  const total = tree.submodels.ofPart.length + tree.undrawn.at.length;
  for (let index = 0; index < total; index++) {
    if (tree.undrawn.at[undrawn] === index) {
      whole.push(tree.undrawn.submodel[undrawn] ?? -1);
      undrawn++;
    } else {
      whole.push(tree.submodels.ofPart[drawn] ?? -1);
      drawn++;
    }
  }
  return whole;
}

export async function attachModelAssemblies(directory: string): Promise<void> {
  const manifestPath = join(directory, MANIFEST_FILE);
  const manifest: Record<string, unknown> = JSON.parse(await readFile(manifestPath, "utf8"));
  const { models } = decodedOrThrow(decode(AssemblyInputs, manifest), manifestPath);
  const withAssemblies = await Promise.all(
    models.map(async (model) => {
      const path = join(directory, model.file);
      const tree = decodedOrThrow(
        decode(ModelSubmodelTree, JSON.parse(await readFile(path, "utf8"))),
        path,
      );
      const assemblies = directAssemblies(
        ModelAssembly.of({
          name: model.name,
          instanceCount: tree.instances.part.length + tree.undrawn.at.length,
          submodels: {
            count: tree.submodels.parent.length,
            ...tree.submodels,
            ofPart: wholeOfPart(tree),
          },
          vehicles: [],
        }),
      );
      return assemblies.length === 0 ? model : { ...model, assemblies };
    }),
  );
  await writeFile(
    manifestPath,
    `${JSON.stringify({ ...manifest, models: withAssemblies }, null, 2)}\n`,
  );
}
