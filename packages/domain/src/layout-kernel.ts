import { ZETA16_COEFFICIENT_COUNT } from "@brr/math";

export const LAYOUT_PROTOCOL = 2;
export const HELD_END_WORDS = ZETA16_COEFFICIENT_COUNT + 2;
export const OPEN_END_WORDS = HELD_END_WORDS + 1;
const LOADED = 0;
const UNKNOWN_PLUGIN = -1;
const FORMAT_MISMATCH = -2;
const REFUSED = -3;
const BAD_ID = -4;
const REGISTRY_BROKEN = -5;
const HIGH_WORD = 2 ** 32;
const PLUGIN_ID = /^[a-z][a-z0-9-]{0,31}$/u;

type Call = (...args: number[]) => number;

export interface LayoutExports {
  readonly memory: { readonly buffer: ArrayBuffer };
  readonly brr_layout_protocol: Call;
  readonly brr_layout_words: Call;
  readonly brr_layout_text: Call;
  readonly brr_layout_detail: Call;
  readonly brr_layout_plugins: Call;
  readonly brr_layout_plugin_id: Call;
  readonly brr_layout_plugin_format: Call;
  readonly brr_layout_plugin_load: Call;
  readonly brr_layout_plugin_unload: Call;
  readonly brr_layout_end_joins: Call;
}

export type LayoutExportName = Exclude<keyof LayoutExports, "memory">;

export const LAYOUT_EXPORT_NAMES: ReadonlyArray<LayoutExportName> = [
  "brr_layout_protocol",
  "brr_layout_words",
  "brr_layout_text",
  "brr_layout_detail",
  "brr_layout_plugins",
  "brr_layout_plugin_id",
  "brr_layout_plugin_format",
  "brr_layout_plugin_load",
  "brr_layout_plugin_unload",
  "brr_layout_end_joins",
];

export interface LayoutPluginInfo {
  readonly id: string;
  readonly format: number;
}

export interface EndJoinWords {
  open: Int32Array;
  openCount: number;
  held: Int32Array;
  heldCount: number;
  moving: Int32Array;
  movingCount: number;
  joined: Int32Array;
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
  private memoryWords: Int32Array | null = null;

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

  endJoins(stage: EndJoinWords, xLdu: number, zLdu: number, risePlates: number): number {
    const openWords = stage.openCount * OPEN_END_WORDS;
    const heldWords = stage.heldCount * HELD_END_WORDS;
    if (
      stage.open.length < openWords ||
      stage.held.length < heldWords ||
      stage.moving.length < stage.movingCount ||
      stage.joined.length < stage.openCount
    ) {
      throw new RangeError("the staged end words are shorter than their counts");
    }
    const total = openWords + heldWords + stage.movingCount;
    const base = (this.exports.brr_layout_words(total) >>> 0) / Int32Array.BYTES_PER_ELEMENT;
    const words = this.wordsOfMemory();
    for (let i = 0; i < openWords; i++) words[base + i] = stage.open[i] ?? 0;
    const heldAt = base + openWords;
    for (let i = 0; i < heldWords; i++) words[heldAt + i] = stage.held[i] ?? 0;
    const movingAt = heldAt + heldWords;
    for (let i = 0; i < stage.movingCount; i++) words[movingAt + i] = stage.moving[i] ?? 0;
    const count = this.exports.brr_layout_end_joins(
      stage.openCount,
      stage.heldCount,
      stage.movingCount,
      xLdu,
      zLdu,
      risePlates,
    );
    if (count < 0) throw this.failure(count);
    const answered = this.wordsOfMemory();
    for (let i = 0; i < count; i++) stage.joined[i] = answered[base + i] ?? 0;
    return count;
  }

  private wordsOfMemory(): Int32Array {
    const buffer = this.exports.memory.buffer;
    if (this.memoryWords?.buffer !== buffer) this.memoryWords = new Int32Array(buffer);
    return this.memoryWords;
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
        return new Error("the layout module could not read the staged plugin id or words");
      case REGISTRY_BROKEN:
        return new Error("the layout module registers two plugins under one id");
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
