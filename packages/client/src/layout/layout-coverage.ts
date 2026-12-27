import {
  NETWORK_POSE_WORDS,
  PLAN_ASK_BOUNDS_SEAM,
  PLAN_PIECE_FLOATS,
  PLAN_PIECE_WORDS,
  type CoverAnswer,
  type CoverageRemote,
  type EngineCall,
  type EditorAnswer,
  type RequiredTrackPlan,
} from "@brr/domain";
import { SavedCoverage } from "./saved-coverage.ts";

type CoverageCall = Extract<EngineCall, { op: "planCoverage" }>;
type CoverageAnswer = Extract<EditorAnswer, { op: "planCoverage" }>;

export interface CoverageLink {
  sendCoverage(call: CoverageCall): void;
  coverageState(): "ready" | "waiting" | "missing";
  coverageAnswersNow(): boolean;
  trackEngine(): RequiredTrackPlan;
}

const COVER_HEADER = 5;
const KIND_COVER = 0;
const KIND_TRACK = 1;
const KIND_SHARED_TRACK = 2;
const SHARED_SEGMENT = 8;
const KEPT_BATCH_WORDS = 1 << 16;
const PENDING = 0;
const READY = 1;
const INITIAL_SLOTS = 1024;
const FEWEST_KEPT_ENTRIES = 1 << 15;
const NO_TRACK = new Int32Array(1);
const OVERHANGS = 2;
const EACH = 8;
const BOXES = 9;
const BULK_LIMIT = 1 << 18;

function grownLength(length: number): number {
  return length >= KEPT_BATCH_WORDS ? length + Math.ceil(length / 4) : length * 2;
}

interface SharedInputData {
  readonly values: Float64Array<ArrayBuffer>;
  readonly starts: Int32Array<ArrayBuffer>;
  readonly lengths: Int32Array<ArrayBuffer>;
  readonly hashes: Int32Array<ArrayBuffer>;
  readonly next: Int32Array<ArrayBuffer>;
  readonly heads: Int32Array<ArrayBuffer>;
}

export interface CoverageData {
  readonly slots: Int32Array<ArrayBuffer>;
  readonly nextEntry: Int32Array<ArrayBuffer>;
  readonly entryHash: Int32Array<ArrayBuffer>;
  readonly entryState: Uint8Array<ArrayBuffer>;
  readonly entryStatus: Int32Array<ArrayBuffer>;
  readonly entryInput: Int32Array<ArrayBuffer>;
  readonly entryInputLength: Int32Array<ArrayBuffer>;
  readonly entryOut: Int32Array<ArrayBuffer>;
  readonly entryOutLength: Int32Array<ArrayBuffer>;
  readonly entries: number;
  readonly inputs: Float64Array<ArrayBuffer>;
  readonly outputs: Float64Array<ArrayBuffer>;
  readonly shared: SharedInputData;
  readonly bulkSlots: Int32Array<ArrayBuffer>;
  readonly bulkKeys: Float64Array<ArrayBuffer>;
  readonly bulkAnswers: Uint8Array<ArrayBuffer>;
  readonly bulkCount: number;
}

class SharedInputs {
  private values = new Float64Array(0);
  private bits = new Uint32Array(this.values.buffer);
  private top = 0;
  private count = 0;
  private starts = new Int32Array(0);
  private lengths = new Int32Array(0);
  private hashes = new Int32Array(0);
  private next = new Int32Array(0);
  private heads = new Int32Array(0);

  save(): SharedInputData {
    return {
      values: this.values.slice(0, this.top),
      starts: this.starts.slice(0, this.count),
      lengths: this.lengths.slice(0, this.count),
      hashes: this.hashes.slice(0, this.count),
      next: this.next.slice(0, this.count),
      heads: this.heads,
    };
  }

  restore(data: SharedInputData): void {
    this.values = data.values;
    this.bits = new Uint32Array(data.values.buffer);
    this.top = data.values.length;
    this.count = data.starts.length;
    this.starts = data.starts;
    this.lengths = data.lengths;
    this.hashes = data.hashes;
    this.next = data.next;
    this.heads = data.heads;
  }

  clear(): void {
    this.values = new Float64Array(0);
    this.bits = new Uint32Array(this.values.buffer);
    this.top = 0;
    this.count = 0;
    this.starts = new Int32Array(0);
    this.lengths = new Int32Array(0);
    this.hashes = new Int32Array(0);
    this.next = new Int32Array(0);
    this.heads = new Int32Array(0);
  }

  intern(source: Float64Array, sourceBits: Uint32Array, from: number, length: number): number {
    let hash = Math.imul(0x811c9dc5 ^ length, 0x01000193);
    for (let i = from * 2; i < (from + length) * 2; i++) {
      hash = Math.imul(hash ^ (sourceBits[i] ?? 0), 0x01000193);
    }
    if (this.heads.length > 0) {
      let block = this.heads[hash & (this.heads.length - 1)] ?? -1;
      while (block >= 0) {
        if (this.hashes[block] === hash && this.lengths[block] === length) {
          const start = (this.starts[block] ?? 0) * 2;
          let same = true;
          for (let i = 0; i < length * 2; i++) {
            if (this.bits[start + i] !== sourceBits[from * 2 + i]) {
              same = false;
              break;
            }
          }
          if (same) return block;
        }
        block = this.next[block] ?? -1;
      }
    }
    if (this.top + length > this.values.length) {
      const values = new Float64Array(
        Math.max(1024, grownLength(this.values.length), this.top + length),
      );
      values.set(this.values.subarray(0, this.top));
      this.values = values;
      this.bits = new Uint32Array(values.buffer);
    }
    if (this.count === this.starts.length) {
      const capacity = Math.max(256, grownLength(this.count));
      const grow = (array: Int32Array): Int32Array<ArrayBuffer> => {
        const to = new Int32Array(capacity);
        to.set(array);
        return to;
      };
      this.starts = grow(this.starts);
      this.lengths = grow(this.lengths);
      this.hashes = grow(this.hashes);
      this.next = grow(this.next);
    }
    const block = this.count++;
    this.values.set(source.subarray(from, from + length), this.top);
    this.starts[block] = this.top;
    this.lengths[block] = length;
    this.hashes[block] = hash;
    this.top += length;
    if (this.count * 2 > this.heads.length) {
      this.heads = new Int32Array(Math.max(512, this.heads.length * 2)).fill(-1);
      for (let b = 0; b < block; b++) this.link(b);
    }
    this.link(block);
    return block;
  }

