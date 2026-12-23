import type { MateReport } from "../connect/mate-report.ts";
import type { ModelConnectors } from "../connect/model-connectors.ts";
import {
  CANDIDATE_WORDS,
  CONNECTOR_WORDS,
  END_MISS_KINDS,
  LAYOUT_PROTOCOL,
  SUPPORT_QUERY_WORDS,
  type KernelClearance,
  type KernelClosureStatus,
  type KernelProposals,
  type KernelZetaPose,
  type LayoutKernel,
  type NetworkAmongEnd,
  type SnapAim,
} from "../layout-kernel.ts";
import { PLATE_LDU, STUD_LDU, type Zeta16 } from "@brr/math";
import type { PartSolid, StudSolid } from "../solid-contact.ts";
import type { NetworkEndRef, NetworkMember } from "../track/track-network.ts";
import {
  KernelRoadWorld,
  type RoadFitCounts,
  type RoadMeetingRows,
  RoadSnaps,
} from "../kernel-roads.ts";
import type { RoadCellVolumes } from "../layout-kernel.ts";
import { RefillTiles } from "../kernel-roads.ts";
import type { RoadPlacement, RoadSurface } from "../road-joins.ts";
import { KernelHoleWorld } from "./kernel-hole-world.ts";
import { registeredSearch } from "./kernel-placement-walk.ts";
import type {
  PlacementBody,
  PlacementChoice,
  PlacementSearch,
  TableColumns,
} from "./placement-search.ts";
import {
  LAYOUT_ASK,
  LAYOUT_BATCH,
  LAYOUT_EDIT,
  CONNECTOR_KIND_NAMES,
  SNAP_LATTICE_NAMES,
  SOLID_MATRIX_WORDS,
  type ClosureCall,
  type EngineCall,
  type ConnectorCall,
  type EnvelopeCall,
  type RoadCall,
  type LayoutAskOp,
  type LayoutEditOp,
  type LayoutFacts,
  type LayoutReply,
  type LayoutRequest,
  type ShapeDefinitions,
  type HoverAnswer,
} from "./layout-protocol.ts";
import { ABSENT, IdSets, LayoutCursor, LayoutWords } from "./layout-words.ts";

export type LayoutReplier = (reply: LayoutReply) => void;

const NO_IDS: ReadonlySet<number> = new Set();
const NO_MOVING = -1;
const HOVER_LIFT = 1;
const HOVER_TURN = 2;
const HOVER_HOLES = 4;
const EVERY_TURN = 4;
const NEXT_TURN = 1;
const LIFT_GUARD = 64;
const HOVER_RESTING = 8;
const BATCH_ARGS_WORDS = 64;
const BATCH_EDIT_HEAD = 3;
const BATCH_ASK_HEAD = 4;
const STALE_WALK = -1;
const NO_BUDGET = -1;
const ZETA_WORDS = 8;
const ROAD_FIT = 0;
const ROAD_CLEAN_FIT = 1;
const ROAD_ROWS = 64;
const LIVE_VIEW = 0;
const FOOTPRINT_WORDS = 5;
const STEP_WORDS = 2;
export const ROAD_SIDES = ["minX", "maxX", "minZ", "maxZ"] as const;
export const ROAD_STATUSES = ["joined", "open", "flush", "mismatch"] as const;
const NO_RUN: ReadonlyArray<number> = [];
const NO_SEGMENTS = new Float64Array(0);
const CLEAR_VERDICT: KernelClearance = { kind: "clear" };

interface MutableWindow {
  x: number;
  z: number;
  yPlates: number;
  rot: number;
  cells: number;
  plates: number;
  turns: number;
  radiusLdu: number;
  firstTurn: number;
}

interface Walk {
  id: number;
  ticket: number;
  readonly withdrawn: Set<number>;
  readonly laid: Set<number>;
  readonly out: PlacementChoice;
}

interface MutableShapes {
  readonly caps: number[];
  readonly slides: boolean[];
  readonly sectionCounts: number[];
  readonly codes: number[];
  readonly sizes: number[];
  readonly lengths: number[];
  readonly groups: string[];
}

function emptyShapes(): MutableShapes {
  return { caps: [], slides: [], sectionCounts: [], codes: [], sizes: [], lengths: [], groups: [] };
}

function freshPose(): { x: number; z: number; yPlates: number; rot: number } {
  return { x: 0, z: 0, yPlates: 0, rot: 0 };
}

export class LayoutSession {
  readonly search: PlacementSearch;
  readonly holes: KernelHoleWorld;
  private readonly bodies = new Map<number, PlacementBody>();
  private readonly items = new Map<number, string>();
  private readonly models = new Map<number, ModelConnectors>();
  private readonly onTable = new Map<number, boolean>();
  private readonly ownerTops = new Map<number, number>();
  private collected: HoverAnswer[] | null = null;
  private readonly hoverArgs = new LayoutWords();
  private readonly hoverChoice = registeredSearch().choice();
  private readonly hoverTurn = registeredSearch().choice();
  private readonly liftedOwners: number[] = [];
  private readonly overrides = new Map<number, boolean>();
  private readonly workerShapeOf: number[] = [];
  private announced = 0;
  private laid: ReadonlyArray<NetworkMember> = [];
  private readonly cursor = new LayoutCursor();
  private readonly words = new LayoutWords();
  private readonly walkWords = new LayoutWords();
  private readonly withdrawnSets = new IdSets();
  private readonly laidSets = new IdSets();
  private withdrawn: ReadonlySet<number> = NO_IDS;
  private laidOut: ReadonlySet<number> = NO_IDS;
  private readonly ids = new Set<number>();
  private readonly owners: number[] = [];
  private readonly partners = new Set<number>();
  private readonly region = new Float64Array(6);
  private readonly at = freshPose();
  private readonly window: MutableWindow = {
    ...freshPose(),
    cells: 0,
    plates: 0,
    turns: 0,
    radiusLdu: 0,
    firstTurn: 0,
  };
  private readonly choice = registeredSearch().choice();
  private readonly overlap = registeredSearch().choice().overlap;
  private readonly asked: number[] = [];
  private coverage: ArrayLike<number> = [];
  private coverageAt = 0;
  private walk: Walk = {
    id: STALE_WALK,
    ticket: registeredSearch().settledAtOnce,
    withdrawn: new Set(),
    laid: new Set(),
    out: registeredSearch().choice(),
  };
  private askOp: LayoutAskOp = LAYOUT_ASK.check;

  private primitives: ReadonlyArray<StudSolid> = [];
  private readonly solids = new Map<number, PartSolid>();
  private readonly matrixA = new Float64Array(SOLID_MATRIX_WORDS);
  private readonly matrixB = new Float64Array(SOLID_MATRIX_WORDS);
  private readonly snapAim: SnapAim = {
    xSixteenths: 0,
    zSixteenths: 0,
    heightSixteenths: 0,
    heading: 0,
    anchor: 0,
    reachSixteenths: 0,
    behindSixteenths: 0,
    riseSixteenths: 0,
    targetPlacement: 0,
    target: 0,
  };
  private readonly clearances = new Map<number, number>();
  private readonly kits = new Map<number, number>();
  private readonly jobs = new Map<number, number>();
  private readonly query = new Int32Array(SUPPORT_QUERY_WORDS);
  private readonly stepped: {
    readonly kind: "closureStep";
    job: number;
    status: KernelClosureStatus;
    readonly query: Int32Array;
    run: ReadonlyArray<number>;
    blocker: number;
  } = {
    kind: "closureStep",
    job: 0,
    status: "pending",
    query: this.query,
    run: NO_RUN,
    blocker: 0,
  };

  private readonly answered: {
    readonly kind: "answer";
    op: LayoutAskOp;
    generation: number;
    args: Float64Array;
    argCount: number;
    answer: Float64Array;
    answerCount: number;
    firstShape: number;
    shapes: ShapeDefinitions | null;
    error: unknown;
  } = {
    kind: "answer",
    op: LAYOUT_ASK.check,
    generation: 0,
    args: new Float64Array(0),
    argCount: 0,
    answer: new Float64Array(0),
    answerCount: 0,
    firstShape: 0,
    shapes: null,
    error: null,
  };
  private readonly walked: {
    readonly kind: "walked";
    walk: number;
    answer: Float64Array;
    answerCount: number;
  } = { kind: "walked", walk: 0, answer: new Float64Array(0), answerCount: 0 };

