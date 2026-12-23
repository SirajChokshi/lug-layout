import {
  LAYOUT_ASK,
  LAYOUT_BATCH,
  LAYOUT_PROTOCOL,
  SOLID_MATRIX_WORDS,
  LayoutCursor,
  LayoutWords,
  type BodyDefinition,
  type BodyFacts,
  type ClosureCall,
  type ClosureStepped,
  type ConnectorCall,
  type EnvelopeCall,
  type EnvelopeReply,
  type EngineCall,
  type EngineReply,
  type RoadCall,
  type CellVolumes,
  type LayoutAskOp,
  type LayoutEditOp,
  type LayoutPluginInfo,
  type LayoutReply,
  type LayoutRequest,
  type ModelConnectors,
  type ModelDefinition,
  type NetworkMember,
  type PartSolid,
  type PlacementBody,
  type SolidFacts,
  type StudSolid,
  type ShapeDefinitions,
  type SnapShapes,
  type TableColumns,
} from "@brr/domain";
import { LAYOUT_RPC_PROTOCOL, RpcEndpoint, type LayoutWorkerStart, type RpcPort } from "@brr/rpc";
import { inject, injectable } from "inversify";
import { EngineModuleUnreachable, type IEngineModules } from "../engine/engine-modules.ts";
import { ENGINE_MODULES, LAYOUT_DRIVE, LAYOUT_WORKER, SNAP_SHAPES } from "../tokens.ts";

export class LayoutPending extends Error {
  constructor() {
    super("the layout worker hasn't answered yet");
    this.name = "LayoutPending";
  }
}

export const LAYOUT_PENDING = new LayoutPending();

export function isLayoutPending(error: unknown): boolean {
  return error === LAYOUT_PENDING;
}

export interface ILayoutDrive {
  until(deadlineMs: number, budget: number): void;
}

export const DRIVEN_ELSEWHERE: ILayoutDrive = { until: () => {} };
const SETTLE_SUPPORT: EngineCall = { op: "supportSettle" };
const ENGINE_TICKETS = 64;

export type LayoutModuleStatus =
  | { readonly state: "loading" }
  | { readonly state: "absent" }
  | {
      readonly state: "loaded";
      readonly protocol: number;
      readonly plugins: ReadonlyArray<LayoutPluginInfo>;
    }
  | { readonly state: "unreachable"; readonly reason: string }
  | { readonly state: "failed"; readonly reason: string };

export type LayoutWorkerFactory = () => RpcPort;

const NO_BUDGET = -1;
const HOVER_PLAN_WORDS = 10;
const SILENT_WORKER_MS = 15_000;

interface HoverAim {
  readonly generation: number;
  readonly generationB: number;
  readonly args: Float64Array;
  readonly argCount: number;
  readonly answer: Float64Array;
  readonly answerCount: number;
  readonly error: unknown;
}

export interface HoverPlan {
  model: number;
  volumes: number;
  baseTop: number;
  flags: number;
  turnWalk: number;
}

export const HOVER_PLAN = { lift: 1, turn: 2, holes: 4, resting: 8 } as const;
const WORLD_LANE_A = 0x3c6ef372;
const WORLD_LANE_B = 0x5be0cd19;
const FLIGHTS = 1024;
const SMALL_INT_MASK = 0x3fffffff;
const NO_LANE = 0;
const NO_FLIGHT = -1;
const NO_LAP = -2;
const NO_SLOTS: ReadonlyArray<AnswerSlot> = [];
const ARENA_WORDS = 1 << 19;
const AIM_ARENA_WORDS = 1 << 12;
const EPOCH_TAG = -3;
const STATELESS = -1;
const STATELESS_ASKS: ReadonlySet<number> = new Set([
  LAYOUT_ASK.networkAmong,
  LAYOUT_ASK.trackEndMiss,
  LAYOUT_ASK.trackFitMiss,
  LAYOUT_ASK.solidsCross,
]);
const CONNECTOR_ASKS: ReadonlySet<number> = new Set([LAYOUT_ASK.snap, LAYOUT_ASK.snapJoins]);
const CACHE_SETS = 512;
const CACHE_WAYS = 4;
const INITIAL_KEY_WORDS = 32;
const WALK_RING = 4;
const NO_WALK = 0;
const HASH_SEED = 0x811c9dc5;
const HASH_PRIME = 0x01000193;
const FRACTION_SCALE = 65_536;

class AnswerArena {
  words: Float64Array;
  lap = 0;
  private top = 0;
  private batchWords = 0;
  private previousWords = 0;

  constructor(size: number) {
    this.words = new Float64Array(size);
  }

  restart(): void {
    this.lap++;
    this.top = 0;
    this.batchWords = 0;
    this.previousWords = 0;
  }

  write(source: ArrayLike<number>, count: number): number {
    this.reserve(count);
    const at = this.top;
    const { words } = this;
    for (let k = 0; k < count; k++) words[at + k] = source[k] ?? 0;
    this.top = at + count;
    this.batchWords += count;
    return at;
  }

  holds(lap: number, at: number): boolean {
    return lap === this.lap || (lap + 1 === this.lap && this.top <= at);
  }

  beginBatch(): void {
    this.previousWords = this.batchWords;
    this.batchWords = 0;
  }

  private reserve(count: number): void {
    const { length } = this.words;
    if (this.top + count <= length) return;
    if (this.previousWords + this.batchWords + count <= length / 2) {
      this.lap++;
      this.top = 0;
      return;
    }
    let grown = length * 2;
    while (grown < this.top + count) grown *= 2;
    const words = new Float64Array(grown);
    words.set(this.words);
    this.words = words;
  }
}