  private link(block: number): void {
    const slot = (this.hashes[block] ?? 0) & (this.heads.length - 1);
    this.next[block] = this.heads[slot] ?? -1;
    this.heads[slot] = block;
  }

  compact(
    inputs: Float64Array,
    starts: Int32Array,
    lengths: Int32Array,
    entries: number,
    probe: Float64Array,
    probeSize: number,
  ): boolean {
    if (this.top < KEPT_BATCH_WORDS) return false;
    const mapping = new Int32Array(this.count).fill(-1);
    const mark = (array: Float64Array, at: number, length: number): void => {
      if (length === 0 || array[at] !== KIND_SHARED_TRACK) return;
      for (let i = at + 2; i < at + length;) {
        const token = array[i] ?? 0;
        if (token < 0) {
          mapping[-token - 1] = 0;
          i++;
        } else i += 1 + token;
      }
    };
    for (let e = 0; e < entries; e++) mark(inputs, starts[e] ?? 0, lengths[e] ?? 0);
    mark(probe, 0, probeSize);
    let keptWords = 0;
    for (let b = 0; b < this.count; b++) {
      if (mapping[b] === 0) keptWords += this.lengths[b] ?? 0;
    }
    if (keptWords * 2 > this.top) return false;
    let top = 0;
    let count = 0;
    for (let b = 0; b < this.count; b++) {
      if (mapping[b] !== 0) continue;
      const start = this.starts[b] ?? 0;
      const length = this.lengths[b] ?? 0;
      this.values.copyWithin(top, start, start + length);
      this.starts[count] = top;
      this.lengths[count] = length;
      this.hashes[count] = this.hashes[b] ?? 0;
      mapping[b] = count++;
      top += length;
    }
    this.top = top;
    this.count = count;
    this.heads.fill(-1);
    for (let b = 0; b < count; b++) this.link(b);
    const remap = (array: Float64Array, at: number, length: number): void => {
      if (length === 0 || array[at] !== KIND_SHARED_TRACK) return;
      for (let i = at + 2; i < at + length;) {
        const token = array[i] ?? 0;
        if (token < 0) {
          array[i] = -(mapping[-token - 1] ?? 0) - 1;
          i++;
        } else i += 1 + token;
      }
    };
    for (let e = 0; e < entries; e++) remap(inputs, starts[e] ?? 0, lengths[e] ?? 0);
    remap(probe, 0, probeSize);
    return true;
  }
}

function hashWords(bits: Uint32Array, from: number, size: number): number {
  let hash = 0x811c9dc5 | 0;
  for (let i = from * 2; i < (from + size) * 2; i++) {
    hash = Math.imul(hash ^ (bits[i] ?? 0), 0x01000193);
  }
  return hash;
}

export class LayoutCoverage implements CoverageRemote {
  private slots = new Int32Array(INITIAL_SLOTS).fill(-1);
  private nextEntry = new Int32Array(INITIAL_SLOTS);
  private entryHash = new Int32Array(INITIAL_SLOTS);
  private entryState = new Uint8Array(INITIAL_SLOTS);
  private entryAwaited = new Uint8Array(INITIAL_SLOTS);
  private entryStatus = new Int32Array(INITIAL_SLOTS);
  private entryInput = new Int32Array(INITIAL_SLOTS);
  private entryInputLength = new Int32Array(INITIAL_SLOTS);
  private entryOut = new Int32Array(INITIAL_SLOTS);
  private entryOutLength = new Int32Array(INITIAL_SLOTS);
  private entryAskedAt = new Int32Array(INITIAL_SLOTS);
  private entries = 0;
  private entryLimit = FEWEST_KEPT_ENTRIES;
  private inputs = new Float64Array(4096);
  private inputBits = new Uint32Array(this.inputs.buffer);
  private inputTop = 0;
  private outputs = new Float64Array(4096);
  private outputTop = 0;
  private probe = new Float64Array(256);
  private probeBits = new Uint32Array(this.probe.buffer);
  private packed = new Float64Array(0);
  private packedBits = new Uint32Array(this.packed.buffer);
  private packedTop = 0;
  private literalAt = -1;
  private packing = true;
  private readonly shared = new SharedInputs();
  private readonly trackAnswer = { words: new Int32Array(16) };

  private batchCovers = new Float64Array(512);
  private batchCoverTop = 0;
  private readonly batchCoverEntries: number[] = [];
  private batchTrackWords = new Uint32Array(256);
  private batchTrackWordTop = 0;
  private batchTrackFloats = new Float64Array(256);
  private batchTrackFloatTop = 0;
  private batchTrackWordStarts = new Uint32Array(16);
  private batchTrackFloatStarts = new Uint32Array(16);
  private readonly batchTrackEntries: number[] = [];
  private readonly setEdges = new Map<number, Float64Array>();
  private readonly sentSets = new Set<number>();
  private readonly owedSets: number[] = [];
  private readonly flights = new Map<number, Flight>();
  private nextTicket = 1;
  private flushQueued = false;
  private waitingAnswers = 0;
  private landings = 0;
  private settledRevision = 0;
  private readonly listeners: Array<() => void> = [];
  private readonly answerListeners: Array<() => void> = [];
  private awaited = 0;
  private notKnown = 0;
  aside = false;
  private epoch = 0;

