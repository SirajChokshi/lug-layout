import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import * as v from "valibot";

const HIGH_WORD = 2 ** 32;
const PROPOSAL_HEADER_WORDS = 2;
const COMPLETION_WORDS = 18;
const UNMET_WORDS = 4;
const POSE_WORDS = 4;

const { values } = parseArgs({
  options: {
    root: { type: "string", default: "../.." },
    native: { type: "string", default: "../../target/release/pins-parity" },
    wasm: { type: "string" },
  },
});

const Word = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(HIGH_WORD - 1));
const Whole = v.pipe(v.number(), v.integer());
const Triple = v.tuple([Whole, Whole, Whole]);
const Placement = v.object({
  placement: Word,
  part: Whole,
  x: Whole,
  z: Whole,
  yPlates: Whole,
  rot: Word,
});
const Counts = v.object({
  poses: v.array(Whole),
  near: v.object({ min: Triple, max: Triple }),
  values: v.array(Word),
});
const ParityCase = v.object({
  name: v.string(),
  parts: v.array(v.object({ key: Whole, words: v.array(Word) })),
  placements: v.array(Placement),
  held: v.nullable(Placement),
  near: v.object({ min: Triple, max: Triple }),
  out: v.array(Word),
  counts: v.nullable(Counts),
});
const ParityRun = v.object({ protocol: Word, cases: v.array(ParityCase) });
type ParityCase = v.InferOutput<typeof ParityCase>;

type Call = (...args: number[]) => number;

class RawLayout {
  private constructor(
    private readonly memory: WebAssembly.Memory,
    private readonly calls: Map<string, Call>,
  ) {}

  static async open(path: string | undefined): Promise<RawLayout> {
    const bytes = path === undefined ? await engineModuleBytes("layout") : await readFile(path);
    const module = new WebAssembly.Module(bytes);
    const instance = await WebAssembly.instantiate(module, {});
    const memory = instance.exports["memory"];
    if (!(memory instanceof WebAssembly.Memory)) throw new Error("the layout module has no memory");
    const calls = new Map<string, Call>();
    for (const [name, value] of Object.entries(instance.exports)) {
      if (typeof value === "function") calls.set(name, value as Call);
    }
    return new RawLayout(memory, calls);
  }

  call(name: string, ...args: number[]): number {
    const call = this.calls.get(name);
    if (!call) throw new Error(`the layout module has no ${name}`);
    return call(...args);
  }

  stageWords(words: ReadonlyArray<number>): number {
    const at = this.call("brr_layout_words", words.length) >>> 0;
    new Uint32Array(this.memory.buffer, at, words.length).set(words);
    return words.length;
  }