class AnswerSlot {
  op = 0;
  generation = STATELESS;
  generationB = NO_LANE;
  hash = 0;
  keyAt = 0;
  keyLap = NO_LAP;
  keyCount = 0;
  answerAt = 0;
  answerLap = NO_LAP;
  answerCount = 0;
  answered = false;
  error: unknown = null;
  used = 0;

  constructor(private readonly arena: AnswerArena) {}

  get intact(): boolean {
    const { arena } = this;
    if (!arena.holds(this.keyLap, this.keyAt)) return false;
    return !this.answered || arena.holds(this.answerLap, this.answerAt);
  }

  holds(
    op: number,
    generation: number,
    generationB: number,
    hash: number,
    key: Float64Array,
    count: number,
  ): boolean {
    if (this.op !== op || this.hash !== hash) return false;
    if (this.generation !== generation || this.generationB !== generationB) return false;
    if (this.keyCount !== count || !this.intact) return false;
    const { words } = this.arena;
    const at = this.keyAt;
    for (let k = 0; k < count; k++) if (words[at + k] !== key[k]) return false;
    return true;
  }

  ask(
    op: number,
    generation: number,
    generationB: number,
    hash: number,
    key: Float64Array,
    count: number,
  ): void {
    this.op = op;
    this.generation = generation;
    this.generationB = generationB;
    this.hash = hash;
    this.keyAt = this.arena.write(key, count);
    this.keyLap = this.arena.lap;
    this.keyCount = count;
    this.answered = false;
    this.error = null;
    this.answerCount = 0;
  }

  answerWith(answer: Float64Array, count: number, error: unknown): void {
    this.error = error;
    this.answerAt = this.arena.write(answer, count);
    this.answerLap = this.arena.lap;
    this.answerCount = count;
    this.answered = true;
  }

  read(cursor: LayoutCursor): LayoutCursor {
    return cursor.over(this.arena.words, this.answerAt);
  }
}

class IdStack {
  private ids = new Float64Array(INITIAL_KEY_WORDS);
  top = 0;

  includes(id: number): boolean {
    for (let k = 0; k < this.top; k++) if (this.ids[k] === id) return true;
    return false;
  }

  push(id: number): void {
    if (this.top === this.ids.length) {
      const grown = new Float64Array(this.ids.length * 2);
      grown.set(this.ids);
      this.ids = grown;
    }
    this.ids[this.top++] = id;
  }

  writeTo(words: LayoutWords): void {
    words.push(this.top);
    for (let k = 0; k < this.top; k++) words.push(this.ids[k] ?? 0);
  }
}

function hashOf(op: number, words: Float64Array, count: number): number {
  let hash = Math.imul(HASH_SEED ^ op, HASH_PRIME);
  for (let k = 0; k < count; k++) {
    const value = words[k] ?? 0;
    hash = Math.imul(hash ^ (value | 0), HASH_PRIME);
    hash = Math.imul(hash ^ ((value * FRACTION_SCALE) | 0), HASH_PRIME);
  }
  return hash & SMALL_INT_MASK;
}

interface WalkAnswer {
  id: number;
  answer: Float64Array;
  count: number;
  running: boolean;
}

@injectable()
export class LayoutLink {
  private endpoint: RpcEndpoint<LayoutRequest | LayoutWorkerStart, LayoutReply> | null = null;
  private starting: Promise<LayoutModuleStatus> | null = null;
  private current: LayoutModuleStatus = { state: "loading" };
  private settleStart: ((reply: LayoutReply) => void) | null = null;
  private settlePins: ((keys: ReadonlyArray<number | null>) => void) | null = null;
  kinds: Readonly<Record<string, number | null>> = {};
  lattices: Readonly<Record<string, number | null>> = {};
  private worldA = 0;
  private worldB = 0;
  private readonly arena = new AnswerArena(ARENA_WORDS);
  private readonly aimArena = new AnswerArena(AIM_ARENA_WORDS);
  private readonly aimSlot = new AnswerSlot(this.aimArena);
  private readonly slots: AnswerSlot[] = Array.from(
    { length: CACHE_SETS * CACHE_WAYS },
    () => new AnswerSlot(this.arena),
  );
  private uses = 0;
  private batchStart = 0;
  private previousBatchStart = 0;
  private passing = false;
  private nextFlight = 0;
  private readonly flightIds = new Int32Array(FLIGHTS).fill(NO_FLIGHT);
  private readonly flightLanes = new Int32Array(FLIGHTS * 2);
  private connectorEpoch = 0;
  private readonly overflow = new Map<number, AnswerSlot[]>();
  private readonly requestWords = new LayoutWords();
  private readonly editWordsBuffer = new LayoutWords();
  private readonly answerCursor = new LayoutCursor();
  private readonly withdrawnIds = new IdStack();
  private readonly laidIds = new IdStack();
  private withdrawing = false;
  private readonly walks: ReadonlyArray<WalkAnswer> = Array.from({ length: WALK_RING }, () => ({
    id: NO_WALK,
    answer: new Float64Array(INITIAL_KEY_WORDS),
    count: 0,
    running: false,
  }));
  private nextWalk = 1;
  private shapesSent = 0;
  private readonly mainShapeOfWorker: number[] = [];
  private readonly bodies: BodyDefinition[] = [];
  private readonly solidFacts: Array<{ readonly part: number; readonly solid: SolidFacts }> = [];
  private readonly solidSent = new Set<number>();
  private primitivesSent: ReadonlyArray<StudSolid> | null = null;
  private primitivesPending: ReadonlyArray<StudSolid> | null = null;
  private readonly bodyIds = new WeakMap<PlacementBody, number>();
  private readonly volumesIds = new WeakMap<CellVolumes, number>();
  private readonly modelIds = new WeakMap<ModelConnectors, number>();
  private nextId = 1;
  private readonly models: ModelDefinition[] = [];
  private sending = 0;
  private owedReplies = 0;
  private readonly backgroundJobs = new Set<number>();
  private arrived = false;
  private readonly listeners: Array<() => void> = [];
  private readonly waiters: Array<() => void> = [];
  private readonly laidListeners: Array<() => void> = [];
  private closureListener: ((step: ClosureStepped) => void) | null = null;
  private envelopeListener: ((reply: EnvelopeReply) => void) | null = null;
  private supportAnswer: Extract<EngineReply, { kind: "support" }> | null = null;
  private supportSettling = false;
  private supportChanged = false;
  private nextEngineTicket = 1;
  private readonly engineTickets = new Map<string, number>();
  private readonly engineAnswers = new Map<number, EngineReply>();
  private epoch = 0;
  private readonly epochWords = Float64Array.of(0, EPOCH_TAG);
  private readonly batchWords = new LayoutWords();
  private readonly batchRequest = { kind: "batch" as const, words: new Float64Array(0), count: 0 };
  private readonly closureRequest: { readonly kind: "closure"; call: ClosureCall } = {
    kind: "closure",
    call: { op: "drop", job: 0 },
  };