  private bulkSlots = new Int32Array(0);
  private bulkKeys = new Float64Array(0);
  private bulkKeyStoreBits = new Uint32Array(this.bulkKeys.buffer);
  private bulkAnswers = new Uint8Array(0);
  private bulkCount = 0;
  private readonly bulkKey = new Float64Array(6);
  private readonly bulkKeyBits = new Uint32Array(this.bulkKey.buffer);
  private outputBytes = new Uint8Array(this.outputs.buffer);

  constructor(private readonly link: CoverageLink) {}

  get trackEngine(): RequiredTrackPlan {
    return this.link.trackEngine();
  }

  get installed(): boolean {
    return this.link.coverageState() !== "missing";
  }

  get unsettled(): boolean {
    return this.awaited > 0;
  }

  get unanswered(): number {
    return this.notKnown;
  }

  get answersIn(): number {
    return this.landings + this.epoch;
  }

  stillWaits(): void {
    this.notKnown++;
  }

  private get owing(): boolean {
    return (
      this.waitingAnswers > 0 ||
      this.batchCoverEntries.length > 0 ||
      this.batchTrackEntries.length > 0
    );
  }

  get revision(): number {
    return this.settledRevision;
  }

  onSettled(listener: () => void): void {
    this.listeners.push(listener);
  }

  onAnswered(listener: () => void): void {
    this.answerListeners.push(listener);
  }

  settle(): void {
    this.flush();
  }

  private noteWaits(entry: number): void {
    this.notKnown++;
    if (this.aside || this.entryAwaited[entry] === 1) return;
    this.entryAwaited[entry] = 1;
    this.awaited++;
  }

  private announce(settled: boolean): void {
    this.settledRevision++;
    if (settled) for (const listener of this.listeners) listener();
    for (const listener of this.answerListeners) listener();
  }

  forget(): void {
    this.invalidations++;
    this.resetStorage();
    this.saved.clear();
    this.announce(true);
  }

  private resetStorage(): void {
    this.epoch++;
    this.slots = new Int32Array(INITIAL_SLOTS).fill(-1);
    this.nextEntry = new Int32Array(INITIAL_SLOTS);
    this.entryHash = new Int32Array(INITIAL_SLOTS);
    this.entryState = new Uint8Array(INITIAL_SLOTS);
    this.entryStatus = new Int32Array(INITIAL_SLOTS);
    this.entryInput = new Int32Array(INITIAL_SLOTS);
    this.entryInputLength = new Int32Array(INITIAL_SLOTS);
    this.entryOut = new Int32Array(INITIAL_SLOTS);
    this.entryOutLength = new Int32Array(INITIAL_SLOTS);
    this.entryAskedAt = new Int32Array(INITIAL_SLOTS);
    this.entries = 0;
    this.entryLimit = FEWEST_KEPT_ENTRIES;
    this.inputs = new Float64Array(4096);
    this.inputBits = new Uint32Array(this.inputs.buffer);
    this.inputTop = 0;
    this.shared.clear();
    this.packed = new Float64Array(0);
    this.packedBits = new Uint32Array(this.packed.buffer);
    this.outputs = new Float64Array(4096);
    this.outputBytes = new Uint8Array(this.outputs.buffer);
    this.outputTop = 0;
    this.probe = new Float64Array(256);
    this.probeBits = new Uint32Array(this.probe.buffer);
    this.trackAnswer.words = new Int32Array(16);
    this.batchCovers = new Float64Array(512);
    this.batchCoverTop = 0;
    this.batchCoverEntries.length = 0;
    this.batchTrackWords = new Uint32Array(256);
    this.batchTrackWordTop = 0;
    this.batchTrackFloats = new Float64Array(256);
    this.batchTrackFloatTop = 0;
    this.batchTrackWordStarts = new Uint32Array(16);
    this.batchTrackFloatStarts = new Uint32Array(16);
    this.batchTrackEntries.length = 0;
    this.setEdges.clear();
    this.sentSets.clear();
    this.owedSets.length = 0;
    this.flights.clear();
    this.waitingAnswers = 0;
    this.entryAwaited = new Uint8Array(INITIAL_SLOTS);
    this.awaited = 0;
    this.bulkSlots = new Int32Array(0);
    this.bulkKeys = new Float64Array(0);
    this.bulkKeyStoreBits = new Uint32Array(this.bulkKeys.buffer);
    this.bulkAnswers = new Uint8Array(0);
    this.clearBulk();
  }

  private readonly saved = new SavedCoverage<CoverageData>();
  private worldKey: string | null = null;
  private invalidations = 0;
  private readInvalidations = 0;

  private snapshot(): CoverageData | null {
    if (typeof globalThis.indexedDB === "undefined" || this.entries === 0) return null;
    let ready = 0;
    let inputWords = 0;
    let outputWords = 0;
    for (let e = 0; e < this.entries; e++) {
      if (this.entryState[e] !== READY) continue;
      ready++;
      inputWords += this.entryInputLength[e] ?? 0;
      outputWords += this.entryOutLength[e] ?? 0;
    }
    if (ready === 0) return null;
    let slotCount = INITIAL_SLOTS;
    while (ready * 2 > slotCount) slotCount *= 2;
    const slots = new Int32Array(slotCount).fill(-1);
    const nextEntry = new Int32Array(ready);
    const entryHash = new Int32Array(ready);
    const entryState = new Uint8Array(ready).fill(READY);
    const entryStatus = new Int32Array(ready);
    const entryInput = new Int32Array(ready);
    const entryInputLength = new Int32Array(ready);
    const entryOut = new Int32Array(ready);
    const entryOutLength = new Int32Array(ready);
    const inputs = new Float64Array(Math.max(inputWords, 4096));
    const outputs = new Float64Array(Math.max(outputWords, 4096));
    let kept = 0;
    let inputAt = 0;
    let outputAt = 0;
    for (let e = 0; e < this.entries; e++) {
      if (this.entryState[e] !== READY) continue;
      const input = this.entryInput[e] ?? 0;
      const inputLength = this.entryInputLength[e] ?? 0;
      const out = this.entryOut[e] ?? 0;
      const outLength = this.entryOutLength[e] ?? 0;
      inputs.set(this.inputs.subarray(input, input + inputLength), inputAt);
      outputs.set(this.outputs.subarray(out, out + outLength), outputAt);
      const hash = this.entryHash[e] ?? 0;
      entryHash[kept] = hash;
      entryStatus[kept] = this.entryStatus[e] ?? 0;
      entryInput[kept] = inputAt;
      entryInputLength[kept] = inputLength;
      entryOut[kept] = outputAt;
      entryOutLength[kept] = outLength;
      const slot = hash & (slotCount - 1);
      nextEntry[kept] = slots[slot] ?? -1;
      slots[slot] = kept;
      inputAt += inputLength;
      outputAt += outLength;
      kept++;
    }
    return {
      slots,
      nextEntry,
      entryHash,
      entryState,
      entryStatus,
      entryInput,
      entryInputLength,
      entryOut,
      entryOutLength,
      entries: kept,
      inputs,
      outputs,
      shared: this.shared.save(),
      bulkSlots: this.bulkSlots,
      bulkKeys: this.bulkKeys,
      bulkAnswers: this.bulkAnswers,
      bulkCount: this.bulkCount,
    };
  }