  constructor(
    private readonly kernel: LayoutKernel,
    private readonly reply: LayoutReplier,
    private readonly now: () => number,
  ) {
    this.holes = new KernelHoleWorld(kernel);
    const Search = registeredSearch();
    this.search = new Search(kernel, this.holes, now);
    this.holes.mirror(this.search.shapes);
    this.plugins = kernel.plugins;
  }

  readonly plugins: LayoutKernel["plugins"];

  get ready(): LayoutReply {
    const kinds: Record<string, number | null> = {};
    for (const name of CONNECTOR_KIND_NAMES) kinds[name] = this.kernel.kind(name);
    const lattices: Record<string, number | null> = {};
    for (const name of SNAP_LATTICE_NAMES) lattices[name] = this.kernel.lattice(name);
    return { kind: "ready", protocol: LAYOUT_PROTOCOL, plugins: this.plugins, kinds, lattices };
  }

  get busy(): boolean {
    return (
      this.walk.id !== STALE_WALK || this.clearancesOwed.length > 0 || this.outlinesOwed.length > 0
    );
  }

  deferBackground(): void {
    this.background = true;
  }

  private background = false;
  private readonly clearancesOwed: Array<{
    readonly handle: number;
    readonly envelope: number;
    readonly job: number;
    readonly units: number;
  }> = [];
  private readonly outlinesOwed: Array<{
    readonly handle: number;
    readonly envelope: number;
    readonly call: Extract<EnvelopeCall, { op: "outline" }>;
  }> = [];

  private settleBackground(deadlineMs: number): void {
    const kernel = this.kernel;
    while (this.clearancesOwed.length > 0 && this.now() < deadlineMs) {
      const owed = this.clearancesOwed[0];
      if (!owed) break;
      if (this.envelopes.get(owed.handle) !== owed.envelope) {
        this.clearancesOwed.shift();
        this.reply({ kind: "clearance", job: owed.job, verdict: CLEAR_VERDICT });
        continue;
      }
      const verdict = kernel.envelopeCheckResume(owed.envelope, owed.units);
      if (verdict === null) continue;
      this.clearancesOwed.shift();
      this.reply({ kind: "clearance", job: owed.job, verdict });
    }
    while (this.outlinesOwed.length > 0 && this.now() < deadlineMs) {
      const owed = this.outlinesOwed[0];
      if (!owed) break;
      if (this.envelopes.get(owed.handle) !== owed.envelope) {
        this.outlinesOwed.shift();
        this.reply({ kind: "outline", job: owed.call.job, segments: NO_SEGMENTS });
        continue;
      }
      const segments = kernel.envelopeOutline(owed.envelope, owed.call.stepLdu, owed.call.pairs);
      if (segments === null) continue;
      this.outlinesOwed.shift();
      this.reply({ kind: "outline", job: owed.call.job, segments: segments.slice() });
    }
  }

  handle(request: LayoutRequest): void {
    switch (request.kind) {
      case "facts":
        this.define(request.facts);
        return;
      case "laid":
        this.laid = request.members;
        this.search.network.syncLaid(request.members);
        return;
      case "pins":
        this.reply({ kind: "pinned", keys: this.holes.open(request.tables.map(this.mainShaped)) });
        return;
      case "batch":
        this.batch(request.words, request.count);
        return;
      case "closure":
        this.closure(request.call);
        return;
      case "roads":
        this.road(request.call);
        return;
      case "envelopes":
        this.envelope(request.call);
        return;
      case "connectors":
        this.connector(request.call);
        return;
      case "engine":
        this.engine(request.call);
        return;
      default: {
        const unhandled: never = request;
        throw new Error(`unhandled layout request ${String(unhandled)}`);
      }
    }
  }

  drive(deadlineMs: number, budget: number = NO_BUDGET): boolean {
    const walk = this.walk;
    if (walk.id === STALE_WALK) {
      this.settleBackground(deadlineMs);
      return this.busy;
    }
    const step = this.withinWalk(walk, deadlineMs, budget);
    if (step === "running") return true;
    const finished = walk.id;
    walk.id = STALE_WALK;
    const words = this.walkWords.reset();
    words.push(step === "settled" ? 1 : 0);
    if (step === "settled") words.choice(walk.out);
    const walked = this.walked;
    walked.walk = finished;
    walked.answer = words.words;
    walked.answerCount = words.count;
    if (this.collected === null) this.reply(walked);
    return false;
  }

  private withinWalk(walk: Walk, deadlineMs: number, budget: number): string {
    const removed = this.withdrawLaid(walk.laid);
    try {
      if (walk.withdrawn.size === 0) return this.advanceWalk(walk, deadlineMs, budget);
      return this.search.withdrawn(walk.withdrawn, () =>
        this.advanceWalk(walk, deadlineMs, budget),
      );
    } finally {
      this.restoreLaid(removed);
    }
  }

  private advanceWalk(walk: Walk, deadlineMs: number, budget: number): string {
    return budget === NO_BUDGET
      ? this.search.advance(walk.ticket, deadlineMs)
      : this.search.step(walk.ticket, budget);
  }

  private define(facts: LayoutFacts): void {
    if (facts.primitives !== null) this.primitives = facts.primitives;
    for (const { part, solid } of facts.solids) {
      this.solids.set(part, { ...solid, primitives: this.primitives });
    }
    this.defineShapes(facts.firstShape, facts.shapes);
    for (const { model, tables, instances, trackEnds, trackPieces } of facts.models) {
      const shaped = tables.map(this.mainShapedOrNull);
      this.models.set(
        model,
        registeredSearch().model(this.search.mating, shaped, instances, trackEnds, trackPieces),
      );
    }
    for (const { body, model, item, facts: bodyFacts } of facts.bodies) {
      const built = registeredSearch().body(this.search.mating, {
        ...bodyFacts,
        tables: bodyFacts.tables.map(this.mainShapedOrNull),
      });
      this.bodies.set(body, built);
      this.items.set(body, item);
      this.models.set(model, built.model);
    }
  }

  private defineShapes(first: number, shapes: ShapeDefinitions): void {
    const shapeTable = this.search.shapes;
    let section = 0;
    for (let k = 0; k < shapes.caps.length; k++) {
      const count = shapes.sectionCounts[k] ?? 0;
      this.workerShapeOf[first + k] = shapeTable.intern(
        shapes.caps[k] ?? 0,
        shapes.slides[k] ?? false,
        shapes.codes.slice(section, section + count),
        shapes.sizes.slice(section, section + count),
        shapes.lengths.slice(section, section + count),
        shapes.groups[k],
      );
      section += count;
    }
  }

  private readonly mainShapedOrNull = (table: TableColumns | null): TableColumns | null =>
    table === null ? null : this.mainShaped(table);

  private readonly mainShaped = (table: TableColumns): TableColumns => {
    const shape = new Uint16Array(table.shape.length);
    for (let k = 0; k < shape.length; k++) {
      const known = this.workerShapeOf[table.shape[k] ?? 0];
      if (known === undefined) throw new RangeError(`snap shape ${table.shape[k]} wasn't defined`);
      shape[k] = known;
    }
    return { ...table, shape };
  };

  private announce(): ShapeDefinitions | null {
    const shapes = this.search.shapes;
    if (shapes.count === this.announced) return null;
    const out = emptyShapes();
    for (let shape = this.announced; shape < shapes.count; shape++) {
      out.caps.push(shapes.caps(shape));
      out.slides.push(shapes.slides(shape));
      out.groups.push(shapes.groupName(shape));
      const first = shapes.firstSection(shape);
      const count = shapes.sectionCount(shape);
      out.sectionCounts.push(count);
      for (let s = first; s < first + count; s++) {
        out.codes.push(shapes.internedCode(s));
        out.sizes.push(shapes.internedSize(s));
        out.lengths.push(shapes.span(s));
      }
    }
    return out;
  }

  private solid(part: number): PartSolid {
    const solid = this.solids.get(part);
    if (!solid) throw new RangeError(`part ${part}'s solid wasn't sent`);
    return solid;
  }

  private body(id: number): PlacementBody {
    const body = this.bodies.get(id);
    if (!body) throw new RangeError(`body ${id} wasn't defined`);
    return body;
  }

