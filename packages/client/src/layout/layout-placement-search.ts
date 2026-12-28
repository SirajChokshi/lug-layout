import {
  type IdList,
  LAYOUT_ASK,
  LAYOUT_EDIT,
  readModelJobs,
  readModelTable,
  stageModelTable,
  type BuiltBody,
  type PartBoxes,
  type BodyFacts,
  type CellVolumes,
  type ConnectorTable,
  type KernelModelTable,
  type LatticePose,
  type LayoutCursor,
  type LayoutWords,
  type MateReport,
  type ModelConnectors,
  type ModelTrackPiece,
  type OverlapHit,
  type PartInstances,
  type PartSolid,
  type PlacementBody,
  type PlacementChoice,
  type PlacementWindow,
  type SearchStep,
  type SnapMating,
  type Stranding,
  type TableCover,
  type TrackEnd,
} from "@brr/domain";
import { inject, injectable } from "inversify";
import type { CarriedModel } from "../edit/hole-pins.ts";
import { LAYOUT_LINK, SNAP_MATING } from "../tokens.ts";
import { HOVER_PLAN, type HoverPlan, type LayoutLink } from "./layout-link.ts";

export type { PlacementBody, PlacementChoice, PlacementWindow, SearchStep, Stranding };

const SETTLED_AT_ONCE = 0;

export type StrandingOverrides = ReadonlyMap<number, boolean>;

export interface TableStanding {
  stands: boolean;
  coveredSeen: boolean;
}

export interface JoinedSearchItem {
  readonly placement: number | undefined;
  readonly connectors: () => ModelConnectors;
  readonly pose: LatticePose;
  readonly box: {
    readonly minX: number;
    readonly minY: number;
    readonly minZ: number;
    readonly maxX: number;
    readonly maxY: number;
    readonly maxZ: number;
  };
}

export interface IPlacementSearch {
  body(item: string, facts: BodyFacts): PlacementBody;
  model(
    parts: ReadonlyArray<ConnectorTable | null>,
    instances: PartInstances,
    trackEnds: ReadonlyArray<TrackEnd>,
    trackPieces?: ReadonlyArray<ModelTrackPiece>,
    table?: KernelModelTable,
  ): ModelConnectors;
  add(placement: number, body: PlacementBody, pose: LatticePose, onTable: boolean | string): void;
  remove(placement: number): void;
  insertFixed(owner: number, model: ModelConnectors): void;
  removeFixed(owner: number): void;
  clear(): void;
  supplyShapes(
    body: PlacementBody,
    parts: Float64Array,
    solids: ReadonlyArray<readonly [number, PartSolid]>,
  ): void;
  search(
    body: PlacementBody,
    window: PlacementWindow,
    tableYPlates: number,
    moving: number | null,
    out: PlacementChoice,
  ): void;
  begin(
    body: PlacementBody,
    window: PlacementWindow,
    tableYPlates: number,
    moving: number | null,
    out: PlacementChoice,
  ): number;
  planHover(body: PlacementBody | null, baseTop: number, lift: boolean, turn: boolean): void;
  ownerTop(owner: number, topLdu: number): void;
  deferred(): boolean;
  advance(ticket: number, deadlineMs: number): SearchStep;
  step(ticket: number, budget: number): SearchStep;
  cancel(): void;
  evaluate(model: ModelConnectors, pose: LatticePose, out: MateReport): void;
  restingOn(volumes: CellVolumes, pose: LatticePose, moving: number | null): ReadonlyArray<number>;
  restingOnInto(
    volumes: CellVolumes,
    pose: LatticePose,
    moving: number | null,
    out: number[],
  ): number;
  bridgesChanged(): void;
  shapesChanged(): void;
  carry(anchor: CarriedModel, members: ReadonlyArray<CarriedModel>): void;
  uncarry(): void;
  strandedByRemoval(placements: ReadonlySet<number>, overrides: StrandingOverrides): Stranding;
  joinedComponents(items: ReadonlyArray<JoinedSearchItem>): number[];
  withdrawn<T>(placements: ReadonlySet<number>, during: () => T): T;
  settleWithdrawn(): void;
  pinModels(models: ReadonlySet<ModelConnectors>): void;
  check(body: PlacementBody, pose: LatticePose, tableYPlates: number, out: PlacementChoice): void;
  accepts(
    body: PlacementBody,
    pose: LatticePose,
    tableYPlates: number,
    overlap: OverlapHit,
  ): boolean;
  standsLifting(
    body: PlacementBody,
    pose: LatticePose,
    tableYPlates: number,
    liftableTopLdu: number,
    lifted: IdList,
    overlap: OverlapHit,
  ): boolean;
  revision(): number;
  has(placement: number): boolean;
  holdingMates(placement: number, holders?: Set<number>): number;
  heldBy(asked: Int32Array, count: number, connections: Int32Array): void;
  carried(payload: Int32Array): Int32Array;
  recheckNeighbours(placement: number): Int32Array;
  matedPartners(placement: number, out: Set<number>): void;
  partnersReaching(placement: number, region: Float64Array, out: Set<number>): void;
  partnersOfConnectors(model: ModelConnectors, pose: LatticePose, out: Set<number>): void;
  connectorCount(placement: number): number;
  connections(placement: number): number;
  keepsConnectionsMoved(placement: number, dxLdu: number, dzLdu: number): boolean;
  overlapOf(placement: number): number;
  standsOnTable(
    placement: number,
    tableYPlates: number,
    cover: TableCover | null,
    out: TableStanding,
  ): boolean;
}

