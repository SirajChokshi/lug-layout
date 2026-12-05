import {
  PROBE_RAYS,
  SOLID_BOX_FLOATS,
  SOLID_MATRIX_FLOATS,
  SOLID_TRIANGLE_FLOATS,
  type PartSolid,
  type StudSolid,
} from "./solid-contact.ts";

export const LAYOUT_PROTOCOL = 2;
const LOADED = 0;
const UNKNOWN_PLUGIN = -1;
const FORMAT_MISMATCH = -2;
const REFUSED = -3;
const BAD_ID = -4;
const REGISTRY_BROKEN = -5;
const NOT_LOADED = -7;
const CLEAR = 0;
const CROSSES = 1;
const SOLID_PAIR_FLOATS = 2 * SOLID_MATRIX_FLOATS;
const LOADS_PER_PAIR = 2;
const HIGH_WORD = 2 ** 32;
const PLUGIN_ID = /^[a-z][a-z0-9-]{0,31}$/u;

type Call = (...args: number[]) => number;

export interface LayoutExports {
  readonly memory: { readonly buffer: ArrayBuffer };
  readonly brr_layout_protocol: Call;
  readonly brr_layout_words: Call;
  readonly brr_layout_text: Call;
  readonly brr_layout_floats: Call;
  readonly brr_layout_detail: Call;
  readonly brr_layout_plugins: Call;
  readonly brr_layout_plugin_id: Call;
  readonly brr_layout_plugin_format: Call;
  readonly brr_layout_plugin_load: Call;
  readonly brr_layout_plugin_unload: Call;
  readonly brr_layout_solids_reset: Call;
  readonly brr_layout_part_solid: Call;
  readonly brr_layout_solids_cross: Call;
}

export type LayoutExportName = Exclude<keyof LayoutExports, "memory">;

export const LAYOUT_EXPORT_NAMES: ReadonlyArray<LayoutExportName> = [
  "brr_layout_protocol",
  "brr_layout_words",
  "brr_layout_text",
  "brr_layout_floats",
  "brr_layout_detail",
  "brr_layout_plugins",
  "brr_layout_plugin_id",
  "brr_layout_plugin_format",
  "brr_layout_plugin_load",
  "brr_layout_plugin_unload",
  "brr_layout_solids_reset",
  "brr_layout_part_solid",
  "brr_layout_solids_cross",
];

export interface LayoutPluginInfo {
  readonly id: string;
  readonly format: number;
}

export type PluginLoad =
  | { readonly kind: "loaded" }
  | { readonly kind: "unknown" }
  | { readonly kind: "format"; readonly speaks: number }
  | { readonly kind: "refused"; readonly code: number };

const LOADED_RESULT: PluginLoad = { kind: "loaded" };
const UNKNOWN_RESULT: PluginLoad = { kind: "unknown" };

export class LayoutKernel {
  readonly plugins: ReadonlyArray<LayoutPluginInfo>;
  private floatView = new Float64Array(0);
  private wordView = new Uint32Array(0);
  private solidPrimitives: ReadonlyArray<StudSolid> | null = null;

  constructor(private readonly exports: LayoutExports) {
    const protocol = exports.brr_layout_protocol();
    if (protocol !== LAYOUT_PROTOCOL) {
      throw new Error(
        `the layout module speaks protocol ${protocol}, but this app speaks protocol ${LAYOUT_PROTOCOL}`,
      );
    }
    this.plugins = this.listPlugins();
  }

  pluginLoad(id: string, part: number, words: Uint32Array, format: number): PluginLoad {
    const length = this.stageId(id);
    const at = this.exports.brr_layout_words(words.length) >>> 0;
    new Uint32Array(this.exports.memory.buffer, at, words.length).set(words);
    const status = this.exports.brr_layout_plugin_load(
      length,
      ...partHalves(part),
      words.length,
      format,
    );
    switch (status) {
      case LOADED:
        return LOADED_RESULT;
      case UNKNOWN_PLUGIN:
        return UNKNOWN_RESULT;
      case FORMAT_MISMATCH:
        return { kind: "format", speaks: this.exports.brr_layout_detail() >>> 0 };
      case REFUSED:
        return { kind: "refused", code: this.exports.brr_layout_detail() >>> 0 };
      default:
        throw this.failure(status);
    }
  }

  pluginUnload(id: string, part: number): boolean {
    const status = this.exports.brr_layout_plugin_unload(this.stageId(id), ...partHalves(part));
    if (status === LOADED) return true;
    if (status === UNKNOWN_PLUGIN) return false;
    throw this.failure(status);
  }