  private model(id: number): ModelConnectors {
    const model = this.models.get(id);
    if (!model) throw new RangeError(`model ${id} wasn't defined`);
    return model;
  }

  private edit(op: LayoutEditOp, args: Float64Array): void {
    const cursor = this.cursor.over(args);
    const search = this.search;
    switch (op) {
      case LAYOUT_EDIT.add: {
        const placement = cursor.next();
        const body = cursor.next();
        const at = cursor.pose(freshPose());
        this.onTable.set(placement, cursor.next() === 1);
        search.add(placement, this.body(body), at, this.items.get(body) ?? "");
        return;
      }
      case LAYOUT_EDIT.ownerTop: {
        const owner = cursor.next();
        this.ownerTops.set(owner, cursor.next());
        return;
      }
      case LAYOUT_EDIT.remove: {
        const placement = cursor.next();
        this.onTable.delete(placement);
        this.ownerTops.delete(placement);
        search.remove(placement);
        return;
      }
      case LAYOUT_EDIT.insertFixed: {
        const owner = cursor.next();
        search.insertFixed(owner, this.model(cursor.next()));
        return;
      }
      case LAYOUT_EDIT.removeFixed:
        search.removeFixed(cursor.next());
        return;
      case LAYOUT_EDIT.clear:
        this.onTable.clear();
        this.ownerTops.clear();
        search.clear();
        return;
      case LAYOUT_EDIT.bridgesChanged:
        search.bridgesChanged();
        return;
      case LAYOUT_EDIT.pinModels: {
        const pinned = new Set<ModelConnectors>();
        const count = cursor.next();
        for (let k = 0; k < count; k++) pinned.add(this.model(cursor.next()));
        search.pinModels(pinned);
        return;
      }
      case LAYOUT_EDIT.settleWithdrawn:
        search.settleWithdrawn();
        return;
      case LAYOUT_EDIT.cancelWalk:
        this.walk.id = STALE_WALK;
        search.cancel();
        return;
      default: {
        const unhandled: never = op;
        throw new Error(`unhandled layout edit ${String(unhandled)}`);
      }
    }
  }

  private batchArgs = new Float64Array(BATCH_ARGS_WORDS);

  private batch(words: Float64Array, count: number): void {
    let at = 0;
    while (at < count) {
      const asks = words[at] === LAYOUT_BATCH.ask;
      const op = words[at + 1] ?? 0;
      const generation = asks ? (words[at + 2] ?? 0) : 0;
      const head = asks ? BATCH_ASK_HEAD : BATCH_EDIT_HEAD;
      const argCount = words[at + head - 1] ?? 0;
      const args = this.batchArgsOf(words, at + head, argCount);
      if (asks && op === LAYOUT_ASK.hover) this.hover(generation, args);
      else if (asks) this.ask(op as LayoutAskOp, generation, args, argCount);
      else this.edit(op as LayoutEditOp, args);
      at += head + argCount;
    }
  }

  private batchArgsOf(words: Float64Array, from: number, count: number): Float64Array {
    if (this.batchArgs.length < count) {
      this.batchArgs = new Float64Array(Math.max(count, this.batchArgs.length * 2));
    }
    const args = this.batchArgs;
    for (let k = 0; k < count; k++) args[k] = words[from + k] ?? 0;
    return args;
  }

  private ask(op: LayoutAskOp, generation: number, args: Float64Array, count: number): void {
    const cursor = this.cursor.over(args);
    const withdrawn = cursor.pooledIds(this.withdrawnSets);
    const laid = cursor.pooledIds(this.laidSets);
    this.withdrawn = withdrawn;
    this.laidOut = laid;
    this.askOp = op;
    this.words.reset();
    let error: unknown = null;
    const removed = this.withdrawLaid(laid);
    try {
      if (withdrawn.size === 0 || op === LAYOUT_ASK.aim) this.answerAsk();
      else this.search.withdrawn(withdrawn, this.answerAsk);
    } catch (thrown) {
      error = thrown;
    } finally {
      this.restoreLaid(removed);
    }
    const answered = this.answered;
    answered.firstShape = this.announced;
    answered.shapes = this.announce();
    this.announced = this.search.shapes.count;
    answered.op = op;
    answered.generation = generation;
    answered.args = args;
    answered.argCount = count;
    answered.answer = this.words.words;
    answered.answerCount = this.words.count;
    answered.error = error;
    const collected = this.collected;
    if (collected) {
      collected.push({
        op,
        args: args.slice(0, count),
        argCount: count,
        answer: this.words.words.slice(0, this.words.count),
        answerCount: this.words.count,
        error,
      });
      return;
    }
    this.reply(answered);
  }

  private withdrawLaid(pieces: ReadonlySet<number>): number {
    if (pieces.size === 0) return 0;
    let removed = 0;
    for (const piece of pieces) {
      const member = this.laid[piece];
      if (!member) continue;
      this.search.network.remove(member.owner, member.piece);
      removed++;
    }
    this.restoring = pieces;
    return removed;
  }

  private restoring: ReadonlySet<number> = new Set();

  private restoreLaid(removed: number): void {
    if (removed === 0) return;
    for (const piece of this.restoring) {
      const member = this.laid[piece];
      if (member) this.search.network.insert(member);
    }
  }

  private readonly shapeOf = (shape: number): number => shape;