  private restore(data: CoverageData): void {
    this.slots = data.slots;
    this.nextEntry = data.nextEntry;
    this.entryHash = data.entryHash;
    this.entryState = data.entryState;
    this.entryAwaited = new Uint8Array(Math.max(INITIAL_SLOTS, data.entries));
    this.entryStatus = data.entryStatus;
    this.entryInput = data.entryInput;
    this.entryInputLength = data.entryInputLength;
    this.entryOut = data.entryOut;
    this.entryOutLength = data.entryOutLength;
    this.entryAskedAt = new Int32Array(data.entries).fill(this.landings);
    this.entries = data.entries;
    this.entryLimit = Math.max(FEWEST_KEPT_ENTRIES, data.entries * 2);
    this.inputs = data.inputs;
    this.inputBits = new Uint32Array(data.inputs.buffer);
    this.inputTop = 0;
    for (let e = 0; e < data.entries; e++) this.inputTop += data.entryInputLength[e] ?? 0;
    this.outputs = data.outputs;
    this.outputBytes = new Uint8Array(data.outputs.buffer);
    this.outputTop = 0;
    for (let e = 0; e < data.entries; e++) this.outputTop += data.entryOutLength[e] ?? 0;
    this.shared.restore(data.shared);
    this.bulkSlots = data.bulkSlots;
    this.bulkKeys = data.bulkKeys;
    this.bulkKeyStoreBits = new Uint32Array(data.bulkKeys.buffer);
    this.bulkAnswers = data.bulkAnswers;
    this.bulkCount = data.bulkCount;
  }

  get currentWorld(): string | null {
    return this.worldKey;
  }

  async savedFor(key: string | null): Promise<CoverageData | null> {
    if (key === null || key === this.worldKey) return null;
    const invalidations = this.invalidations;
    this.readInvalidations = invalidations;
    const data = await this.saved.read(key);
    return invalidations === this.invalidations ? data : null;
  }

  switchWorld(key: string | null, restored: CoverageData | null): void {
    const current = this.snapshot();
    const previous = this.worldKey;
    this.worldKey = key;
    let next = restored;
    if (key !== null && key !== previous) {
      if (this.readInvalidations !== this.invalidations) next = null;
      this.saved.remove(key);
    }
    if (current !== null && previous !== null) {
      if (previous === key) next = current;
      else this.saved.save(previous, coverageBytes(current), current);
    }
    this.resetStorage();
    if (next !== null) this.restore(next);
    this.announce(true);
  }

  cover(
    set: number,
    edges: Float64Array,
    op: number,
    count: number,
    by: number,
    subjects: Float64Array,
    length: number,
    out: Float64Array,
    answer: CoverAnswer,
  ): Float64Array {
    const size = 1 + COVER_HEADER + length;
    this.roomProbe(size);
    const probe = this.probe;
    probe[0] = KIND_COVER;
    probe[1] = set;
    probe[2] = op;
    probe[3] = count;
    probe[4] = by;
    probe[5] = length;
    for (let i = 0; i < length; i++) probe[6 + i] = subjects[i] ?? Number.NaN;
    let entry = this.find(size);
    if (entry < 0 && op === OVERHANGS && count > 0 && length === count * 4 && this.bulkCount > 0) {
      let known = true;
      let overhangs = false;
      for (let k = 0; k < count; k++) {
        this.setBulkKey(set, by, subjects, k * 4, 4);
        const found = this.findBulk();
        if (found < 0) {
          known = false;
          break;
        }
        if (this.bulkAnswers[found] === 1) overhangs = true;
      }
      if (known) {
        answer.status = overhangs ? 1 : 0;
        answer.pending = false;
        return out;
      }
    }
    if (entry < 0) {
      entry = this.insert(size);
      this.queueCover(entry, set, edges, op, count, by, length);
      if (this.link.coverageAnswersNow()) this.flush();
      else this.queueFlush();
    }
    if (this.entryState[entry] !== READY) {
      this.noteWaits(entry);
      answer.status = 0;
      answer.pending = true;
      out.fill(0, 0, Math.min(out.length, Math.max(length, 8)));
      return out;
    }
    answer.status = this.entryStatus[entry] ?? 0;
    answer.pending = false;
    const from = this.entryOut[entry] ?? 0;
    const span = this.entryOutLength[entry] ?? 0;
    const target = out.length >= span ? out : new Float64Array(span);
    for (let i = 0; i < span; i++) target[i] = this.outputs[from + i] ?? Number.NaN;
    return target;
  }

