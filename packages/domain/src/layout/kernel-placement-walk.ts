import type { LatticePose, SnapWindow } from "../connect/candidate-poses.ts";

export interface WalkSolver {
  readonly engine: {
    readonly kernel: LayoutKernel;
    readonly handle: number;
    readonly keys: { keyOf(model: ModelConnectors): number };
  };
  familyMates(family: number, model: ModelConnectors, pose: LatticePose, out: WalkReport): void;
  pluginVotes(model: ModelConnectors, pose: LatticePose): number;
  proposeMatesFrom(
    model: ModelConnectors,
    window: SnapWindow,
    out: WalkPoses,
    progress: WalkProgress,
    slotBudget: number,
  ): boolean;
}
import type { KernelRestFaces } from "../connect/kernel-rest-faces.ts";
import type { ModelConnectors } from "../connect/model-connectors.ts";
import {
  type KernelPluginPoses,
  type KernelSearchAim,
  type KernelSearchWindow,
  type LayoutKernel,
  SEARCH_ANSWER,
  SOLVER_FAMILIES,
} from "../layout-kernel.ts";
import type { PlacementBody, PlacementChoice, PlacementWindow } from "./kernel-search-world.ts";
import type { IHoleWorld } from "./kernel-hole-world.ts";
import { FOOTINGS, readHit } from "./kernel-placement-check.ts";
import type { KernelBodyIndex } from "./kernel-body-index.ts";

const PLUGIN_FAMILY = SOLVER_FAMILIES.length;
const NO_PLACEMENT = -1;
const TURNS = 4;
const INITIAL_POSES = 16;
const INITIAL_MATES = 32;

export type WalkStep = "settled" | "running";

export interface WalkReport {
  readonly count: number;
  readonly connector: Int32Array;
  readonly shape: Int32Array;
  readonly gender: Uint8Array;
  readonly partnerShape: Int32Array;
  readonly partnerGender: Uint8Array;
  readonly sourceMask: Uint8Array;
  readonly status: Uint8Array;
  readonly family: Uint8Array;
  readonly partner: Int32Array;
  readonly instance: Int32Array;
  readonly partnerInstance: Int32Array;
  readonly engagement: Float64Array;
  clear(): void;
  push(
    connector: number,
    shape: number,
    gender: number,
    partnerShape: number,
    partnerGender: number,
    sourceMask: number,
    status: number,
    partner: number,
    instance: number,
    partnerInstance: number,
    engagement: Float64Array | null,
  ): void;
  assignFamily(from: number, family: number): void;
}

export interface WalkPoses {
  readonly count: number;
  readonly x: Int32Array;
  readonly z: Int32Array;
  readonly yPlates: Int32Array;
  readonly rot: Uint8Array;
  readonly votes: Int32Array;
  clear(): void;
  add(x: number, z: number, yPlates: number, rot: number): void;
  setVotes(index: number, votes: number): void;
}

export interface WalkProgress {
  finder: number;
  started: boolean;
  restart(): void;
  finishFinder(): void;
}

export interface WalkScratch {
  readonly cursor: WalkReport;
  readonly at: WalkReport;
  readonly held: WalkPoses;
  readonly turned: WalkPoses;
  readonly progress: WalkProgress;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

function asWhole(value: number): number {
  if (!Number.isInteger(value)) throw new RangeError(`${value} is not a whole number`);
  return value === 0 ? 0 : Math.trunc(value);
}

function grown(values: Int32Array<ArrayBuffer>, needed: number): Int32Array<ArrayBuffer> {
  if (needed <= values.length) return values;
  const next = new Int32Array(Math.max(needed, values.length * 2));
  next.set(values);
  return next;
}

class SearchWindow implements KernelSearchWindow, SnapWindow {
  x = 0;
  z = 0;
  yPlates = 0;
  rot = 0;
  cells = 0;
  plates = 0;
  turns = 1;
  firstTurn = 0;
  radiusLdu = 0;

  copy(from: PlacementWindow): this {
    this.x = asWhole(from.x);
    this.z = asWhole(from.z);
    this.yPlates = asWhole(from.yPlates);
    this.rot = asWhole(from.rot);
    this.cells = from.cells;
    this.plates = from.plates;
    this.turns = from.turns;
    this.firstTurn = from.firstTurn;
    this.radiusLdu = from.radiusLdu;
    return this;
  }

  reachesBeyondCursor(): boolean {
    return this.radiusLdu > 0 || this.plates > 0 || this.turns > 1;
  }
}

class CoverWindow implements SnapWindow {
  x = 0;
  z = 0;
  yPlates = 0;
  rot = 0;
  cells = 0;
  plates = 0;
  turns = 1;