  private readonly answerAsk = (): void => {
    const cursor = this.cursor;
    const words = this.words;
    const search = this.search;
    const op = this.askOp;
    switch (op) {
      case LAYOUT_ASK.aim:
        this.aim();
        return;
      case LAYOUT_ASK.hover:
        throw new Error("a hover is answered by the hover transaction");
      case LAYOUT_ASK.check: {
        const body = this.body(cursor.next());
        const at = cursor.pose(this.at);
        search.check(body, at, cursor.next(), this.choice);
        words.choice(this.choice);
        return;
      }
      case LAYOUT_ASK.accepts: {
        const body = this.body(cursor.next());
        const at = cursor.pose(this.at);
        const accepted = search.accepts(body, at, cursor.next(), this.overlap);
        words.push(accepted ? 1 : 0);
        words.overlap(this.overlap);
        return;
      }
      case LAYOUT_ASK.evaluate: {
        const model = this.model(cursor.next());
        const report: MateReport = search.mates;
        search.evaluate(model, cursor.pose(this.at), report);
        words.mates(report, this.shapeOf);
        return;
      }
      case LAYOUT_ASK.restingOn: {
        const body = this.body(cursor.next());
        const at = cursor.pose(this.at);
        const moving = cursor.next();
        const count = search.restingOnInto(
          body.volumes,
          at,
          moving === NO_MOVING ? null : moving,
          this.owners,
        );
        words.list(this.owners, count);
        return;
      }
      case LAYOUT_ASK.stranded:
        this.stranded();
        return;
      case LAYOUT_ASK.holdingMates:
        this.partners.clear();
        words.push(search.holdingMates(cursor.next(), this.partners));
        words.ids(this.partners);
        return;
      case LAYOUT_ASK.matedPartners:
        this.partners.clear();
        search.matedPartners(cursor.next(), this.partners);
        words.ids(this.partners);
        return;
      case LAYOUT_ASK.partnersReaching: {
        const placement = cursor.next();
        for (let k = 0; k < this.region.length; k++) this.region[k] = cursor.next();
        search.partnersReaching(placement, this.region, this.partners);
        words.ids(this.partners);
        return;
      }
      case LAYOUT_ASK.partnersOfConnectors: {
        const model = this.model(cursor.next());
        search.partnersOfConnectors(model, cursor.pose(this.at), this.partners);
        words.ids(this.partners);
        return;
      }
      case LAYOUT_ASK.connections:
        words.push(search.connections(cursor.next()));
        return;
      case LAYOUT_ASK.keepsConnectionsMoved: {
        const placement = cursor.next();
        const dx = cursor.next();
        words.push(search.keepsConnectionsMoved(placement, dx, cursor.next()) ? 1 : 0);
        return;
      }
      case LAYOUT_ASK.overlapOf:
        words.push(search.overlapOf(cursor.next()));
        return;
      case LAYOUT_ASK.standsOnTable:
        this.standsOnTable();
        return;
      case LAYOUT_ASK.holeCount: {
        const model = this.model(cursor.next());
        const at = cursor.pose(this.at);
        const moving = cursor.next();
        words.push(this.holes.count(model, at, moving === NO_MOVING ? null : moving));
        return;
      }
      case LAYOUT_ASK.holeProposals: {
        const model = this.model(cursor.next());
        this.proposals(this.holes.proposals(model, cursor.pose(this.at)));
        return;
      }
      case LAYOUT_ASK.trackEndCount: {
        const model = this.model(cursor.next());
        words.push(search.trackEnds.count(model, cursor.pose(this.at)));
        return;
      }
      case LAYOUT_ASK.trackEndPropose: {
        const model = this.model(cursor.next());
        const window = this.window;
        cursor.pose(window);
        window.cells = cursor.next();
        window.plates = cursor.next();
        window.turns = cursor.next();
        const out = search.candidates;
        out.clear();
        search.trackEnds.propose(model, window, out);
        words.push(out.count);
        for (let k = 0; k < out.count; k++) {
          words.push(out.x[k] ?? 0);
          words.push(out.z[k] ?? 0);
          words.push(out.yPlates[k] ?? 0);
          words.push(out.rot[k] ?? 0);
          words.push(out.votes[k] ?? 0);
        }
        return;
      }
      case LAYOUT_ASK.networkAmong:
        this.among();
        return;
      case LAYOUT_ASK.networkRefs:
        this.refs();
        return;
      case LAYOUT_ASK.trackEndMiss: {
        const held = this.zetaPose(cursor);
        const heldPlates = cursor.next();
        const open = this.zetaPose(cursor);
        const missed = this.kernel.trackEndMiss(held, heldPlates, open, cursor.next());
        words.push(missed === null ? 0 : END_MISS_KINDS.indexOf(missed.kind));
        words.push(missed?.count ?? 0);
        return;
      }
      case LAYOUT_ASK.solidsCross: {
        const a = cursor.next();
        const b = cursor.next();
        for (let k = 0; k < SOLID_MATRIX_WORDS; k++) this.matrixA[k] = cursor.next();
        for (let k = 0; k < SOLID_MATRIX_WORDS; k++) this.matrixB[k] = cursor.next();
        const crosses = this.kernel.solidsCross(
          a,
          this.solid(a),
          this.matrixA,
          0,
          b,
          this.solid(b),
          this.matrixB,
          0,
        );
        words.push(crosses ? 1 : 0);
        return;
      }
      case LAYOUT_ASK.roadFit: {
        const view = this.roadView(cursor.next());
        const placement = this.roadPlacement(cursor);
        const mode = cursor.next();
        const counts = this.roadCounts;
        const world = this.roads();
        const fitted =
          mode === ROAD_FIT
            ? world.fit(view, placement, counts)
            : mode === ROAD_CLEAN_FIT
              ? world.cleanFit(view, placement, counts)
              : world.cleanContact(view, placement, counts);
        words.push(fitted === null ? 0 : 1);
        words.push(counts.metCells);
        words.push(counts.equalCells);
        words.push(counts.joinedCells);
        words.push(counts.joinedRoadCells);
        words.push(counts.mismatchedCells);
        words.push(counts.overlappingCells);
        return;
      }
      case LAYOUT_ASK.roadOverlap: {
        const view = this.roadView(cursor.next());
        const placement = this.roadPlacement(cursor);
        words.push(this.roads().overlap(view, placement, cursor.next()));
        return;
      }
      case LAYOUT_ASK.roadDescribe: {
        const view = this.roadView(cursor.next());
        const placement = this.roadPlacement(cursor);
        const rows = this.roads().describe(view, placement, cursor.next() === 1, this.roadRows);
        words.push(rows.rows);
        for (let row = 0; row < rows.rows; row++) {
          words.push(rows.partner[row] ?? 0);
          words.push(rows.continues[row] ?? 0);
          words.push(rows.level[row] ?? 0);
          words.push(rows.mismatched[row] ?? 0);
          words.push(rows.ends[row] ?? 0);
          words.push(rows.stepped[row] ?? 0);
          words.push(rows.stepSixteenths[row] ?? 0);
          words.push(rows.unevenSteps[row] ?? 0);
        }
        return;
      }
      case LAYOUT_ASK.roadSnaps: {
        const view = this.roadView(cursor.next());
        const surface = this.roadSurface(cursor.next());
        const turns = this.roadTurns;
        turns.preferredRot = cursor.next();
        turns.direction = cursor.next();
        turns.turns = cursor.next();
        const cursorX = cursor.next();
        const cursorZ = cursor.next();
        const fixed = cursor.next();
        const height = this.roadHeight;
        height.fixedYLdu = cursor.next() === 1 ? fixed : null;
        height.tablePlates = cursor.next();
        const snaps = this.roads().snaps(
          view,
          surface,
          turns,
          cursorX,
          cursorZ,
          height,
          this.snaps,
        );
        words.push(snaps.count);
        for (let k = 0; k < snaps.count; k++) {
          words.push(snaps.x[k] ?? 0);
          words.push(snaps.z[k] ?? 0);
          words.push(snaps.rot[k] ?? 0);
          words.push(snaps.metCells[k] ?? 0);
          words.push(snaps.joinedCells[k] ?? 0);
          words.push(snaps.joinedRoadCells[k] ?? 0);
        }
        return;
      }
      case LAYOUT_ASK.roadResting: {
        const x = cursor.next();
        const z = cursor.next();
        words.push(this.roads().resting(x, z, cursor.next()));
        return;
      }
      case LAYOUT_ASK.roadLift:
        this.roadLift();
        return;
      case LAYOUT_ASK.roadRefill:
        this.roadRefill();
        return;
      case LAYOUT_ASK.roadReport:
        this.roadReport();
        return;
      case LAYOUT_ASK.snap: {
        const aim = this.snapAim;
        aim.xSixteenths = cursor.next();
        aim.zSixteenths = cursor.next();
        aim.heightSixteenths = cursor.next();
        aim.heading = cursor.next();
        aim.anchor = cursor.next();
        aim.reachSixteenths = cursor.next();
        aim.behindSixteenths = cursor.next();
        aim.riseSixteenths = cursor.next();
        aim.targetPlacement = cursor.next();
        aim.target = cursor.next();
        const count = this.kernel.snap(aim);
        words.push(count);
        const candidates = this.kernel.candidates();
        words.list(candidates, count * CANDIDATE_WORDS);
        return;
      }
      case LAYOUT_ASK.snapJoins: {
        const x = cursor.next();
        const z = cursor.next();
        const height = cursor.next();
        words.push(this.kernel.snapJoins(x, z, height, cursor.next()));
        return;
      }
      case LAYOUT_ASK.trackFitMiss: {
        const anchor = this.zetaPose(cursor);
        const entry = this.zetaPose(cursor);
        const fit = this.kernel.trackFitMiss(anchor, entry, cursor.next());
        words.push(fit === null ? 0 : 1);
        words.push(fit?.aside ?? 0);
        words.push(fit?.along ?? 0);
        words.push(fit?.nearer === true ? 1 : 0);
        return;
      }
      default: {
        const unhandled: never = op;
        throw new Error(`unhandled layout ask ${String(unhandled)}`);
      }
    }
  };