  trackPlan(
    words: Uint32Array,
    wordCount: number,
    floats: Float64Array,
    floatCount: number,
  ): Int32Array {
    const size = 3 + wordCount + floatCount;
    this.roomProbe(size);
    const probe = this.probe;
    probe[0] = KIND_TRACK;
    probe[1] = wordCount;
    probe[2] = floatCount;
    for (let i = 0; i < wordCount; i++) probe[3 + i] = words[i] ?? 0;
    for (let i = 0; i < floatCount; i++) probe[3 + wordCount + i] = floats[i] ?? Number.NaN;
    const packed = this.packTrack(size);
    const keySize = packed > 0 ? packed : size;
    if (packed > 0) this.swapProbe();
    let entry = this.find(keySize);
    const added = entry < 0;
    if (added) entry = this.insert(keySize);
    if (packed > 0) this.swapProbe();
    if (added) {
      this.queueTrack(entry, words, wordCount, floats, floatCount);
      if (this.link.coverageAnswersNow()) this.flush();
      else this.queueFlush();
    }
    if (this.entryState[entry] !== READY) {
      this.noteWaits(entry);
      return NO_TRACK;
    }
    const from = this.entryOut[entry] ?? 0;
    const span = this.entryOutLength[entry] ?? 0;
    if (this.trackAnswer.words.length < span) this.trackAnswer.words = new Int32Array(span * 2);
    const answer = this.trackAnswer.words;
    for (let i = 0; i < span; i++) answer[i] = this.outputs[from + i] ?? 0;
    return answer;
  }

  landed(ticket: number, answer: CoverageAnswer): void {
    const flight = this.flights.get(ticket);
    if (flight === undefined) return;
    this.flights.delete(ticket);
    if (flight.epoch !== this.epoch) return;
    for (let k = 0; k < flight.covers.length; k++) {
      const entry = flight.covers[k] ?? 0;
      const from = answer.outStarts[k] ?? 0;
      const to = answer.outStarts[k + 1] ?? from;
      this.store(entry, answer.status[k] ?? 0, answer.out, from, to - from);
      this.indexCover(entry);
    }
    for (let k = 0; k < flight.tracks.length; k++) {
      const entry = flight.tracks[k] ?? 0;
      const from = answer.trackStarts[k] ?? 0;
      const to = answer.trackStarts[k + 1] ?? from;
      this.store(entry, 0, answer.tracks, from, to - from);
    }
    this.waitingAnswers -= flight.covers.length + flight.tracks.length;
    this.landings++;
    const before = this.awaited;
    for (const entry of flight.covers) this.noteAnswered(entry);
    for (const entry of flight.tracks) this.noteAnswered(entry);
    if (!flight.immediate) this.announce(this.awaited !== before);
  }

  private noteAnswered(entry: number): void {
    this.awaited -= this.entryAwaited[entry] ?? 0;
    this.entryAwaited[entry] = 0;
  }

  private store(
    entry: number,
    status: number,
    values: ArrayLike<number>,
    from: number,
    span: number,
  ): void {
    if (this.outputTop + span > this.outputs.length) {
      const grown = new Float64Array(
        Math.max(grownLength(this.outputs.length), this.outputTop + span),
      );
      grown.set(this.outputs);
      this.outputs = grown;
      this.outputBytes = new Uint8Array(grown.buffer);
    }
    for (let i = 0; i < span; i++) this.outputs[this.outputTop + i] = values[from + i] ?? 0;
    this.entryOut[entry] = this.outputTop;
    this.entryOutLength[entry] = span;
    this.entryStatus[entry] = status;
    this.entryState[entry] = READY;
    this.outputTop += span;
  }

  private swapProbe(): void {
    const probe = this.probe;
    const bits = this.probeBits;
    this.probe = this.packed;
    this.probeBits = this.packedBits;
    this.packed = probe;
    this.packedBits = bits;
  }

  private packTrack(size: number): number {
    const source = this.probe;
    const wordCount = source[1] ?? 0;
    const floatCount = source[2] ?? 0;
    if (size < 64 || wordCount < 4) return 0;
    const words = 3;
    const floats = 3 + wordCount;
    const outlines = source[words] ?? 0;
    const pieces = source[words + 1] ?? 0;
    const regions = source[words + 2] ?? 0;
    const ask = source[words + 3] ?? 0;
    if (ask === PLAN_ASK_BOUNDS_SEAM) return 0;
    const capacity = size + Math.ceil(size / SHARED_SEGMENT) + 16;
    if (this.packed.length < capacity) {
      this.packed = new Float64Array(Math.max(capacity, this.packed.length * 2));
      this.packedBits = new Uint32Array(this.packed.buffer);
    }
    this.packed[0] = KIND_SHARED_TRACK;
    this.packed[1] = size;
    this.packedTop = 2;
    this.literalAt = -1;
    this.packing = true;

    this.packSegment(words, words + 4, words + wordCount);
    let w = words + 4;
    let f = floats;
    for (let i = 0; i < outlines && this.packing; i++) {
      if (w + 3 > words + wordCount) {
        this.packing = false;
        break;
      }
      const points = source[w] ?? 0;
      const edges = source[w + 1] ?? 0;
      const ends = source[w + 2] ?? 0;
      const nextW = w + 3 + edges * 3 + ends * NETWORK_POSE_WORDS;
      const nextF = f + 1 + points * 2;
      this.packSegment(w, nextW, words + wordCount);
      this.packSegment(f, nextF, size);
      w = nextW;
      f = nextF;
    }
    if (this.packing) {
      const nextW = w + pieces * PLAN_PIECE_WORDS;
      const nextF = f + pieces * PLAN_PIECE_FLOATS;
      this.packSegment(w, nextW, words + wordCount);
      this.packSegment(f, nextF, size);
      w = nextW;
      f = nextF;
    }
    for (let r = 0; r < regions && this.packing; r++) {
      if (w + 6 > words + wordCount) {
        this.packing = false;
        break;
      }
      this.packSegment(w, w + 6, words + wordCount);
      this.packSegment(f, f + 6, size);
      f += 6;
      const surfaces = (source[w] ?? 0) * 4;
      const obstacles = (source[w + 1] ?? 0) * 4;
      const seams = (source[w + 2] ?? 0) * 4;
      const free = (source[w + 3] ?? 0) * 4;
      const walls = (source[w + 5] ?? 0) * 4;
      this.packSegment(f, f + free, size);
      f += free;
      this.packSegment(f, f + surfaces, size);
      f += surfaces;
      this.packSegment(f, f + obstacles, size);
      f += obstacles;
      this.packSegment(f, f + seams, size);
      f += seams;
      this.packSegment(f, f + walls, size);
      f += walls;
      w += 6;
    }
    if (this.packing) {
      this.packSegment(w, words + wordCount, words + wordCount);
      this.packSegment(f, size, size);
    }
    return this.packing && floatCount === size - floats && this.packedTop < size
      ? this.packedTop
      : 0;
  }

