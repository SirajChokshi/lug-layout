import type { KernelKit, LayoutKernel } from "./layout-kernel.ts";

export const TRACK_DRAG_FOLLOW = 0;
export const TRACK_DRAG_STUDLESS = 1;
export const TRACK_DRAG_BLOCKER = 3;
export const TRACK_DRAG_COVERING = 4;
export const TRACK_DRAG_PROJECT = 5;
export const TRACK_DRAG_GOAL = 1;
export const TRACK_DRAG_CLEARS = 2;
export const TRACK_DRAG_BOX = 4;
export const TRACK_DRAG_BESIDE = 8;
export const TRACK_DRAG_DONE = 0;
export const TRACK_DRAG_SUPPORT = 3;
export const TRACK_DRAG_CLEAR = 5;

const INITIAL_WORDS = 256;
const INITIAL_FLOATS = 512;

export class TrackDrag {
  private words = new Uint32Array(INITIAL_WORDS);
  private floats = new Float64Array(INITIAL_FLOATS);
  private readonly pair = new Float64Array(1);
  private readonly pairWords = new Uint32Array(this.pair.buffer);
  private readonly kits = new WeakMap<object, number>();
  private readonly kitsReleased: FinalizationRegistry<number>;
  private readonly clearancesReleased: FinalizationRegistry<number>;
  private readonly one: Float64Array[] = [new Float64Array(0)];

  constructor(private readonly kernel: LayoutKernel) {
    this.kitsReleased = new FinalizationRegistry<number>((handle) =>
      this.kernel.trackKitDrop(handle),
    );
    this.clearancesReleased = new FinalizationRegistry<number>((handle) =>
      this.kernel.clearanceDrop(handle),
    );
  }

  clearanceNew(owner: object): number {
    const handle = this.kernel.clearanceNew();
    this.clearancesReleased.register(owner, handle);
    return handle;
  }

  clearanceTruncate(handle: number, count: number): void {
    this.kernel.clearanceTruncate(handle, count);
  }

  clearanceAdd(handle: number, outline: Float64Array): void {
    this.one[0] = outline;
    this.kernel.clearanceAdd(handle, this.one);
  }

  clearanceAddMany(handle: number, outlines: ReadonlyArray<Float64Array>): void {
    this.kernel.clearanceAdd(handle, outlines);
  }

  kit(owner: object, kit: () => KernelKit): number {
    const known = this.kits.get(owner);
    if (known !== undefined) return known;
    const handle = this.kernel.trackKitNew(kit());
    this.kits.set(owner, handle);
    this.kitsReleased.register(owner, handle);
    return handle;
  }

  wordSpace(count: number): Uint32Array {
    if (this.words.length < count)
      this.words = new Uint32Array(Math.max(count, this.words.length * 2));
    return this.words;
  }

  floatSpace(count: number): Float64Array {
    if (this.floats.length < count)
      this.floats = new Float64Array(Math.max(count, this.floats.length * 2));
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
    return this.kernel.trackDrag(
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
    return this.kernel.trackDragBlocker(
      clearance,
      joinedIn,
      heading,
      this.words,
      wordCount,
      this.floats,
      floatCount,
    );
  }

  step(handle: number): number {
    return this.kernel.trackDragStep(handle);
  }

  answer(handle: number, yes: boolean, skips: Int32Array, skipCount: number): void {
    this.kernel.trackDragAnswer(handle, yes, skips, skipCount);
  }

  drop(handle: number): void {
    this.kernel.closureDrop(handle);
  }

  out(): Int32Array {
    return this.kernel.trackOut();
  }

  floatAt(out: Int32Array, at: number): number {
    this.pairWords[0] = out[at] ?? 0;
    this.pairWords[1] = out[at + 1] ?? 0;
    return this.pair[0] ?? 0;
  }
}

const installed: { drag: TrackDrag | null } = { drag: null };
const drags = new WeakMap<LayoutKernel, TrackDrag>();

export function installTrackDrag(kernel: LayoutKernel): void {
  const drag = new TrackDrag(kernel);
  drags.set(kernel, drag);
  installed.drag ??= drag;
}

export function trackDragOf(kernel: LayoutKernel): TrackDrag {
  const drag = drags.get(kernel);
  if (drag === undefined) throw new Error("the layout engine didn't load");
  return drag;
}

export function useTrackDrag(drag: TrackDrag): void {
  installed.drag = drag;
}

export function trackDrag(): TrackDrag {
  const drag = installed.drag;
  if (drag === null) throw new Error("the layout engine didn't load");
  return drag;
}