  private hover(generation: number, args: Float64Array): void {
    const collected: HoverAnswer[] = [];
    const announced = this.announced;
    this.collected = collected;
    this.liftedOwners.length = 0;
    try {
      let at = 0;
      const withdrawnCount = args[at] ?? 0;
      at += 1 + withdrawnCount;
      const laidCount = args[at] ?? 0;
      at += 1 + laidCount;
      const prefix = at;
      const body = args[prefix] ?? 0;
      const cursorX = args[prefix + 1] ?? 0;
      const cursorZ = args[prefix + 2] ?? 0;
      const cursorY = args[prefix + 3] ?? 0;
      const cursorRot = args[prefix + 4] ?? 0;
      const table = args[prefix + 10] ?? 0;
      const aimCount = prefix + 13;
      const model = args[aimCount] ?? ABSENT;
      const volumes = args[aimCount + 1] ?? ABSENT;
      const baseTop = args[aimCount + 2] ?? 0;
      const flags = args[aimCount + 3] ?? 0;
      const turnWalk = args[aimCount + 4] ?? 0;
      const aim = args.slice(0, aimCount);
      if ((flags & HOVER_RESTING) !== 0) {
        const y = this.roads().resting(
          args[aimCount + 5] ?? 0,
          args[aimCount + 6] ?? 0,
          args[aimCount + 7] ?? 0,
        );
        aim[prefix + 3] = y;
      }
      this.settledAim(generation, aim, aimCount, this.hoverChoice, args);
      const templateCount = args[aimCount + 8] ?? 0;
      if (templateCount > 0) {
        const template = args.slice(aimCount + 9, aimCount + 9 + templateCount);
        this.roadLiftAt(generation, template.slice(), this.hoverChoice);
        this.roadLiftTemplate = template;
        const ownersAt = aimCount + 9 + templateCount;
        const ownerCount = args[ownersAt] ?? 0;
        this.flatOwnerIds = Array.from(args.slice(ownersAt + 1, ownersAt + 1 + ownerCount));
      } else {
        this.roadLiftTemplate = null;
        this.flatOwnerIds = [];
      }
      const chosen = this.hoverChoice;
      if (this.roadLiftTemplate) {
        const cursorChoice = registeredSearch().choice();
        cursorChoice.x = cursorX;
        cursorChoice.z = cursorZ;
        cursorChoice.yPlates = aim[prefix + 3] ?? cursorY;
        cursorChoice.rot = cursorRot;
        this.roadLiftAt(generation, this.roadLiftTemplate.slice(), cursorChoice);
      }
      this.followPose(
        generation,
        args,
        prefix,
        body,
        model,
        volumes,
        chosen,
        table,
        flags,
        baseTop,
      );
      const moved =
        chosen.x !== cursorX ||
        chosen.z !== cursorZ ||
        chosen.yPlates !== cursorY ||
        chosen.rot !== cursorRot;
      if (moved && !chosen.accepted) {
        const check = this.prefixed(args, prefix);
        check.push(body);
        check.push(cursorX);
        check.push(cursorZ);
        check.push(cursorY);
        check.push(cursorRot);
        check.push(table);
        this.ask(LAYOUT_ASK.check, generation, check.words.slice(0, check.count), check.count);
        const atCursor = registeredSearch().choice();
        this.cursor.over(this.lastCollected()).choice(atCursor);
        this.followPose(
          generation,
          args,
          prefix,
          body,
          model,
          volumes,
          atCursor,
          table,
          flags,
          baseTop,
        );
      }
      if ((flags & HOVER_TURN) !== 0 && !(chosen.accepted && chosen.votes > 0)) {
        const turn = aim.slice(0, aimCount);
        const turnKey = args.slice(0, aimCount);
        turn[prefix + 7] = EVERY_TURN;
        turn[prefix + 9] = NEXT_TURN;
        turn[prefix + 12] = turnWalk;
        turnKey[prefix + 7] = EVERY_TURN;
        turnKey[prefix + 9] = NEXT_TURN;
        turnKey[prefix + 12] = turnWalk;
        this.settledAim(generation, turn, aimCount, this.hoverTurn, turnKey);
        this.followPose(
          generation,
          args,
          prefix,
          body,
          model,
          volumes,
          this.hoverTurn,
          table,
          0,
          baseTop,
        );
      }
    } finally {
      this.collected = null;
    }
    this.announced = announced;
    const shapes = this.announce();
    this.announced = this.search.shapes.count;
    this.reply({
      kind: "hovered",
      generation,
      answers: collected,
      firstShape: announced,
      shapes,
      lifted: this.liftedOwners.slice(),
    });
  }

  private roadLiftTemplate: Float64Array | null = null;
  private flatOwnerIds: number[] = [];

  private flatCoverOfLifted(
    generation: number,
    lifted: ReadonlyArray<number>,
    choice: PlacementChoice,
  ): void {
    const template = this.roadLiftTemplate;
    const owners = this.flatOwnerIds;
    if (!template || owners.length === 0 || lifted.length === 0) return;
    const withdrawn = template[0] ?? 0;
    const laidAt = 1 + withdrawn;
    const prefix = laidAt + 1 + (template[laidAt] ?? 0);
    const countAt = prefix + 5;
    const footprintCount = template[countAt] ?? 0;
    if (footprintCount !== owners.length) return;
    const kept: number[] = [];
    for (const owner of lifted) {
      const at = owners.indexOf(owner);
      if (at < 0) return;
      kept.push(at);
    }
    const footprintsAt = countAt + 1;
    const restAt = footprintsAt + footprintCount * 4;
    const next = new Float64Array(
      restAt - footprintCount * 4 + kept.length * 4 + (template.length - restAt),
    );
    next.set(template.subarray(0, countAt), 0);
    next[countAt] = kept.length;
    kept.forEach((at, k) => {
      next.set(
        template.subarray(footprintsAt + at * 4, footprintsAt + at * 4 + 4),
        footprintsAt + k * 4,
      );
    });
    next.set(template.subarray(restAt), footprintsAt + kept.length * 4);
    this.roadLiftAt(generation, next, choice);
  }

  private roadLiftAt(generation: number, template: Float64Array, choice: PlacementChoice): void {
    const withdrawn = template[0] ?? 0;
    const laidAt = 1 + withdrawn;
    const prefix = laidAt + 1 + (template[laidAt] ?? 0);
    const poseAt = prefix + 1;
    template[poseAt] = choice.x;
    template[poseAt + 1] = choice.z;
    template[poseAt + 2] = choice.yPlates;
    template[poseAt + 3] = choice.rot;
    this.ask(LAYOUT_ASK.roadLift, generation, template, template.length);
  }

  private lastCollected(): Float64Array {
    const collected = this.collected;
    const last = collected?.[collected.length - 1];
    if (!last) throw new Error("the hover collected no answer");
    return last.answer;
  }

  private prefixed(args: Float64Array, prefix: number): LayoutWords {
    const words = this.hoverArgs.reset();
    words.copy(args, 0, prefix);
    return words;
  }

  private settledAim(
    generation: number,
    args: Float64Array,
    count: number,
    out: PlacementChoice,
    key: Float64Array = args,
  ): void {
    this.ask(LAYOUT_ASK.aim, generation, args.slice(0, count), count);
    while (this.walk.id !== STALE_WALK) this.drive(Number.POSITIVE_INFINITY);
    const collected = this.collected;
    const last = collected?.[collected.length - 1];
    if (!collected || !last) return;
    if (key !== args) {
      collected[collected.length - 1] = { ...last, args: key.slice(0, count) };
    }
    const keyed = collected[collected.length - 1] ?? last;
    if (keyed.answer[0] !== 1) {
      const walked = this.walkWords.words;
      const answer = new Float64Array(1 + Math.max(0, this.walkWords.count - 1));
      answer[0] = 1;
      for (let k = 1; k < this.walkWords.count; k++) answer[k] = walked[k] ?? 0;
      collected[collected.length - 1] = { ...keyed, answer, answerCount: answer.length };
    }
    this.cursor.over(this.lastCollected());
    this.cursor.next();
    this.cursor.choice(out);
  }

  private followPose(
    generation: number,
    args: Float64Array,
    prefix: number,
    body: number,
    model: number,
    volumes: number,
    choice: PlacementChoice,
    table: number,
    flags: number,
    baseTop: number,
  ): void {
    if (!choice.accepted && (flags & HOVER_LIFT) !== 0) {
      const liftedHere = this.liftChain(
        generation,
        args,
        prefix,
        body,
        choice.x,
        choice.z,
        choice.yPlates,
        choice.rot,
        table,
        baseTop,
      );
      const cells = args[prefix + 5] ?? 0;
      const radius = args[prefix + 8] ?? 0;
      const across = 2 * cells + 1;
      const tries = liftedHere ? 0 : across;
      for (let i = 0; i < tries; i++) {
        for (let j = 0; j < across; j++) {
          const dx = (i - cells) * STUD_LDU;
          const dz = (j - cells) * STUD_LDU;
          const reach = dx * dx + dz * dz;
          if (reach === 0 || reach > radius * radius) continue;
          this.liftChain(
            generation,
            args,
            prefix,
            body,
            choice.x + dx,
            choice.z + dz,
            choice.yPlates,
            choice.rot,
            table,
            baseTop,
          );
        }
      }
    }
    this.posedFollow(
      generation,
      args,
      prefix,
      model,
      volumes,
      choice.x,
      choice.z,
      choice.yPlates,
      choice.rot,
      flags,
    );
  }