const NO_MOVING = -1;
const NO_CARRIED = -1;
const ABSENT = -1;
const SETTLED = 1;
const STRANDED: { kind: "stranded"; placement: number }[] = [];
const NOT_STRANDED: Stranding = { kind: "none" };
const NO_OVERRIDES: StrandingOverrides = new Map();
const PART_BOX_INTS = 6;
const NO_PART_BOXES: PartBoxes = { boxes: new Int32Array(0) };
const FIXED_TAG = -2;
const AIM_WORDS = 32;
const EVERY_TURN = 4;
const NEXT_TURN = 1;

type PlacementCountAsk =
  | typeof LAYOUT_ASK.holdingMates
  | typeof LAYOUT_ASK.connections
  | typeof LAYOUT_ASK.overlapOf;

interface Fixed {
  readonly model: ModelConnectors;
  readonly words: Float64Array;
}

interface Placed {
  readonly body: PlacementBody;
  readonly words: Float64Array;
}

function strandedAt(placement: number): Stranding {
  let stranded = STRANDED[placement];
  if (!stranded) {
    stranded = { kind: "stranded", placement };
    STRANDED[placement] = stranded;
  }
  return stranded;
}

@injectable()
export class LayoutPlacementSearch implements IPlacementSearch {
  private readonly placed = new Map<number, Placed>();
  private readonly fixed = new Map<number, Fixed>();
  private pinned: ReadonlySet<ModelConnectors> = new Set();
  private edits = 0;
  private walk = SETTLED_AT_ONCE;
  private walkRevision = 0;
  private walkWorker = 0;
  private walkOut: PlacementChoice | null = null;
  private aimWords = new Float64Array(AIM_WORDS);
  private aimCount = 0;
  private aimGeneration = -1;
  private aimGenerationB = -1;
  private aimed = SETTLED_AT_ONCE;
  private aimCarried: CarriedModel | null = null;
  private carriedAnchor: CarriedModel | null = null;
  private carriedMembers: ReadonlyArray<CarriedModel> = [];
  private readonly owners: number[] = [];

  constructor(
    @inject(LAYOUT_LINK) private readonly link: LayoutLink,
    @inject(SNAP_MATING) private readonly mating: SnapMating,
  ) {
    link.onLaidChange(() => {
      this.edits++;
    });
  }

  private readonly builtBodies = new WeakMap<BodyFacts, BuiltBody>();