  private packSegment(from: number, to: number, end: number): void {
    if (!this.packing) return;
    if (from > to || to > end) {
      this.packing = false;
      return;
    }
    const length = to - from;
    if (length === 0) return;
    if (length >= SHARED_SEGMENT) {
      this.packed[this.packedTop++] =
        -this.shared.intern(this.probe, this.probeBits, from, length) - 1;
      this.literalAt = -1;
      return;
    }
    if (this.literalAt < 0) {
      this.literalAt = this.packedTop++;
      this.packed[this.literalAt] = 0;
    }
    for (let i = from; i < to; i++) this.packed[this.packedTop++] = this.probe[i] ?? 0;
    this.packed[this.literalAt] = (this.packed[this.literalAt] ?? 0) + length;
  }

  private roomProbe(size: number): void {
    if (this.probe.length >= size) return;
    this.probe = new Float64Array(Math.max(size, this.probe.length * 2));
    this.probeBits = new Uint32Array(this.probe.buffer);
  }

  private setBulkKey(
    set: number,
    by: number,
    values: Float64Array,
    at: number,
    stride: number,
  ): void {
    const key = this.bulkKey;
    key[0] = set;
    key[1] = by;
    key[2] = values[at] ?? Number.NaN;
    key[3] = values[at + (stride === 6 ? 2 : 1)] ?? Number.NaN;
    key[4] = values[at + (stride === 6 ? 3 : 2)] ?? Number.NaN;
    key[5] = values[at + (stride === 6 ? 5 : 3)] ?? Number.NaN;
  }

  private bulkHash(): number {
    let hash = 0x811c9dc5 | 0;
    const bits = this.bulkKeyBits;
    for (let i = 0; i < bits.length; i++) hash = Math.imul(hash ^ (bits[i] ?? 0), 0x01000193);
    hash ^= hash >>> 16;
    hash = Math.imul(hash, 0x85ebca6b);
    hash ^= hash >>> 13;
    hash = Math.imul(hash, 0xc2b2ae35);
    hash ^= hash >>> 16;
    return hash;
  }

  private clearBulk(): void {
    this.bulkSlots.fill(-1);
    this.bulkCount = 0;
  }

  private findBulk(): number {
    if (this.bulkSlots.length === 0) return -1;
    const mask = this.bulkSlots.length - 1;
    let slot = this.bulkHash() & mask;
    const bits = this.bulkKeyStoreBits;
    const key = this.bulkKeyBits;
    for (;;) {
      const record = this.bulkSlots[slot] ?? -1;
      if (record < 0) return -1;
      const at = record * key.length;
      let same = true;
      for (let i = 0; i < key.length; i++) {
        if (bits[at + i] !== key[i]) {
          same = false;
          break;
        }
      }
      if (same) return record;
      slot = (slot + 1) & mask;
    }
  }

  private indexCover(entry: number): void {
    const from = this.entryInput[entry] ?? 0;
    const op = this.inputs[from + 2];
    if ((op !== EACH && op !== BOXES) || this.entryStatus[entry] !== 0) return;
    const stride = op === BOXES ? 6 : 4;
    const count = this.inputs[from + 3] ?? 0;
    const out = this.entryOut[entry] ?? 0;
    const available = (this.entryOutLength[entry] ?? 0) * 8;
    for (let k = 0; k < count && k < available; k++) {
      this.setBulkKey(
        this.inputs[from + 1] ?? 0,
        this.inputs[from + 4] ?? 0,
        this.inputs,
        from + 6 + k * stride,
        stride,
      );
      if (this.findBulk() >= 0) continue;
      if (this.bulkCount >= BULK_LIMIT) this.clearBulk();
      if (this.bulkCount === this.bulkAnswers.length) {
        const capacity = Math.max(1024, this.bulkAnswers.length * 2);
        const keys = new Float64Array(capacity * this.bulkKey.length);
        const answers = new Uint8Array(capacity);
        keys.set(this.bulkKeys);
        answers.set(this.bulkAnswers);
        this.bulkKeys = keys;
        this.bulkKeyStoreBits = new Uint32Array(keys.buffer);
        this.bulkAnswers = answers;
      }
      if ((this.bulkCount + 1) * 2 > this.bulkSlots.length) {
        this.bulkSlots = new Int32Array(Math.max(2048, this.bulkSlots.length * 2)).fill(-1);
        const mask = this.bulkSlots.length - 1;
        for (let r = 0; r < this.bulkCount; r++) {
          for (let i = 0; i < this.bulkKeyBits.length; i++)
            this.bulkKeyBits[i] = this.bulkKeyStoreBits[r * this.bulkKeyBits.length + i] ?? 0;
          let slot = this.bulkHash() & mask;
          while (this.bulkSlots[slot] !== -1) slot = (slot + 1) & mask;
          this.bulkSlots[slot] = r;
        }
        this.setBulkKey(
          this.inputs[from + 1] ?? 0,
          this.inputs[from + 4] ?? 0,
          this.inputs,
          from + 6 + k * stride,
          stride,
        );
      }
      const record = this.bulkCount++;
      for (let i = 0; i < this.bulkKeyBits.length; i++)
        this.bulkKeyStoreBits[record * this.bulkKeyBits.length + i] = this.bulkKeyBits[i] ?? 0;
      this.bulkAnswers[record] = this.outputBytes[out * 8 + k] ?? 0;
      const mask = this.bulkSlots.length - 1;
      let slot = this.bulkHash() & mask;
      while (this.bulkSlots[slot] !== -1) slot = (slot + 1) & mask;
      this.bulkSlots[slot] = record;
    }
  }