  private posedFollow(
    generation: number,
    args: Float64Array,
    prefix: number,
    model: number,
    volumes: number,
    x: number,
    z: number,
    y: number,
    rot: number,
    flags: number,
  ): void {
    if (model !== ABSENT) {
      const evaluate = this.prefixed(args, prefix);
      evaluate.push(model);
      evaluate.push(x);
      evaluate.push(z);
      evaluate.push(y);
      evaluate.push(rot);
      const words = evaluate.words.slice(0, evaluate.count);
      this.ask(LAYOUT_ASK.evaluate, generation, words, words.length);
      if ((flags & HOVER_HOLES) !== 0)
        this.ask(LAYOUT_ASK.holeProposals, generation, words, words.length);
    }
    if (volumes !== ABSENT) {
      const rest = this.prefixed(args, prefix);
      rest.push(volumes);
      rest.push(x);
      rest.push(z);
      rest.push(y);
      rest.push(rot);
      rest.push(NO_MOVING);
      this.ask(LAYOUT_ASK.restingOn, generation, rest.words.slice(0, rest.count), rest.count);
    }
  }

  private liftChain(
    generation: number,
    args: Float64Array,
    prefix: number,
    body: number,
    x: number,
    z: number,
    y: number,
    rot: number,
    table: number,
    baseTop: number,
  ): boolean {
    const withdrawnCount = args[0] ?? 0;
    const laidAt = 1 + withdrawnCount;
    const laidCount = args[laidAt] ?? 0;
    const lifted: number[] = [];
    const top = y * PLATE_LDU + baseTop;
    for (let guard = 0; guard < LIFT_GUARD; guard++) {
      const words = this.hoverArgs.reset();
      words.push(withdrawnCount + lifted.length);
      words.copy(args, 1, withdrawnCount);
      for (const owner of lifted) words.push(owner);
      words.copy(args, laidAt, 1 + laidCount);
      words.push(body);
      words.push(x);
      words.push(z);
      words.push(y);
      words.push(rot);
      words.push(table);
      this.ask(LAYOUT_ASK.accepts, generation, words.words.slice(0, words.count), words.count);
      const answer = this.cursor.over(this.lastCollected());
      if (answer.next() === 1) break;
      answer.overlap(this.overlap);
      const blocker = this.overlap.owner;
      const blockerTop = this.ownerTops.get(blocker);
      if (blockerTop === undefined || blockerTop > top || lifted.includes(blocker)) return false;
      lifted.push(blocker);
    }
    if (lifted.length === 0) return false;
    if (this.liftedOwners.length === 0) this.liftedOwners.push(...lifted);
    const stranded = this.prefixed(args, prefix);
    stranded.push(lifted.length);
    for (const owner of lifted) stranded.push(owner);
    stranded.push(0);
    this.ask(
      LAYOUT_ASK.stranded,
      generation,
      stranded.words.slice(0, stranded.count),
      stranded.count,
    );
    const strandedAnswer = this.lastCollected();
    const choice = registeredSearch().choice();
    choice.x = x;
    choice.z = z;
    choice.yPlates = y;
    choice.rot = rot;
    this.flatCoverOfLifted(generation, lifted, choice);
    return strandedAnswer[0] === ABSENT;
  }

  private aim(): void {
    const cursor = this.cursor;
    const walk = this.walk;
    const body = this.body(cursor.next());
    const window = this.window;
    cursor.pose(window);
    window.cells = cursor.next();
    window.plates = cursor.next();
    window.turns = cursor.next();
    window.radiusLdu = cursor.next();
    window.firstTurn = cursor.next();
    const table = cursor.next();
    const moving = cursor.next();
    walk.id = cursor.next();
    copySet(this.withdrawn, walk.withdrawn);
    copySet(this.laidOut, walk.laid);
    this.aimed.body = body;
    this.aimed.table = table;
    this.aimed.moving = moving === NO_MOVING ? null : moving;
    walk.ticket =
      walk.withdrawn.size === 0
        ? this.beginWalk()
        : this.search.withdrawn(walk.withdrawn, this.beginWalk);
    const settled = walk.ticket === registeredSearch().settledAtOnce;
    if (settled) walk.id = STALE_WALK;
    this.words.push(settled ? 1 : 0);
    this.words.choice(walk.out);
  }

  private readonly aimed: { body: PlacementBody | null; table: number; moving: number | null } = {
    body: null,
    table: 0,
    moving: null,
  };

  private readonly beginWalk = (): number => {
    const { body, table, moving } = this.aimed;
    if (body === null) throw new Error("a walk began with no body aimed");
    return this.search.begin(body, this.window, table, moving, this.walk.out);
  };

  private stranded(): void {
    const cursor = this.cursor;
    const removed = cursor.ids(this.ids);
    const overrides = this.overrides;
    overrides.clear();
    const count = cursor.next();
    for (let k = 0; k < count; k++) {
      const placement = cursor.next();
      overrides.set(placement, cursor.next() === 1);
    }
    const stranding = this.search.strandedByRemoval(removed, this.restsOnTable);
    this.words.push(stranding.kind === "stranded" ? stranding.placement : ABSENT);
  }

  private readonly restsOnTable = (placement: number): boolean =>
    this.overrides.get(placement) ?? this.onTable.get(placement) ?? true;

  private standsOnTable(): void {
    const cursor = this.cursor;
    const placement = cursor.next();
    const tableYPlates = cursor.next();
    const answered = cursor.next();
    const asked = this.asked;
    asked.length = 0;
    if (answered === ABSENT) {
      this.search.standsOnTable(placement, tableYPlates, this.recordAsked);
      this.words.push(ABSENT);
      this.words.list(asked);
      return;
    }
    this.coverage = this.cursor.list(asked);
    this.coverageAt = 0;
    const stands = this.search.standsOnTable(placement, tableYPlates, this.coveredAsked);
    this.words.push(stands ? 1 : 0);
    this.words.push(this.coverageAt);
  }

  private readonly recordAsked = (cellX: number, cellZ: number): boolean => {
    this.asked.push(cellX, cellZ);
    return true;
  };

  private readonly coveredAsked = (): boolean => this.coverage[this.coverageAt++] === 1;

  private zetaPose(cursor: LayoutCursor): KernelZetaPose {
    const position: bigint[] = [];
    for (let k = 0; k < ZETA_WORDS; k++) position.push(BigInt(cursor.next()));
    return { position, heading: cursor.next() };
  }

  private among(): void {
    const cursor = this.cursor;
    const count = cursor.next();
    const ends: NetworkAmongEnd[] = [];
    for (let e = 0; e < count; e++) {
      const { position, heading } = this.zetaPose(cursor);
      const yPlates = cursor.next();
      ends.push({
        pose: { position: position as unknown as Zeta16, heading },
        yPlates,
        frame: cursor.next(),
      });
    }
    const { partner, point } = this.kernel.networkAmong(ends);
    this.words.list(partner);
    this.words.list(point);
  }

  private refs(): void {
    const cursor = this.cursor;
    const network = this.search.network;
    const count = cursor.next();
    const words = this.words;
    for (let r = 0; r < count; r++) {
      const owner = cursor.next();
      const piece = cursor.next();
      const end = cursor.next();
      pushRef(words, network.partner(owner, piece, end));
      const holders = network.pointHolders(owner, piece, end);
      words.push(holders.length);
      for (const holder of holders) pushRef(words, holder);
    }
  }

  private roadWorld: KernelRoadWorld | null = null;
  private readonly roadSurfaces = new Map<number, RoadSurface>();
  private readonly roadCells = new Map<number, RoadCellVolumes>();
  private readonly roadBodies = new Map<number, number>();
  private readonly roadViews = new Map<number, number>();
  private readonly roadCounts: RoadFitCounts = {
    metCells: 0,
    equalCells: 0,
    joinedCells: 0,
    joinedRoadCells: 0,
    mismatchedCells: 0,
    overlappingCells: 0,
  };
  private readonly roadRows: RoadMeetingRows = {
    rows: 0,
    partner: new Int32Array(ROAD_ROWS),
    continues: new Int32Array(ROAD_ROWS),
    level: new Int32Array(ROAD_ROWS),
    mismatched: new Int32Array(ROAD_ROWS),
    ends: new Int32Array(ROAD_ROWS),
    stepped: new Int32Array(ROAD_ROWS),
    stepSixteenths: new Int32Array(ROAD_ROWS),
    unevenSteps: new Uint8Array(ROAD_ROWS),
  };
  private readonly snaps = new RoadSnaps();
  private readonly roadTurns = { preferredRot: 0, direction: 1, turns: 1 };
  private readonly roadHeight: { fixedYLdu: number | null; tablePlates: number } = {
    fixedYLdu: null,
    tablePlates: 0,
  };
  private footprints = new Uint32Array(0);
  private steps = new Int32Array(0);
  private verdicts = new Uint8Array(0);

