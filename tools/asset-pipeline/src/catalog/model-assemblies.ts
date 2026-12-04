import { directAssemblies } from "@brr/domain/direct-assemblies";
import { ModelAssembly } from "@brr/domain/model-assembly";
import type { BundleModelAssembly } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as v from "valibot";
import { MANIFEST_FILE } from "../publish.ts";

const Index = v.pipe(v.number(), v.integer());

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
});
type ModelSubmodelTree = v.InferOutput<typeof ModelSubmodelTree>;

export function modelAssemblies(
  name: string,
  tree: ModelSubmodelTree,
): ReadonlyArray<BundleModelAssembly> {
  const assembly = ModelAssembly.of({
    name,
    instanceCount: tree.instances.part.length,
    submodels: { count: tree.submodels.parent.length, ...tree.submodels },
    vehicles: [],
  });
  return directAssemblies(assembly);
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
      const assemblies = modelAssemblies(model.name, tree);
      return assemblies.length === 0 ? model : { ...model, assemblies };
    }),
  );
  await writeFile(
    manifestPath,
    `${JSON.stringify({ ...manifest, models: withAssemblies }, null, 2)}\n`,
  );
}
