import { KernelKeys } from "../kernel-keys.ts";
import {
  SOLVER_ENGAGED_ROW_WORDS,
  SOLVER_MATE_ROW as ROW,
  SOLVER_MATE_RUN as RUN,
  SOLVER_NO_FAMILY,
  SOLVER_SOURCE_MASK,
  SOLVER_STATUS_SHIFT,
  SOLVER_STUD_ROW_WORDS,
  SOLVER_VOTES,
  type LayoutKernel,
  type SolverFamily,
} from "../layout-kernel.ts";
import { PluginWithdrawal, type WithdrawnPlacement } from "../plugin-withdrawal.ts";
import type { CandidatePoses, LatticePose, SnapWindow } from "./candidate-poses.ts";
import { GENDER_MALE, axisDimension, axisSign, oppositeAxis } from "./connector-table.ts";
import { checkPose } from "./lattice-frame.ts";
import { MateClasses } from "./mate-classes.ts";
import type { PluginMateFinder } from "./mate-finder.ts";
import {
  ENGAGED_AXIS,
  ENGAGED_FROM,
  ENGAGED_RADIUS,
  ENGAGED_TO,
  ENGAGED_U,
  ENGAGED_V,
  ENGAGEMENT_FLOATS,
  type MateReport,
} from "./mate-report.ts";
import { SPAN_FLOATS, SPAN_FROM, SPAN_TO, SPAN_WIDEST, type SnapMating } from "./mating.ts";
import { NO_INSTANCE, type ModelConnectors } from "./model-connectors.ts";
import { ProposalProgress } from "./proposal-progress.ts";

const X = 0;
const Y = 1;
const Z = 2;

interface Installed {
  readonly kernel: LayoutKernel;
  readonly handle: number;
  readonly keys: KernelKeys<ModelConnectors>;
}

function noLayoutModule(): never {
  throw new Error("the connection solver has no layout module");
}

export class ConnectionSolver {
  private installed: Installed | null = null;
  private readonly classes: MateClasses;
  private sentPairs: Int32Array | null = null;
  private pinned: ReadonlySet<ModelConnectors> = new Set();
  private readonly pose = { x: 0, z: 0, yPlates: 0, rot: 0 };
  private readonly span = new Float64Array(SPAN_FLOATS);
  private readonly engaged = new Float64Array(ENGAGEMENT_FLOATS);
  private readonly wholeProposal = new ProposalProgress();
  private readonly withdrawal: PluginWithdrawal;

  constructor(
    private readonly mating: SnapMating,
    private readonly families: ReadonlyArray<SolverFamily>,
    private readonly plugins: ReadonlyArray<PluginMateFinder> = [],
    private readonly missing: () => never = noLayoutModule,
  ) {
    this.classes = new MateClasses(mating);
    this.withdrawal = new PluginWithdrawal(plugins);
  }

  useKernel(kernel: LayoutKernel): this {
    const handle = kernel.solverNew(this.families);
    const keys = new KernelKeys<ModelConnectors>({
      load: (model, key) => this.load(kernel, handle, model, key),
      unload: (key) => kernel.solverUnload(handle, key),
      pin: (parts) => kernel.solverPin(handle, parts),
    });
    this.installed = { kernel, handle, keys };
    this.sentPairs = null;
    keys.pin(this.pinned);
    return this;
  }

  private get engine(): Installed {
    return this.installed ?? this.missing();
  }

  get revision(): number {
    const installed = this.installed;
    return installed ? installed.kernel.solverRevision(installed.handle) : 0;
  }

  insert(model: ModelConnectors, pose: LatticePose, owner: number): void {
    checkPose(pose);
    const { kernel, handle, keys } = this.engine;
    const key = keys.keyOf(model);
    this.withdrawal.restore();
    kernel.solverInsert(handle, key, pose, owner);
    for (let p = 0; p < this.plugins.length; p++) this.plugins[p]?.insert(model, pose, owner);
  }

  remove(model: ModelConnectors, pose: LatticePose, owner: number): void {
    checkPose(pose);
    const { kernel, handle, keys } = this.engine;
    const key = keys.keyOf(model);
    let forgotten = false;
    try {
      forgotten = kernel.solverRemove(handle, key, pose, owner);
    } finally {
      if (!forgotten) this.withdrawal.restore();
    }
    if (forgotten) this.withdrawal.forget(owner, model, pose);
    else for (let p = 0; p < this.plugins.length; p++) this.plugins[p]?.remove(model, pose, owner);
  }

  pinModels(models: ReadonlySet<ModelConnectors>): void {
    this.pinned = models;
    this.installed?.keys.pin(models);
  }

  clear(): void {
    this.withdrawal.drop();
    const installed = this.installed;
    installed?.kernel.solverClear(installed.handle);
    for (let p = 0; p < this.plugins.length; p++) this.plugins[p]?.clear();
  }

