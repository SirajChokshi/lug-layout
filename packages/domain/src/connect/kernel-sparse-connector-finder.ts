import type { LayoutKernel } from "../layout-kernel.ts";
import { SPARSE_PROGRESS_WORDS, SPARSE_ROW_WORDS } from "../layout-kernel.ts";
import type { CandidatePoses, LatticePose, SnapWindow } from "./candidate-poses.ts";
import {
  GENDER_MALE,
  VECTOR_FLOATS,
  axisDimension,
  axisSign,
  oppositeAxis,
} from "./connector-table.ts";
import { checkPose } from "./lattice-frame.ts";
import { MateClasses } from "./mate-classes.ts";
import type { PartNamingFinder } from "./mate-finder.ts";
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
import type { ProposalProgress } from "./proposal-progress.ts";

const CONNECTOR_WORDS = 8;
const X = 0;
const Y = 1;
const Z = 2;
const ROW_CONNECTOR = 0;
const ROW_CLASS = 1;
const ROW_PROVENANCE = 2;
const ROW_OWNER = 3;
const ROW_INSTANCE = 4;
const ROW_SHAPE = 5;
const ROW_OFFSET = 6;
const ROW_AXIS = 7;
const ROW_AT = 8;
const ROW_PARTNER_AT = 11;
const PROVENANCE_BITS = 8;
const PROVENANCE_MASK = 0xff;
const POSE_WORDS = 4;
const PROGRESS_FINISHED = 0;
const PROGRESS_TURN = 1;
const PROGRESS_CELL = 2;
const PROGRESS_SLOT = 3;
const PROGRESS_RESUMED = 4;
const PROGRESS_REVISION = 5;

export class KernelSparseConnectorFinder implements PartNamingFinder {
  readonly namesPartnerParts = true;
  readonly proposesEveryPose = false;
  private readonly classes: MateClasses;
  private readonly finder: number;
  private readonly keys = new WeakMap<ModelConnectors, number>();
  private readonly released: FinalizationRegistry<number>;
  private readonly span = new Float64Array(SPAN_FLOATS);
  private readonly engaged = new Float64Array(ENGAGEMENT_FLOATS);
  private readonly wholeWalk = {
    turn: 0,
    cell: 0,
    slot: -1,
    resumed: false,
    revision: 0,
  };
  private nextKey = 1;
  private sentPairs: Int32Array | null = null;
  private lastModel: ModelConnectors | null = null;
  private lastKey = 0;
  private transientModel: ModelConnectors | null = null;
  private transientKey = 0;
  private loadWords = new Uint32Array(0);
  private pinned: ReadonlySet<ModelConnectors> = new Set();

  constructor(
    private readonly kernel: LayoutKernel,
    private readonly mating: SnapMating,
  ) {
    this.classes = new MateClasses(mating);
    this.finder = kernel.sparseNew();
    this.released = new FinalizationRegistry((key) => kernel.sparseUnload(this.finder, key));
  }

  insert(model: ModelConnectors, pose: LatticePose, owner: number): void {
    checkPose(pose);
    this.kernel.sparseInsert(this.finder, this.keyOf(model), pose, owner);
  }

  remove(model: ModelConnectors, pose: LatticePose, owner: number): void {
    checkPose(pose);
    this.kernel.sparseRemove(this.finder, this.keyOf(model), pose, owner);
  }

  withdraw(model: ModelConnectors, pose: LatticePose, owner: number): void {
    this.remove(model, pose, owner);
  }

  clear(): void {
    this.kernel.sparseClear(this.finder);
  }

  placedChanged(): void {
    this.kernel.sparseChanged(this.finder);
  }

  reach(): number {
    return this.classes.reach();
  }

  pinModels(models: ReadonlySet<ModelConnectors>): void {
    this.pinned = models;
    this.sendPins();
  }

  propose(model: ModelConnectors, window: SnapWindow, out: CandidatePoses): void {
    const walk = this.wholeWalk;
    walk.turn = 0;
    walk.cell = 0;
    walk.slot = -1;
    walk.resumed = false;
    this.walk(model, window, out, walk, false, Number.POSITIVE_INFINITY);
  }

  proposeOnLattice(
    model: ModelConnectors,
    window: SnapWindow,
    out: CandidatePoses,
    progress: ProposalProgress,
    slotBudget: number,
  ): boolean {
    return this.walk(model, window, out, progress, true, slotBudget);
  }

  count(model: ModelConnectors, pose: LatticePose): number {
    checkPose(pose);
    return this.kernel.sparseCount(this.finder, this.keyOf(model), pose);
  }

  mates(model: ModelConnectors, pose: LatticePose, out: MateReport): void {
    checkPose(pose);
    const rows = this.kernel.sparseMates(this.finder, this.keyOf(model), pose);
    const view = this.kernel.rows(rows * SPARSE_ROW_WORDS);
    const classes = this.classes;
    for (let r = 0; r < rows; r++) {
      const at = r * SPARSE_ROW_WORDS;
      const i = view[at + ROW_CONNECTOR] ?? 0;
      const partnerClass = view[at + ROW_CLASS] ?? 0;
      const provenance = view[at + ROW_PROVENANCE] ?? 0;
      this.engage(model, i, view, at);
      out.push(
        i,
        model.shape[i] ?? 0,
        model.gender[i] ?? 0,
        classes.shapeOf(partnerClass),
        classes.genderOf(partnerClass),
        (model.source[i] ?? 0) | (provenance & PROVENANCE_MASK),
        Math.max(model.status[i] ?? 0, provenance >>> PROVENANCE_BITS),
        view[at + ROW_OWNER] ?? 0,
        model.instance[i] ?? NO_INSTANCE,
        view[at + ROW_INSTANCE] ?? NO_INSTANCE,
        this.engaged,
      );
    }
  }