  private builtBody(facts: BodyFacts): BuiltBody {
    const known = this.builtBodies.get(facts);
    if (known) return known;
    const boxCount = Math.floor(facts.partBoxes.length / PART_BOX_INTS);
    const complete =
      facts.table !== undefined &&
      facts.prebuiltVolumes !== undefined &&
      facts.prebuiltStuds !== undefined &&
      (facts.prebuiltBoxes !== undefined || boxCount === 0);
    const answer = complete ? null : this.link.bodyBuild(facts);
    const built =
      answer && (answer.volumes >= 0 || answer.studs >= 0 || answer.boxes >= 0)
        ? readModelJobs(answer.out, facts.instances.count)
        : [];
    const volumeResult = facts.prebuiltVolumes ?? built[answer?.volumes ?? -1];
    const studResult = facts.prebuiltStuds ?? built[answer?.studs ?? -1];
    const boxResult = facts.prebuiltBoxes ?? built[answer?.boxes ?? -1];
    if (!volumeResult || !studResult) throw new Error("a model's body needs the layout module");
    if (boxCount > 0 && !boxResult) throw new Error("a model's part boxes need the layout module");
    const made: BuiltBody = {
      table:
        facts.table ?? (answer ? readModelTable(answer.out, facts.instances.count) : undefined),
      volumes: volumeResult,
      studs: studResult,
      boxes: boxResult
        ? { boxes: Int32Array.from(boxResult.out, (word) => word | 0) }
        : NO_PART_BOXES,
    };
    this.builtBodies.set(facts, made);
    return made;
  }

  body(item: string, facts: BodyFacts): PlacementBody {
    const body = this.mating.body(facts, this.builtBody(facts));
    this.link.registerBody(item, facts, body);
    return body;
  }

  model(
    parts: ReadonlyArray<ConnectorTable | null>,
    instances: PartInstances,
    trackEnds: ReadonlyArray<TrackEnd>,
    trackPieces: ReadonlyArray<ModelTrackPiece> = [],
    table?: KernelModelTable,
  ): ModelConnectors {
    const model = this.mating.model(
      parts,
      instances,
      trackEnds,
      trackPieces,
      table ??
        readModelTable(
          this.link.modelBuild(stageModelTable(parts, instances, this.mating.shapes)),
          instances.count,
        ),
    );
    this.link.registerModel(model, instances.matrices);
    return model;
  }

  private bodyId(body: PlacementBody): number {
    return this.link.bodyId(body);
  }

  private volumesId(volumes: CellVolumes): number {
    return this.link.volumesId(volumes);
  }

  private modelId(model: ModelConnectors): number {
    return this.link.modelId(model);
  }

  add(placement: number, body: PlacementBody, pose: LatticePose, onTable: boolean): void {
    if (this.placed.has(placement)) {
      throw new RangeError(`placement ${placement} is already placed`);
    }
    const words = this.link.editWords();
    words.push(placement);
    words.push(this.bodyId(body));
    words.pose(pose);
    words.push(onTable === false ? 0 : 1);
    const placedWords = words.words.slice(0, words.count);
    this.placed.set(placement, { body, words: placedWords });
    this.link.changeWorld(placedWords, placedWords.length);
    this.edits++;
    this.link.edit(LAYOUT_EDIT.add);
  }

  remove(placement: number): void {
    const placed = this.placed.get(placement);
    if (!placed) throw new RangeError(`placement ${placement} is not placed`);
    this.placed.delete(placement);
    this.link.changeWorld(placed.words, placed.words.length);
    this.edits++;
    this.link.editWords().push(placement);
    this.link.edit(LAYOUT_EDIT.remove);
  }

  insertFixed(owner: number, model: ModelConnectors): void {
    if (this.fixed.has(owner)) throw new RangeError(`fixed connectors ${owner} are already in`);
    const words = this.link.editWords();
    words.push(owner);
    words.push(this.modelId(model));
    const fixedWords = Float64Array.of(FIXED_TAG, owner, this.modelId(model));
    this.fixed.set(owner, { model, words: fixedWords });
    this.link.changeWorld(fixedWords, fixedWords.length);
    this.edits++;
    this.link.edit(LAYOUT_EDIT.insertFixed);
  }

