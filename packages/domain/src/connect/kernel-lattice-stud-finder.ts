import { STUD_LDU } from "@brr/math";
import { connectorWords } from "../connector-words.ts";
import type { LayoutKernel } from "../layout-kernel.ts";
import type { CandidatePoses, LatticePose, SnapWindow } from "./candidate-poses.ts";
import { AXIS_FREE, SOURCES, STATUSES, VECTOR_FLOATS } from "./connector-table.ts";
import { checkPose } from "./lattice-frame.ts";
import type { PlacementNamingFinder } from "./mate-finder.ts";
import type { MateReport } from "./mate-report.ts";
import type { SnapMating } from "./mating.ts";
import { NO_INSTANCE, type ModelConnectors } from "./model-connectors.ts";
import type { ProposalProgress } from "./proposal-progress.ts";
import type { SnapShapes } from "./snap-shapes.ts";

const PROVENANCES = SOURCES.length * STATUSES.length;
const CONNECTOR_WORDS = 7;
const NO_AXIS = 0xffffffff;
const ROW_WORDS = 5;
const ROW_CONNECTOR = 0;
const ROW_PARTNER_SHAPE = 1;
const ROW_PARTNER_GENDER = 2;
const ROW_PROVENANCE = 3;
const ROW_OWNER = 4;
const LEVEL_WORDS = 2;

export function shapeWordsFrom(shapes: SnapShapes, first: number): Uint32Array<ArrayBuffer> {
  const count = shapes.count - first;
  const shape = Uint16Array.from({ length: count }, (_, k) => first + k);
  const zero = new Int32Array(count * VECTOR_FLOATS);
  return connectorWords({ count, shape, gender: zero, origin: zero, axis: zero }, shapes);
}

function provenanceOf(source: number, status: number): number {
  return SOURCES.indexOf(source) * STATUSES.length + status;
}

export class KernelLatticeStudFinder implements PlacementNamingFinder {
  readonly namesPartnerParts = false;
  readonly proposesEveryPose = true;
  private readonly finder: number;
  private readonly keys = new WeakMap<ModelConnectors, number>();
  private readonly released: FinalizationRegistry<number>;
  private nextKey = 1;
  private sentShapes = 0;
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
    this.finder = kernel.latticeNew(PROVENANCES);
    this.released = new FinalizationRegistry((key) => kernel.latticeUnload(this.finder, key));
  }

  insert(model: ModelConnectors, pose: LatticePose, owner: number): void {
    checkPose(pose);
    this.kernel.latticeInsert(this.finder, owner, this.keyOf(model), pose);
  }

  remove(_model: ModelConnectors, pose: LatticePose, owner: number): void {
    checkPose(pose);
    this.kernel.latticeRemove(this.finder, owner);
  }

  withdraw(model: ModelConnectors, pose: LatticePose, owner: number): void {
    this.remove(model, pose, owner);
  }

  clear(): void {
    this.kernel.latticeClear(this.finder);
  }

  placedChanged(): void {}

  reach(): number {
    return this.kernel.latticeReach(this.finder);
  }

  pinModels(models: ReadonlySet<ModelConnectors>): void {
    this.pinned = models;
    this.sendPins();
  }

  proposeOnLattice(
    model: ModelConnectors,
    window: SnapWindow,
    out: CandidatePoses,
    _progress: ProposalProgress,
    _slotBudget: number,
  ): boolean {
    this.propose(model, window, out);
    return true;
  }

  propose(model: ModelConnectors, window: SnapWindow, out: CandidatePoses): void {
    checkPose(window);
    const levels = this.kernel.latticePropose(
      this.finder,
      this.keyOf(model),
      window,
      window.turns,
      window.plates,
    );
    const view = this.kernel.rows(levels * LEVEL_WORDS);
    for (let k = 0; k < levels; k++) {
      const rot = view[k * LEVEL_WORDS] ?? 0;
      const y = view[k * LEVEL_WORDS + 1] ?? 0;
      for (let dz = -window.cells; dz <= window.cells; dz++) {
        for (let dx = -window.cells; dx <= window.cells; dx++) {
          out.add(window.x + dx * STUD_LDU, window.z + dz * STUD_LDU, y, rot);
        }
      }
    }
  }

  count(model: ModelConnectors, pose: LatticePose): number {
    checkPose(pose);
    return this.kernel.latticeCount(this.finder, this.keyOf(model), pose);
  }

  mates(model: ModelConnectors, pose: LatticePose, out: MateReport): void {
    checkPose(pose);
    const rows = this.kernel.latticeMates(this.finder, this.keyOf(model), pose);
    const view = this.kernel.rows(rows * ROW_WORDS);
    for (let r = 0; r < rows; r++) {
      const at = r * ROW_WORDS;
      const i = view[at + ROW_CONNECTOR] ?? 0;
      const provenance = view[at + ROW_PROVENANCE] ?? 0;
      out.push(
        i,
        model.shape[i] ?? 0,
        model.gender[i] ?? 0,
        view[at + ROW_PARTNER_SHAPE] ?? 0,
        view[at + ROW_PARTNER_GENDER] ?? 0,
        (model.source[i] ?? 0) | (SOURCES[Math.floor(provenance / STATUSES.length)] ?? 0),
        Math.max(model.status[i] ?? 0, provenance % STATUSES.length),
        view[at + ROW_OWNER] ?? 0,
        model.instance[i] ?? NO_INSTANCE,
        NO_INSTANCE,
        null,
      );
    }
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

  private transientKeyOf(model: ModelConnectors): number {
    if (model === this.transientModel) return this.transientKey;
    if (this.transientModel !== null) this.kernel.latticeUnload(this.finder, this.transientKey);
    const key = this.nextKey++;
    this.load(model, key);
    this.transientModel = model;
    this.transientKey = key;
    return key;
  }

  private sendPins(): void {
    const parts: number[] = [];
    for (const model of this.pinned) {
      const key = this.keys.get(model);
      if (key !== undefined) parts.push(key);
    }
    this.kernel.latticePin(this.finder, parts);
  }

  private load(model: ModelConnectors, key: number): void {
    const shapes = this.mating.shapes;
    if (shapes.count > this.sentShapes) {
      const staged = shapeWordsFrom(shapes, this.sentShapes);
      this.sentShapes = this.kernel.latticeShapes(this.finder, this.sentShapes, staged);
    }
    const words = this.scratch(model.count * CONNECTOR_WORDS);
    for (let i = 0; i < model.count; i++) {
      const at = i * CONNECTOR_WORDS;
      const o = i * VECTOR_FLOATS;
      const axis = model.axis[i] ?? AXIS_FREE;
      words[at] = model.origin[o] ?? 0;
      words[at + 1] = model.origin[o + 1] ?? 0;
      words[at + 2] = model.origin[o + 2] ?? 0;
      words[at + 3] = axis === AXIS_FREE ? NO_AXIS : axis;
      words[at + 4] = provenanceOf(model.source[i] ?? 0, model.status[i] ?? 0);
      words[at + 5] = model.shape[i] ?? 0;
      words[at + 6] = model.gender[i] ?? 0;
    }
    this.kernel.latticeLoad(this.finder, key, words, model.count, model.transient);
  }
}