  joinsPart(
    model: ModelConnectors,
    pose: LatticePose,
    instance: number,
    partner: number,
    partnerInstance: number,
  ): boolean {
    checkPose(pose);
    return this.kernel.sparseJoins(
      this.finder,
      this.keyOf(model),
      pose,
      instance,
      partner,
      partnerInstance,
    );
  }

  private walk(
    model: ModelConnectors,
    window: SnapWindow,
    out: CandidatePoses,
    progress: Pick<ProposalProgress, "turn" | "cell" | "slot" | "resumed" | "revision">,
    latticeOnly: boolean,
    budget: number,
  ): boolean {
    checkPose(window);
    const poses = this.kernel.sparsePropose(
      this.finder,
      this.keyOf(model),
      window,
      progress,
      latticeOnly,
      budget,
    );
    const view = this.kernel.rows(SPARSE_PROGRESS_WORDS + poses * POSE_WORDS);
    progress.turn = view[PROGRESS_TURN] ?? 0;
    progress.cell = view[PROGRESS_CELL] ?? 0;
    progress.slot = view[PROGRESS_SLOT] ?? 0;
    progress.resumed = view[PROGRESS_RESUMED] === 1;
    progress.revision = (view[PROGRESS_REVISION] ?? 0) >>> 0;
    const finished = view[PROGRESS_FINISHED] === 1;
    for (let p = 0; p < poses; p++) {
      const at = SPARSE_PROGRESS_WORDS + p * POSE_WORDS;
      out.add(view[at] ?? 0, view[at + 1] ?? 0, view[at + 2] ?? 0, view[at + 3] ?? 0);
    }
    return finished;
  }

  private engage(model: ModelConnectors, i: number, view: Int32Array, at: number): void {
    const ownMale = model.gender[i] === GENDER_MALE;
    const ownShape = model.shape[i] ?? 0;
    const theirShape = view[at + ROW_SHAPE] ?? 0;
    this.mating.engagedSpan(
      ownMale ? ownShape : theirShape,
      ownMale ? theirShape : ownShape,
      view[at + ROW_OFFSET] ?? 0,
      this.span,
    );
    const axis = view[at + ROW_AXIS] ?? 0;
    const maleAxis = ownMale ? axis : oppositeAxis(axis);
    const along = axisDimension(maleAxis);
    const sign = axisSign(maleAxis);
    const from = ownMale ? at + ROW_AT : at + ROW_PARTNER_AT;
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

  private keyOf(model: ModelConnectors): number {
    if (model === this.lastModel) return this.lastKey;
    const key = model.transient ? this.transientKeyOf(model) : this.keptKeyOf(model);
    this.lastModel = model;
    this.lastKey = key;
    return key;
  }

  private scratch(length: number): Uint32Array {
    if (this.loadWords.length < length) {
      this.loadWords = new Uint32Array(Math.max(length, this.loadWords.length * 2));
    }
    return this.loadWords.subarray(0, length);
  }

  private keptKeyOf(model: ModelConnectors): number {
    let key = this.keys.get(model);
    if (key === undefined) {
      key = this.nextKey++;
      this.load(model, key);
      this.keys.set(model, key);
      this.released.register(model, key);
      if (this.pinned.has(model)) this.sendPins();
    }
    return key;
  }

  private sendPins(): void {
    const parts: number[] = [];
    for (const model of this.pinned) {
      const key = this.keys.get(model);
      if (key !== undefined) parts.push(key);
    }
    this.kernel.sparsePin(this.finder, parts);
  }

  private transientKeyOf(model: ModelConnectors): number {
    if (model === this.transientModel) return this.transientKey;
    if (this.transientModel !== null) this.kernel.sparseUnload(this.finder, this.transientKey);
    const key = this.nextKey++;
    this.load(model, key);
    this.transientModel = model;
    this.transientKey = key;
    return key;
  }

  private load(model: ModelConnectors, key: number): void {
    const own = this.classes.classesOf(model);
    if (this.sentPairs !== this.classes.pairStart) {
      this.kernel.sparseClasses(this.finder, this.classes);
      this.sentPairs = this.classes.pairStart;
    }
    const instances = model.instanceStart.length - 1;
    const words = this.scratch(model.count * CONNECTOR_WORDS + instances + 1);
    for (let i = 0; i < model.count; i++) {
      const at = i * CONNECTOR_WORDS;
      const o = i * VECTOR_FLOATS;
      words[at] = model.origin[o + X] ?? 0;
      words[at + 1] = model.origin[o + Y] ?? 0;
      words[at + 2] = model.origin[o + Z] ?? 0;
      words[at + 3] = model.axis[i] ?? 0;
      words[at + 4] = own[i] ?? 0;
      words[at + 5] = (model.source[i] ?? 0) | ((model.status[i] ?? 0) << PROVENANCE_BITS);
      words[at + 6] = model.instance[i] ?? 0;
      words[at + 7] = model.shape[i] ?? 0;
    }
    words.set(model.instanceStart, model.count * CONNECTOR_WORDS);
    this.kernel.sparseLoad(this.finder, key, words, model.count, instances, model.transient);
  }
}