  withdrawn<T>(
    placements: ReadonlyArray<WithdrawnPlacement>,
    during: () => T,
    count: number = placements.length,
  ): T {
    const installed = this.installed;
    if (installed === null) return count === 0 ? during() : this.missing();
    const { kernel, handle, keys } = installed;
    let afresh: boolean;
    try {
      afresh = kernel.solverWithdraw(handle, placements, count, keys);
    } catch (error) {
      kernel.solverRestore(handle);
      this.withdrawal.restore();
      throw error;
    }
    try {
      if (afresh) {
        this.withdrawal.restore();
        this.withdrawal.withdraw(placements, count);
      }
      this.withdrawal.owed = false;
      return during();
    } finally {
      kernel.solverWithdrawn(handle);
      this.withdrawal.owed = this.withdrawal.count > 0;
    }
  }

  reinsertWithdrawn(): void {
    const installed = this.installed;
    if (installed === null) return;
    installed.kernel.solverRestore(installed.handle);
    this.withdrawal.restore();
  }

  rank(model: ModelConnectors, window: SnapWindow, out: CandidatePoses): void {
    const { kernel, handle, keys } = this.engine;
    const key = keys.keyOf(model);
    this.withdrawal.restore();
    const plugged = this.plugins.length > 0;
    if (plugged) {
      out.clear();
      out.add(window.x, window.z, window.yPlates, window.rot);
      kernel.solverPropose(handle, key, window, out);
      for (let p = 0; p < this.plugins.length; p++) this.plugins[p]?.propose(model, window, out);
      for (let i = 0; i < out.count; i++) out.setVotes(i, this.pluginVotes(model, this.at(out, i)));
    }
    kernel.solverRank(handle, key, window, plugged, out);
  }

  votes(model: ModelConnectors, pose: LatticePose): number {
    return this.counted(model, pose, SOLVER_VOTES.all);
  }

  denseVotes(model: ModelConnectors, pose: LatticePose): number {
    return this.counted(model, pose, SOLVER_VOTES.dense);
  }

  proposalVotes(model: ModelConnectors, pose: LatticePose): number {
    return this.counted(model, pose, SOLVER_VOTES.proposed);
  }

  proposeMates(model: ModelConnectors, window: SnapWindow, out: CandidatePoses): void {
    this.wholeProposal.restart();
    this.proposeMatesFrom(model, window, out, this.wholeProposal, Number.POSITIVE_INFINITY);
  }

  proposeMatesFrom(
    model: ModelConnectors,
    window: SnapWindow,
    out: CandidatePoses,
    progress: ProposalProgress,
    slotBudget: number,
  ): boolean {
    const { kernel, handle, keys } = this.engine;
    if (!progress.started) {
      out.clear();
      progress.started = true;
    }
    if (progress.finder < this.families.length) {
      const key = keys.keyOf(model);
      this.withdrawal.restore();
      kernel.solverProposeFrom(handle, key, window, progress, slotBudget, out);
      if (progress.finder < this.families.length) return false;
    } else {
      this.settle();
    }
    for (; progress.finder < this.families.length + this.plugins.length; progress.finishFinder()) {
      this.plugins[progress.finder - this.families.length]?.propose(model, window, out);
    }
    return true;
  }

  evaluate(model: ModelConnectors, pose: LatticePose, out: MateReport): void {
    this.mates(model, pose, out, SOLVER_NO_FAMILY, false);
  }

  partMates(model: ModelConnectors, pose: LatticePose, out: MateReport): void {
    this.mates(model, pose, out, SOLVER_NO_FAMILY, true);
  }

  familyMates(family: number, model: ModelConnectors, pose: LatticePose, out: MateReport): void {
    const families = this.families.length + this.plugins.length;
    if (!Number.isInteger(family) || family < 0 || family >= families) {
      throw new RangeError(`no mate finder for family ${family}`);
    }
    this.mates(model, pose, out, family, false);
  }

  reach(): number {
    if (this.installed === null) this.missing();
    return this.families.length === 0 ? 0 : this.classes.reach();
  }

  joinsPart(
    model: ModelConnectors,
    pose: LatticePose,
    instance: number,
    partner: number,
    partnerInstance: number,
  ): boolean {
    checkPose(pose);
    const { kernel, handle, keys } = this.engine;
    const key = keys.keyOf(model);
    this.withdrawal.restore();
    if (kernel.solverJoins(handle, key, pose, instance, partner, partnerInstance)) return true;
    for (let p = 0; p < this.plugins.length; p++) {
      if (this.plugins[p]?.joinsPart(model, pose, instance, partner, partnerInstance)) return true;
    }
    return false;
  }

  private settle(): void {
    if (!this.withdrawal.owed) return;
    const { kernel, handle } = this.engine;
    kernel.solverRestore(handle);
    this.withdrawal.restore();
  }

  private counted(model: ModelConnectors, pose: LatticePose, which: number): number {
    checkPose(pose);
    const { kernel, handle, keys } = this.engine;
    const key = keys.keyOf(model);
    this.withdrawal.restore();
    const votes = kernel.solverVotes(handle, key, pose, which);
    return which === SOLVER_VOTES.dense ? votes : votes + this.pluginVotes(model, pose);
  }

