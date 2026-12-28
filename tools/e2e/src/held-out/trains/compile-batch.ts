import { BrickCompiler, type ImportJob } from "@brr/import";
import type { PinnedLibrary } from "./pinned-library.ts";

export type CompileJob = Pick<
  ImportJob,
  "lod" | "unofficialAllowlist" | "primitives" | "sectionVocabulary" | "cavityProbe" | "axleProbe"
>;

const PINNED_LIBRARY_KEY = "held-out-pinned";
const MAX_COMPILE_ROUNDS = 8;

export function compileJobOf(job: CompileJob): CompileJob {
  return {
    lod: job.lod,
    unofficialAllowlist: job.unofficialAllowlist,
    primitives: job.primitives,
    sectionVocabulary: job.sectionVocabulary,
    cavityProbe: job.cavityProbe,
    ...(job.axleProbe !== undefined ? { axleProbe: job.axleProbe } : {}),
  };
}

export async function compileBatch(
  module: WebAssembly.Module,
  job: CompileJob,
  library: PinnedLibrary,
  references: ReadonlyArray<string>,
  vocabulary: ReadonlyArray<string>,
): Promise<Map<string, Uint8Array>> {
  const closure = await library.files(references);
  const files = new Map(Object.entries(closure.files));
  const absent = new Set(closure.absent);
  const compiler = new BrickCompiler(module);
  for (let round = 0; round < MAX_COMPILE_ROUNDS; round++) {
    const output = compiler.compile(
      {
        lod: job.lod,
        studPrimitives: vocabulary,
        unofficialAllowlist: job.unofficialAllowlist,
        connectors: {
          primitives: job.primitives,
          sectionVocabulary: job.sectionVocabulary,
          cavityProbe: job.cavityProbe,
          ...(job.axleProbe !== undefined ? { axleProbe: job.axleProbe } : {}),
          infer: [],
          shadowPatchManifest: null,
        },
        parts: references,
        model: "",
        inlineChecks: [],
      },
      { key: PINNED_LIBRARY_KEY, files, absent },
    );
    const needed = output.parts.flatMap((outcome) =>
      outcome.status === "need" ? outcome.paths : [],
    );
    if (needed.length === 0) {
      const out = new Map<string, Uint8Array>();
      for (const outcome of output.parts) {
        if (outcome.status === "compiled") out.set(outcome.reference, outcome.glb);
      }
      return out;
    }
    for (const path of new Set(needed)) {
      const text = await library.text(path);
      if (text === null) absent.add(path);
      else files.set(path, text);
    }
  }
  throw new Error(
    `compiling ${references.length} parts still needs files after ${MAX_COMPILE_ROUNDS} rounds`,
  );
}