  private roads(): KernelRoadWorld {
    this.roadWorld ??= new KernelRoadWorld(this.kernel);
    return this.roadWorld;
  }

  private roadView(view: number): number {
    return view === LIVE_VIEW ? view : handleOf(this.roadViews, view);
  }

  private roadSurface(key: number): RoadSurface {
    const surface = this.roadSurfaces.get(key);
    if (!surface) throw new RangeError(`road surface ${key} wasn't sent`);
    return surface;
  }

  private roadVolumes(key: number): RoadCellVolumes {
    const volumes = this.roadCells.get(key);
    if (!volumes) throw new RangeError(`road cells ${key} weren't sent`);
    return volumes;
  }

  private roadPlacement(cursor: LayoutCursor): RoadPlacement {
    const id = cursor.next();
    const surface = this.roadSurface(cursor.next());
    const x = cursor.next();
    const z = cursor.next();
    const yLdu = cursor.next();
    return { id, surface, x, z, yLdu, rot: cursor.next() };
  }

  private road(call: RoadCall): void {
    const world = this.roads();
    switch (call.op) {
      case "surface":
        this.roadSurfaces.set(call.key, call.surface);
        return;
      case "cells":
        this.roadCells.set(call.key, call.volumes);
        return;
      case "body": {
        const key = world.newKey();
        this.roadBodies.set(call.key, key);
        world.body(key, call.boxes, call.count, call.road);
        return;
      }
      case "dropBody":
        world.dropBody(handleOf(this.roadBodies, call.key));
        this.roadBodies.delete(call.key);
        return;
      case "place":
        world.place(call.id, handleOf(this.roadBodies, call.body), call.pose, call.box);
        return;
      case "unplace":
        world.unplace(call.id);
        return;
      case "unplaceAll":
        world.unplaceAll();
        return;
      case "add": {
        const { id, x, z, yLdu, rot } = call;
        world.add({ id, x, z, yLdu, rot, surface: this.roadSurface(call.surface) });
        return;
      }
      case "remove":
        world.remove(call.id);
        return;
      case "clear":
        world.clear();
        return;
      case "touch":
        world.touch(call.minCellX, call.minCellZ, call.maxCellX, call.maxCellZ);
        return;
      case "view":
        this.roadViews.set(call.view, world.view(call.exempt, call.exempt.length, call.carryLdu));
        return;
      case "dropView":
        world.dropView(handleOf(this.roadViews, call.view));
        this.roadViews.delete(call.view);
        return;
      default: {
        const unhandled: never = call;
        throw new Error(`unhandled road call ${String(unhandled)}`);
      }
    }
  }

  private roadLift(): void {
    const cursor = this.cursor;
    const world = this.roads();
    const held = this.roadVolumes(cursor.next());
    const pose = cursor.pose(this.at);
    const footprintCount = cursor.next();
    if (this.footprints.length < footprintCount * FOOTPRINT_WORDS) {
      this.footprints = new Uint32Array(footprintCount * FOOTPRINT_WORDS * 2);
    }
    for (let f = 0; f < footprintCount; f++) {
      const volumes = this.roadVolumes(cursor.next());
      world.footprint(volumes, cursor.next(), cursor.next(), cursor.next(), this.footprints, f);
    }
    const stepCount = cursor.next();
    if (this.steps.length < stepCount * STEP_WORDS) {
      this.steps = new Int32Array(stepCount * STEP_WORDS * 2);
    }
    for (let k = 0; k < stepCount * STEP_WORDS; k++) this.steps[k] = cursor.next();
    const verdicts = footprintCount * stepCount;
    if (this.verdicts.length < verdicts) this.verdicts = new Uint8Array(verdicts * 2);
    world.lift(held, pose, this.footprints, footprintCount, this.steps, stepCount, this.verdicts);
    this.words.list(this.verdicts, verdicts);
  }

  private readonly refillTiles = new RefillTiles();
  private readonly refillPlates: RoadCellVolumes[] = [];

  private roadRefill(): void {
    const cursor = this.cursor;
    const world = this.roads();
    const held = this.roadVolumes(cursor.next());
    const pose = cursor.pose(this.at);
    const footprintCount = cursor.next();
    if (this.footprints.length < footprintCount * FOOTPRINT_WORDS) {
      this.footprints = new Uint32Array(footprintCount * FOOTPRINT_WORDS * 2);
    }
    for (let f = 0; f < footprintCount; f++) {
      const volumes = this.roadVolumes(cursor.next());
      world.footprint(volumes, cursor.next(), cursor.next(), cursor.next(), this.footprints, f);
    }
    const plates = this.refillPlates;
    plates.length = 0;
    const plateCount = cursor.next();
    for (let p = 0; p < plateCount; p++) plates.push(this.roadVolumes(cursor.next()));
    const stepCount = cursor.next();
    if (this.steps.length < stepCount * STEP_WORDS) {
      this.steps = new Int32Array(stepCount * STEP_WORDS * 2);
    }
    for (let k = 0; k < stepCount * STEP_WORDS; k++) this.steps[k] = cursor.next();
    const into = this.refillTiles;
    const step = world.refill(
      held,
      pose,
      this.footprints,
      footprintCount,
      plates,
      this.steps,
      stepCount,
      into,
    );
    const words = this.words;
    words.push(step);
    words.push(into.count);
    for (let t = 0; t < into.count; t++) {
      words.push(into.plate[t] ?? 0);
      words.push(into.x[t] ?? 0);
      words.push(into.z[t] ?? 0);
      words.push(into.rot[t] ?? 0);
    }
  }

  private roadReport(): void {
    const report = this.roads().report();
    const words = this.words;
    words.push(report.placements);
    words.push(report.joinedCells);
    words.push(report.openCells);
    words.push(report.flushCells);
    words.push(report.mismatchedCells);
    words.list(report.placementCells);
    words.push(report.overlaps.length);
    for (const [a, b] of report.overlaps) {
      words.push(a);
      words.push(b);
    }
    words.push(report.segments.length);
    report.segments.forEach((segment, s) => {
      words.push(segment.placement);
      words.push(ROAD_SIDES.indexOf(segment.side));
      words.push(segment.line);
      words.push(segment.from);
      words.push(segment.to);
      words.push(segment.topLdu);
      words.push(ROAD_STATUSES.indexOf(segment.status));
      words.push(report.endedSegments[s] ?? 0);
    });
  }

  private connector(call: ConnectorCall): void {
    const kernel = this.kernel;
    switch (call.op) {
      case "clear":
        kernel.clearConnectors();
        return;
      case "place": {
        const count = call.words.length / CONNECTOR_WORDS;
        kernel.connectorWords(count).set(call.words);
        kernel.place(call.placement, count);
        return;
      }
      case "hold": {
        const count = call.words.length / CONNECTOR_WORDS;
        kernel.connectorWords(count).set(call.words);
        kernel.hold(call.lattice, count);
        return;
      }
      default: {
        const unhandled: never = call;
        throw new Error(`unhandled connector call ${String(unhandled)}`);
      }
    }
  }

  private readonly guideways = new Map<number, number>();
  private readonly envelopes = new Map<number, number | null>();

