import { batchesOf } from "./batch-lanes.ts";
import type { BatchCompiler } from "./compile-threads.ts";
import type { Vec3 } from "../assembly.ts";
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

const VEC3 = 3;
const BATCH = 150;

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
  private readonly compiler: BatchCompiler;
  private readonly frameVocabulary: ReadonlyArray<string>;
  private readonly studVocabulary: ReadonlyArray<string>;

  constructor(
    compiler: BatchCompiler,
    frameVocabulary: ReadonlyArray<string>,
    studVocabulary: ReadonlyArray<string>,
  ) {
    this.compiler = compiler;
    this.frameVocabulary = frameVocabulary;
    this.studVocabulary = studVocabulary;
  }

  async frames(
    references: ReadonlyArray<string>,
  ): Promise<ReadonlyMap<string, ReadonlyArray<PrimitiveFrame>>> {
    const missing = [...new Set(references)].filter((reference) => !this.framed.has(reference));
    const framedBatches = await this.compiler.each(
      batchesOf(missing, BATCH),
      this.frameVocabulary,
      (batch, compiled) =>
        batch.map((reference) => {
          const glb = compiled.get(reference);
          return [
            reference,
            glb ? parseGlb(glb.slice().buffer, reference).document.extras.studs.map(frameOf) : null,
          ] as const;
        }),
    );
    for (const [reference, frames] of framedBatches.flat()) this.framed.set(reference, frames);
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
    const readBatches = await this.compiler.each(
      batchesOf(missing, BATCH),
      this.studVocabulary,
      (batch, compiled) =>
        batch.map((reference): readonly [string, PartReading | null] => {
          const frames = framed.get(reference);
          const glb = compiled.get(reference);
          if (!frames || !glb) return [reference, null];
          const meshed = parseGlb(glb.slice().buffer, reference);
          return [
            reference,
            {
              reference,
              bounds: {
                min: vec3(meshed.document.extras.bounds.min),
                max: vec3(meshed.document.extras.bounds.max),
              },
              frames,
              studs: meshed.document.extras.studs.map(frameOf),
              triangles: triangles(meshed, reference),
            },
          ];
        }),
    );
    for (const [reference, reading] of readBatches.flat()) this.cache.set(reference, reading);
    const out = new Map<string, PartReading>();
    for (const reference of references) {
      const reading = this.cache.get(reference);
      if (reading) out.set(reference, reading);
    }
    return out;
  }
}