  of(window: SearchWindow, turn: number, turns: number): this {
    this.x = window.x;
    this.z = window.z;
    this.yPlates = window.yPlates;
    this.rot = (window.rot + turn) % TURNS;
    this.cells = window.cells;
    this.plates = window.plates;
    this.turns = turns;
    return this;
  }
}

class PluginPoses implements KernelPluginPoses {
  count = 0;
  x = new Int32Array(INITIAL_POSES);
  z = new Int32Array(INITIAL_POSES);
  yPlates = new Int32Array(INITIAL_POSES);
  rot = new Int32Array(INITIAL_POSES);
  votes = new Int32Array(INITIAL_POSES);
  matesEnd = new Int32Array(INITIAL_POSES);
  readonly mates = {
    count: 0,
    instance: new Int32Array(INITIAL_MATES),
    partner: new Int32Array(INITIAL_MATES),
    partnerInstance: new Int32Array(INITIAL_MATES),
  };

  clear(): void {
    this.count = 0;
    this.mates.count = 0;
  }

  push(poses: WalkPoses, k: number, votes: number, mates: WalkReport): void {
    const at = this.count++;
    if (at >= this.x.length) {
      this.x = grown(this.x, at + 1);
      this.z = grown(this.z, at + 1);
      this.yPlates = grown(this.yPlates, at + 1);
      this.rot = grown(this.rot, at + 1);
      this.votes = grown(this.votes, at + 1);
      this.matesEnd = grown(this.matesEnd, at + 1);
    }
    this.x[at] = poses.x[k] ?? 0;
    this.z[at] = poses.z[k] ?? 0;
    this.yPlates[at] = poses.yPlates[k] ?? 0;
    this.rot[at] = poses.rot[k] ?? 0;
    this.votes[at] = votes;
    const kept = this.mates;
    const end = kept.count + mates.count;
    if (end > kept.instance.length) {
      kept.instance = grown(kept.instance, end);
      kept.partner = grown(kept.partner, end);
      kept.partnerInstance = grown(kept.partnerInstance, end);
    }
    for (let m = 0; m < mates.count; m++) {
      kept.instance[kept.count] = mates.instance[m] ?? 0;
      kept.partner[kept.count] = mates.partner[m] ?? 0;
      kept.partnerInstance[kept.count] = mates.partnerInstance[m] ?? 0;
      kept.count++;
    }
    this.matesEnd[at] = kept.count;
  }
}

const released = new FinalizationRegistry<{ kernel: LayoutKernel; handle: number }>(
  ({ kernel, handle }) => {
    if (kernel.answers()) kernel.searchDrop(handle);
  },
);

export class KernelPlacementWalk {
  private readonly handle: number;
  private readonly window = new SearchWindow();
  private readonly cover = new CoverWindow();
  private readonly plugged = new PluginPoses();
  private readonly aimed: Mutable<KernelSearchAim>;
  private model: ModelConnectors | null = null;
  private moving: number | null = null;
  private deadlineMs = 0;
  private readonly pastDeadline = (): boolean => this.now() >= this.deadlineMs;

  constructor(
    private readonly kernel: LayoutKernel,
    private readonly solver: WalkSolver,
    readonly bodies: Pick<KernelBodyIndex, "world" | "bodyKeyOf">,
    private readonly rests: Pick<KernelRestFaces, "index" | "keyOf">,
    private readonly holes: IHoleWorld,
    private readonly scratch: WalkScratch,
    private readonly now: () => number,
  ) {
    this.handle = kernel.searchNew();
    released.register(this, { kernel, handle: this.handle });
    this.aimed = {
      solver: 0,
      solverPart: 0,
      bodies: bodies.world,
      body: 0,
      rests: rests.index,
      restPart: 0,
      window: this.window,
      tableYPlates: 0,
      moving: NO_PLACEMENT,
      revision: 0,
      pins: null,
      cursorVotes: 0,
      cursorMates: scratch.cursor,
      held: scratch.held,
      turned: scratch.turned,
      at: this.plugged,
    };
  }

