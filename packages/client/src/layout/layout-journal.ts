import {
  LAYOUT_BATCH,
  LAYOUT_EDIT,
  type BodyDefinition,
  type ConnectorCall,
  type EngineCall,
  type EnvelopeCall,
  type LayoutEditOp,
  type LayoutFacts,
  type LayoutRequest,
  type ModelDefinition,
  type RoadCall,
} from "@brr/domain";

type Call<C extends { readonly op: string }, Op extends C["op"]> = Extract<C, { readonly op: Op }>;
type Kept<Kind extends LayoutRequest["kind"]> = Extract<LayoutRequest, { readonly kind: Kind }>;

interface RunningCheck {
  readonly call: Call<EnvelopeCall, "check">;
  readonly body: ModelDefinition | BodyDefinition | undefined;
}

const ASK_HEAD = 4;
const EDIT_HEAD = 3;
const EDIT_WORDS = 1024;
const UNHEARD = 0;
const NO_SHAPES: LayoutFacts["shapes"] = {
  caps: [],
  slides: [],
  sectionCounts: [],
  codes: [],
  sizes: [],
  lengths: [],
  groups: [],
};

function latest<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key);
  map.set(key, value);
}

export class LayoutJournal {
  private readonly facts: Array<Kept<"facts">> = [];
  private readonly defined = new Map<number, ModelDefinition | BodyDefinition>();
  private laid: Kept<"laid"> | null = null;
  private pins: Kept<"pins"> | null = null;

  private readonly surfaces = new Map<number, Call<RoadCall, "surface">>();
  private readonly cells = new Map<number, Call<RoadCall, "cells">>();
  private readonly roadBodies = new Map<number, Call<RoadCall, "body">>();
  private readonly roadPlaces = new Map<number, Call<RoadCall, "place">>();
  private readonly roadPlacements = new Map<number, Call<RoadCall, "add">>();
  private readonly roadViews = new Map<number, Call<RoadCall, "view">>();

  private readonly connectors = new Map<number, Call<ConnectorCall, "place">>();
  private heldConnectors: Call<ConnectorCall, "hold"> | null = null;

  private readonly placed = new Map<number, ReadonlyArray<number>>();
  private readonly fixed = new Map<number, ReadonlyArray<number>>();
  private readonly ownerTops = new Map<number, ReadonlyArray<number>>();
  private pinnedModels: ReadonlyArray<number> | null = null;

  private readonly supported = new Map<number, number>();
  private readonly slanted = new Map<number, Call<EngineCall, "slantedHold">>();
  private readonly slantedParts = new Map<number, Call<EngineCall, "slantedParts">>();
  private footprints: Call<EngineCall, "holdFootprints"> | null = null;

  private readonly guideways = new Map<number, Call<EnvelopeCall, "guideway">>();
  private readonly envelopes = new Map<number, Call<EnvelopeCall, "envelope">>();
  private readonly checks = new Map<number, RunningCheck>();
  private readonly outlines = new Map<number, Call<EnvelopeCall, "outline">>();

  note(request: LayoutRequest): void {
    switch (request.kind) {
      case "facts":
        this.noteFacts(request.facts);
        return;
      case "laid":
        this.laid = request;
        return;
      case "pins":
        this.pins = request;
        return;
      case "roads":
        this.noteRoad(request.call);
        return;
      case "connectors":
        this.noteConnectors(request.call);
        return;
      case "envelopes":
        this.noteEnvelope(request.call);
        return;
      case "engine":
        this.noteEngine(request.call);
        return;
      case "batch":
        this.noteBatch(request.words, request.count);
        return;
      case "closure":
      case "recycle":
        return;
      default: {
        const unhandled: never = request;
        throw new Error(`unhandled layout request ${String(unhandled)}`);
      }
    }
  }

  answered(job: number): void {
    this.checks.delete(job);
    this.outlines.delete(job);
  }

  *requests(): Generator<LayoutRequest> {
    yield* this.facts;
    const definitions = this.definitions();
    if (definitions) yield definitions;
    if (this.pins) yield this.pins;
    if (this.laid) yield this.laid;
    yield* this.roadRequests();
    for (const call of this.connectors.values()) yield { kind: "connectors", call };
    if (this.heldConnectors) yield { kind: "connectors", call: this.heldConnectors };
    const edits = this.edits();
    if (edits) yield edits;
    yield* this.engineRequests();
    yield* this.envelopeRequests();
  }

  private noteFacts(facts: LayoutFacts): void {
    const { shapes, solids, primitives } = facts;
    if (shapes.caps.length > 0 || solids.length > 0 || primitives !== null) {
      this.facts.push({
        kind: "facts",
        facts: { ...facts, models: [], bodies: [], forgotten: [] },
      });
    }
    for (const definition of facts.models) this.defined.set(definition.model, definition);
    for (const definition of facts.bodies) {
      this.defined.set(definition.body, definition);
      this.defined.set(definition.model, definition);
    }
    for (const id of facts.forgotten) {
      this.defined.delete(id);
      this.slanted.delete(id);
      this.slantedParts.delete(id);
    }
  }

