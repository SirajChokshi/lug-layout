import type {
  CoverAnswer,
  CoverageRemote,
  EngineCall,
  EditorAnswer,
  RequiredTrackPlan,
} from "@brr/domain";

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
const PENDING = 0;
const READY = 1;
const INITIAL_SLOTS = 1024;
const FEWEST_KEPT_ENTRIES = 1 << 15;
const NO_TRACK = new Int32Array(1);
const OVERHANGS = 2;
const EACH = 8;
const BOXES = 9;
const BULK_LIMIT = 1 << 18;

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
    this.epoch++;
    this.slots.fill(-1);
    this.entries = 0;
    this.entryLimit = FEWEST_KEPT_ENTRIES;
    this.inputTop = 0;
    this.outputTop = 0;
    this.batchCoverTop = 0;
    this.batchCoverEntries.length = 0;
    this.batchTrackWordTop = 0;
    this.batchTrackFloatTop = 0;
    this.batchTrackEntries.length = 0;
    this.sentSets.clear();
    this.owedSets.length = 0;
    this.flights.clear();
    this.waitingAnswers = 0;
    this.awaited = 0;
    this.clearBulk();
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
    let entry = this.find(size);
    if (entry < 0) {
      entry = this.insert(size);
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
      const grown = new Float64Array(Math.max(this.outputs.length * 2, this.outputTop + span));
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
    let hash = 0x811c9dc5 | 0;
    const bits = this.probeBits;
    for (let i = 0; i < size * 2; i++) hash = Math.imul(hash ^ (bits[i] ?? 0), 0x01000193);
    return hash;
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
    if (this.entries >= this.entryLimit && !this.owing) this.dropUnasked();
    if (this.entries === this.entryHash.length) this.growEntries();
    if ((this.entries + 1) * 2 > this.slots.length) this.growSlots();
    if (this.inputTop + size > this.inputs.length) {
      const grown = new Float64Array(Math.max(this.inputs.length * 2, this.inputTop + size));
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
    const size = this.entryHash.length * 2;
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
    this.link.sendCoverage(call);
    if (flight.immediate && this.flights.has(ticket)) flight.immediate = false;
  }
}

interface Flight {
  readonly covers: ReadonlyArray<number>;
  readonly tracks: ReadonlyArray<number>;
  readonly epoch: number;
  immediate: boolean;
}