  removeFixed(owner: number): void {
    const fixed = this.fixed.get(owner);
    if (!fixed) throw new RangeError(`fixed connectors ${owner} aren't in`);
    this.fixed.delete(owner);
    this.link.changeWorld(fixed.words, fixed.words.length);
    this.edits++;
    this.link.editWords().push(owner);
    this.link.edit(LAYOUT_EDIT.removeFixed);
  }

  supplyShapes(
    body: PlacementBody,
    parts: Float64Array,
    solids: ReadonlyArray<readonly [number, PartSolid]>,
  ): void {
    this.link.slantedParts(body, parts, solids);
  }

  clear(): void {
    if (this.placed.size > 0 || this.fixed.size > 0) {
      for (const { words } of this.placed.values()) this.link.changeWorld(words, words.length);
      for (const { words } of this.fixed.values()) this.link.changeWorld(words, words.length);
      this.placed.clear();
      this.fixed.clear();
      this.edits++;
    }
    this.link.editWords();
    this.link.edit(LAYOUT_EDIT.clear);
  }

  search(
    body: PlacementBody,
    window: PlacementWindow,
    tableYPlates: number,
    moving: number | null,
    out: PlacementChoice,
  ): void {
    const ticket = this.begin(body, window, tableYPlates, moving, out);
    if (ticket !== SETTLED_AT_ONCE) this.step(ticket, Number.POSITIVE_INFINITY);
  }

  begin(
    body: PlacementBody,
    window: PlacementWindow,
    tableYPlates: number,
    moving: number | null,
    out: PlacementChoice,
  ): number {
    this.cancel();
    const words = this.link.request();
    words.push(this.bodyId(body));
    words.pose(window);
    words.push(window.cells);
    words.push(window.plates);
    words.push(window.turns);
    words.push(window.radiusLdu);
    words.push(window.firstTurn);
    words.push(tableYPlates);
    words.push(moving ?? NO_MOVING);
    const walk = this.walkFor(words);
    words.push(walk);
    this.pushCarried(words);
    const answer =
      this.hovering && this.link.deferred
        ? this.link.hover(this.hoverPlan)
        : this.link.ask(LAYOUT_ASK.aim);
    this.aimed = SETTLED_AT_ONCE;
    const settled = answer.next() === SETTLED;
    answer.choice(out);
    if (settled) return SETTLED_AT_ONCE;
    if (this.walk !== walk) this.link.walkRunning(walk);
    this.walk = walk;
    this.walkRevision = this.edits;
    this.walkWorker = this.link.restarts;
    this.walkOut = out;
    return walk;
  }

  private hovering = false;
  private readonly hoverPlan: HoverPlan = {
    model: ABSENT,
    volumes: ABSENT,
    baseTop: 0,
    flags: 0,
    turnWalk: 0,
  };
  private turnWalk = 0;

  planHover(body: PlacementBody | null, baseTop: number, lift: boolean, turn: boolean): void {
    this.hovering = body !== null;
    if (body === null) return;
    const plan = this.hoverPlan;
    plan.model = this.modelId(body.model);
    plan.volumes = this.volumesId(body.volumes);
    plan.baseTop = baseTop;
    plan.flags = (lift ? HOVER_PLAN.lift : 0) | (turn ? HOVER_PLAN.turn : 0) | HOVER_PLAN.holes;
  }

  deferred(): boolean {
    return this.link.deferred;
  }

  ownerTop(owner: number, topLdu: number): void {
    const words = this.link.editWords();
    words.push(owner);
    words.push(topLdu);
    this.link.edit(LAYOUT_EDIT.ownerTop);
  }

