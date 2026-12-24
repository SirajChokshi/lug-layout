import type { PinnedLibrary } from "./pinned-library.ts";
import { BrickCompiler } from "@brr/import";
import type { Vec3 } from "../assembly.ts";
import type { Bundle } from "../bundle.ts";
import { parseGlb, readPartMesh, type ParsedGlb } from "@brr/catalog/glb";
import type { PartExtras } from "@brr/schema/bundle";

export interface PrimitiveFrame {
  readonly primitive: string;
  readonly origin: Vec3;
  readonly columns: readonly [Vec3, Vec3, Vec3];
}

export interface Box {
  readonly min: Vec3;
  readonly max: Vec3;
}

export interface PartReading {
  readonly reference: string;
  readonly bounds: Box;
  readonly frames: ReadonlyArray<PrimitiveFrame>;
  readonly studs: ReadonlyArray<PrimitiveFrame>;
  readonly triangles: Float32Array;
}

const PINNED_LIBRARY_KEY = "held-out-pinned";
const VEC3 = 3;
const BATCH = 150;
const MAX_COMPILE_ROUNDS = 8;

function triangles(glb: ParsedGlb, label: string): Float32Array {
  if (!glb.document.meshes[0]?.primitives.length) return new Float32Array();
  const { positions, groups } = readPartMesh(glb, label);
  return Float32Array.from(
    groups.flatMap(({ indices }) =>
      [...indices].flatMap((index) => [...positions.subarray(index * VEC3, (index + 1) * VEC3)]),
    ),
  );
}

function frameOf(stud: PartExtras["studs"][number]): PrimitiveFrame {
  const m = stud.matrix;
  const at = (i: number): number => m[i] ?? 0;
  return {
    primitive: stud.primitive,
    origin: [at(3), at(7), at(11)],
    columns: [
      [at(0), at(4), at(8)],
      [at(1), at(5), at(9)],
      [at(2), at(6), at(10)],
    ],
  };
}

function vec3(values: ReadonlyArray<number>): Vec3 {
  return [values[0] ?? 0, values[1] ?? 0, values[2] ?? 0];
}

export class PartReader {
  private readonly cache = new Map<string, PartReading | null>();
  private readonly framed = new Map<string, ReadonlyArray<PrimitiveFrame> | null>();

  constructor(
    private readonly bundle: Bundle,
    private readonly library: PinnedLibrary,
    private readonly frameVocabulary: ReadonlyArray<string>,
  ) {}

  private async compile(
    references: ReadonlyArray<string>,
    vocabulary: ReadonlyArray<string>,
  ): Promise<Map<string, ParsedGlb>> {
    const closure = await this.library.files(references);
    const files = new Map(Object.entries(closure.files));
    const absent = new Set(closure.absent);
    const compiler = new BrickCompiler(this.bundle.compiler);
    for (let round = 0; round < MAX_COMPILE_ROUNDS; round++) {
      const output = compiler.compile(
        {
          lod: this.bundle.job.lod,
          studPrimitives: vocabulary,
          unofficialAllowlist: this.bundle.job.unofficialAllowlist,
          connectors: {
            primitives: this.bundle.job.primitives,
            sectionVocabulary: this.bundle.job.sectionVocabulary,
            cavityProbe: this.bundle.job.cavityProbe,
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
        const out = new Map<string, ParsedGlb>();
        for (const outcome of output.parts) {
          if (outcome.status === "compiled") {
            out.set(outcome.reference, parseGlb(outcome.glb.slice().buffer, outcome.reference));
          }
        }
        return out;
      }
      for (const path of new Set(needed)) {
        const text = await this.library.text(path);
        if (text === null) absent.add(path);
        else files.set(path, text);
      }
    }
    throw new Error(
      `compiling ${references.length} parts still needs files after ${MAX_COMPILE_ROUNDS} rounds`,
    );
  }

  async frames(
    references: ReadonlyArray<string>,
  ): Promise<ReadonlyMap<string, ReadonlyArray<PrimitiveFrame>>> {
    const missing = [...new Set(references)].filter((reference) => !this.framed.has(reference));
    for (let start = 0; start < missing.length; start += BATCH) {
      const batch = missing.slice(start, start + BATCH);
      const compiled = await this.compile(batch, this.frameVocabulary);
      for (const reference of batch) {
        const glb = compiled.get(reference);
        this.framed.set(reference, glb ? glb.document.extras.studs.map(frameOf) : null);
      }
    }
    const out = new Map<string, ReadonlyArray<PrimitiveFrame>>();
    for (const reference of references) {
      const frames = this.framed.get(reference);
      if (frames) out.set(reference, frames);
    }
    return out;
  }

  async read(references: ReadonlyArray<string>): Promise<ReadonlyMap<string, PartReading>> {
    const framed = await this.frames(references);
    const missing = [...new Set(references)].filter(
      (reference) => !this.cache.has(reference) && framed.has(reference),
    );
    for (let start = 0; start < missing.length; start += BATCH) {
      const batch = missing.slice(start, start + BATCH);
      const plain = await this.compile(batch, this.bundle.job.studPrimitives);
      for (const reference of batch) {
        const frames = framed.get(reference);
        const meshed = plain.get(reference);
        if (!frames || !meshed) {
          this.cache.set(reference, null);
          continue;
        }
        this.cache.set(reference, {
          reference,
          bounds: {
            min: vec3(meshed.document.extras.bounds.min),
            max: vec3(meshed.document.extras.bounds.max),
          },
          frames,
          studs: meshed.document.extras.studs.map(frameOf),
          triangles: triangles(meshed, reference),
        });
      }
    }
    const out = new Map<string, PartReading>();
    for (const reference of references) {
      const reading = this.cache.get(reference);
      if (reading) out.set(reference, reading);
    }
    return out;
  }
}