  private hash(size: number): number {
    return hashWords(this.probeBits, 0, size);
  }

  private find(size: number): number {
    const hash = this.hash(size);
    const mask = this.slots.length - 1;
    let entry = this.slots[hash & mask] ?? -1;
    while (entry >= 0) {
      if (this.entryHash[entry] === hash && this.entryInputLength[entry] === size) {
        const from = this.entryInput[entry] ?? 0;
        let same = true;
        for (let i = 0; i < size * 2; i++) {
          if (this.inputBits[from * 2 + i] !== this.probeBits[i]) {
            same = false;
            break;
          }
        }
        if (same) {
          this.entryAskedAt[entry] = this.landings;
          return entry;
        }
      }
      entry = this.nextEntry[entry] ?? -1;
    }
    return -1;
  }

  private insert(size: number): number {
    if (this.entries >= this.entryLimit && !this.owing) {
      this.dropUnasked();
      if (
        this.shared.compact(
          this.inputs,
          this.entryInput,
          this.entryInputLength,
          this.entries,
          this.probe,
          size,
        )
      ) {
        this.slots.fill(-1);
        for (let entry = 0; entry < this.entries; entry++) {
          this.entryHash[entry] = hashWords(
            this.inputBits,
            this.entryInput[entry] ?? 0,
            this.entryInputLength[entry] ?? 0,
          );
          this.linkEntry(entry);
        }
      }
    }
    if (this.entries === this.entryHash.length) this.growEntries();
    if ((this.entries + 1) * 2 > this.slots.length) this.growSlots();
    if (this.inputTop + size > this.inputs.length) {
      const grown = new Float64Array(
        Math.max(grownLength(this.inputs.length), this.inputTop + size),
      );
      grown.set(this.inputs);
      this.inputs = grown;
      this.inputBits = new Uint32Array(grown.buffer);
    }
    const entry = this.entries++;
    const hash = this.hash(size);
    for (let i = 0; i < size; i++) this.inputs[this.inputTop + i] = this.probe[i] ?? 0;
    this.entryInput[entry] = this.inputTop;
    this.entryInputLength[entry] = size;
    this.entryState[entry] = PENDING;
    this.entryAwaited[entry] = 0;
    this.entryHash[entry] = hash;
    this.entryAskedAt[entry] = this.landings;
    this.inputTop += size;
    this.linkEntry(entry);
    this.waitingAnswers++;
    return entry;
  }

  private linkEntry(entry: number): void {
    const slot = (this.entryHash[entry] ?? 0) & (this.slots.length - 1);
    this.nextEntry[entry] = this.slots[slot] ?? -1;
    this.slots[slot] = entry;
  }

  private dropUnasked(): void {
    const outputs = new Float64Array(this.outputs.length);
    const entries = this.entries;
    const keptSince = this.landings - 1;
    this.slots.fill(-1);
    this.entries = 0;
    this.inputTop = 0;
    this.outputTop = 0;
    for (let entry = 0; entry < entries; entry++) {
      const askedAt = this.entryAskedAt[entry] ?? 0;
      if (askedAt < keptSince) continue;
      const kept = this.entries++;
      const input = this.entryInput[entry] ?? 0;
      const inputLength = this.entryInputLength[entry] ?? 0;
      const out = this.entryOut[entry] ?? 0;
      const outLength = this.entryOutLength[entry] ?? 0;
      this.inputs.copyWithin(this.inputTop, input, input + inputLength);
      outputs.set(this.outputs.subarray(out, out + outLength), this.outputTop);
      this.entryInput[kept] = this.inputTop;
      this.entryInputLength[kept] = inputLength;
      this.entryOut[kept] = this.outputTop;
      this.entryOutLength[kept] = outLength;
      this.entryHash[kept] = this.entryHash[entry] ?? 0;
      this.entryStatus[kept] = this.entryStatus[entry] ?? 0;
      this.entryAskedAt[kept] = askedAt;
      this.inputTop += inputLength;
      this.outputTop += outLength;
      this.linkEntry(kept);
    }
    this.outputs = outputs;
    this.outputBytes = new Uint8Array(outputs.buffer);
    this.entryLimit = Math.max(FEWEST_KEPT_ENTRIES, this.entries * 2);
  }

  private growEntries(): void {
    const size = grownLength(this.entryHash.length);
    const grow32 = (from: Int32Array): Int32Array<ArrayBuffer> => {
      const to = new Int32Array(size);
      to.set(from);
      return to;
    };
    this.nextEntry = grow32(this.nextEntry);
    this.entryHash = grow32(this.entryHash);
    this.entryStatus = grow32(this.entryStatus);
    this.entryInput = grow32(this.entryInput);
    this.entryInputLength = grow32(this.entryInputLength);
    this.entryOut = grow32(this.entryOut);
    this.entryOutLength = grow32(this.entryOutLength);
    this.entryAskedAt = grow32(this.entryAskedAt);
    const state = new Uint8Array(size);
    state.set(this.entryState);
    this.entryState = state;
    const awaited = new Uint8Array(size);
    awaited.set(this.entryAwaited);
    this.entryAwaited = awaited;
  }

  private growSlots(): void {
    this.slots = new Int32Array(this.slots.length * 2).fill(-1);
    for (let entry = 0; entry < this.entries; entry++) this.linkEntry(entry);
  }

