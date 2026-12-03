export const LAYOUT_PROTOCOL = 2;
const LOADED = 0;
const UNKNOWN_PLUGIN = -1;
const FORMAT_MISMATCH = -2;
const REFUSED = -3;
const BAD_ID = -4;
const REGISTRY_BROKEN = -5;
const WORDS_REFUSED = -7;
const PART_PLACED = -8;
const UNKNOWN_PART = -9;
const PLACED_TWICE = -10;
const UNKNOWN_PLACEMENT = -11;
const BAD_POSE = -12;
const PROPOSAL_HEADER_WORDS = 2;
const COMPLETION_WORDS = 18;
const UNMET_WORDS = 4;
const POSE_WORDS = 4;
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
  readonly brr_layout_out: Call;
  readonly brr_layout_part_load: Call;
  readonly brr_layout_part_unload: Call;
  readonly brr_layout_place: Call;
  readonly brr_layout_unplace: Call;
  readonly brr_layout_propose: Call;
  readonly brr_layout_propose_held: Call;
  readonly brr_layout_count_held: Call;
  readonly brr_layout_count_held_poses: Call;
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
  "brr_layout_out",
  "brr_layout_part_load",
  "brr_layout_part_unload",
  "brr_layout_place",
  "brr_layout_unplace",
  "brr_layout_propose",
  "brr_layout_propose_held",
  "brr_layout_count_held",
  "brr_layout_count_held_poses",
];

export interface LayoutPluginInfo {
  readonly id: string;
  readonly format: number;
}

export type PluginLoad =
  | { readonly kind: "loaded" }
  | { readonly kind: "unknown" }
  | { readonly kind: "format"; readonly speaks: number }
  | { readonly kind: "refused"; readonly code: number }
  | { readonly kind: "words"; readonly code: number }
  | { readonly kind: "placed" };

export type PartLoad =
  | { readonly kind: "loaded"; readonly faces: number }
  | { readonly kind: "words"; readonly code: number }
  | { readonly kind: "placed" };

export type Placing = "placed" | "unknown-part" | "placed-twice";

export interface KernelPose {
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly rot: number;
}

export interface KernelHeldPart {
  readonly placement: number;
  readonly part: number;
}

export interface KernelHeld extends KernelHeldPart {
  readonly pose: KernelPose;
}

export interface KernelRegion {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

export type KernelJoin = readonly [placement: number, connector: number];

export interface KernelCompletion {
  readonly part: number;
  readonly pose: KernelPose;
  readonly orientation: number;
  readonly offset: readonly [number, number, number];
  readonly joins: readonly [KernelJoin, KernelJoin];
  readonly rank: readonly [number, number, number, number];
}

export interface KernelProposals {
  readonly completions: ReadonlyArray<KernelCompletion>;
  readonly unmet: ReadonlyArray<readonly [KernelJoin, KernelJoin]>;
}

const LOADED_RESULT: PluginLoad = { kind: "loaded" };
const UNKNOWN_RESULT: PluginLoad = { kind: "unknown" };

export class LayoutKernel {
  readonly plugins: ReadonlyArray<LayoutPluginInfo>;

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
    this.stageWords(words);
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
      case WORDS_REFUSED:
        return { kind: "words", code: this.exports.brr_layout_detail() >>> 0 };
      case PART_PLACED:
        return { kind: "placed" };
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

  partLoad(part: number, words: Uint32Array): PartLoad {
    this.stageWords(words);
    const status = this.exports.brr_layout_part_load(...partHalves(part), words.length);
    if (status >= 0) return { kind: "loaded", faces: status };
    if (status === WORDS_REFUSED) {
      return { kind: "words", code: this.exports.brr_layout_detail() >>> 0 };
    }
    if (status === PART_PLACED) return { kind: "placed" };
    throw this.failure(status);
  }

  partUnload(part: number): "unloaded" | "placed" | "unknown" {
    const status = this.exports.brr_layout_part_unload(...partHalves(part));
    if (status === LOADED) return "unloaded";
    if (status === PART_PLACED) return "placed";
    if (status === UNKNOWN_PART) return "unknown";
    throw this.failure(status);
  }

  place(placement: number, part: number, pose: KernelPose): Placing {
    const status = this.exports.brr_layout_place(
      placement,
      ...partHalves(part),
      pose.x,
      pose.z,
      pose.yPlates,
      pose.rot,
    );
    if (status === LOADED) return "placed";
    if (status === UNKNOWN_PART) return "unknown-part";
    if (status === PLACED_TWICE) return "placed-twice";
    throw this.failure(status);
  }