  constructor(
    @inject(LAYOUT_WORKER) private readonly worker: LayoutWorkerFactory,
    @inject(ENGINE_MODULES) private readonly modules: IEngineModules,
    @inject(SNAP_SHAPES) private readonly shapes: SnapShapes,
    @inject(LAYOUT_DRIVE) private readonly drive: ILayoutDrive,
  ) {}

  get status(): LayoutModuleStatus {
    return this.current;
  }

  get generation(): number {
    return this.worldA;
  }

  get generationB(): number {
    return this.worldB;
  }

  changeWorld(words: Float64Array, count: number): void {
    this.worldA ^= hashOf(WORLD_LANE_A, words, count);
    this.worldB ^= hashOf(WORLD_LANE_B, words, count);
  }

  start(): Promise<LayoutModuleStatus> {
    if (this.starting) return this.starting;
    const starting = this.startOnce();
    this.starting = starting;
    void starting.then((status) => {
      if (status.state === "unreachable" && this.starting === starting) this.starting = null;
    });
    return starting;
  }

  private async startOnce(): Promise<LayoutModuleStatus> {
    try {
      const module = await this.modules.module("layout");
      if (module === null) {
        this.current = { state: "absent" };
        return this.current;
      }
      const reply = await new Promise<LayoutReply>((resolve) => {
        this.settleStart = resolve;
        this.open().post({ kind: "start", module });
      });
      if (reply.kind === "ready") {
        this.kinds = reply.kinds;
        this.lattices = reply.lattices;
      }
      this.current =
        reply.kind === "ready"
          ? reply.protocol === LAYOUT_PROTOCOL
            ? { state: "loaded", protocol: reply.protocol, plugins: reply.plugins }
            : {
                state: "failed",
                reason: `the layout worker speaks protocol ${reply.protocol}, not ${LAYOUT_PROTOCOL}`,
              }
          : { state: "failed", reason: reply.kind === "failed" ? reply.reason : reply.kind };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.current =
        error instanceof EngineModuleUnreachable
          ? { state: "unreachable", reason }
          : { state: "failed", reason };
    }
    return this.current;
  }

  private open(): RpcEndpoint<LayoutRequest | LayoutWorkerStart, LayoutReply> {
    if (this.endpoint) return this.endpoint;
    const port = this.worker();
    const endpoint = new RpcEndpoint<LayoutRequest | LayoutWorkerStart, LayoutReply>(
      port,
      LAYOUT_RPC_PROTOCOL,
    );
    endpoint.listen(this.receive);
    port.onFailure?.(this.workerFailed);
    this.asynchronous = port.onFailure !== undefined;
    this.endpoint = endpoint;
    return endpoint;
  }

  private failureListener: ((reason: string) => void) | null = null;

  onFailure(listener: (reason: string) => void): void {
    this.failureListener = listener;
  }

  private aliveTimer: ReturnType<typeof setTimeout> | null = null;

  private watchAlive(): void {
    if (this.aliveTimer !== null) clearTimeout(this.aliveTimer);
    this.aliveTimer = setTimeout(() => {
      this.aliveTimer = null;
      this.workerFailed("the layout worker stopped answering");
    }, SILENT_WORKER_MS);
  }

  private readonly workerFailed = (reason: string): void => {
    if (this.aliveTimer !== null) clearTimeout(this.aliveTimer);
    this.aliveTimer = null;
    const failed: LayoutReply = { kind: "failed", reason };
    const settle = this.settleStart;
    this.settleStart = null;
    this.current = { state: "failed", reason };
    this.owedReplies = 0;
    this.batchWords.reset();
    if (settle) settle(failed);
    else this.failureListener?.(reason);
  };

  private loaded(): RpcEndpoint<LayoutRequest | LayoutWorkerStart, LayoutReply> {
    if (this.current.state === "failed") throw LAYOUT_PENDING;
    if (this.current.state !== "loaded" || !this.endpoint) {
      throw new Error("the layout engine isn't installed, so nothing can be placed or checked");
    }
    return this.endpoint;
  }

  onAnswers(listener: () => void): void {
    this.listeners.push(listener);
  }