  private definitions(): Kept<"facts"> | null {
    const needed = new Set(this.defined.values());
    for (const { body } of this.checks.values()) if (body) needed.add(body);
    if (needed.size === 0) return null;
    const models: ModelDefinition[] = [];
    const bodies: BodyDefinition[] = [];
    for (const definition of needed) {
      if ("body" in definition) bodies.push(definition);
      else models.push(definition);
    }
    return {
      kind: "facts",
      facts: {
        firstShape: 0,
        shapes: NO_SHAPES,
        models,
        bodies,
        forgotten: [],
        primitives: null,
        solids: [],
      },
    };
  }

  private noteRoad(call: RoadCall): void {
    switch (call.op) {
      case "surface":
        this.surfaces.set(call.key, call);
        return;
      case "cells":
        this.cells.set(call.key, call);
        return;
      case "body":
        this.roadBodies.set(call.key, call);
        return;
      case "dropBody":
        this.roadBodies.delete(call.key);
        return;
      case "place":
        latest(this.roadPlaces, call.id, call);
        return;
      case "unplace":
        this.roadPlaces.delete(call.id);
        return;
      case "unplaceAll":
        this.roadPlaces.clear();
        return;
      case "add":
        latest(this.roadPlacements, call.id, call);
        return;
      case "remove":
        this.roadPlacements.delete(call.id);
        return;
      case "clear":
        this.roadPlacements.clear();
        return;
      case "view":
        this.roadViews.set(call.view, call);
        return;
      case "dropView":
        this.roadViews.delete(call.view);
        return;
      case "touch":
        return;
      default: {
        const unhandled: never = call;
        throw new Error(`unhandled road call ${String(unhandled)}`);
      }
    }
  }

  private *roadRequests(): Generator<LayoutRequest> {
    for (const call of this.surfaces.values()) yield { kind: "roads", call };
    for (const call of this.cells.values()) yield { kind: "roads", call };
    for (const call of this.roadBodies.values()) yield { kind: "roads", call };
    for (const call of this.roadPlaces.values()) {
      if (this.roadBodies.has(call.body)) yield { kind: "roads", call };
    }
    for (const call of this.roadPlacements.values()) yield { kind: "roads", call };
    for (const call of this.roadViews.values()) yield { kind: "roads", call };
  }

  private noteConnectors(call: ConnectorCall): void {
    switch (call.op) {
      case "clear":
        this.connectors.clear();
        return;
      case "place":
        latest(this.connectors, call.placement, call);
        return;
      case "hold":
        this.heldConnectors = call;
        return;
      default: {
        const unhandled: never = call;
        throw new Error(`unhandled connector call ${String(unhandled)}`);
      }
    }
  }

  private noteBatch(words: Float64Array, count: number): void {
    for (let at = 0; at < count;) {
      const asks = words[at] === LAYOUT_BATCH.ask;
      const args = at + (asks ? ASK_HEAD : EDIT_HEAD);
      const argCount = words[args - 1] ?? 0;
      if (!asks) this.noteEdit((words[at + 1] ?? 0) as LayoutEditOp, words, args, argCount);
      at = args + argCount;
    }
  }

  private noteEdit(op: LayoutEditOp, words: Float64Array, at: number, count: number): void {
    const id = words[at] ?? 0;
    switch (op) {
      case LAYOUT_EDIT.add:
        latest(this.placed, id, Array.from(words.subarray(at, at + count)));
        return;
      case LAYOUT_EDIT.remove:
        this.placed.delete(id);
        this.ownerTops.delete(id);
        return;
      case LAYOUT_EDIT.insertFixed:
        latest(this.fixed, id, Array.from(words.subarray(at, at + count)));
        return;
      case LAYOUT_EDIT.removeFixed:
        this.fixed.delete(id);
        return;
      case LAYOUT_EDIT.ownerTop:
        this.ownerTops.set(id, Array.from(words.subarray(at, at + count)));
        return;
      case LAYOUT_EDIT.pinModels:
        this.pinnedModels = Array.from(words.subarray(at + 1, at + count));
        return;
      case LAYOUT_EDIT.clear:
        this.placed.clear();
        this.fixed.clear();
        this.ownerTops.clear();
        return;
      case LAYOUT_EDIT.bridgesChanged:
      case LAYOUT_EDIT.settleWithdrawn:
      case LAYOUT_EDIT.cancelWalk:
      case LAYOUT_EDIT.trackEngine:
        return;
      default: {
        const unhandled: never = op;
        throw new Error(`unhandled layout edit ${String(unhandled)}`);
      }
    }
  }

