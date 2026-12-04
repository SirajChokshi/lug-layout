import {
  directColorSrgb,
  DIRECT_COLOR_ALPHA,
  UNCOLOURED_EDGE_SRGB,
  isDirectColor,
  type ModelFarMesh,
  type PartAsset,
  type PartBundle,
  type StudPrimitiveAsset,
} from "@brr/catalog";
import type { BundleLod, ModelSection } from "@brr/schema/bundle";
import {
  COLOR_CHANNELS,
  finishIndexOf,
  type ChunkInstances,
  type ISceneBackend,
  type LdrawColor,
  type PaletteColors,
  type PartPalette,
} from "@brr/render";

export interface SceneSummary {
  readonly bundleVersion: string;
  readonly parts: number;
  readonly modules: number;
  readonly studInstances: number;
  readonly visibleStudInstances: number;
  readonly bodyTriangles: number;
  readonly studTriangles: number;
  readonly creditedFiles: number;
  readonly model: ModelCredit | null;
  readonly track: TrackSummary | null;
  readonly farModel: FarModelSummary | null;
}

export interface FarModelSummary {
  readonly voxels: number;
  readonly triangles: number;
}

export interface TrackSummary {
  readonly plan: string;
  readonly placements: number;
  readonly ends: number;
  readonly joins: number;
  readonly openEnds: number;
  readonly coincidentNotJoined: number;
  readonly switches: number;
  readonly directedEdges: number;
  readonly reachableFromFirstEdge: number;
  readonly unverifiedPlacements: number;
}

export interface ModelCredit {
  readonly name: string;
  readonly source: string;
  readonly sections: ReadonlyArray<ModelSection>;
}

interface InstanceList {
  readonly count: number;
  readonly partIndex: Uint16Array;
}

interface StudList {
  readonly count: number;
  readonly primitiveIndex: Uint8Array;
}

export interface IViewerScene {
  readonly backend: ISceneBackend;
  load(lod: BundleLod): Promise<SceneSummary>;
  setCamera(t: number): void;
  onFrame?(): void;
}

export type ColorSource = Pick<PartBundle, "colors" | "parts">;

export interface DefinedColor {
  readonly name: string;
  readonly srgb: number;
  readonly alpha: number;
  readonly edgeSrgb: number;
}

const FIRST_DEFINED_COLOR = 0x9000000;

function sameDefinition(a: DefinedColor, b: DefinedColor): boolean {
  return a.name === b.name && a.srgb === b.srgb && a.alpha === b.alpha && a.edgeSrgb === b.edgeSrgb;
}

export class ColorTable {
  private readonly codes: number[] = [];
  private readonly defined = new Map<number, DefinedColor>();

  constructor(private readonly bundle: ColorSource) {}

  defineColor(color: DefinedColor): number {
    for (const [code, held] of this.defined) {
      if (sameDefinition(held, color)) return code;
    }
    const code = FIRST_DEFINED_COLOR + this.defined.size;
    this.defined.set(code, color);
    return code;
  }

  get size(): number {
    return this.codes.length;
  }

  indexOfCode(code: number): number {
    const existing = this.codes.indexOf(code);
    if (existing >= 0) return existing;
    if (
      !isDirectColor(code) &&
      !this.defined.has(code) &&
      !this.bundle.colors.some((c) => c.code === code)
    ) {
      throw new Error(`LDraw colour ${code} is not in LDConfig`);
    }
    this.codes.push(code);
    return this.codes.length - 1;
  }

  codeAt(index: number): number {
    const code = this.codes[index];
    if (code === undefined) throw new RangeError(`colour index ${index} is not in the table`);
    return code;
  }

  nameOfCode(code: number): string | null {
    return this.bundle.colors.find((c) => c.code === code)?.name ?? null;
  }

  indexOfName(name: string): number {
    const entry = this.bundle.colors.find((c) => c.name === name);
    if (!entry) throw new Error(`LDConfig colour ${name} is missing from the bundle`);
    return this.indexOfCode(entry.code);
  }

