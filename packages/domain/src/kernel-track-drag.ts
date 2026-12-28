import type {
  ClearsModel,
  ClosureKernel,
  KernelDescent,
  KernelDescentPlan,
  KernelKit,
  LayoutKernel,
} from "./layout-kernel.ts";

export const TRACK_DRAG_FOLLOW = 0;
export const TRACK_DRAG_STUDLESS = 1;
export const TRACK_DRAG_JOIN = 2;
export const TRACK_DRAG_BLOCKER = 3;
export const TRACK_DRAG_COVERS = 4;
export const TRACK_DRAG_PROJECT = 5;
export const TRACK_DRAG_RAMP_KIT = 6;
export const TRACK_DRAG_RAMP_BAND = 7;
export const TRACK_DRAG_RAMP_DRAG = 8;
export const TRACK_DRAG_RAMP_REST = 9;
export const TRACK_DRAG_RAMP_END = 10;
export const TRACK_DRAG_SHORT_CROSSING_APPROACH = 11;
const SHORT_CROSSING_APPROACH_FLOATS = 9;
export const TRACK_DRAG_GOAL = 1;
export const TRACK_DRAG_CLEARS = 2;
export const TRACK_DRAG_BOX = 4;
export const TRACK_DRAG_BESIDE = 8;
export const TRACK_DRAG_DONE = 16;
export const TRACK_DRAG_SUPPORT = 17;
export const TRACK_DRAG_CLEAR = 18;

export function keepsDragJob(op: number): boolean {
  return op === TRACK_DRAG_FOLLOW || op === TRACK_DRAG_STUDLESS || op === TRACK_DRAG_JOIN;
}

export function askedFrame<Frame>(frames: ReadonlyArray<Frame>, index: number): Frame {
  const frame = frames[index];
  if (frame === undefined) throw new Error(`the layout module asked about frame ${index}`);
  return frame;
}

interface DragSkips {
  readonly ids: Int32Array;
  readonly length: number;
  clear(): void;
}

const INITIAL_WORDS = 256;
const INITIAL_FLOATS = 512;

const seamKits = new WeakMap<object, (kit: number) => void>();

export function bindSeamKit(owner: object, bind: (kit: number) => void): void {
  seamKits.set(owner, bind);
}

export class TrackDrag {
  private words = new Uint32Array(INITIAL_WORDS);
  private floats = new Float64Array(INITIAL_FLOATS);
  private readonly pair = new Float64Array(1);
  private readonly pairWords = new Uint32Array(this.pair.buffer);
  private readonly kits = new WeakMap<object, number>();
  private readonly kitsReleased: FinalizationRegistry<number>;
  private readonly clearancesReleased: FinalizationRegistry<number>;

  constructor(readonly kernel: ClosureKernel | LayoutKernel) {
    this.kitsReleased = new FinalizationRegistry<number>((handle) => {
      if (!("answers" in this.kernel) || this.kernel.answers()) this.kernel.trackKitDrop(handle);
    });
    this.clearancesReleased = new FinalizationRegistry<number>((handle) => {
      if (!("answers" in this.kernel) || this.kernel.answers()) this.kernel.clearanceDrop(handle);
    });
  }

  private get layout(): LayoutKernel {
    const kernel = this.kernel;
    if (!("trackDrag" in kernel)) throw new Error("track drag needs the layout module");
    return kernel;
  }

  clearanceNew(owner: object): number {
    const handle = this.kernel.clearanceNew();
    this.clearancesReleased.register(owner, handle);
    return handle;
  }

  clearanceTruncate(handle: number, count: number): void {
    this.kernel.clearanceTruncate(handle, count);
  }

  clearanceFill(handle: number, outlines: ReadonlyArray<Float64Array>): void {
    this.kernel.clearanceAdd(handle, outlines);
  }

  clearanceAdd(handle: number, outline: Float64Array): void {
    const kernel = this.kernel;
    if ("trackClearanceAppend" in kernel) kernel.trackClearanceAppend(handle, outline);
    else kernel.clearanceAdd(handle, [outline]);
  }

  kit(owner: object, kit: () => KernelKit): number {
    const known = this.kits.get(owner);
    if (known !== undefined) {
      seamKits.get(owner)?.(known);
      return known;
    }
    const handle = this.kernel.trackKitNew(kit());
    this.kits.set(owner, handle);
    seamKits.get(owner)?.(handle);
    this.kitsReleased.register(owner, handle);
    return handle;
  }