  private edits(): Kept<"batch"> | null {
    let words = new Float64Array(EDIT_WORDS);
    let count = 0;
    const write = (op: LayoutEditOp, args: ReadonlyArray<number>): void => {
      const end = count + EDIT_HEAD + args.length;
      if (end > words.length) {
        const grown = new Float64Array(end * 2);
        grown.set(words);
        words = grown;
      }
      words[count] = LAYOUT_BATCH.edit;
      words[count + 1] = op;
      words[count + 2] = args.length;
      words.set(args, count + EDIT_HEAD);
      count = end;
    };
    for (const args of this.fixed.values()) write(LAYOUT_EDIT.insertFixed, args);
    for (const args of this.placed.values()) write(LAYOUT_EDIT.add, args);
    for (const args of this.ownerTops.values()) write(LAYOUT_EDIT.ownerTop, args);
    const pinned = this.pinnedModels?.filter((id) => this.defined.has(id));
    if (pinned) write(LAYOUT_EDIT.pinModels, [pinned.length, ...pinned]);
    return count === 0 ? null : { kind: "batch", words, count };
  }

  private noteEngine(call: EngineCall): void {
    switch (call.op) {
      case "heldBy": {
        const { asked } = call;
        const count = asked[0] ?? 0;
        for (let k = 0; k < count; k++) {
          this.supported.set(asked[1 + k * 2] ?? 0, asked[2 + k * 2] ?? 0);
        }
        return;
      }
      case "supportRemove":
        this.supported.delete(call.node);
        return;
      case "supportClear":
        this.supported.clear();
        return;
      case "slantedHold":
        this.slanted.set(call.body, call);
        return;
      case "slantedParts":
        this.slantedParts.set(call.body, call);
        return;
      case "slantedRelease":
        this.slanted.delete(call.body);
        this.slantedParts.delete(call.body);
        return;
      case "holdFootprints":
        this.footprints = call;
        return;
      case "releaseFootprints":
        this.footprints = null;
        return;
      case "supportReplace":
      case "supportSettle":
      case "studdedRest":
      case "ladder":
      case "recheckNeighbours":
      case "slantedOpen":
      case "slantedSeat":
      case "slantedSettle":
      case "slantedJoints":
      case "boxSeat":
      case "unseatableWarm":
      case "unseatableOwner":
      case "tileAlign":
      case "tilingFill":
      case "compareFootprints":
      case "modelBuild":
      case "planCoverage":
      case "runFrameJudge":
      case "bodyBuild":
      case "shapeMate":
      case "boundsGrow":
      case "guidewayRiding":
        return;
      default: {
        const unhandled: never = call;
        throw new Error(`unhandled engine call ${String(unhandled)}`);
      }
    }
  }

  private *engineRequests(): Generator<LayoutRequest> {
    for (const call of this.slanted.values()) yield { kind: "engine", call };
    for (const call of this.slantedParts.values()) {
      if (this.slanted.has(call.body)) yield { kind: "engine", call };
    }
    const asked: number[] = [];
    for (const [node, stands] of this.supported) {
      if (this.placed.has(node) || this.fixed.has(node)) asked.push(node, stands);
    }
    if (asked.length > 0) {
      yield {
        kind: "engine",
        call: {
          op: "heldBy",
          ticket: UNHEARD,
          asked: Int32Array.from([asked.length / 2, ...asked]),
        },
      };
    }
    if (this.footprints) yield { kind: "engine", call: this.footprints };
  }

  private noteEnvelope(call: EnvelopeCall): void {
    switch (call.op) {
      case "guideway":
        this.guideways.set(call.handle, call);
        return;
      case "envelope":
        this.envelopes.set(call.handle, call);
        return;
      case "check":
        this.checks.set(call.job, { call, body: this.defined.get(call.body) });
        return;
      case "outline":
        this.outlines.set(call.job, call);
        return;
      case "dropGuideway":
        this.guideways.delete(call.handle);
        return;
      case "dropEnvelope":
        this.envelopes.delete(call.handle);
        for (const [job, owed] of this.checks) {
          if (owed.call.handle === call.handle) this.checks.delete(job);
        }
        for (const [job, owed] of this.outlines) {
          if (owed.handle === call.handle) this.outlines.delete(job);
        }
        return;
      default: {
        const unhandled: never = call;
        throw new Error(`unhandled envelope call ${String(unhandled)}`);
      }
    }
  }

  private *envelopeRequests(): Generator<LayoutRequest> {
    for (const call of this.guideways.values()) yield { kind: "envelopes", call };
    for (const call of this.envelopes.values()) yield { kind: "envelopes", call };
    for (const { call } of this.checks.values()) yield { kind: "envelopes", call };
    for (const call of this.outlines.values()) yield { kind: "envelopes", call };
  }
}