  private readonly receive = (reply: LayoutReply): void => {
    switch (reply.kind) {
      case "alive":
        this.watchAlive();
        return;
      case "ready": {
        if (this.asynchronous) this.watchAlive();
        const settle = this.settleStart;
        this.settleStart = null;
        if (settle) settle(reply);
        return;
      }
      case "failed":
        this.workerFailed(reply.reason);
        return;
      case "pinned": {
        this.owedReplies--;
        const settle = this.settlePins;
        this.settlePins = null;
        settle?.(reply.keys);
        return;
      }
      case "answer":
        this.owedReplies--;
        this.learnShapes(reply.firstShape, reply.shapes);
        this.landed(reply);
        this.arrive();
        return;
      case "hovered":
        this.owedReplies--;
        this.learnShapes(reply.firstShape, reply.shapes);
        this.landedHover(reply);
        this.arriveNow();
        return;
      case "closureStep":
        this.owedReplies--;
        this.closureListener?.(reply);
        this.arrive();
        return;
      case "guideway":
      case "envelope":
        this.owedReplies--;
        this.envelopeListener?.(reply);
        this.arrive();
        return;
      case "clearance":
      case "outline":
        if (!this.backgroundJobs.delete(reply.job)) this.owedReplies--;
        this.envelopeListener?.(reply);
        this.arrive();
        return;
      case "support":
        this.owedReplies--;
        this.supportAnswer = reply;
        this.arrive();
        return;
      case "studdedRest":
      case "ladder":
        this.owedReplies--;
        this.engineAnswers.set(reply.ticket, reply);
        this.arrive();
        return;
      case "walked": {
        const known = this.walkOf(reply.walk);
        if (!known) return;
        this.stopRunning(known);
        if (known.answer.length < reply.answerCount) {
          known.answer = new Float64Array(reply.answerCount);
        }
        for (let k = 0; k < reply.answerCount; k++) known.answer[k] = reply.answer[k] ?? 0;
        known.count = reply.answerCount;
        this.arrive();
        return;
      }
      default: {
        const unhandled: never = reply;
        throw new Error(`unhandled layout reply ${String(unhandled)}`);
      }
    }
  };

  private arriveNow(): void {
    if (this.sending > 0) return;
    this.asynchronous = true;
    this.notify();
  }

  private arrive(): void {
    if (this.sending > 0 || this.arrived) return;
    this.asynchronous = true;
    this.arrived = true;
    queueMicrotask(this.notify);
  }

  private holding = false;

  private asynchronous = false;

  hold(): void {
    this.holding = this.asynchronous;
  }

  release(): void {
    this.holding = false;
    const endpoint = this.endpoint;
    if (endpoint && this.heldPosts.length > 0) {
      this.sending++;
      try {
        for (const request of this.heldPosts) endpoint.post(request);
      } finally {
        this.sending--;
        this.heldPosts.length = 0;
      }
    }
    this.flush();
  }

  get deferred(): boolean {
    return this.asynchronous;
  }

  get held(): boolean {
    return this.holding;
  }

  private laterResting: Float64Array | null = null;
  private roadLiftTemplate: Float64Array | null = null;
  private flatOwnerIds: number[] = [];

  flatOwners(owners: ReadonlyArray<number>): void {
    this.flatOwnerIds = owners.slice();
  }

  rememberRoadLift(): void {
    const words = this.requestWords;
    this.roadLiftTemplate = words.words.slice(0, words.count);
  }

  restingLater(x: number, z: number, tablePlates: number): void {
    this.laterResting = Float64Array.of(x, z, tablePlates);
  }

  flush(): void {
    const endpoint = this.endpoint;
    if (!endpoint || this.current.state !== "loaded" || this.batchWords.count === 0) return;
    this.sending++;
    try {
      this.sendBatch(endpoint);
    } finally {
      this.sending--;
    }
  }

  private sendBatch(endpoint: RpcEndpoint<LayoutRequest | LayoutWorkerStart, LayoutReply>): void {
    if (this.heldPosts.length > 0) {
      const held = this.heldPosts.splice(0);
      for (const request of held) endpoint.post(request);
    }
    const batch = this.batchWords;
    if (batch.count === 0) return;
    const request = this.batchRequest;
    request.words = batch.words.slice(0, batch.count);
    request.count = batch.count;
    batch.reset();
    endpoint.post(request);
  }

  private readonly notify = (): void => {
    this.arrived = false;
    if (this.owedReplies === 0) this.beginBatch();
    this.passing = true;
    try {
      for (const listener of this.listeners) listener();
      for (const run of this.waiters.splice(0)) run();
    } finally {
      this.passing = false;
    }
  };

  settle<T>(compute: () => T): Promise<T> {
    return new Promise((resolve, reject) => {
      const attempt = (): void => {
        try {
          resolve(compute());
        } catch (error) {
          if (error === LAYOUT_PENDING) this.waiters.push(attempt);
          else reject(error);
        }
      };
      attempt();
    });
  }