  private walkFor(words: LayoutWords): number {
    const generation = this.link.generation;
    const generationB = this.link.generationB;
    const aim = this.aimWords;
    let same = this.aimed !== SETTLED_AT_ONCE && this.aimGeneration === generation;
    same &&= this.aimGenerationB === generationB;
    same &&= aim.length >= words.count;
    for (let k = 0; same && k < words.count; k++) same = aim[k] === words.words[k];
    if (same && this.aimCount === words.count && this.aimCarried === this.carriedAnchor) {
      return this.aimed;
    }
    this.aimCarried = this.carriedAnchor;
    if (this.hovering && this.turnWalk !== 0 && this.isTurnAim(words)) {
      const walk = this.turnWalk;
      this.turnWalk = 0;
      if (aim.length < words.count) this.aimWords = new Float64Array(words.count * 2);
      for (let k = 0; k < words.count; k++) this.aimWords[k] = words.words[k] ?? 0;
      this.aimCount = words.count;
      this.aimGeneration = generation;
      this.aimGenerationB = generationB;
      this.aimed = walk;
      return walk;
    }
    if (aim.length < words.count) this.aimWords = new Float64Array(words.count * 2);
    for (let k = 0; k < words.count; k++) this.aimWords[k] = words.words[k] ?? 0;
    this.aimCount = words.count;
    this.aimGeneration = generation;
    this.aimGenerationB = generationB;
    this.aimed = this.link.beginWalk();
    if (this.hovering && (this.hoverPlan.flags & HOVER_PLAN.turn) !== 0) {
      this.turnWalk = this.link.reserveWalk();
      this.hoverPlan.turnWalk = this.turnWalk;
    }
    return this.aimed;
  }

  carry(anchor: CarriedModel, members: ReadonlyArray<CarriedModel>): void {
    this.carriedAnchor = anchor;
    this.carriedMembers = members;
  }

  uncarry(): void {
    this.carriedAnchor = null;
  }

  private pushCarried(words: LayoutWords): void {
    const anchor = this.carriedAnchor;
    if (anchor === null) {
      words.push(NO_CARRIED);
      return;
    }
    const members = this.carriedMembers;
    words.push(members.length);
    words.push(this.modelId(anchor.model));
    words.pose(anchor.pose);
    for (const member of members) {
      words.push(this.modelId(member.model));
      words.pose(member.pose);
    }
  }

  private isTurnAim(words: LayoutWords): boolean {
    const withdrawn = words.words[0] ?? 0;
    const laidAt = 1 + withdrawn;
    const prefix = laidAt + 1 + (words.words[laidAt] ?? 0);
    return words.words[prefix + 7] === EVERY_TURN && words.words[prefix + 9] === NEXT_TURN;
  }

  advance(ticket: number, deadlineMs: number): SearchStep {
    return this.stepWalk(ticket, deadlineMs, -1);
  }

  step(ticket: number, budget: number): SearchStep {
    return this.stepWalk(ticket, Number.POSITIVE_INFINITY, budget);
  }

  private stepWalk(ticket: number, deadlineMs: number, budget: number): SearchStep {
    const out = this.walkOut;
    if (ticket !== this.walk || ticket === SETTLED_AT_ONCE || out === null) return "stale";
    if (this.walkRevision !== this.edits || this.walkWorker !== this.link.restarts) {
      this.cancel();
      return "stale";
    }
    const answer = this.link.walkAnswer(ticket, deadlineMs, budget);
    if (answer === null) return "running";
    this.walk = SETTLED_AT_ONCE;
    this.walkOut = null;
    if (answer.next() !== SETTLED) return "stale";
    answer.choice(out);
    return "settled";
  }

  cancel(): void {
    if (this.walk === SETTLED_AT_ONCE) return;
    this.link.walkCancelled(this.walk);
    this.walk = SETTLED_AT_ONCE;
    this.walkOut = null;
    if (this.walkWorker !== this.link.restarts) return;
    this.link.editWords();
    this.link.edit(LAYOUT_EDIT.cancelWalk);
  }

  private posed(id: number, pose: LatticePose): LayoutWords {
    const words = this.link.request();
    words.push(id);
    words.pose(pose);
    return words;
  }

