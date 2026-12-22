import type { LayoutKernel } from "./layout-kernel.ts";

const LOAD = 0;
const PIECES = 1;
const OVERHANGS = 2;
const FITS_EXACTLY = 3;
const HELD = 4;
const HELD_FOOTING = 5;
const REPORT = 6;
const REPORT_UNGROWN = 7;
const EACH = 8;
const RECT_FLOATS = 4;
const KEEP_SETS = 8;

export const HELD_UNSETTLED = 1;
export const HELD_OFF = 2;
export const HELD_OVER = 3;
export interface CoverSet {
  readonly surfaceEdges: Float64Array;
}

const setIds = new WeakMap<Float64Array, number>();
const resident = new Uint32Array(KEEP_SETS);
let residentCount = 0;
let nextSlot = 0;
let nextSet = 1;
let engine: LayoutKernel | null = null;
let staged = 0;

export class CoverageEngineMissing extends Error {
  constructor() {
    super("the layout engine isn't installed, so nothing can be checked against the tables");
    this.name = "CoverageEngineMissing";
  }
}

export function bindCoverage(kernel: LayoutKernel): void {
  engine ??= kernel;
}

function coverageEngine(): LayoutKernel {
  if (engine === null) throw new CoverageEngineMissing();
  return engine;
}

function setOf(set: CoverSet): number {
  const known = setIds.get(set.surfaceEdges);
  if (known !== undefined) return known;
  const id = nextSet++;
  setIds.set(set.surfaceEdges, id);
  return id;
}

function remember(id: number): void {
  if (residentCount < KEEP_SETS) {
    resident[residentCount++] = id;
    return;
  }
  resident[nextSlot] = id;
  nextSlot = (nextSlot + 1) % KEEP_SETS;
}

function isResident(id: number): boolean {
  for (let i = 0; i < residentCount; i++) if (resident[i] === id) return true;
  return false;
}

export function stageSubjects(set: CoverSet, count: number): number {
  const kernel = coverageEngine();
  const id = setOf(set);
  if (!isResident(id)) {
    const edges = set.surfaceEdges;
    const at = kernel.coverStage(edges.length);
    const floats = kernel.coverFloats();
    for (let i = 0; i < edges.length; i++) floats[at + i] = edges[i] ?? Number.NaN;
    kernel.cover(LOAD, id, edges.length / RECT_FLOATS, 0);
    remember(id);
  }
  staged = kernel.coverStage(count * RECT_FLOATS);
  return staged;
}

export function coverFloats(): Float64Array {
  return coverageEngine().coverFloats();
}

export function stagedAt(): number {
  return staged;
}

function call(set: CoverSet, op: number, count: number, by: number): number {
  const kernel = coverageEngine();
  const status = kernel.cover(op, setOf(set), count, by);
  staged = kernel.coverStage(0);
  return status;
}

export function coverPieces(set: CoverSet, by: number): number {
  return call(set, PIECES, 1, by);
}

export function coverOverhangs(set: CoverSet, count: number, by: number): boolean {
  return call(set, OVERHANGS, count, by) === 1;
}

export function coverFitsExactly(set: CoverSet, by: number): boolean {
  return call(set, FITS_EXACTLY, 1, by) === 1;
}

export function coverHeld(set: CoverSet, count: number, by: number, footing: boolean): number {
  return call(set, footing ? HELD_FOOTING : HELD, count, by);
}

export function coverEach(set: CoverSet, count: number, by: number): void {
  call(set, EACH, count, by);
}

export function coverReport(
  set: CoverSet,
  count: number,
  by: number,
  growAllowed: boolean,
): boolean {
  return call(set, growAllowed ? REPORT : REPORT_UNGROWN, count, by) === 1;
}