  private readonly entries = new WeakMap<object, Float64Array<ArrayBuffer>>();

  kitEntries(owner: object, build: () => number[]): Float64Array<ArrayBuffer> {
    let known = this.entries.get(owner);
    if (known === undefined) {
      known = Float64Array.from(build());
      this.entries.set(owner, known);
    }
    return known;
  }

  wordSpace(count: number): Uint32Array {
    if (this.words.length < count)
      this.words = new Uint32Array(Math.max(count, this.words.length * 2));
    return this.words;
  }

  floatSpace(count: number): Float64Array {
    if (this.floats.length < count) this.floats = new Float64Array(count * 2);
    return this.floats;
  }

  call(
    op: number,
    kit: number,
    clearance: number,
    studlessTops: number,
    startHeading: number,
    finalHeading: number,
    startOwner: number,
    goalOwner: number,
    wordCount: number,
    floatCount: number,
  ): number {
    return this.layout.trackDrag(
      op,
      kit,
      clearance,
      studlessTops,
      startHeading,
      finalHeading,
      startOwner,
      goalOwner,
      this.words,
      wordCount,
      this.floats,
      floatCount,
    );
  }

  blocker(
    clearance: number,
    joinedIn: number,
    heading: number,
    wordCount: number,
    floatCount: number,
  ): number {
    return this.layout.trackDragBlocker(
      clearance,
      joinedIn,
      heading,
      this.words,
      wordCount,
      this.floats,
      floatCount,
    );
  }

  descent(descent: KernelDescent): KernelDescentPlan | null {
    return this.layout.trackDescent(descent);
  }

  step(handle: number): number {
    return this.layout.trackDragStep(handle);
  }

  drop(handle: number): void {
    this.kernel.closureDrop(handle);
  }

  stepPastClears<Frame, Skips extends DragSkips>(
    handle: number,
    frames: ReadonlyArray<Frame>,
    clears: ClearsModel<Frame, Skips> | null | undefined,
    skips: Skips,
  ): number {
    for (;;) {
      const status = this.step(handle);
      if (status !== TRACK_DRAG_CLEAR || !clears) return status;
      const out = this.out();
      skips.clear();
      const yes = clears(
        out[0] ?? NO_OBSTACLE,
        askedFrame(frames, out[1] ?? 0),
        this.floatAt(out, 3),
        this.floatAt(out, 5),
        out[2] ?? 0,
        skips,
      );
      this.kernel.closureAnswer(handle, yes, skips);
    }
  }

  query(
    op: number,
    clearance: number,
    studlessTops: number,
    floatA: number,
    floatB: number,
    floatCount: number,
  ): number {
    return this.layout.trackDragQuery(
      op,
      clearance,
      studlessTops,
      floatA,
      floatB,
      this.floats,
      floatCount,
    );
  }

  project(
    query: Float64Array,
    stroke: { readonly points: number; copyInto(out: Float64Array, at: number): void },
    out: Float64Array,
  ): void {
    const length = 5 + 3 * stroke.points;
    const floats = this.floatSpace(length);
    for (let k = 2; k < 5; k++) floats[k] = query[k] ?? 0;
    stroke.copyInto(floats, 5);
    this.query(TRACK_DRAG_PROJECT, 0, 0, query[0] ?? 0, query[1] ?? 0, length);
    for (let k = 0; k < 3; k++) out[k] = this.outFloat(2 * k);
  }

  shortCrossingApproach(
    stroke: { readonly points: number; copyInto(out: Float64Array, at: number): void },
    crossing: readonly [number, number, number, number, number, number, number, number, number],
  ): { readonly x: number; readonly z: number } | "out-of-reach" | null {
    const length = SHORT_CROSSING_APPROACH_FLOATS + 3 * stroke.points;
    const floats = this.floatSpace(length);
    floats.set(crossing, 0);
    stroke.copyInto(floats, SHORT_CROSSING_APPROACH_FLOATS);
    this.query(TRACK_DRAG_SHORT_CROSSING_APPROACH, 0, 0, crossing[0], crossing[1], length);
    const status = this.outFloat(0);
    if (status === 2) return "out-of-reach";
    return status === 1 ? { x: this.outFloat(2), z: this.outFloat(4) } : null;
  }

  outWord(at: number): number {
    return this.layout.trackDragInts()[this.layout.trackDragStart() + at] ?? 0;
  }