  evaluate(model: ModelConnectors, pose: LatticePose, out: MateReport): void {
    this.posed(this.modelId(model), pose);
    this.link.ask(LAYOUT_ASK.evaluate).mates(out, this.link.mainShape);
  }

  restingOn(volumes: CellVolumes, pose: LatticePose, moving: number | null): ReadonlyArray<number> {
    const owners: number[] = [];
    this.restingOnInto(volumes, pose, moving, owners);
    return owners;
  }

  restingOnInto(
    volumes: CellVolumes,
    pose: LatticePose,
    moving: number | null,
    out: number[],
  ): number {
    const words = this.posed(this.volumesId(volumes), pose);
    words.push(moving ?? NO_MOVING);
    this.link.ask(LAYOUT_ASK.restingOn).list(out);
    return out.length;
  }

  bridgesChanged(): void {
    this.edits++;
    this.link.editWords();
    this.link.edit(LAYOUT_EDIT.bridgesChanged);
  }

  shapesChanged(): void {
    this.bridgesChanged();
    this.link.nextEpoch();
  }

  strandedByRemoval(placements: ReadonlySet<number>, overrides: StrandingOverrides): Stranding {
    const words = this.link.request();
    words.ids(placements);
    words.push(overrides.size);
    for (const [placement, onTable] of overrides) {
      words.push(placement);
      words.push(onTable ? 1 : 0);
    }
    const stranded = this.link.ask(LAYOUT_ASK.stranded).next();
    return stranded === ABSENT ? NOT_STRANDED : strandedAt(stranded);
  }

