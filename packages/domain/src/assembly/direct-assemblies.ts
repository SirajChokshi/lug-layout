import { ASSEMBLY_ROOT, type ModelAssembly } from "./model-assembly.ts";

export interface DirectAssembly {
  readonly name: string;
  readonly parts: number;
}

export function directAssemblies(assembly: ModelAssembly): ReadonlyArray<DirectAssembly> {
  const listed = new Map<string, number>();
  for (const node of assembly.children(ASSEMBLY_ROOT)) {
    if (assembly.kindOf(node) !== "submodel") continue;
    const name = assembly.nameOf(node);
    const parts = assembly.instances(node).length;
    if (name === "" || parts === 0 || parts === assembly.instanceCount || listed.has(name)) {
      continue;
    }
    listed.set(name, parts);
  }
  return [...listed].map(([name, parts]) => ({ name, parts }));
}