  outFloat(at: number): number {
    const out = this.layout.trackDragInts();
    const start = this.layout.trackDragStart() + at;
    this.pairWords[0] = out[start] ?? 0;
    this.pairWords[1] = out[start + 1] ?? 0;
    return this.pair[0] ?? 0;
  }

  private readonly followedDone: {
    count: number;
    progressLdu: Float64Array;
    blocked: number;
    blocker: number;
    joined: boolean;
  }[] = [];
  private followedAt = 0;

  followed(status: number, out: Int32Array) {
    if (status !== TRACK_DRAG_DONE) throw new Error(`the layout module answered ${status}`);
    const count = out[0] ?? 0;
    this.followedAt = (this.followedAt + 1) % FOLLOWED_RUNS;
    let done = this.followedDone[this.followedAt];
    if (done === undefined) {
      done = {
        count,
        progressLdu: new Float64Array(count + 1),
        blocked: -1,
        blocker: -1,
        joined: false,
      };
      this.followedDone[this.followedAt] = done;
    }
    done.count = count;
    if (done.progressLdu.length !== count + 1) done.progressLdu = new Float64Array(count + 1);
    const progressLdu = done.progressLdu;
    for (let i = 0; i <= count; i++) progressLdu[i] = this.floatAt(out, 4 + count + 2 * i);
    done.blocked = out[1] ?? -1;
    done.blocker = out[2] ?? -1;
    done.joined = out[3] === 1;
    return done;
  }

  poseNumbers(position: ArrayLike<bigint | number>): Float64Array {
    let known = poseNumbers.get(position);
    if (known === undefined) {
      known = new Float64Array(8);
      for (let k = 0; k < 8; k++) known[k] = Number(position[k] ?? 0);
      poseNumbers.set(position, known);
    }
    return known;
  }

  private readonly runs: {
    moves: ReadonlyArray<unknown>;
    progressLdu: Float64Array;
    blocked: unknown;
    blocker: number;
    joined: boolean;
  }[] = [];
  private runAt = 0;

  followedRun<Move>(): {
    moves: ReadonlyArray<Move>;
    progressLdu: Float64Array;
    blocked: Move | null;
    blocker: number;
    joined: boolean;
  } {
    this.runAt = (this.runAt + 1) % FOLLOWED_RUNS;
    let run = this.runs[this.runAt];
    if (run === undefined) {
      run = {
        moves: [],
        progressLdu: new Float64Array(0),
        blocked: null,
        blocker: -1,
        joined: false,
      };
      this.runs[this.runAt] = run;
    }
    return run as never;
  }

  scanned(status: number, out: Int32Array) {
    if (status !== TRACK_DRAG_DONE) throw new Error(`the layout module answered ${status}`);
    return { supportedPieces: out[0] ?? 0, blocker: out[1] ?? -1 };
  }

  supportOffset(out: Int32Array): bigint[] {
    return Array.from({ length: 8 }, (_unused, k) => BigInt(this.floatAt(out, 2 + 2 * k)));
  }

  private outView: Int32Array = new Int32Array(0);
  private outBuffer: ArrayBufferLike = this.outView.buffer;
  private outStart = -1;

  out(): Int32Array {
    const ints = this.layout.trackDragInts();
    const start = this.layout.trackDragStart();
    if (ints.buffer !== this.outBuffer || start !== this.outStart) {
      this.outBuffer = ints.buffer;
      this.outStart = start;
      this.outView = ints.subarray(start);
    }
    return this.outView;
  }

  floatAt(out: Int32Array, at: number): number {
    this.pairWords[0] = out[at] ?? 0;
    this.pairWords[1] = out[at + 1] ?? 0;
    return this.pair[0] ?? 0;
  }
}

export function stageTrackCoefficients(
  out: Float64Array,
  at: number,
  value: ArrayLike<bigint | number>,
): void {
  for (let k = 0; k < 8; k++) out[at + k] = Number(value[k] ?? 0);
}

const poseNumbers = new WeakMap<object, Float64Array>();

const drags = new WeakMap<LayoutKernel, TrackDrag>();

export function installTrackDrag(kernel: LayoutKernel): void {
  drags.set(kernel, new TrackDrag(kernel));
}

export function trackDragOf(kernel: LayoutKernel): TrackDrag {
  const drag = drags.get(kernel);
  if (drag === undefined) throw new Error("the layout engine didn't load");
  return drag;
}