  solidsCross(
    a: number,
    solidA: PartSolid,
    ma: ArrayLike<number>,
    maAt: number,
    b: number,
    solidB: PartSolid,
    mb: ArrayLike<number>,
    mbAt: number,
  ): boolean {
    if (solidA.primitives !== this.solidPrimitives) this.resetSolids(solidA.primitives);
    for (let loads = 0; ; loads++) {
      const at = this.stageFloats(SOLID_PAIR_FLOATS);
      const floats = this.floatView;
      for (let i = 0; i < SOLID_MATRIX_FLOATS; i++) {
        floats[at + i] = ma[maAt + i] ?? 0;
        floats[at + SOLID_MATRIX_FLOATS + i] = mb[mbAt + i] ?? 0;
      }
      const status = this.exports.brr_layout_solids_cross(a, b);
      if (status === CROSSES) return true;
      if (status === CLEAR) return false;
      if (status !== NOT_LOADED || loads === LOADS_PER_PAIR) throw this.failure(status);
      const missing = this.exports.brr_layout_detail() >>> 0;
      this.loadSolid(missing, missing === a ? solidA : solidB);
    }
  }

  private resetSolids(primitives: ReadonlyArray<StudSolid>): void {
    let length = PROBE_RAYS.length;
    for (const primitive of primitives) length += SOLID_BOX_FLOATS + primitive.triangles.length;
    const wordsAt = this.stageWords(primitives.length);
    let at = this.stageFloats(length);
    this.floatView.set(PROBE_RAYS, at);
    at += PROBE_RAYS.length;
    primitives.forEach((primitive, p) => {
      this.wordView[wordsAt + p] = primitive.triangles.length / SOLID_TRIANGLE_FLOATS;
      this.floatView.set(primitive.box, at);
      this.floatView.set(primitive.triangles, at + SOLID_BOX_FLOATS);
      at += SOLID_BOX_FLOATS + primitive.triangles.length;
    });
    const status = this.exports.brr_layout_solids_reset(primitives.length);
    if (status !== LOADED) throw this.failure(status);
    this.solidPrimitives = primitives;
  }

  private loadSolid(part: number, solid: PartSolid): void {
    const studs = solid.studPrimitive.length;
    const wordsAt = this.stageWords(studs);
    const at = this.stageFloats(
      SOLID_BOX_FLOATS + solid.triangles.length + studs * SOLID_MATRIX_FLOATS,
    );
    this.floatView.set(solid.box, at);
    this.floatView.set(solid.triangles, at + SOLID_BOX_FLOATS);
    this.floatView.set(solid.studFrames, at + SOLID_BOX_FLOATS + solid.triangles.length);
    this.wordView.set(solid.studPrimitive, wordsAt);
    const status = this.exports.brr_layout_part_solid(
      part,
      solid.triangles.length / SOLID_TRIANGLE_FLOATS,
      solid.bodyTriangles,
      studs,
    );
    if (status !== LOADED) throw this.failure(status);
  }

  private stageFloats(length: number): number {
    const at = this.exports.brr_layout_floats(length) >>> 0;
    this.viewMemory();
    return at / Float64Array.BYTES_PER_ELEMENT;
  }

  private stageWords(length: number): number {
    const at = this.exports.brr_layout_words(length) >>> 0;
    this.viewMemory();
    return at / Uint32Array.BYTES_PER_ELEMENT;
  }

  private viewMemory(): void {
    const buffer = this.exports.memory.buffer;
    if (this.floatView.buffer === buffer) return;
    this.floatView = new Float64Array(buffer);
    this.wordView = new Uint32Array(buffer);
  }

  private listPlugins(): ReadonlyArray<LayoutPluginInfo> {
    const count = this.exports.brr_layout_plugins();
    if (count < 0) throw this.failure(count);
    const plugins: LayoutPluginInfo[] = [];
    for (let index = 0; index < count; index++) {
      const length = this.exports.brr_layout_plugin_id(index);
      const format = this.exports.brr_layout_plugin_format(index);
      if (length < 0) throw this.failure(length);
      if (format < 0) throw this.failure(format);
      const at = this.exports.brr_layout_text(length) >>> 0;
      const bytes = new Uint8Array(this.exports.memory.buffer, at, length);
      plugins.push({ id: String.fromCharCode(...bytes), format });
    }
    return plugins;
  }

  private stageId(id: string): number {
    if (!PLUGIN_ID.test(id)) throw new RangeError(`"${id}" is not a layout plugin id`);
    const at = this.exports.brr_layout_text(id.length) >>> 0;
    const bytes = new Uint8Array(this.exports.memory.buffer, at, id.length);
    for (let i = 0; i < id.length; i++) bytes[i] = id.charCodeAt(i);
    return id.length;
  }

  private failure(status: number): Error {
    switch (status) {
      case BAD_ID:
        return new Error("the layout module could not read the id, words or floats staged for it");
      case REGISTRY_BROKEN:
        return new Error("the layout module registers two plugins under one id");
      case NOT_LOADED:
        return new Error("the layout module holds no solid for a part it was just given");
      default:
        return new Error(`the layout module answered ${status}`);
    }
  }
}

function partHalves(part: number): [number, number] {
  if (!Number.isSafeInteger(part) || part < 0) {
    throw new RangeError(`part key ${part} is not a whole number from 0 to 2^53 - 1`);
  }
  return [part % HIGH_WORD, Math.floor(part / HIGH_WORD)];
}