  toSrgb(): Uint8Array {
    const lookup = this.ldrawColors();
    const srgb = new Uint8Array(this.codes.length * COLOR_CHANNELS);
    this.codes.forEach((code, i) => writeSrgb(srgb, i, colorOf(lookup, code).srgb));
    return srgb;
  }

  toPaletteColors(): PaletteColors {
    const entries = new Map(this.bundle.colors.map((c) => [c.code, c]));
    const count = this.codes.length;
    const finish = new Uint8Array(count);
    const luminance = new Uint8Array(count);
    const grainSrgb = new Uint8Array(count * COLOR_CHANNELS);
    const grainFraction = new Float32Array(count);
    this.codes.forEach((code, i) => {
      const entry = isDirectColor(code) ? undefined : entries.get(code);
      finish[i] = finishIndexOf(entry?.finish);
      luminance[i] = entry?.luminance ?? 0;
      const grain = entry?.material;
      if (grain === undefined || grain.kind === "fabric") return;
      writeSrgb(grainSrgb, i, srgbOf(grain.rgb));
      grainFraction[i] = grain.fraction;
    });
    return {
      srgb: this.toSrgb(),
      alpha: this.toAlpha(),
      edgeSrgb: this.toEdgeSrgb(),
      finish,
      luminance,
      grainSrgb,
      grainFraction,
    };
  }

  toEdgeSrgb(): Uint8Array {
    const edges = new Map(
      this.bundle.colors.map(
        (c) => [c.code, c.edge === undefined ? UNCOLOURED_EDGE_SRGB : srgbOf(c.edge)] as const,
      ),
    );
    const srgb = new Uint8Array(this.codes.length * COLOR_CHANNELS);
    this.codes.forEach((code, i) => {
      const value = isDirectColor(code)
        ? UNCOLOURED_EDGE_SRGB
        : (this.defined.get(code)?.edgeSrgb ?? edges.get(code));
      if (value === undefined) throw new Error(`LDraw colour ${code} is not in LDConfig`);
      writeSrgb(srgb, i, value);
    });
    return srgb;
  }

  toAlpha(): Uint8Array {
    const lookup = this.ldrawColors();
    return Uint8Array.from(this.codes, (code) => colorOf(lookup, code).alpha);
  }

  ldrawColors(): ReadonlyMap<number, LdrawColor> {
    return this.withDefined(ldrawColors(this.bundle));
  }

  withDefined(colors: ReadonlyMap<number, LdrawColor>): ReadonlyMap<number, LdrawColor> {
    if (this.defined.size === 0) return colors;
    const all = new Map(colors);
    for (const [code, color] of this.defined) {
      all.set(code, { srgb: color.srgb, alpha: color.alpha });
    }
    return all;
  }
}

function srgbOf(hex: string): number {
  return Number.parseInt(hex.slice(1), 16);
}

function writeSrgb(out: Uint8Array, index: number, srgb: number): void {
  out[index * COLOR_CHANNELS] = (srgb >> 16) & 0xff;
  out[index * COLOR_CHANNELS + 1] = (srgb >> 8) & 0xff;
  out[index * COLOR_CHANNELS + 2] = srgb & 0xff;
}

function colorOf(lookup: ReadonlyMap<number, LdrawColor>, code: number): LdrawColor {
  if (isDirectColor(code)) return { srgb: directColorSrgb(code), alpha: DIRECT_COLOR_ALPHA };
  const color = lookup.get(code);
  if (color === undefined) throw new Error(`LDraw colour ${code} is not in LDConfig`);
  return color;
}

export function ldrawColors(bundle: ColorSource): ReadonlyMap<number, LdrawColor> {
  const colors = new Map<number, LdrawColor>(
    bundle.colors.map((c) => [c.code, { srgb: srgbOf(c.rgb), alpha: c.alpha }]),
  );
  for (const part of bundle.parts) {
    for (const group of part.mesh.groups) {
      if (isDirectColor(group.ldrawColor)) {
        colors.set(group.ldrawColor, {
          srgb: directColorSrgb(group.ldrawColor),
          alpha: DIRECT_COLOR_ALPHA,
        });
      }
    }
  }
  return colors;
}