  joinedComponents(items: ReadonlyArray<JoinedSearchItem>): number[] {
    const models = items.map((item, i) => {
      if (item.placement === undefined) return -1;
      const a = item.box;
      const touches = items.some((other, j) => {
        const b = other.box;
        return (
          j !== i &&
          other.placement !== undefined &&
          a.minX <= b.maxX &&
          b.minX <= a.maxX &&
          a.minY <= b.maxY &&
          b.minY <= a.maxY &&
          a.minZ <= b.maxZ &&
          b.minZ <= a.maxZ
        );
      });
      return touches ? this.modelId(item.connectors()) : -1;
    });
    if (models.every((model) => model < 0)) return items.map((_, index) => index);
    const words = this.link.request();
    words.push(items.length);
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item) continue;
      const { placement, box } = item;
      words.push(placement === undefined ? 0 : 1);
      words.push(placement ?? 0);
      words.push(models[i] ?? -1);
      words.pose(item.pose);
      words.push(box.minX);
      words.push(box.minY);
      words.push(box.minZ);
      words.push(box.maxX);
      words.push(box.maxY);
      words.push(box.maxZ);
    }
    return this.link.ask(LAYOUT_ASK.joinedComponents).list([]);
  }

  withdrawn<T>(placements: ReadonlySet<number>, during: () => T): T {
    return this.link.withdrawn(placements, during);
  }

  settleWithdrawn(): void {
    this.link.editWords();
    this.link.edit(LAYOUT_EDIT.settleWithdrawn);
  }

  pinModels(models: ReadonlySet<ModelConnectors>): void {
    this.pinned = models;
    const words = this.link.editWords();
    words.push(models.size);
    for (const model of models) words.push(this.modelId(model));
    this.link.edit(LAYOUT_EDIT.pinModels);
  }

  check(body: PlacementBody, pose: LatticePose, tableYPlates: number, out: PlacementChoice): void {
    this.posed(this.bodyId(body), pose).push(tableYPlates);
    this.link.ask(LAYOUT_ASK.check).choice(out);
  }

  accepts(
    body: PlacementBody,
    pose: LatticePose,
    tableYPlates: number,
    overlap: OverlapHit,
  ): boolean {
    this.posed(this.bodyId(body), pose).push(tableYPlates);
    const answer = this.link.ask(LAYOUT_ASK.accepts);
    const accepted = answer.next() === 1;
    answer.overlap(overlap);
    return accepted;
  }

  standsLifting(
    body: PlacementBody,
    pose: LatticePose,
    tableYPlates: number,
    liftableTopLdu: number,
    lifted: IdList,
    overlap: OverlapHit,
  ): boolean {
    const words = this.posed(this.bodyId(body), pose);
    words.push(tableYPlates);
    words.push(liftableTopLdu);
    const answer = this.link.ask(LAYOUT_ASK.standsLifting);
    const stands = answer.next() === 1;
    answer.idList(lifted);
    answer.overlap(overlap);
    return stands;
  }

  revision(): number {
    return this.edits;
  }

  has(placement: number): boolean {
    return this.placed.has(placement);
  }

  private one(op: PlacementCountAsk, placement: number): number {
    this.link.request().push(placement);
    return this.link.ask(op).next();
  }

  holdingMates(placement: number, holders?: Set<number>): number {
    this.link.request().push(placement);
    const answer = this.link.ask(LAYOUT_ASK.holdingMates);
    const holding = answer.next();
    if (holders) readInto(answer, holders);
    return holding;
  }

  heldBy(asked: Int32Array, count: number, connections: Int32Array): void {
    this.link.heldBy(asked, count, connections);
  }

  carried(payload: Int32Array): Int32Array {
    const answer = this.link.editCheck("carry", payload, payload.length);
    return answer.slice(0, this.link.editAnswered);
  }

  recheckNeighbours(placement: number): Int32Array {
    return this.link.recheckNeighbours(placement);
  }

  matedPartners(placement: number, out: Set<number>): void {
    this.link.request().push(placement);
    readInto(this.link.ask(LAYOUT_ASK.matedPartners), out);
  }

  partnersReaching(placement: number, region: Float64Array, out: Set<number>): void {
    const words = this.link.request();
    words.push(placement);
    for (let k = 0; k < region.length; k++) words.push(region[k] ?? 0);
    out.clear();
    readInto(this.link.ask(LAYOUT_ASK.partnersReaching), out);
  }

  partnersOfConnectors(model: ModelConnectors, pose: LatticePose, out: Set<number>): void {
    this.posed(this.modelId(model), pose);
    out.clear();
    readInto(this.link.ask(LAYOUT_ASK.partnersOfConnectors), out);
  }

  connectorCount(placement: number): number {
    const placed = this.placed.get(placement);
    if (!placed) throw new RangeError(`placement ${placement} is not placed`);
    return placed.body.model.count + placed.body.model.trackEndCount;
  }

  connections(placement: number): number {
    return this.one(LAYOUT_ASK.connections, placement);
  }

  keepsConnectionsMoved(placement: number, dxLdu: number, dzLdu: number): boolean {
    const words = this.link.request();
    words.push(placement);
    words.push(dxLdu);
    words.push(dzLdu);
    return this.link.ask(LAYOUT_ASK.keepsConnectionsMoved).next() === 1;
  }

  overlapOf(placement: number): number {
    return this.one(LAYOUT_ASK.overlapOf, placement);
  }

  standsOnTable(
    placement: number,
    tableYPlates: number,
    cover: TableCover | null,
    out: TableStanding,
  ): boolean {
    const revision = cover === null ? 0 : this.link.trackEngine().clearanceVersion(cover.clearance);
    const words = this.link.request();
    words.push(placement);
    words.push(tableYPlates);
    if (cover === null) {
      words.push(ABSENT);
    } else {
      words.push(cover.clearance);
      words.push(cover.tracks);
      words.push(revision);
      words.list(cover.skipped);
    }
    const answer = this.link.ask(LAYOUT_ASK.standsOnTable);
    out.stands = answer.next() === 1;
    out.coveredSeen = answer.next() === 1;
    return out.stands;
  }
}

function readInto(answer: LayoutCursor, out: Set<number>): void {
  const count = answer.next();
  for (let k = 0; k < count; k++) out.add(answer.next());
}

export { NO_OVERRIDES };