  private pluginVotes(model: ModelConnectors, pose: LatticePose): number {
    let votes = 0;
    for (let p = 0; p < this.plugins.length; p++) votes += this.plugins[p]?.count(model, pose) ?? 0;
    return votes;
  }

  private mates(
    model: ModelConnectors,
    pose: LatticePose,
    out: MateReport,
    family: number,
    naming: boolean,
  ): void {
    checkPose(pose);
    const { kernel, handle, keys } = this.engine;
    out.clear();
    if (family < this.families.length) {
      const key = keys.keyOf(model);
      this.withdrawal.restore();
      const words = kernel.solverMates(handle, key, pose, family, naming);
      const view = kernel.rows(words);
      for (let at = 0; at < words;) at = this.readRun(model, view, at, out);
    } else {
      this.settle();
    }
    for (let p = 0; p < this.plugins.length; p++) {
      const plugin = this.families.length + p;
      if (family !== SOLVER_NO_FAMILY && family !== plugin) continue;
      const from = out.count;
      this.plugins[p]?.mates(model, pose, out);
      out.assignFamily(from, plugin);
    }
  }

  private readRun(model: ModelConnectors, view: Int32Array, run: number, out: MateReport): number {
    const rows = view[run + RUN.rows] ?? 0;
    const from = out.count;
    let at = run + RUN.words;
    if (view[run + RUN.stride] !== SOLVER_ENGAGED_ROW_WORDS) {
      for (let r = 0; r < rows; r++, at += SOLVER_STUD_ROW_WORDS)
        this.row(model, view, at, null, out);
    } else {
      for (let r = 0; r < rows; r++, at += SOLVER_ENGAGED_ROW_WORDS) {
        this.engage(model, view[at + ROW.connector] ?? 0, view, at);
        this.row(model, view, at, this.engaged, out);
      }
    }
    out.assignFamily(from, view[run + RUN.family] ?? 0);
    return at;
  }

  private row(
    model: ModelConnectors,
    view: Int32Array,
    at: number,
    engaged: Float64Array | null,
    out: MateReport,
  ): void {
    const i = view[at + ROW.connector] ?? 0;
    const partnerClass = view[at + ROW.partnerClass] ?? 0;
    const provenance = view[at + ROW.provenance] ?? 0;
    out.push(
      i,
      model.shape[i] ?? 0,
      model.gender[i] ?? 0,
      this.classes.shapeOf(partnerClass),
      this.classes.genderOf(partnerClass),
      (model.source[i] ?? 0) | (provenance & SOLVER_SOURCE_MASK),
      Math.max(model.status[i] ?? 0, provenance >>> SOLVER_STATUS_SHIFT),
      view[at + ROW.partner] ?? 0,
      model.instance[i] ?? NO_INSTANCE,
      engaged ? (view[at + ROW.partnerInstance] ?? NO_INSTANCE) : NO_INSTANCE,
      engaged,
    );
  }

  private engage(model: ModelConnectors, i: number, view: Int32Array, at: number): void {
    const ownMale = model.gender[i] === GENDER_MALE;
    const own = model.shape[i] ?? 0;
    const theirs = view[at + ROW.partnerShape] ?? 0;
    const offset = view[at + ROW.offset] ?? 0;
    this.mating.engagedSpan(ownMale ? own : theirs, ownMale ? theirs : own, offset, this.span);
    const axis = view[at + ROW.axis] ?? 0;
    const maleAxis = ownMale ? axis : oppositeAxis(axis);
    const along = axisDimension(maleAxis);
    const sign = axisSign(maleAxis);
    const from = ownMale ? at + ROW.at : at + ROW.partnerAt;
    const maleX = view[from + X] ?? 0;
    const maleY = view[from + Y] ?? 0;
    const maleZ = view[from + Z] ?? 0;
    const root = along === X ? maleX : along === Y ? maleY : maleZ;
    const start = root + sign * (this.span[SPAN_FROM] ?? 0);
    const end = root + sign * (this.span[SPAN_TO] ?? 0);
    this.engaged[ENGAGED_AXIS] = along;
    this.engaged[ENGAGED_U] = along === X ? maleY : maleX;
    this.engaged[ENGAGED_V] = along === Z ? maleY : maleZ;
    this.engaged[ENGAGED_FROM] = Math.min(start, end);
    this.engaged[ENGAGED_TO] = Math.max(start, end);
    this.engaged[ENGAGED_RADIUS] = this.span[SPAN_WIDEST] ?? 0;
  }

  private at(candidates: CandidatePoses, index: number): LatticePose {
    const pose = this.pose;
    pose.x = candidates.x[index] ?? 0;
    pose.z = candidates.z[index] ?? 0;
    pose.yPlates = candidates.yPlates[index] ?? 0;
    pose.rot = candidates.rot[index] ?? 0;
    return pose;
  }

  private load(kernel: LayoutKernel, handle: number, model: ModelConnectors, key: number): void {
    const own = this.classes.classesOf(model);
    if (this.sentPairs !== this.classes.pairStart) {
      kernel.solverClasses(handle, this.classes);
      this.sentPairs = this.classes.pairStart;
    }
    kernel.solverLoad(handle, key, model, own);
  }
}