  aim(
    body: PlacementBody,
    window: PlacementWindow,
    tableYPlates: number,
    moving: number,
    revision: number,
    out: PlacementChoice,
  ): boolean {
    const { model } = body;
    const at = this.window.copy(window);
    const { solver, scratch } = this;
    const { handle, keys } = solver.engine;
    const aimed = this.aimed;
    solver.familyMates(PLUGIN_FAMILY, model, at, scratch.cursor);
    aimed.cursorVotes = solver.pluginVotes(model, at);
    this.stagePlugin(model);
    aimed.solver = handle;
    aimed.solverPart = keys.keyOf(model);
    aimed.body = this.bodies.bodyKeyOf(body);
    aimed.restPart = this.rests.keyOf(body.volumes);
    aimed.tableYPlates = tableYPlates;
    aimed.moving = moving;
    aimed.revision = revision;
    this.model = model;
    this.moving = moving < 0 ? null : moving;
    aimed.pins = this.holes.heldPinsAcross(model, at, this.moving);
    const answer = this.kernel.searchAim(this.handle, aimed);
    this.chooseAt(out, answer);
    out.walked = answer[SEARCH_ANSWER.walked] ?? 0;
    out.accepted = answer[SEARCH_ANSWER.accepted] === 1;
    out.footing = FOOTINGS[answer[SEARCH_ANSWER.footing] ?? 0] ?? "nothing";
    out.footedBy = answer[SEARCH_ANSWER.footedBy] ?? NO_PLACEMENT;
    if (answer[SEARCH_ANSWER.blocked] === 1) readHit(answer, SEARCH_ANSWER.hit, out.overlap);
    return answer[SEARCH_ANSWER.status] === SEARCH_ANSWER.settled;
  }

  advance(budget: number, out: PlacementChoice): WalkStep {
    this.flushPins();
    return this.answered(this.kernel.searchAdvance(this.handle, budget), out);
  }

  advanceUntil(deadlineMs: number, out: PlacementChoice): WalkStep {
    this.flushPins();
    this.deadlineMs = deadlineMs;
    return this.answered(this.kernel.searchAdvanceUntil(this.handle, this.pastDeadline), out);
  }

  private flushPins(): void {
    const model = this.model;
    if (model) this.holes.heldPinsAcross(model, this.window, this.moving);
  }

  private answered(answer: Int32Array, out: PlacementChoice): WalkStep {
    out.walked = answer[SEARCH_ANSWER.walked] ?? 0;
    if (answer[SEARCH_ANSWER.status] !== SEARCH_ANSWER.settled) return "running";
    if (answer[SEARCH_ANSWER.chosen] === 1) {
      this.chooseAt(out, answer);
      out.accepted = true;
      out.footing = FOOTINGS[answer[SEARCH_ANSWER.footing] ?? 0] ?? "nothing";
      out.footedBy = answer[SEARCH_ANSWER.footedBy] ?? NO_PLACEMENT;
    }
    this.model = null;
    return "settled";
  }

  private stagePlugin(model: ModelConnectors): void {
    const { held, turned } = this.scratch;
    held.clear();
    turned.clear();
    this.plugged.clear();
    const window = this.window;
    if (model.trackEndCount === 0 || !window.reachesBeyondCursor()) return;
    if (window.firstTurn === 0) this.pluginProposals(model, this.cover.of(window, 0, 1), held);
    if (window.turns > 1) {
      this.pluginProposals(model, this.cover.of(window, 1, window.turns - 1), turned);
    }
    this.pluginPoses(model, held);
    this.pluginPoses(model, turned);
  }

  private pluginProposals(model: ModelConnectors, window: SnapWindow, out: WalkPoses): void {
    const progress = this.scratch.progress;
    progress.restart();
    progress.started = true;
    progress.finder = PLUGIN_FAMILY;
    this.solver.proposeMatesFrom(model, window, out, progress, 0);
  }

  private pluginPoses(model: ModelConnectors, poses: WalkPoses): void {
    const at = this.scratch.at;
    const pose = this.cover;
    for (let k = 0; k < poses.count; k++) {
      pose.x = poses.x[k] ?? 0;
      pose.z = poses.z[k] ?? 0;
      pose.yPlates = poses.yPlates[k] ?? 0;
      pose.rot = poses.rot[k] ?? 0;
      this.solver.familyMates(PLUGIN_FAMILY, model, pose, at);
      this.plugged.push(poses, k, this.solver.pluginVotes(model, pose), at);
    }
  }

  private chooseAt(out: PlacementChoice, answer: Int32Array): void {
    out.x = answer[SEARCH_ANSWER.x] ?? 0;
    out.z = answer[SEARCH_ANSWER.z] ?? 0;
    out.yPlates = answer[SEARCH_ANSWER.yPlates] ?? 0;
    out.rot = answer[SEARCH_ANSWER.rot] ?? 0;
    out.votes = answer[SEARCH_ANSWER.votes] ?? 0;
    out.footing = "nothing";
    out.footedBy = NO_PLACEMENT;
    out.overlap.owner = NO_PLACEMENT;
  }
}