const NO_OBSTACLE = -1;
const FOLLOWED_RUNS = 8;
const BOX_FLOATS = 4;

export class ClearanceMirror {
  private engine: TrackDrag | null = null;
  private supply: (() => TrackDrag) | null = null;
  private bound = -1;
  private mirrored = 0;

  constructor(private readonly outlines: Float64Array[]) {}

  serveFrom(supply: () => TrackDrag): void {
    this.supply = supply;
  }

  bind(engine: TrackDrag): void {
    this.supply = null;
    if (this.engine === engine) return;
    this.bound = engine.clearanceNew(this);
    this.engine = engine;
    this.mirrored = 0;
  }

  boundStroke(stroke: { bind(engine: TrackDrag): void } | null): TrackDrag {
    if (this.engine === null) throw new Error("the layout engine didn't load");
    stroke?.bind(this.engine);
    return this.engine;
  }

  private current(): TrackDrag {
    if (this.supply !== null) this.bind(this.supply());
    if (this.engine === null) throw new Error("the layout engine didn't load");
    return this.engine;
  }

  handle(limit = this.outlines.length): number {
    const engine = this.current();
    const end = Math.min(limit, this.outlines.length);
    if (this.mirrored < end) {
      engine.clearanceFill(this.bound, this.outlines.slice(this.mirrored, end));
      this.mirrored = end;
    }
    return this.bound;
  }

  truncate(): void {
    if (this.engine !== null && this.mirrored > this.outlines.length) {
      this.engine.clearanceTruncate(this.bound, this.outlines.length);
      this.mirrored = this.outlines.length;
    }
  }

  added(outline: Float64Array): void {
    if (this.engine !== null && this.mirrored === this.outlines.length - 1) {
      this.engine.clearanceAdd(this.bound, outline);
      this.mirrored++;
    }
  }

  blocker(
    outline: Float64Array,
    box: Float64Array | null,
    boxAt: number,
    x: number,
    z: number,
    heading: number,
    joinedIn: ClearanceMirror,
    joined: ArrayLike<number>,
    skipped: ArrayLike<number>,
    skippedCount: number,
  ): number {
    const handle = this.handle();
    const engine = this.current();
    const beside = joinedIn !== this;
    if (beside && joinedIn.engine === null) joinedIn.bind(engine);
    const words = engine.wordSpace(3 + joined.length + skippedCount);
    words[0] = (box === null ? 0 : TRACK_DRAG_BOX) | (beside ? TRACK_DRAG_BESIDE : 0);
    words[1] = joined.length;
    words[2] = skippedCount;
    let w = 3;
    for (let i = 0; i < joined.length; i++) words[w++] = joined[i] ?? NO_OBSTACLE;
    for (let i = 0; i < skippedCount; i++) words[w++] = skipped[i] ?? NO_OBSTACLE;
    const floats = engine.floatSpace(2 + BOX_FLOATS + outline.length);
    floats[0] = x;
    floats[1] = z;
    let f = 2;
    if (box !== null) {
      for (let k = 0; k < BOX_FLOATS; k++) floats[f++] = box[boxAt + k] ?? 0;
    }
    for (let p = 0; p < outline.length; p++) floats[f + p] = outline[p] ?? 0;
    f += outline.length;
    return engine.blocker(handle, beside ? joinedIn.handle() : handle, heading, w, f);
  }

  covers(x: number, z: number): boolean {
    if (this.outlines.length === 0) return false;
    const floats = this.current().floatSpace(2);
    floats[0] = x;
    floats[1] = z;
    return this.askCovers(floats, 1).outWord(0) === 1;
  }

  coversEach(points: Float64Array, count: number, out: Uint8Array): void {
    if (count === 0 || this.outlines.length === 0) {
      out.fill(0, 0, count);
      return;
    }
    const floats = this.current().floatSpace(2 * count);
    for (let k = 0; k < 2 * count; k++) floats[k] = points[k] ?? 0;
    const engine = this.askCovers(floats, count);
    for (let k = 0; k < count; k++) out[k] = engine.outWord(k);
  }

  private askCovers(points: Float64Array, count: number): TrackDrag {
    const handle = this.handle();
    const engine = this.current();
    engine.query(TRACK_DRAG_COVERS, handle, handle, points[0] ?? 0, points[1] ?? 0, 2 * count);
    return engine;
  }
}