  private queueCover(
    entry: number,
    set: number,
    edges: Float64Array,
    op: number,
    count: number,
    by: number,
    length: number,
  ): void {
    if (!this.sentSets.has(set)) {
      this.sentSets.add(set);
      this.setEdges.set(set, edges.slice());
      this.owedSets.push(set);
    }
    const need = this.batchCoverTop + COVER_HEADER + length;
    if (this.batchCovers.length < need) {
      const grown = new Float64Array(Math.max(this.batchCovers.length * 2, need));
      grown.set(this.batchCovers);
      this.batchCovers = grown;
    }
    const batch = this.batchCovers;
    let at = this.batchCoverTop;
    batch[at++] = set;
    batch[at++] = op;
    batch[at++] = count;
    batch[at++] = by;
    batch[at++] = length;
    for (let i = 0; i < length; i++) batch[at++] = this.probe[6 + i] ?? Number.NaN;
    this.batchCoverTop = at;
    this.batchCoverEntries.push(entry);
  }

  private queueTrack(
    entry: number,
    words: Uint32Array,
    wordCount: number,
    floats: Float64Array,
    floatCount: number,
  ): void {
    const t = this.batchTrackEntries.length;
    if (this.batchTrackWordStarts.length < t + 2) {
      const wordStarts = new Uint32Array(this.batchTrackWordStarts.length * 2);
      const floatStarts = new Uint32Array(this.batchTrackFloatStarts.length * 2);
      wordStarts.set(this.batchTrackWordStarts);
      floatStarts.set(this.batchTrackFloatStarts);
      this.batchTrackWordStarts = wordStarts;
      this.batchTrackFloatStarts = floatStarts;
    }
    if (this.batchTrackWords.length < this.batchTrackWordTop + wordCount) {
      const grown = new Uint32Array(
        Math.max(this.batchTrackWords.length * 2, this.batchTrackWordTop + wordCount),
      );
      grown.set(this.batchTrackWords);
      this.batchTrackWords = grown;
    }
    if (this.batchTrackFloats.length < this.batchTrackFloatTop + floatCount) {
      const grown = new Float64Array(
        Math.max(this.batchTrackFloats.length * 2, this.batchTrackFloatTop + floatCount),
      );
      grown.set(this.batchTrackFloats);
      this.batchTrackFloats = grown;
    }
    this.batchTrackWordStarts[t] = this.batchTrackWordTop;
    this.batchTrackFloatStarts[t] = this.batchTrackFloatTop;
    for (let i = 0; i < wordCount; i++)
      this.batchTrackWords[this.batchTrackWordTop++] = words[i] ?? 0;
    for (let i = 0; i < floatCount; i++)
      this.batchTrackFloats[this.batchTrackFloatTop++] = floats[i] ?? Number.NaN;
    this.batchTrackWordStarts[t + 1] = this.batchTrackWordTop;
    this.batchTrackFloatStarts[t + 1] = this.batchTrackFloatTop;
    this.batchTrackEntries.push(entry);
  }

  private queueFlush(): void {
    if (this.flushQueued) return;
    this.flushQueued = true;
    queueMicrotask(() => {
      this.flushQueued = false;
      this.flush();
    });
  }

  private flush(): void {
    const covers = this.batchCoverEntries.length;
    const tracks = this.batchTrackEntries.length;
    if (this.link.coverageState() === "missing") {
      if (this.owing) this.forget();
      return;
    }
    if (covers === 0 && tracks === 0) return;
    if (this.link.coverageState() === "waiting") return;
    const sets = this.owedSets.length;
    const setIds = new Uint32Array(sets);
    const setStarts = new Uint32Array(sets + 1);
    let edgeCount = 0;
    for (let s = 0; s < sets; s++) {
      const id = this.owedSets[s] ?? 0;
      setIds[s] = id;
      setStarts[s] = edgeCount;
      edgeCount += this.setEdges.get(id)?.length ?? 0;
    }
    setStarts[sets] = edgeCount;
    const setEdges = new Float64Array(edgeCount);
    for (let s = 0; s < sets; s++) {
      const edges = this.setEdges.get(setIds[s] ?? 0);
      if (edges) setEdges.set(edges, setStarts[s] ?? 0);
    }
    const ticket = this.nextTicket++;
    const flight: Flight = {
      covers: this.batchCoverEntries.slice(),
      tracks: this.batchTrackEntries.slice(),
      epoch: this.epoch,
      immediate: this.link.coverageAnswersNow(),
    };
    this.flights.set(ticket, flight);
    const call: CoverageCall = {
      op: "planCoverage",
      ticket,
      setIds,
      setEdges,
      setStarts,
      covers: this.batchCovers.slice(0, this.batchCoverTop),
      trackWords: this.batchTrackWords.slice(0, this.batchTrackWordTop),
      trackWordStarts: this.batchTrackWordStarts.slice(0, tracks + 1),
      trackFloats: this.batchTrackFloats.slice(0, this.batchTrackFloatTop),
      trackFloatStarts: this.batchTrackFloatStarts.slice(0, tracks + 1),
    };
    this.owedSets.length = 0;
    this.batchCoverTop = 0;
    this.batchCoverEntries.length = 0;
    this.batchTrackWordTop = 0;
    this.batchTrackFloatTop = 0;
    this.batchTrackEntries.length = 0;
    if (this.batchCovers.length > KEPT_BATCH_WORDS) this.batchCovers = new Float64Array(512);
    if (this.batchTrackWords.length > KEPT_BATCH_WORDS) this.batchTrackWords = new Uint32Array(256);
    if (this.batchTrackFloats.length > KEPT_BATCH_WORDS)
      this.batchTrackFloats = new Float64Array(256);
    if (this.batchTrackWordStarts.length > KEPT_BATCH_WORDS) {
      this.batchTrackWordStarts = new Uint32Array(16);
      this.batchTrackFloatStarts = new Uint32Array(16);
    }
    this.link.sendCoverage(call);
    if (flight.immediate && this.flights.has(ticket)) flight.immediate = false;
  }
}

function coverageBytes(data: CoverageData): number {
  let bytes = 0;
  for (const value of [...Object.values(data), ...Object.values(data.shared)]) {
    if (ArrayBuffer.isView(value)) bytes += value.byteLength;
  }
  return bytes;
}

interface Flight {
  readonly covers: ReadonlyArray<number>;
  readonly tracks: ReadonlyArray<number>;
  readonly epoch: number;
  immediate: boolean;
}