  private envelope(call: EnvelopeCall): void {
    const kernel = this.kernel;
    switch (call.op) {
      case "guideway": {
        try {
          const made = kernel.guidewayNew(call.guideway);
          this.guideways.set(call.handle, made.handle);
          this.reply({
            kind: "guideway",
            handle: call.handle,
            refused: made.refused,
            failed: null,
          });
        } catch (error) {
          const failed = error instanceof Error ? error.message : String(error);
          this.reply({ kind: "guideway", handle: call.handle, refused: [], failed });
        }
        return;
      }
      case "envelope": {
        const guideway = this.guideways.get(call.guideway);
        try {
          const made =
            guideway === undefined ? "refused" : kernel.envelopeNew(guideway, call.sections);
          this.envelopes.set(call.handle, typeof made === "number" ? made : null);
          const built = typeof made === "number";
          this.reply({ kind: "envelope", handle: call.handle, made: built, failed: null });
        } catch (error) {
          const failed = error instanceof Error ? error.message : String(error);
          this.envelopes.set(call.handle, null);
          this.reply({ kind: "envelope", handle: call.handle, made: false, failed });
        }
        return;
      }
      case "check": {
        const envelope = this.envelopes.get(call.handle) ?? null;
        if (envelope !== null && this.background) {
          const verdict = kernel.envelopeCheckStart(
            envelope,
            call.boxes,
            call.count,
            call.budget,
            call.units,
          );
          if (verdict === null) {
            this.clearancesOwed.push({
              handle: call.handle,
              envelope,
              job: call.job,
              units: call.units,
            });
            return;
          }
          this.reply({ kind: "clearance", job: call.job, verdict });
          return;
        }
        const verdict = envelope === null ? CLEAR_VERDICT : checked(kernel, envelope, call);
        this.reply({ kind: "clearance", job: call.job, verdict });
        return;
      }
      case "outline": {
        const envelope = this.envelopes.get(call.handle) ?? null;
        if (envelope !== null && this.background) {
          this.outlinesOwed.push({ handle: call.handle, envelope, call });
          return;
        }
        const segments = envelope === null ? NO_SEGMENTS : outlined(kernel, envelope, call);
        this.reply({ kind: "outline", job: call.job, segments: segments.slice() });
        return;
      }
      case "dropGuideway": {
        const guideway = this.guideways.get(call.handle);
        if (guideway !== undefined) kernel.guidewayDrop(guideway);
        this.guideways.delete(call.handle);
        return;
      }
      case "dropEnvelope": {
        const envelope = this.envelopes.get(call.handle);
        if (envelope !== undefined && envelope !== null) kernel.envelopeDrop(envelope);
        this.envelopes.delete(call.handle);
        return;
      }
      default: {
        const unhandled: never = call;
        throw new Error(`unhandled envelope call ${String(unhandled)}`);
      }
    }
  }

  private readonly reheld: number[] = [];
  private readonly settledSupport: number[] = [];
  private readonly noteReheld = (node: number): void => {
    this.reheld.push(node);
  };
  private readonly noteSupport = (node: number, support: number): void => {
    this.settledSupport.push(node, support);
  };

  private engine(call: EngineCall): void {
    const kernel = this.kernel;
    switch (call.op) {
      case "supportSet":
        kernel.supportSet(call.node, call.anchored, call.holders, call.holders.length);
        return;
      case "supportRemove":
        kernel.supportRemove(call.node);
        return;
      case "supportClear":
        kernel.supportClear();
        this.reheld.length = 0;
        return;
      case "supportReplace":
        kernel.supportHoldees(call.node, this.noteReheld);
        return;
      case "supportSettle": {
        this.settledSupport.length = 0;
        kernel.supportSettle(this.noteSupport);
        this.reply({
          kind: "support",
          reheld: this.reheld.splice(0),
          settled: [...this.settledSupport],
        });
        return;
      }
      case "studdedRest":
        this.reply({
          kind: "studdedRest",
          ticket: call.ticket,
          rests: kernel.trackStuddedRest(
            handleOf(this.clearances, call.tops),
            call.outline,
            call.cells,
            call.cells.length / 2,
          ),
        });
        return;
      case "ladder":
        this.reply({
          kind: "ladder",
          ticket: call.ticket,
          laid: [...kernel.trackLadder(call.ladder)],
        });
        return;
      default: {
        const unhandled: never = call;
        throw new Error(`unhandled engine call ${String(unhandled)}`);
      }
    }
  }

  private closure(call: ClosureCall): void {
    const kernel = this.kernel;
    switch (call.op) {
      case "clearanceNew":
        this.clearances.set(call.handle, kernel.clearanceNew());
        return;
      case "clearanceTruncate":
        kernel.clearanceTruncate(handleOf(this.clearances, call.handle), call.count);
        return;
      case "clearanceAdd":
        kernel.clearanceAdd(handleOf(this.clearances, call.handle), call.outlines);
        return;
      case "clearanceDrop":
        kernel.clearanceDrop(handleOf(this.clearances, call.handle));
        this.clearances.delete(call.handle);
        return;
      case "kitNew":
        this.kits.set(call.handle, kernel.trackKitNew(call.kit));
        return;
      case "kitDrop":
        kernel.trackKitDrop(handleOf(this.kits, call.handle));
        this.kits.delete(call.handle);
        return;
      case "begin": {
        const { begin } = call;
        this.jobs.set(
          call.job,
          kernel.closureBegin({
            ...begin,
            kit: handleOf(this.kits, begin.kit),
            clearance: handleOf(this.clearances, begin.clearance),
            studlessTops: handleOf(this.clearances, begin.studlessTops),
          }),
        );
        return;
      }
      case "advance": {
        const status: KernelClosureStatus = kernel.closureAdvance(
          handleOf(this.jobs, call.job),
          call.budget,
          this.query,
        );
        const stepped = this.stepped;
        stepped.job = call.job;
        stepped.status = status;
        stepped.run = status === "exact" ? kernel.closureRun() : NO_RUN;
        stepped.blocker = status === "blocked" ? kernel.closureBlocker() : 0;
        this.reply(stepped);
        return;
      }
      case "answer":
        kernel.closureAnswer(handleOf(this.jobs, call.job), call.supported);
        return;
      case "drop":
        kernel.closureDrop(handleOf(this.jobs, call.job));
        this.jobs.delete(call.job);
        return;
      default: {
        const unhandled: never = call;
        throw new Error(`unhandled closure call ${String(unhandled)}`);
      }
    }
  }

  private proposals(proposals: KernelProposals | null): void {
    const words = this.words;
    if (proposals === null) {
      words.push(ABSENT);
      return;
    }
    words.push(proposals.completions.length);
    for (const completion of proposals.completions) {
      words.push(completion.part);
      words.pose(completion.pose);
      words.push(completion.orientation);
      for (const k of completion.offset) words.push(k);
      for (const [placement, connector] of completion.joins) {
        words.push(placement);
        words.push(connector);
      }
      for (const k of completion.rank) words.push(k);
    }
    words.push(proposals.unmet.length);
    for (const joins of proposals.unmet) {
      for (const [placement, connector] of joins) {
        words.push(placement);
        words.push(connector);
      }
    }
  }
}

function checked(
  kernel: LayoutKernel,
  envelope: number,
  call: Extract<EnvelopeCall, { op: "check" }>,
): KernelClearance {
  let verdict = kernel.envelopeCheckStart(
    envelope,
    call.boxes,
    call.count,
    call.budget,
    call.units,
  );
  while (verdict === null) verdict = kernel.envelopeCheckResume(envelope, call.units);
  return verdict;
}

function outlined(
  kernel: LayoutKernel,
  envelope: number,
  call: Extract<EnvelopeCall, { op: "outline" }>,
): Float64Array {
  let segments = kernel.envelopeOutline(envelope, call.stepLdu, call.pairs);
  while (segments === null) segments = kernel.envelopeOutline(envelope, call.stepLdu, call.pairs);
  return segments;
}

function handleOf(handles: ReadonlyMap<number, number>, handle: number): number {
  const found = handles.get(handle);
  if (found === undefined) throw new RangeError(`the layout worker has no handle ${handle}`);
  return found;
}

function pushRef(words: LayoutWords, ref: NetworkEndRef | null): void {
  words.push(ref?.owner ?? ABSENT);
  words.push(ref?.piece ?? ABSENT);
  words.push(ref?.end ?? ABSENT);
}

function sameIds(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  if (a.size !== b.size) return false;
  for (const value of a) if (!b.has(value)) return false;
  return true;
}

function copySet(from: ReadonlySet<number>, to: Set<number>): void {
  if (sameIds(from, to)) return;
  if (to.size > 0) to.clear();
  for (const value of from) to.add(value);
}