function partPalette(
  bundle: PartBundle,
  far: PartBundle | undefined,
  farModel: ModelFarMesh | undefined,
  colors: ColorTable,
): PartPalette {
  return {
    detailed: { parts: bundle.parts, studPrimitives: bundle.studPrimitives },
    ...(far ? { far: { parts: far.parts, studPrimitives: far.studPrimitives } } : {}),
    ...(farModel ? { farModels: [farModel.mesh] } : {}),
    colors: colors.toPaletteColors(),
    ldrawColors: colors.withDefined(ldrawColors(bundle)),
  };
}

interface SummarySource {
  readonly bundleVersion: string;
  readonly parts: ReadonlyArray<PartAsset>;
  readonly studPrimitives: ReadonlyArray<StudPrimitiveAsset>;
  readonly creditedFiles: number;
}

function summarize(
  source: SummarySource,
  chunks: ReadonlyArray<InstanceList>,
  studs: ReadonlyArray<StudList>,
  model: ModelCredit | null,
  farModel: ModelFarMesh | undefined,
): SceneSummary {
  const instances = new Float64Array(source.parts.length);
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.count; i++) {
      const part = chunk.partIndex[i] ?? 0;
      instances[part] = (instances[part] ?? 0) + 1;
    }
  }
  let parts = 0;
  let studInstances = 0;
  let bodyTriangles = 0;
  source.parts.forEach((part, p) => {
    const count = instances[p] ?? 0;
    let body = 0;
    for (const group of part.mesh.groups) body += group.indices.length / 3;
    parts += count;
    studInstances += count * part.studPrimitiveIndex.length;
    bodyTriangles += count * body;
  });
  const primitiveTriangles = source.studPrimitives.map(
    (primitive) => primitive.mesh.indices.length / 3,
  );
  let visibleStudInstances = 0;
  let studTriangles = 0;
  for (const list of studs) {
    visibleStudInstances += list.count;
    for (let s = 0; s < list.count; s++) {
      studTriangles += primitiveTriangles[list.primitiveIndex[s] ?? 0] ?? 0;
    }
  }
  return {
    bundleVersion: source.bundleVersion,
    parts,
    modules: chunks.length,
    studInstances,
    visibleStudInstances,
    bodyTriangles,
    studTriangles,
    creditedFiles: source.creditedFiles,
    model,
    track: null,
    farModel: farModel
      ? {
          voxels: farModel.voxels.cellIndex.length,
          triangles: farModel.mesh.groups.reduce((sum, g) => sum + g.indices.length / 3, 0),
        }
      : null,
  };
}

export interface KeyedChunk {
  readonly key: number;
  readonly instances: ChunkInstances;
}

export function showChunks(
  backend: ISceneBackend,
  bundle: PartBundle,
  far: PartBundle | undefined,
  colors: ColorTable,
  chunks: ReadonlyArray<KeyedChunk>,
  model: ModelCredit | null,
  farModel?: ModelFarMesh,
): SceneSummary {
  backend.setPalette(partPalette(bundle, far, farModel, colors));
  for (const chunk of chunks) backend.setChunk(chunk.key, chunk.instances);
  return summarizeChunks(
    {
      bundleVersion: bundle.bundleVersion,
      parts: bundle.parts,
      studPrimitives: bundle.studPrimitives,
      creditedFiles: bundle.credits.length,
    },
    chunks,
    model,
    farModel,
  );
}

function summarizeChunks(
  source: SummarySource,
  chunks: ReadonlyArray<KeyedChunk>,
  model: ModelCredit | null,
  farModel?: ModelFarMesh,
): SceneSummary {
  const instances = chunks.map((chunk) => chunk.instances);
  return summarize(
    source,
    instances,
    instances.map((chunk) => chunk.studs),
    model,
    farModel,
  );
}