  stageText(text: string): number {
    const at = this.call("brr_layout_text", text.length) >>> 0;
    const bytes = new Uint8Array(this.memory.buffer, at, text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return text.length;
  }

  plugins(): ReadonlyArray<{ id: string; format: number }> {
    const count = this.call("brr_layout_plugins");
    if (count < 0) throw new Error(`the layout module answered ${count} for its plugins`);
    const plugins = [];
    for (let index = 0; index < count; index++) {
      const length = this.call("brr_layout_plugin_id", index);
      const at = this.call("brr_layout_text", length) >>> 0;
      const id = String.fromCharCode(...new Uint8Array(this.memory.buffer, at, length));
      plugins.push({ id, format: this.call("brr_layout_plugin_format", index) });
    }
    return plugins;
  }

  counts(length: number): Uint32Array {
    const at = this.call("brr_layout_out") >>> 0;
    return Uint32Array.from(new Uint32Array(this.memory.buffer, at, length));
  }

  out(): Uint32Array {
    const at = this.call("brr_layout_out") >>> 0;
    const [completions = 0, unmet = 0] = new Uint32Array(
      this.memory.buffer,
      at,
      PROPOSAL_HEADER_WORDS,
    );
    const length = PROPOSAL_HEADER_WORDS + completions * COMPLETION_WORDS + unmet * UNMET_WORDS;
    return Uint32Array.from(new Uint32Array(this.memory.buffer, at, length));
  }
}

function halves(key: number): [number, number] {
  return [key % HIGH_WORD, Math.floor(key / HIGH_WORD)];
}

interface Replayed {
  readonly out: Uint32Array;
  readonly counts: Uint32Array | null;
}

async function throughWasm(entry: ParityCase, protocol: number): Promise<Replayed> {
  const layout = await RawLayout.open(values.wasm);
  const speaks = layout.call("brr_layout_protocol");
  if (speaks !== protocol) {
    throw new Error(`the layout module speaks protocol ${speaks}, and the native run ${protocol}`);
  }
  const plugins = layout.plugins();
  if (!plugins.some((plugin) => plugin.id === "pins")) {
    throw new Error("the layout module doesn't register pins");
  }
  for (const part of entry.parts) {
    const loaded = layout.call(
      "brr_layout_part_load",
      ...halves(part.key),
      layout.stageWords(part.words),
    );
    if (loaded < 0) throw new Error(`${entry.name}: part ${part.key} answered ${loaded}`);
    for (const plugin of plugins) {
      const id = layout.stageText(plugin.id);
      const words = layout.stageWords(part.words);
      const status = layout.call(
        "brr_layout_plugin_load",
        id,
        ...halves(part.key),
        words,
        plugin.format,
      );
      if (status !== 0)
        throw new Error(`${entry.name}: ${plugin.id} answered ${status} for part ${part.key}`);
    }
  }
  for (const placed of entry.placements) {
    const status = layout.call(
      "brr_layout_place_part",
      placed.placement,
      ...halves(placed.part),
      placed.x,
      placed.z,
      placed.yPlates,
      placed.rot,
    );
    if (status !== 0)
      throw new Error(`${entry.name}: placement ${placed.placement} answered ${status}`);
  }
  const held = entry.held;
  const completions = held
    ? layout.call(
        "brr_layout_propose_held",
        held.placement,
        ...halves(held.part),
        held.x,
        held.z,
        held.yPlates,
        held.rot,
        ...entry.near.min,
        ...entry.near.max,
      )
    : layout.call("brr_layout_propose", ...entry.near.min, ...entry.near.max);
  if (completions < 0) throw new Error(`${entry.name}: propose answered ${completions}`);
  const out = layout.out();
  const counted = entry.counts;
  if (!held || !counted) return { out, counts: null };
  const poses = layout.stageWords(counted.poses.map((word) => word >>> 0)) / POSE_WORDS;
  const answered = layout.call(
    "brr_layout_count_held_poses",
    held.placement,
    ...halves(held.part),
    poses,
    ...counted.near.min,
    ...counted.near.max,
  );
  if (answered < 0) throw new Error(`${entry.name}: the batched count answered ${answered}`);
  return { out, counts: layout.counts(answered) };
}

function firstDifference(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) if (a[i] !== b[i]) return i;
  return -1;
}

const run = spawnSync(values.native, ["--root", values.root], { maxBuffer: 1 << 28 });
if (run.status !== 0) throw new Error(`pins-parity failed: ${run.stderr.toString()}`);
const { protocol, cases: entries } = v.parse(ParityRun, JSON.parse(run.stdout.toString()));
let different = 0;
let words = 0;
let counts = 0;
for (const entry of entries) {
  const fromWasm = await throughWasm(entry, protocol);
  const at = firstDifference(entry.out, fromWasm.out);
  const countsAt =
    entry.counts && fromWasm.counts ? firstDifference(entry.counts.values, fromWasm.counts) : -1;
  words += entry.out.length;
  counts += entry.counts?.values.length ?? 0;
  if (at >= 0 || countsAt >= 0) different++;
  const counted = entry.counts
    ? `, batched count over ${entry.counts.values.length} poses ${countsAt < 0 ? "same" : `DIFFERENT at pose ${countsAt}`}`
    : "";
  process.stdout.write(
    `${at < 0 ? "same" : `DIFFERENT at word ${at}`}  ${entry.name}: ${entry.out[0] ?? 0} completions, ${entry.out[1] ?? 0} unmet, ${entry.out.length} words${counted}\n`,
  );
}
process.stdout.write(
  `protocol ${protocol}: ${entries.length} cases, ${words} words, ${counts} counted poses, ${different} different\n`,
);
if (different > 0) process.exitCode = 1;
