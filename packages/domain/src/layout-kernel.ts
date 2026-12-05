import { ZETA16_COEFFICIENT_COUNT } from "@brr/math";

export const LAYOUT_PROTOCOL = 5;
export const HELD_END_WORDS = ZETA16_COEFFICIENT_COUNT + 2;
export const OPEN_END_WORDS = HELD_END_WORDS + 1;
export const CONNECTOR_WORDS = 12;
export const CANDIDATE_WORDS = 15;
export const MAX_CANDIDATES = 16;
export const NO_ANCHOR = -1;
export const NO_TARGET = -1;
export const CANDIDATE_HELD = 0;
export const CANDIDATE_PLACEMENT = 1;
export const CANDIDATE_TARGET = 2;
export const CANDIDATE_JOINS = 3;
export const CANDIDATE_GAP = 4;
export const CANDIDATE_HEADING = 5;
export const CANDIDATE_HEIGHT = 6;
export const CANDIDATE_POSITION = 7;
export const CONNECTOR_KIND = 0;
export const CONNECTOR_GROUP = 1;
export const CONNECTOR_HEADING = 2;
export const CONNECTOR_HEIGHT = 3;
export const CONNECTOR_POSITION = 4;
const LOADED = 0;
const UNKNOWN_PLUGIN = -1;
const FORMAT_MISMATCH = -2;
const REFUSED = -3;
const BAD_ID = -4;
const REGISTRY_BROKEN = -5;
const UNKNOWN_KIND = -7;
const PLACED = -8;
const NOT_PLACED = -9;
const UNKNOWN_LATTICE = -10;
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
  readonly brr_layout_kind: Call;
  readonly brr_layout_lattice: Call;
  readonly brr_layout_place: Call;
  readonly brr_layout_unplace: Call;
  readonly brr_layout_clear: Call;
  readonly brr_layout_hold: Call;
  readonly brr_layout_release: Call;
  readonly brr_layout_snap: Call;
  readonly brr_layout_candidates: Call;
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
  "brr_layout_kind",
  "brr_layout_lattice",
  "brr_layout_place",
  "brr_layout_unplace",
  "brr_layout_clear",
  "brr_layout_hold",
  "brr_layout_release",
  "brr_layout_snap",
  "brr_layout_candidates",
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

export interface SnapAim {
  xSixteenths: number;
  zSixteenths: number;
  heightSixteenths: number;
  heading: number;
  anchor: number;
  reachSixteenths: number;
  behindSixteenths: number;
  riseSixteenths: number;
  targetPlacement: number;
  target: number;
}

export class LayoutKernel {
  readonly plugins: ReadonlyArray<LayoutPluginInfo>;
  private memoryWords: Int32Array | null = null;
  private candidateView: Int32Array = new Int32Array(0);
  private candidateBuffer: ArrayBuffer | null = null;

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

  kind(name: string): number | null {
    const status = this.exports.brr_layout_kind(this.stageText(name));
    if (status === UNKNOWN_KIND) return null;
    if (status < 0) throw this.failure(status);
    return status;
  }

  lattice(name: string): number | null {
    const status = this.exports.brr_layout_lattice(this.stageText(name));
    if (status === UNKNOWN_LATTICE) return null;
    if (status < 0) throw this.failure(status);
    return status;
  }

  connectorWords(count: number): Int32Array {
    const length = count * CONNECTOR_WORDS;
    const at = this.exports.brr_layout_words(length) >>> 0;
    return new Int32Array(this.exports.memory.buffer, at, length);
  }

  place(placement: number, count: number): void {
    const status = this.exports.brr_layout_place(placement, count);
    if (status !== LOADED) throw this.failure(status);
  }

  unplace(placement: number): boolean {
    const status = this.exports.brr_layout_unplace(placement);
    if (status === NOT_PLACED) return false;
    if (status !== LOADED) throw this.failure(status);
    return true;
  }

  clearConnectors(): void {
    const status = this.exports.brr_layout_clear();
    if (status !== LOADED) throw this.failure(status);
  }

  hold(lattice: number, count: number): void {
    const status = this.exports.brr_layout_hold(lattice, count);
    if (status !== LOADED) throw this.failure(status);
  }

  release(): void {
    const status = this.exports.brr_layout_release();
    if (status !== LOADED) throw this.failure(status);
  }

  snap(aim: SnapAim): number {
    const count = this.exports.brr_layout_snap(
      aim.xSixteenths,
      aim.zSixteenths,
      aim.heightSixteenths,
      aim.heading,
      aim.anchor,
      aim.reachSixteenths,
      aim.behindSixteenths,
      aim.riseSixteenths,
      aim.targetPlacement,
      aim.target,
    );
    if (count < 0) throw this.failure(count);
    return count;
  }

  candidates(): Int32Array {
    const buffer = this.exports.memory.buffer;
    if (buffer !== this.candidateBuffer) {
      const at = this.exports.brr_layout_candidates() >>> 0;
      this.candidateView = new Int32Array(buffer, at, MAX_CANDIDATES * CANDIDATE_WORDS);
      this.candidateBuffer = buffer;
    }
    return this.candidateView;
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
    return this.stageText(id);
  }

  private stageText(text: string): number {
    const at = this.exports.brr_layout_text(text.length) >>> 0;
    const bytes = new Uint8Array(this.exports.memory.buffer, at, text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return text.length;
  }

  private failure(status: number): Error {
    switch (status) {
      case BAD_ID:
        return new Error("the layout module could not read the staged plugin id or words");
      case REGISTRY_BROKEN:
        return new Error("the layout module's plugins did not seal into one engine");
      case UNKNOWN_KIND:
        return new Error("the layout module was given a connector kind it doesn't register");
      case UNKNOWN_LATTICE:
        return new Error("the layout module was given a pose lattice it doesn't register");
      case PLACED:
        return new Error("the layout module already holds connectors for that placement");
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