  unplace(placement: number): boolean {
    const status = this.exports.brr_layout_unplace(placement);
    if (status === LOADED) return true;
    if (status === UNKNOWN_PLACEMENT) return false;
    throw this.failure(status);
  }

  propose(near: KernelRegion): KernelProposals {
    const completions = this.exports.brr_layout_propose(...near.min, ...near.max);
    if (completions < 0) throw this.failure(completions);
    return this.proposals(completions);
  }

  proposeHeld(held: KernelHeld, near: KernelRegion): KernelProposals | "unknown-part" {
    const { pose } = held;
    const completions = this.exports.brr_layout_propose_held(
      held.placement,
      ...partHalves(held.part),
      pose.x,
      pose.z,
      pose.yPlates,
      pose.rot,
      ...near.min,
      ...near.max,
    );
    if (completions === UNKNOWN_PART) return "unknown-part";
    if (completions < 0) throw this.failure(completions);
    return this.proposals(completions);
  }

  countHeld(held: KernelHeld, near: KernelRegion): number | "unknown-part" {
    const { pose } = held;
    const count = this.exports.brr_layout_count_held(
      held.placement,
      ...partHalves(held.part),
      pose.x,
      pose.z,
      pose.yPlates,
      pose.rot,
      ...near.min,
      ...near.max,
    );
    if (count === UNKNOWN_PART) return "unknown-part";
    if (count < 0) throw this.failure(count);
    return count;
  }

  countHeldPoses(
    held: KernelHeldPart,
    poses: Int32Array,
    near: KernelRegion,
  ): Uint32Array | "unknown-part" {
    if (poses.length % POSE_WORDS !== 0) {
      throw new RangeError(`${poses.length} words are not whole poses of ${POSE_WORDS} words`);
    }
    this.stageWords(new Uint32Array(poses.buffer, poses.byteOffset, poses.length));
    const count = this.exports.brr_layout_count_held_poses(
      held.placement,
      ...partHalves(held.part),
      poses.length / POSE_WORDS,
      ...near.min,
      ...near.max,
    );
    if (count === UNKNOWN_PART) return "unknown-part";
    if (count < 0) throw this.failure(count);
    return new Uint32Array(this.exports.memory.buffer, this.exports.brr_layout_out() >>> 0, count);
  }

  private proposals(completions: number): KernelProposals {
    const at = this.exports.brr_layout_out() >>> 0;
    const head = new Uint32Array(this.exports.memory.buffer, at, PROPOSAL_HEADER_WORDS);
    const unmetCount = head[1] ?? 0;
    const words = new Int32Array(
      this.exports.memory.buffer,
      at,
      PROPOSAL_HEADER_WORDS + completions * COMPLETION_WORDS + unmetCount * UNMET_WORDS,
    );
    const word = (index: number): number => words[index] ?? 0;
    const join = (index: number): KernelJoin => [word(index) >>> 0, word(index + 1) >>> 0];
    const found: KernelCompletion[] = [];
    for (let c = 0; c < completions; c++) {
      const k = PROPOSAL_HEADER_WORDS + c * COMPLETION_WORDS;
      found.push({
        part: (word(k) >>> 0) + (word(k + 1) >>> 0) * HIGH_WORD,
        pose: { x: word(k + 2), z: word(k + 3), yPlates: word(k + 4), rot: word(k + 5) },
        orientation: word(k + 6),
        offset: [word(k + 7), word(k + 8), word(k + 9)],
        joins: [join(k + 10), join(k + 12)],
        rank: [word(k + 14), word(k + 15), word(k + 16), word(k + 17)],
      });
    }
    const unmet: Array<readonly [KernelJoin, KernelJoin]> = [];
    for (let u = 0; u < unmetCount; u++) {
      const k = PROPOSAL_HEADER_WORDS + completions * COMPLETION_WORDS + u * UNMET_WORDS;
      unmet.push([join(k), join(k + 2)]);
    }
    return { completions: found, unmet };
  }

  private stageWords(words: Uint32Array): void {
    const at = this.exports.brr_layout_words(words.length) >>> 0;
    new Uint32Array(this.exports.memory.buffer, at, words.length).set(words);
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
        return new Error("the layout module's plugin profile did not seal");
      case BAD_POSE:
        return new RangeError("the layout module refused a pose that isn't a quarter turn");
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