  private learnShapes(first: number, shapes: ShapeDefinitions | null): void {
    if (shapes === null) return;
    let section = 0;
    for (let k = 0; k < shapes.caps.length; k++) {
      const count = shapes.sectionCounts[k] ?? 0;
      this.mainShapeOfWorker[first + k] = this.shapes.intern(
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

  readonly mainShape = (workerShape: number): number => {
    const shape = this.mainShapeOfWorker[workerShape];
    if (shape === undefined)
      throw new RangeError(`the layout worker never defined shape ${workerShape}`);
    return shape;
  };

  registerBody(item: string, facts: BodyFacts, body: PlacementBody): void {
    const id = this.nextId++;
    const model = this.nextId++;
    this.bodyIds.set(body, id);
    this.volumesIds.set(body.volumes, id);
    this.modelIds.set(body.model, model);
    this.bodies.push({ body: id, model, item, facts });
  }

  registerModel(model: ModelConnectors, definition: Omit<ModelDefinition, "model">): void {
    const id = this.nextId++;
    this.modelIds.set(model, id);
    this.models.push({ ...definition, model: id });
  }

  private sendSolid(part: number, solid: PartSolid): void {
    if (solid.primitives !== this.primitivesSent) {
      this.primitivesSent = solid.primitives;
      this.primitivesPending = solid.primitives;
      this.solidSent.clear();
    }
    if (this.solidSent.has(part)) return;
    this.solidSent.add(part);
    const { box, triangles, bodyTriangles, studFrames, studPrimitive } = solid;
    this.solidFacts.push({
      part,
      solid: { box, triangles, bodyTriangles, studFrames, studPrimitive },
    });
  }

  solidsCross(
    a: number,
    solidA: PartSolid,
    ma: ArrayLike<number>,
    maAt: number,
    b: number,
    solidB: PartSolid,
    mb: ArrayLike<number>,
    mbAt: number,
  ): boolean {
    this.sendSolid(a, solidA);
    this.sendSolid(b, solidB);
    const words = this.request();
    words.push(a);
    words.push(b);
    words.copy(ma, maAt, SOLID_MATRIX_WORDS);
    words.copy(mb, mbAt, SOLID_MATRIX_WORDS);
    return this.ask(LAYOUT_ASK.solidsCross).next() === 1;
  }

  bodyId(body: PlacementBody): number {
    const id = this.bodyIds.get(body);
    if (id === undefined) throw new RangeError("this body wasn't made by the placement search");
    return id;
  }

  volumesId(volumes: CellVolumes): number {
    const id = this.volumesIds.get(volumes);
    if (id === undefined)
      throw new RangeError("these volumes weren't made by the placement search");
    return id;
  }

  modelId(model: ModelConnectors): number {
    const id = this.modelIds.get(model);
    if (id === undefined) throw new RangeError("this model wasn't made by the placement search");
    return id;
  }

  private flushFacts(endpoint: RpcEndpoint<LayoutRequest | LayoutWorkerStart, LayoutReply>): void {
    const shapes = this.shapes;
    if (
      this.bodies.length === 0 &&
      this.models.length === 0 &&
      this.solidFacts.length === 0 &&
      shapes.count === this.shapesSent
    ) {
      return;
    }
    const first = this.shapesSent;
    const definitions: {
      caps: number[];
      slides: boolean[];
      sectionCounts: number[];
      codes: number[];
      sizes: number[];
      lengths: number[];
      groups: string[];
    } = { caps: [], slides: [], sectionCounts: [], codes: [], sizes: [], lengths: [], groups: [] };
    for (let shape = first; shape < shapes.count; shape++) {
      definitions.caps.push(shapes.caps(shape));
      definitions.slides.push(shapes.slides(shape));
      definitions.groups.push(shapes.groupName(shape));
      const from = shapes.firstSection(shape);
      const count = shapes.sectionCount(shape);
      definitions.sectionCounts.push(count);
      for (let s = from; s < from + count; s++) {
        definitions.codes.push(shapes.internedCode(s));
        definitions.sizes.push(shapes.internedSize(s));
        definitions.lengths.push(shapes.span(s));
      }
    }
    this.shapesSent = shapes.count;
    const models = this.models.splice(0);
    const bodies = this.bodies.splice(0);
    const solids = this.solidFacts.splice(0);
    const primitives = this.primitivesPending;
    this.primitivesPending = null;
    this.post(endpoint, {
      kind: "facts",
      facts: { firstShape: first, shapes: definitions, models, bodies, primitives, solids },
    });
  }

  private post(
    endpoint: RpcEndpoint<LayoutRequest | LayoutWorkerStart, LayoutReply>,
    request: LayoutRequest,
  ): void {
    if (this.holding) {
      this.heldPosts.push(structuredClone(request));
      return;
    }
    this.sending++;
    try {
      this.sendBatch(endpoint);
      endpoint.post(request);
    } finally {
      this.sending--;
    }
  }

  private readonly heldPosts: LayoutRequest[] = [];

  onClosureStep(listener: (step: ClosureStepped) => void): void {
    this.closureListener = listener;
  }

  onEnvelopeReply(listener: (reply: EnvelopeReply) => void): void {
    this.envelopeListener = listener;
  }

  envelopes(call: EnvelopeCall): void {
    const endpoint = this.loaded();
    this.flushFacts(endpoint);
    if (call.op === "check" || call.op === "outline") this.backgroundJobs.add(call.job);
    else if (call.op !== "dropGuideway" && call.op !== "dropEnvelope") this.owedReplies++;
    this.post(endpoint, { kind: "envelopes", call });
  }

  roads(call: RoadCall): void {
    const endpoint = this.loaded();
    this.flushFacts(endpoint);
    this.post(endpoint, { kind: "roads", call });
  }

  closure(call: ClosureCall): void {
    const endpoint = this.loaded();
    this.flushFacts(endpoint);
    if (call.op === "advance") this.owedReplies++;
    const request = this.closureRequest;
    request.call = call;
    this.post(endpoint, request);
  }

  engine(call: EngineCall): void {
    const endpoint = this.loaded();
    this.flushFacts(endpoint);
    this.post(endpoint, { kind: "engine", call });
  }

  supportEdit(call: EngineCall): void {
    if (this.current.state !== "loaded") return;
    this.supportChanged = true;
    this.engine(call);
  }

  settledSupport(): Extract<EngineReply, { kind: "support" }> | null {
    if (this.current.state !== "loaded") return null;
    const answer = this.supportAnswer;
    if (answer) {
      this.supportAnswer = null;
      this.supportSettling = false;
      if (this.supportChanged) this.requestSupportSettle();
      return answer;
    }
    if (!this.supportSettling && this.supportChanged) this.requestSupportSettle();
    return this.supportAnswer ? this.settledSupport() : null;
  }

  private requestSupportSettle(): void {
    this.supportSettling = true;
    this.supportChanged = false;
    this.owedReplies++;
    this.engine(SETTLE_SUPPORT);
  }

  get supportOwed(): boolean {
    return this.supportSettling || this.supportAnswer !== null;
  }

  engineAnswer(key: string, call: (ticket: number) => EngineCall): EngineReply {
    const known = this.engineTickets.get(key);
    if (known === undefined) {
      const ticket = this.nextEngineTicket++;
      this.engineTickets.set(key, ticket);
      if (this.engineTickets.size > ENGINE_TICKETS) {
        for (const [oldKey, oldTicket] of this.engineTickets) {
          if (!this.engineAnswers.has(oldTicket)) continue;
          this.engineTickets.delete(oldKey);
          this.engineAnswers.delete(oldTicket);
          break;
        }
      }
      this.owedReplies++;
      this.engine(call(ticket));
      const landed = this.engineAnswers.get(ticket);
      if (landed) return landed;
      throw LAYOUT_PENDING;
    }
    const answer = this.engineAnswers.get(known);
    if (!answer) throw LAYOUT_PENDING;
    return answer;
  }

  onLaidChange(listener: () => void): void {
    this.laidListeners.push(listener);
  }

  syncLaid(members: ReadonlyArray<NetworkMember>, changed: boolean): void {
    const endpoint = this.loaded();
    this.flushFacts(endpoint);
    if (changed) this.nextEpoch();
    this.post(endpoint, { kind: "laid", members });
    if (!changed) return;
    for (const listener of this.laidListeners) listener();
  }

  connectors(call: ConnectorCall): void {
    const endpoint = this.loaded();
    this.flushFacts(endpoint);
    this.connectorEpoch++;
    this.post(endpoint, { kind: "connectors", call });
  }

  private generationOf(op: number): number {
    if (STATELESS_ASKS.has(op)) return STATELESS;
    return CONNECTOR_ASKS.has(op) ? this.connectorEpoch : this.worldA;
  }

  private generationBOf(op: number): number {
    return STATELESS_ASKS.has(op) || CONNECTOR_ASKS.has(op) ? NO_LANE : this.worldB;
  }

  private flight(generation: number, generationB: number): number {
    const flight = this.nextFlight;
    this.nextFlight = (flight + 1) & SMALL_INT_MASK;
    const at = flight % FLIGHTS;
    this.flightIds[at] = flight;
    this.flightLanes[at * 2] = generation;
    this.flightLanes[at * 2 + 1] = generationB;
    return flight;
  }

  private landed(reply: Extract<LayoutReply, { kind: "answer" }>): void {
    const at = reply.generation % FLIGHTS;
    if (this.flightIds[at] !== reply.generation) return;
    this.flightIds[at] = NO_FLIGHT;
    const generation = this.flightLanes[at * 2] ?? STATELESS;
    const generationB = this.flightLanes[at * 2 + 1] ?? NO_LANE;
    const { op, args, argCount } = reply;
    const hash = hashOf(op, args, argCount);
    const current = generation === this.generationOf(op) && generationB === this.generationBOf(op);
    const claims = current && op !== LAYOUT_ASK.aim;
    const slot =
      this.find(op, generation, generationB, hash, args, argCount) ??
      (claims ? this.claim(op, generation, generationB, hash, args, argCount) : null);
    if (!slot) return;
    slot.answerWith(reply.answer, reply.answerCount, reply.error);
    slot.used = ++this.uses;
  }

  private readonly hoverAims: HoverAim[] = [];

  private landedHover(reply: Extract<LayoutReply, { kind: "hovered" }>): void {
    const at = reply.generation % FLIGHTS;
    if (this.flightIds[at] !== reply.generation) return;
    const generation = this.flightLanes[at * 2] ?? STATELESS;
    const generationB = this.flightLanes[at * 2 + 1] ?? NO_LANE;
    this.hoverAims.length = 0;
    this.lifted = reply.lifted;
    for (const answer of reply.answers) {
      const op = answer.op;
      const lane =
        op === LAYOUT_ASK.snap || op === LAYOUT_ASK.snapJoins ? this.connectorEpoch : generation;
      const laneB = STATELESS_ASKS.has(op) || CONNECTOR_ASKS.has(op) ? NO_LANE : generationB;
      if (op === LAYOUT_ASK.aim) {
        this.hoverAims.push({
          generation: lane,
          generationB: laneB,
          args: answer.args,
          argCount: answer.argCount,
          answer: answer.answer,
          answerCount: answer.answerCount,
          error: answer.error,
        });
        continue;
      }
      const hash = hashOf(op, answer.args, answer.argCount);
      const current = lane === this.generationOf(op) && laneB === this.generationBOf(op);
      if (!current) continue;
      const slot =
        this.find(op, lane, laneB, hash, answer.args, answer.argCount) ??
        this.claim(op, lane, laneB, hash, answer.args, answer.argCount);
      slot.answerWith(answer.answer, answer.answerCount, answer.error);
      slot.used = ++this.uses;
    }
    this.flightIds[at] = NO_FLIGHT;
    const pending = this.hoverPending;
    this.hoverPending = null;
    if (pending) this.serveHoverAim(pending);
  }

  private hoverPending: AnswerSlot | null = null;
  lifted: ReadonlyArray<number> = [];

  private serveHoverAim(slot: AnswerSlot): void {
    const found = this.hoverAimOf(slot);
    if (!found) return;
    slot.answerWith(found.answer, found.answerCount, found.error);
    slot.used = ++this.uses;
  }

  private hoverAimOf(slot: AnswerSlot): HoverAim | null {
    for (const aim of this.hoverAims) {
      const hash = hashOf(LAYOUT_ASK.aim, aim.args, aim.argCount);
      if (
        slot.holds(LAYOUT_ASK.aim, aim.generation, aim.generationB, hash, aim.args, aim.argCount)
      ) {
        return aim;
      }
    }
    return null;
  }

  hover(plan: HoverPlan): LayoutCursor {
    const endpoint = this.loaded();
    const words = this.requestWords;
    const generation = this.generationOf(LAYOUT_ASK.aim);
    const generationB = this.generationBOf(LAYOUT_ASK.aim);
    const hash = hashOf(LAYOUT_ASK.aim, words.words, words.count);
    const aimCount = words.count;
    let slot = this.find(LAYOUT_ASK.aim, generation, generationB, hash, words.words, words.count);
    if (slot === null) {
      slot = this.claim(LAYOUT_ASK.aim, generation, generationB, hash, words.words, words.count);
      const known = this.hoverAimOf(slot);
      if (known) {
        slot.answerWith(known.answer, known.answerCount, known.error);
      } else {
        this.flushFacts(endpoint);
        if (this.owedReplies === 0 && !this.passing) this.beginBatch();
        const batch = this.batchWords;
        batch.push(LAYOUT_BATCH.ask);
        batch.push(LAYOUT_ASK.hover);
        batch.push(this.flight(generation, generationB));
        const countAt = batch.count;
        batch.push(aimCount + HOVER_PLAN_WORDS);
        batch.copy(words.words, 0, aimCount);
        batch.push(plan.model);
        batch.push(plan.volumes);
        batch.push(plan.baseTop);
        const resting = this.laterResting;
        this.laterResting = null;
        batch.push(resting ? plan.flags | HOVER_PLAN.resting : plan.flags);
        batch.push(plan.turnWalk);
        batch.push(resting?.[0] ?? 0);
        batch.push(resting?.[1] ?? 0);
        batch.push(resting?.[2] ?? 0);
        const lift = this.roadLiftTemplate;
        batch.push(lift?.length ?? 0);
        if (lift) batch.copy(lift, 0, lift.length);
        batch.push(this.flatOwnerIds.length);
        for (const owner of this.flatOwnerIds) batch.push(owner);
        this.flatOwnerIds = [];
        batch.words[countAt] = batch.count - countAt - 1;
        this.hoverPending = slot;
        this.owedReplies++;
        this.flush();
      }
    }
    if (!slot.answered) throw LAYOUT_PENDING;
    if (slot.error !== null) throw slot.error;
    slot.used = ++this.uses;
    return slot.read(this.answerCursor);
  }

  private nextEpoch(): void {
    const words = this.epochWords;
    words[0] = this.epoch;
    this.changeWorld(words, words.length);
    words[0] = ++this.epoch;
    this.changeWorld(words, words.length);
  }

  openPins(tables: ReadonlyArray<TableColumns>): Promise<ReadonlyArray<number | null>> {
    const endpoint = this.loaded();
    this.flushFacts(endpoint);
    this.nextEpoch();
    return new Promise((resolve) => {
      this.settlePins = resolve;
      this.owedReplies++;
      this.post(endpoint, { kind: "pins", tables });
    });
  }

  editWords(): LayoutWords {
    return this.editWordsBuffer.reset();
  }

  edit(op: LayoutEditOp): void {
    const endpoint = this.loaded();
    this.flushFacts(endpoint);
    const words = this.editWordsBuffer;
    const batch = this.batchWords;
    batch.push(LAYOUT_BATCH.edit);
    batch.push(op);
    batch.push(words.count);
    batch.copy(words.words, 0, words.count);
  }

  request(): LayoutWords {
    const words = this.requestWords.reset();
    this.withdrawnIds.writeTo(words);
    this.laidIds.writeTo(words);
    return words;
  }

  lastRequest(): LayoutWords {
    return this.requestWords;
  }

  ask(op: LayoutAskOp): LayoutCursor {
    const endpoint = this.loaded();
    const words = this.requestWords;
    const generation = this.generationOf(op);
    const generationB = this.generationBOf(op);
    const hash = hashOf(op, words.words, words.count);
    let slot = this.find(op, generation, generationB, hash, words.words, words.count);
    if (slot === null) {
      this.flushFacts(endpoint);
      if (this.owedReplies === 0 && !this.passing) this.beginBatch();
      slot = this.claim(op, generation, generationB, hash, words.words, words.count);
      const batch = this.batchWords;
      batch.push(LAYOUT_BATCH.ask);
      batch.push(op);
      batch.push(this.flight(generation, generationB));
      batch.push(words.count);
      batch.copy(words.words, 0, words.count);
      this.owedReplies++;
      if (!this.holding) this.flush();
    }
    if (!slot.answered) throw LAYOUT_PENDING;
    if (slot.error !== null) throw slot.error;
    slot.used = ++this.uses;
    return slot.read(this.answerCursor);
  }

  private find(
    op: number,
    generation: number,
    generationB: number,
    hash: number,
    key: Float64Array,
    count: number,
  ): AnswerSlot | null {
    if (op === LAYOUT_ASK.aim) {
      const aim = this.aimSlot;
      return aim.holds(op, generation, generationB, hash, key, count) ? aim : null;
    }
    const set = (hash % CACHE_SETS) * CACHE_WAYS;
    for (let way = 0; way < CACHE_WAYS; way++) {
      const slot = this.slots[set + way];
      if (slot?.holds(op, generation, generationB, hash, key, count)) return slot;
    }
    if (this.overflow.size === 0) return null;
    const extra = this.overflow.get(hash) ?? NO_SLOTS;
    for (let k = 0; k < extra.length; k++) {
      const slot = extra[k];
      if (slot?.holds(op, generation, generationB, hash, key, count)) return slot;
    }
    return null;
  }

  private readonly pruneOverflow = (slots: AnswerSlot[], hash: number): void => {
    const kept = slots.filter((slot) => !this.evictable(slot));
    if (kept.length === 0) this.overflow.delete(hash);
    else this.overflow.set(hash, kept);
  };

  private evictable(slot: AnswerSlot): boolean {
    if (slot.used === 0 || !slot.intact) return true;
    if (slot.generation !== this.generationOf(slot.op)) return true;
    if (slot.generationB !== this.generationBOf(slot.op)) return true;
    return slot.answered && slot.used <= this.previousBatchStart;
  }

  private beginBatch(): void {
    this.previousBatchStart = this.batchStart;
    this.batchStart = this.uses;
    this.arena.beginBatch();
    if (this.overflow.size > 0) this.overflow.forEach(this.pruneOverflow);
  }

  private claim(
    op: number,
    generation: number,
    generationB: number,
    hash: number,
    key: Float64Array,
    count: number,
  ): AnswerSlot {
    if (op === LAYOUT_ASK.aim) {
      this.aimArena.restart();
      this.aimSlot.ask(op, generation, generationB, hash, key, count);
      this.aimSlot.used = ++this.uses;
      return this.aimSlot;
    }
    const set = (hash % CACHE_SETS) * CACHE_WAYS;
    let chosen: AnswerSlot | null = null;
    for (let way = 0; way < CACHE_WAYS; way++) {
      const slot = this.slots[set + way];
      if (!slot || !this.evictable(slot)) continue;
      if (chosen === null || slot.used < chosen.used) chosen = slot;
    }
    if (chosen === null) {
      chosen = new AnswerSlot(this.arena);
      const extra = this.overflow.get(hash);
      if (extra) extra.push(chosen);
      else this.overflow.set(hash, [chosen]);
    }
    chosen.ask(op, generation, generationB, hash, key, count);
    chosen.used = ++this.uses;
    return chosen;
  }

  withdrawn<T>(placements: ReadonlySet<number>, during: () => T): T {
    if (this.withdrawing) throw new Error("placements are already withdrawn");
    this.withdrawing = true;
    placements.forEach(this.addWithdrawn);
    try {
      return during();
    } finally {
      this.withdrawnIds.top = 0;
      this.withdrawing = false;
    }
  }

  private readonly addWithdrawn = (placement: number): void => {
    this.withdrawnIds.push(placement);
  };

  withoutLaid<T>(pieces: ReadonlySet<number>, during: () => T): T {
    if (pieces.size === 0) return during();
    const mark = this.laidIds.top;
    pieces.forEach(this.addLaid);
    try {
      return during();
    } finally {
      this.laidIds.top = mark;
    }
  }

  private readonly addLaid = (piece: number): void => {
    if (!this.laidIds.includes(piece)) this.laidIds.push(piece);
  };

  get waiting(): boolean {
    return this.owedReplies > 0;
  }

  idle(): Promise<void> {
    return new Promise((resolve) => {
      const check = (): void => {
        if (this.owedReplies === 0) resolve();
        else this.waiters.push(check);
      };
      check();
    });
  }

  private walkOf(walk: number): WalkAnswer | null {
    const known = this.walks[walk % WALK_RING];
    return known && known.id === walk ? known : null;
  }

  private stopRunning(known: WalkAnswer): void {
    if (!known.running) return;
    known.running = false;
    this.owedReplies--;
  }

  walkCancelled(walk: number): void {
    const known = this.walkOf(walk);
    if (!known) return;
    this.stopRunning(known);
    known.id = NO_WALK;
  }

  walkRunning(walk: number): void {
    const known = this.walkOf(walk);
    if (known && known.count === 0 && !known.running) {
      known.running = true;
      this.owedReplies++;
    }
  }

  reserveWalk(): number {
    const walk = this.nextWalk++;
    const known = this.walks[walk % WALK_RING];
    if (!known) throw new RangeError(`walk ${walk} has no slot`);
    this.stopRunning(known);
    known.id = walk;
    known.count = 0;
    return walk;
  }

  beginWalk(): number {
    const walk = this.nextWalk++;
    this.walkCancelled(walk - 1);
    const known = this.walks[walk % WALK_RING];
    if (!known) throw new RangeError(`walk ${walk} has no slot`);
    this.stopRunning(known);
    known.id = walk;
    known.count = 0;
    return walk;
  }

  walkAnswer(walk: number, deadlineMs: number, budget: number = NO_BUDGET): LayoutCursor | null {
    const known = this.walkOf(walk);
    if (!known) return null;
    if (known.count === 0) {
      this.sending++;
      try {
        this.drive.until(deadlineMs, budget);
      } finally {
        this.sending--;
      }
    }
    return known.count === 0 ? null : this.answerCursor.over(known.answer);
  }
}
