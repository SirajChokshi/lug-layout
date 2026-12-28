import {
  EDGE_AXIS,
  EDGE_FROM,
  EDGE_LINE,
  EDGE_TO,
  SEAM_FLOATS,
  bindSeamKit,
  type KernelTableSeam,
  type KernelPlanOutline,
  type KernelSeamFrame,
  type KernelSeamOffset,
  type KitOutlines,
  type PlanRegionContext,
  type TrackMove,
} from "@brr/domain";
import type { Pose16 } from "@brr/math";
import type { LayoutTrackEngine } from "../layout/layout-link.ts";

export class SeamClearRuns {
  private regions: ReadonlyArray<PlanRegionContext> = [];
  private seams: ReadonlyArray<KernelTableSeam> = [];
  private sent: ReadonlyArray<KernelTableSeam> | null = null;
  private engineOf: LayoutTrackEngine | null = null;
  private readonly bound = new WeakMap<KitOutlines, number>();
  private readonly kits = new WeakMap<KitOutlines, number>();
  private widened = new WeakMap<KitOutlines, number>();
  private readonly staged = new WeakMap<KitOutlines, TrackMove[]>();
  private run = new Int32Array(64);
  private lastStart: Pose16 | null = null;
  private lastGoal: Pose16 | null = null;
  private readonly goalPose: { readonly position: Float64Array; heading: number } = {
    position: new Float64Array(8),
    heading: 0,
  };
  private lastPose: { readonly position: Float64Array; readonly heading: number } = {
    position: new Float64Array(8),
    heading: 0,
  };
  private changes = 0;

  constructor(private readonly engine: () => LayoutTrackEngine) {}

  get active(): boolean {
    return this.seams.length > 0;
  }

  get version(): number {
    return this.changes;
  }

  aim(regions: ReadonlyArray<PlanRegionContext>): boolean {
    if (regions === this.regions) return false;
    this.regions = regions;
    const seams: KernelTableSeam[] = [];
    for (const region of regions) {
      const edges = region.seams.edges;
      for (let e = 0; e + SEAM_FLOATS <= edges.length; e += SEAM_FLOATS) {
        seams.push({
          axis: edges[e + EDGE_AXIS] ?? 0,
          line: edges[e + EDGE_LINE] ?? Number.NaN,
          from: edges[e + EDGE_FROM] ?? Number.NaN,
          to: edges[e + EDGE_TO] ?? Number.NaN,
        });
      }
    }
    const changed = !sameSeams(this.seams, seams);
    this.seams = seams;
    if (changed) this.changes++;
    this.sync();
    return changed;
  }

  bind(outlines: KitOutlines, outlineOf: (move: TrackMove) => KernelPlanOutline): void {
    const frames = outlines.frames.map((frame) => seamFrame(frame.move, outlineOf(frame.move)));
    bindSeamKit(outlines, (kit) => {
      this.sync();
      if (this.bound.get(outlines) === kit) return;
      this.engine().trackSeamKitNew(kit, frames);
      this.bound.set(outlines, kit);
      this.kits.set(outlines, kit);
      this.staged.delete(outlines);
    });
  }

  clearPrefix(
    outlines: KitOutlines,
    outlineOf: (move: TrackMove) => KernelPlanOutline,
    start: Pose16,
    moves: ReadonlyArray<TrackMove>,
    goal: Pose16 | null = null,
    offset: KernelSeamOffset = ON_STUD_GRID,
  ): number {
    if (this.seams.length === 0 || moves.length === 0) return moves.length;
    this.sync();
    const engine = this.engine();
    let staged = this.staged.get(outlines);
    if (staged === undefined) {
      staged = outlines.frames.map((frame) => frame.move);
      this.staged.set(outlines, staged);
    }
    let run = this.run;
    if (run.length < moves.length) {
      run = new Int32Array(moves.length * 2);
      this.run = run;
    }
    let extra = false;
    for (let k = 0; k < moves.length; k++) {
      const move = moves[k];
      if (move === undefined) continue;
      let at = stagedAt(staged, move);
      if (at < 0) {
        at = staged.push(move) - 1;
        extra = true;
      }
      run[k] = at;
    }
    const wider = staged.length > outlines.frames.length;
    const kits = wider ? this.widened : this.kits;
    let kit = kits.get(outlines);
    if (kit === undefined || extra) {
      const all = staged.map((move) => seamFrame(move, outlineOf(move)));
      if (kit === undefined) {
        kit = engine.trackKitNew({ ...outlines, basisX: NO_BASIS, basisZ: NO_BASIS });
        kits.set(outlines, kit);
      }
      engine.trackSeamKitNew(kit, all);
      if (!wider) this.bound.set(outlines, kit);
    }
    if (this.lastStart !== start) {
      const position = this.lastPose.position as Float64Array;
      for (let k = 0; k < 8; k++) position[k] = Number(start.position[k] ?? 0);
      this.lastPose = { position, heading: start.heading };
      this.lastStart = start;
    }
    if (goal !== null && this.lastGoal !== goal) {
      const position = this.goalPose.position;
      for (let k = 0; k < 8; k++) position[k] = Number(goal.position[k] ?? 0);
      this.goalPose.heading = goal.heading;
      this.lastGoal = goal;
    }
    return engine.trackSeamRuns(
      kit,
      this.lastPose,
      offset,
      goal === null ? null : this.goalPose,
      run,
      moves.length,
    );
  }

  private sync(): void {
    const engine = this.engine();
    if (engine !== this.engineOf) {
      this.engineOf = engine;
      this.sent = null;
      this.widened = new WeakMap();
    }
    if (this.sent === this.seams) return;
    engine.trackSeamsSet(this.seams);
    this.sent = this.seams;
  }
}

const ON_STUD_GRID: KernelSeamOffset = { xLdu: 0, zLdu: 0 };

const NO_BASIS = new Float64Array(8);

function stagedAt(staged: ReadonlyArray<TrackMove>, move: TrackMove): number {
  const same = staged.indexOf(move);
  if (same >= 0) return same;
  for (let k = 0; k < staged.length; k++) {
    const known = staged[k];
    if (known?.piece === move.piece && known.from === move.from && known.to === move.to) return k;
  }
  return -1;
}

function sameSeams(a: ReadonlyArray<KernelTableSeam>, b: ReadonlyArray<KernelTableSeam>): boolean {
  return (
    a.length === b.length &&
    a.every((seam, k) => {
      const other = b[k];
      return (
        other !== undefined &&
        seam.axis === other.axis &&
        seam.line === other.line &&
        seam.from === other.from &&
        seam.to === other.to
      );
    })
  );
}

function seamFrame(move: TrackMove, outline: KernelPlanOutline): KernelSeamFrame {
  const entry = move.piece.connectors[move.from];
  const exit = move.piece.connectors[move.to];
  if (!entry || !exit) throw new RangeError(`${move.piece.id} lacks a move's connector`);
  return {
    entry,
    exit,
    outline,
  };
}
