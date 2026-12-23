import { PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import { COMPILER_WIRE } from "@brr/schema/compiler-wire";
import type { LatticePose, SnapWindow } from "../connect/candidate-poses.ts";
import {
  NETWORK_POSE_WORDS,
  SOLVER_ENGAGED_ROW_WORDS,
  SOLVER_FAMILIES,
  SOLVER_MATE_ROW as ROW,
  SOLVER_MATE_RUN as RUN,
  SOLVER_NO_FAMILY,
  SOLVER_SOURCE_MASK,
  SOLVER_STATUS_SHIFT,
  SOLVER_STUD_ROW_WORDS,
  SOLVER_VOTES,
  TRACK_FAMILY,
  writeNetworkCoefficient,
  writeNetworkHeading,
  writeNetworkPose,
  type KernelShapes,
  type LayoutKernel,
} from "../layout-kernel.ts";
import type { NetworkEndRef, NetworkMember } from "../track/track-network.ts";
import { KernelHoleWorld } from "./kernel-hole-world.ts";
import { KernelPlacementCheck, PlacementCheckAnswer, copyHit } from "./kernel-placement-check.ts";
import {
  KernelPlacementWalk,
  type WalkPoses,
  type WalkProgress,
  type WalkReport,
  type WalkScratch,
  type WalkSolver,
} from "./kernel-placement-walk.ts";
import type { StagedBody, StagedModel } from "./layout-protocol.ts";
import type {
  Footing,
  PlacementChoice,
  PlacementWindow,
  SearchStep,
  Stranding,
} from "./placement-search.ts";

const NO_PLACEMENT = -1;
const NO_PARTNER = -1;
const NO_INSTANCE = -1;
const NO_SHAPE = -1;
const NOT_ENGAGED = -1;
const ENGAGEMENT_FLOATS = 6;
const REST_RESTS = 2;
const ANY_TABLE_Y_PLATES = 0;
const GENDER_MALE = COMPILER_WIRE.gender.male;
const AXIS_POS_Y = COMPILER_WIRE.axis.posY;
const FREE_AXIS = COMPILER_WIRE.free.axis;
const SOURCE_SHADOW = COMPILER_WIRE.source.shadow;
const STATUS_VERIFIED = COMPILER_WIRE.status.verified;
const WORLD_TRACK_RUN = -1;
const FIRST_RUN_FRAME = 0x20000000;
const STEPS_PER_TURN = 4;
const HALF_STUD_LDU = STUD_LDU / 2;
const PLATE_SIXTEENTHS = PLATE_LDU * SIXTEENTHS_PER_LDU;
const FIXED_POSE: LatticePose = { x: 0, z: 0, yPlates: 0, rot: 0 };
const NO_PLACEMENTS: ReadonlySet<number> = new Set();
const NOT_STRANDED: Stranding = { kind: "none" };
export const SETTLED_AT_ONCE = 0;

export function placementChoice(): PlacementChoice {
  return {
    accepted: false,
    x: 0,
    z: 0,
    yPlates: 0,
    rot: 0,
    votes: 0,
    walked: 0,
    footing: "nothing",
    footedBy: NO_PLACEMENT,
    overlap: {
      owner: NO_PLACEMENT,
      instance: NO_PART_INSTANCE,
      candidateInstance: NO_PART_INSTANCE,
      bottomLdu: 0,
      topLdu: 0,
      cellX: 0,
      cellZ: 0,
      candidateBottomLdu: 0,
      candidateTopLdu: 0,
    },
  };
}

const NO_PART_INSTANCE = -1;

export class KernelShapesTable implements KernelShapes {
  count = 0;
  private sections = 0;
  private readonly capsOf: number[] = [];
  private readonly slideOf: boolean[] = [];
  private readonly firstOf: number[] = [];
  private readonly countOf: number[] = [];
  private readonly lengthOf: number[] = [];
  private readonly groupOf: string[] = [];
  private readonly codes: number[] = [];
  private readonly sizes: number[] = [];
  private readonly spans: number[] = [];
  private readonly widestMaleOf: number[] = [];
  private readonly widestFemaleOf: number[] = [];

  add(
    caps: number,
    slides: boolean,
    codes: ReadonlyArray<number>,
    sizes: ReadonlyArray<number>,
    lengths: ReadonlyArray<number>,
    group: string | undefined,
    widestMale?: number,
    widestFemale?: number,
  ): number {
    this.widestMaleOf.push(widestMale ?? -1);
    this.widestFemaleOf.push(widestFemale ?? -1);
    const shape = this.count++;
    this.capsOf.push(caps);
    this.slideOf.push(slides);
    this.firstOf.push(this.sections);
    this.countOf.push(codes.length);
    this.groupOf.push(group ?? "");
    let length = 0;
    for (let s = 0; s < codes.length; s++) {
      this.codes.push(codes[s] ?? 0);
      this.sizes.push(sizes[s] ?? 0);
      const span = lengths[s] ?? 0;
      this.spans.push(span);
      length += span;
    }
    this.lengthOf.push(length);
    this.sections += codes.length;
    return shape;
  }

  copyFrom(other: KernelShapesTable): void {
    for (let shape = this.count; shape < other.count; shape++) {
      const from = other.firstSection(shape);
      const sections = Array.from({ length: other.sectionCount(shape) }, (_, k) => from + k);
      this.add(
        other.caps(shape),
        other.slides(shape),
        sections.map((s) => other.internedCode(s)),
        sections.map((s) => other.internedSize(s)),
        sections.map((s) => other.span(s)),
        other.groupName(shape),
        other.widest(shape, true),
        other.widest(shape, false),
      );
    }
  }

  caps(shape: number): number {
    return this.capsOf[shape] ?? 0;
  }
  slides(shape: number): boolean {
    return this.slideOf[shape] ?? false;
  }
  firstSection(shape: number): number {
    return this.firstOf[shape] ?? 0;
  }
  sectionCount(shape: number): number {
    return this.countOf[shape] ?? 0;
  }
  groupName(shape: number): string {
    return this.groupOf[shape] ?? "";
  }
  internedCode(section: number): number {
    return this.codes[section] ?? 0;
  }
  internedSize(section: number): number {
    return this.sizes[section] ?? 0;
  }
  span(section: number): number {
    return this.spans[section] ?? 0;
  }
  length(shape: number): number {
    return this.lengthOf[shape] ?? 0;
  }
  widest(shape: number, male = true): number {
    const known = male ? this.widestMaleOf[shape] : this.widestFemaleOf[shape];
    if (known !== undefined && known >= 0) return known;
    let widest = 0;
    const first = this.firstSection(shape);
    for (let s = first; s < first + this.sectionCount(shape); s++) {
      widest = Math.max(widest, this.internedSize(s));
    }
    return widest;
  }
}

export class KernelMates implements WalkReport {
  count = 0;
  connector = new Int32Array(64);
  shape = new Int32Array(64);
  gender = new Uint8Array(64);
  partnerShape = new Int32Array(64);
  partnerGender = new Uint8Array(64);
  sourceMask = new Uint8Array(64);
  status = new Uint8Array(64);
  family = new Uint8Array(64);
  partner = new Int32Array(64);
  instance = new Int32Array(64);
  partnerInstance = new Int32Array(64);
  engagement = new Float64Array(64 * ENGAGEMENT_FLOATS);

  clear(): void {
    this.count = 0;
  }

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
  ): void {
    if (this.count === this.connector.length) this.grow();
    const k = this.count++;
    this.connector[k] = connector;
    this.shape[k] = shape;
    this.gender[k] = gender;
    this.partnerShape[k] = partnerShape;
    this.partnerGender[k] = partnerGender;
    this.sourceMask[k] = sourceMask;
    this.status[k] = status;
    this.partner[k] = partner;
    this.instance[k] = instance;
    this.partnerInstance[k] = partnerInstance;
    const at = k * ENGAGEMENT_FLOATS;
    if (engagement) {
      for (let f = 0; f < ENGAGEMENT_FLOATS; f++) this.engagement[at + f] = engagement[f] ?? 0;
    } else {
      this.engagement[at] = NOT_ENGAGED;
      this.engagement.fill(0, at + 1, at + ENGAGEMENT_FLOATS);
    }
  }

  assignFamily(from: number, family: number): void {
    this.family.fill(family, from, this.count);
  }

  private grow(): void {
    const size = this.connector.length * 2;
    const ints = (from: Int32Array) => {
      const next = new Int32Array(size);
      next.set(from);
      return next;
    };
    const bytes = (from: Uint8Array) => {
      const next = new Uint8Array(size);
      next.set(from);
      return next;
    };
    this.connector = ints(this.connector);
    this.shape = ints(this.shape);
    this.gender = bytes(this.gender);
    this.partnerShape = ints(this.partnerShape);
    this.partnerGender = bytes(this.partnerGender);
    this.sourceMask = bytes(this.sourceMask);
    this.status = bytes(this.status);
    this.family = bytes(this.family);
    this.partner = ints(this.partner);
    this.instance = ints(this.instance);
    this.partnerInstance = ints(this.partnerInstance);
    const engagement = new Float64Array(size * ENGAGEMENT_FLOATS);
    engagement.set(this.engagement);
    this.engagement = engagement;
  }
}

export class KernelPoses implements WalkPoses {
  count = 0;
  x = new Int32Array(16);
  z = new Int32Array(16);
  yPlates = new Int32Array(16);
  rot = new Uint8Array(16);
  votes = new Int32Array(16);

  clear(): void {
    this.count = 0;
  }

  add(x: number, z: number, yPlates: number, rot: number): void {
    for (let i = 0; i < this.count; i++) {
      if (
        this.x[i] === x &&
        this.z[i] === z &&
        this.yPlates[i] === yPlates &&
        this.rot[i] === rot
      ) {
        return;
      }
    }
    if (this.count === this.x.length) {
      const size = this.x.length * 2;
      const grow = (from: Int32Array) => {
        const next = new Int32Array(size);
        next.set(from);
        return next;
      };
      this.x = grow(this.x);
      this.z = grow(this.z);
      this.yPlates = grow(this.yPlates);
      this.votes = grow(this.votes);
      const rots = new Uint8Array(size);
      rots.set(this.rot);
      this.rot = rots;
    }
    const i = this.count++;
    this.x[i] = x;
    this.z[i] = z;
    this.yPlates[i] = yPlates;
    this.rot[i] = rot;
    this.votes[i] = 0;
  }

  setVotes(index: number, votes: number): void {
    this.votes[index] = votes;
  }
}

class Progress implements WalkProgress {
  finder = 0;
  turn = 0;
  cell = 0;
  slot = -1;
  revision = 0;
  started = false;
  resumed = false;
  restart(): void {
    this.finder = 0;
    this.turn = 0;
    this.cell = 0;
    this.slot = -1;
    this.started = false;
    this.resumed = false;
  }
  finishFinder(): void {
    this.finder++;
    this.turn = 0;
    this.cell = 0;
    this.slot = -1;
  }
}

export interface WorldModel {
  readonly staged: StagedModel;
  readonly transient: boolean;
  readonly count: number;
  readonly shape: Uint16Array;
  readonly gender: Uint8Array;
  readonly source: Uint8Array;
  readonly status: Uint8Array;
  readonly origin: Int32Array;
  readonly axis: Int8Array;
  readonly instance: Uint32Array;
  readonly instanceStart: Int32Array;
  readonly trackEndCount: number;
  readonly trackPieces: { readonly count: number };
}

export interface WorldBody {
  readonly model: WorldModel;
  readonly staged: StagedBody;
  readonly volumes: StagedBody;
}

interface Placed {
  readonly item: string;
  readonly body: WorldBody | null;
  readonly model: WorldModel;
  readonly pose: LatticePose;
  readonly sequence: number;
}

function worldModel(staged: StagedModel, transient = false): WorldModel {
  return {
    staged,
    transient,
    count: staged.count,
    shape: staged.shape,
    gender: staged.gender,
    source: staged.source,
    status: staged.status,
    origin: staged.origin,
    axis: staged.axis,
    instance: staged.instance,
    instanceStart: staged.instanceStart,
    trackEndCount: staged.trackEndCount,
    trackPieces: { count: staged.track.pieceCount },
  };
}

function turnedX(cellX: number, cellZ: number, pose: LatticePose): number {
  const rot = pose.rot & 3;
  const cx = cellX * STUD_LDU + HALF_STUD_LDU;
  const cz = cellZ * STUD_LDU + HALF_STUD_LDU;
  const cos = rot === 0 ? 1 : rot === 2 ? -1 : 0;
  const sin = rot === 1 ? 1 : rot === 3 ? -1 : 0;
  return Math.floor((cos * cx + sin * cz + pose.x) / STUD_LDU);
}

function turnedZ(cellX: number, cellZ: number, pose: LatticePose): number {
  const rot = pose.rot & 3;
  const cx = cellX * STUD_LDU + HALF_STUD_LDU;
  const cz = cellZ * STUD_LDU + HALF_STUD_LDU;
  const cos = rot === 0 ? 1 : rot === 2 ? -1 : 0;
  const sin = rot === 1 ? 1 : rot === 3 ? -1 : 0;
  return Math.floor((-sin * cx + cos * cz + pose.z) / STUD_LDU);
}

function before(a: Placed, b: Placed): boolean {
  const p = a.pose;
  const q = b.pose;
  if (p.yPlates !== q.yPlates) return p.yPlates < q.yPlates;
  if (p.x !== q.x) return p.x < q.x;
  if (p.z !== q.z) return p.z < q.z;
  if (p.rot !== q.rot) return p.rot < q.rot;
  if (a.item !== b.item) return a.item < b.item;
  return a.sequence < b.sequence;
}

const TRACK_COEFFICIENTS = 8;
const TRACK_ORDER = 16;
const TRACK_QUARTER_AXIS = TRACK_COEFFICIENTS / 2;
const HELD_END_WORDS = NETWORK_POSE_WORDS + 2;

interface TrackMember {
  readonly piece: number;
  readonly instance: number;
  readonly run: number;
  readonly yPlates: number;
  readonly words: Uint32Array;
}

interface TrackTemplates {
  readonly members: ReadonlyArray<TrackMember>;
  readonly runs: number;
  readonly held: Uint32Array;
}

function writeTrackPose(
  words: Uint32Array,
  at: number,
  positions: Int32Array,
  from: number,
  heading: number,
): void {
  for (let k = 0; k < TRACK_COEFFICIENTS; k++) {
    writeNetworkCoefficient(words, at, k, positions[from * TRACK_COEFFICIENTS + k] ?? 0);
  }
  writeNetworkHeading(words, at, heading);
}

function writeOwnerFrame(words: Uint32Array, pose: LatticePose): void {
  writeNetworkCoefficient(words, 0, 0, pose.x / STUD_LDU);
  writeNetworkCoefficient(words, 0, TRACK_QUARTER_AXIS, pose.z / STUD_LDU);
  writeNetworkHeading(
    words,
    0,
    (((-pose.rot * STEPS_PER_TURN) % TRACK_ORDER) + TRACK_ORDER) % TRACK_ORDER,
  );
}

function trackTemplates(model: WorldModel): TrackTemplates {
  const track = model.staged.track;
  const members: TrackMember[] = [];
  if (track.pieceCount > 0) {
    for (let k = 0; k < track.pieceCount; k++) {
      const start = track.pieceEndStart[k] ?? 0;
      const end = track.pieceEndStart[k + 1] ?? 0;
      const words = new Uint32Array(
        2 * NETWORK_POSE_WORDS + 1 + (end - start) * (NETWORK_POSE_WORDS + 1),
      );
      words[2 * NETWORK_POSE_WORDS] = end - start;
      for (let e = start; e < end; e++) {
        writeTrackPose(
          words,
          2 * NETWORK_POSE_WORDS + 1 + (e - start) * (NETWORK_POSE_WORDS + 1),
          track.piecePosition,
          e,
          track.pieceHeading[e] ?? 0,
        );
      }
      members.push({
        piece: k,
        instance: (track.pieceInstance[k] ?? -1) >>> 0,
        run: track.pieceRun[k] ?? WORLD_TRACK_RUN,
        yPlates: track.pieceYPlates[k] ?? 0,
        words,
      });
    }
  } else {
    for (let e = 0; e < model.trackEndCount; e++) {
      const words = new Uint32Array(3 * NETWORK_POSE_WORDS + 2);
      writeTrackPose(words, NETWORK_POSE_WORDS, track.endPosition, e, track.endHeading[e] ?? 0);
      words[2 * NETWORK_POSE_WORDS] = 1;
      members.push({
        piece: e,
        instance: (track.endInstance[e] ?? -1) >>> 0,
        run: WORLD_TRACK_RUN,
        yPlates: track.endYPlates[e] ?? 0,
        words,
      });
    }
  }
  const held = new Uint32Array(1 + model.trackEndCount * HELD_END_WORDS);
  held[0] = model.trackEndCount;
  for (let e = 0; e < model.trackEndCount; e++) {
    const at = 1 + e * HELD_END_WORDS;
    writeTrackPose(held, at, track.endPosition, e, track.endHeading[e] ?? 0);
    held[at + NETWORK_POSE_WORDS] = (track.endYPlates[e] ?? 0) >>> 0;
    held[at + NETWORK_POSE_WORDS + 1] = (track.endInstance[e] ?? -1) >>> 0;
  }
  return { members, runs: track.pieceCount > 0 ? track.runCount : 0, held };
}

export class KernelSearchWorld {
  readonly shapes = new KernelShapesTable();
  readonly mates = new KernelMates();
  readonly candidates = new KernelPoses();
  readonly holes: KernelHoleWorld;
  readonly network: KernelWorldNetwork;
  private readonly solverHandle: number;
  private readonly bodies: number;
  private readonly rests: number;
  private readonly models = new WeakMap<WorldModel, number>();
  private readonly bodyKeys = new WeakMap<WorldBody, number>();
  private readonly volumeKeys = new WeakMap<StagedBody, number>();
  private readonly restKeys = new WeakMap<StagedBody, number>();
  private nextKey = 1;
  private readonly placed = new Map<number, Placed>();
  private readonly fixed = new Map<number, Placed>();
  private readonly records: Array<Placed | undefined> = [];
  private readonly report = new KernelMates();
  private readonly plugged = new KernelMates();
  private readonly answer = new PlacementCheckAnswer();
  private readonly walk: KernelPlacementWalk;
  private readonly checker: KernelPlacementCheck;
  private readonly span = new Float64Array(3);
  private readonly engaged = new Float64Array(ENGAGEMENT_FLOATS);
  private readonly restOwners: number[] = [];
  private readonly trackRuns = new Map<number, number>();
  private nextRunFrame = FIRST_RUN_FRAME;
  private heldTrack: WorldModel | null = null;
  private readonly trackTemplates = new WeakMap<WorldModel, TrackTemplates>();
  private readonly spanCache = new WeakMap<WorldModel, Float64Array>();
  private ticket = SETTLED_AT_ONCE;
  private flying = false;
  private flightRevision = 0;
  private flightOut: PlacementChoice | null = null;
  private edits = 0;
  private sequence = 0;
  private withheld: ReadonlySet<number> = NO_PLACEMENTS;
  private pinned: ReadonlySet<WorldModel> = new Set();
  private readonly items = new Map<string, number>();
  private readonly solverView: WalkSolver;
  private readonly wholeProposal = new Progress();
  readonly solver = {
    rank: (model: WorldModel, window: SnapWindow, out: WalkPoses): void => {
      const key = this.modelKey(model);
      out.clear();
      out.add(window.x, window.z, window.yPlates, window.rot);
      this.kernel.solverPropose(this.solverHandle, key, window, out);
      this.trackPropose(model, window, out);
      const at = { x: 0, z: 0, yPlates: 0, rot: 0 };
      for (let i = 0; i < out.count; i++) {
        at.x = out.x[i] ?? 0;
        at.z = out.z[i] ?? 0;
        at.yPlates = out.yPlates[i] ?? 0;
        at.rot = out.rot[i] ?? 0;
        out.setVotes(i, this.trackCount(model, at));
      }
      this.kernel.solverRank(this.solverHandle, key, window, true, out);
    },
    proposeMates: (model: WorldModel, window: SnapWindow, out: WalkPoses): void => {
      this.wholeProposal.restart();
      this.propose(model, window, out, this.wholeProposal, Number.POSITIVE_INFINITY);
    },
    proposalVotes: (model: WorldModel, pose: LatticePose): number =>
      this.kernel.solverVotes(
        this.solverHandle,
        this.modelKey(model),
        pose,
        SOLVER_VOTES.proposed,
      ) + this.trackCount(model, pose),
    evaluate: (model: WorldModel, pose: LatticePose, out: WalkReport): void =>
      this.matesOf(model, pose, out, SOLVER_NO_FAMILY),
    partMates: (model: WorldModel, pose: LatticePose, out: WalkReport): void =>
      this.matesOf(model, pose, out, SOLVER_NO_FAMILY, true),
  };

  constructor(
    private readonly kernel: LayoutKernel,
    now: () => number,
  ) {
    this.holes = new KernelHoleWorld(kernel);
    this.holes.mirror(this.shapes);
    this.network = new KernelWorldNetwork(kernel);
    this.solverHandle = kernel.solverNew(SOLVER_FAMILIES);
    this.bodies = kernel.volumesNew();
    this.rests = kernel.restNew();
    this.solverView = {
      engine: {
        kernel,
        handle: this.solverHandle,
        keys: { keyOf: (model) => this.modelKey(model as unknown as WorldModel) },
      },
      familyMates: (family, model, pose, out) =>
        this.matesOf(model as unknown as WorldModel, pose, out, family),
      pluginVotes: (model, pose) => this.trackCount(model as unknown as WorldModel, pose),
      proposeMatesFrom: (model, window, out, progress, budget) =>
        this.propose(model as unknown as WorldModel, window, out, progress, budget),
    };
    const index = {
      world: this.bodies,
      bodyKeyOf: (body: unknown) => this.bodyKey(body as WorldBody),
    };
    const rests = {
      index: this.rests,
      keyOf: (volumes: unknown) => this.restKey(volumes as StagedBody),
    };
    const scratch: WalkScratch = {
      cursor: new KernelMates(),
      at: new KernelMates(),
      held: new KernelPoses(),
      turned: new KernelPoses(),
      progress: new Progress(),
    };
    this.walk = new KernelPlacementWalk(
      kernel,
      this.solverView,
      index,
      rests,
      this.holes,
      scratch,
      now,
    );
    this.checker = new KernelPlacementCheck(
      kernel,
      this.solverView,
      index,
      rests,
      this.holes,
      this.plugged,
    );
  }

  model(staged: StagedModel): WorldModel {
    return worldModel(staged);
  }

  body(staged: StagedBody, model: StagedModel): WorldBody {
    return { model: worldModel(model), staged, volumes: staged };
  }

  private modelKey(model: WorldModel): number {
    const known = this.models.get(model);
    if (known !== undefined) return known;
    const key = this.nextKey++;
    this.kernel.mirror(this.shapes);
    this.kernel.solverLoad(this.solverHandle, key, model);
    this.models.set(model, key);
    return key;
  }

  private volumeKey(staged: StagedBody): number {
    const known = this.volumeKeys.get(staged);
    if (known !== undefined) return known;
    const key = this.nextKey++;
    this.kernel.volumesLoad(this.bodies, key, staged.volumes, staged.volumeShape);
    this.volumeKeys.set(staged, key);
    return key;
  }

  private bodyKey(body: WorldBody): number {
    const known = this.bodyKeys.get(body);
    if (known !== undefined) return known;
    const volumes = this.volumeKey(body.staged);
    const key = this.nextKey++;
    this.kernel.mirror(this.shapes);
    this.kernel.volumesBody(this.bodies, key, volumes, body.staged.body, body.staged.body.length);
    this.bodyKeys.set(body, key);
    return key;
  }

  private restKey(staged: StagedBody): number {
    const known = this.restKeys.get(staged);
    if (known !== undefined) return known;
    const key = this.nextKey++;
    this.kernel.restLoad(this.rests, key, staged.rest, staged.restTops, staged.restBlocks);
    this.restKeys.set(staged, key);
    return key;
  }

  private itemOf(item: string): number {
    const known = this.items.get(item);
    if (known !== undefined) return known;
    const id = this.items.size;
    this.kernel.volumesItem(this.bodies, id, item);
    this.items.set(item, id);
    return id;
  }

  readonly trackEnds = {
    insert: (model: WorldModel, pose: LatticePose, owner: number): void =>
      this.insertTrack(model, pose, owner),
    withdraw: (_model: WorldModel, _pose: LatticePose, owner: number): void => {
      this.kernel.networkRemoveOwner(owner);
    },
  };

  private insertTrack(model: WorldModel, pose: LatticePose, owner: number): void {
    if (pose.x % STUD_LDU !== 0 || pose.z % STUD_LDU !== 0) return;
    const track = this.trackOf(model);
    if (track.members.length === 0) return;
    let firstRun = this.trackRuns.get(owner);
    if (firstRun === undefined) {
      firstRun = this.nextRunFrame;
      this.nextRunFrame += track.runs;
      this.trackRuns.set(owner, firstRun);
    }
    for (const member of track.members) {
      const words = member.words;
      if (member.run === WORLD_TRACK_RUN) writeOwnerFrame(words, pose);
      this.kernel.networkInsert(
        owner,
        member.piece,
        member.instance,
        member.run === WORLD_TRACK_RUN ? 0 : firstRun + member.run,
        pose.yPlates + member.yPlates,
        words,
      );
    }
  }

  private trackOf(model: WorldModel): TrackTemplates {
    let track = this.trackTemplates.get(model);
    if (!track) {
      track = trackTemplates(model);
      this.trackTemplates.set(model, track);
    }
    return track;
  }

  private holdTrack(model: WorldModel): void {
    if (this.heldTrack === model) return;
    this.kernel.networkHold(this.trackOf(model).held);
    this.heldTrack = model;
  }

  private placedOwner(model: WorldModel, pose: LatticePose): number {
    const records = this.records;
    for (let owner = 0; owner < records.length; owner++) {
      const placed = records[owner];
      if (
        placed &&
        placed.model === model &&
        placed.pose.x === pose.x &&
        placed.pose.z === pose.z &&
        placed.pose.yPlates === pose.yPlates &&
        placed.pose.rot === pose.rot
      ) {
        return owner;
      }
    }
    return NO_PLACEMENT;
  }

  private trackCount(model: WorldModel, pose: LatticePose): number {
    if (model.trackEndCount === 0) return 0;
    this.holdTrack(model);
    const owner = this.placedOwner(model, pose);
    return this.kernel.networkCount(
      pose,
      owner === NO_PLACEMENT ? 0 : owner,
      owner === NO_PLACEMENT ? 0 : 1,
    );
  }

  private trackMates(model: WorldModel, pose: LatticePose, out: WalkReport): void {
    if (model.trackEndCount === 0) return;
    this.holdTrack(model);
    const owner = this.placedOwner(model, pose);
    const count = this.kernel.networkMates(
      pose,
      owner === NO_PLACEMENT ? 0 : owner,
      owner === NO_PLACEMENT ? 0 : 1,
    );
    const rows = this.kernel.outSignedWords();
    const first = this.kernel.outAt();
    for (let r = 0; r < count; r++) {
      const at = first + r * 4;
      out.push(
        rows[at] ?? 0,
        NO_SHAPE,
        0,
        NO_SHAPE,
        0,
        SOURCE_SHADOW,
        STATUS_VERIFIED,
        (rows[at + 1] ?? 0) | 0,
        (rows[at + 2] ?? 0) | 0,
        (rows[at + 3] ?? 0) | 0,
        null,
      );
    }
  }

  private trackPropose(model: WorldModel, window: SnapWindow, out: WalkPoses): void {
    if (model.trackEndCount === 0) return;
    this.holdTrack(model);
    const owner = this.placedOwner(model, window);
    const count = this.kernel.networkPropose(
      window,
      window.turns,
      window.cells,
      owner === NO_PLACEMENT ? 0 : owner,
      owner === NO_PLACEMENT ? 0 : 1,
    );
    const poses = this.kernel.outSignedWords();
    const first = this.kernel.outAt();
    for (let r = 0; r < count; r++) {
      const at = first + r * 4;
      out.add(poses[at] ?? 0, poses[at + 1] ?? 0, poses[at + 2] ?? 0, poses[at + 3] ?? 0);
    }
  }

  private propose(
    model: WorldModel,
    window: SnapWindow,
    out: WalkPoses,
    progress: WalkProgress,
    budget: number,
  ): boolean {
    if (!progress.started) {
      out.clear();
      progress.started = true;
    }
    const families = SOLVER_FAMILIES.length;
    if (progress.finder < families) {
      this.kernel.solverProposeFrom(
        this.solverHandle,
        this.modelKey(model),
        window,
        progress as Progress,
        budget,
        out,
      );
      if (progress.finder < families) return false;
    }
    if (progress.finder === families) {
      this.trackPropose(model, window, out);
      progress.finishFinder();
    }
    return true;
  }

  private matesOf(
    model: WorldModel,
    pose: LatticePose,
    out: WalkReport,
    family: number,
    parts = false,
  ): void {
    out.clear();
    if (family < SOLVER_FAMILIES.length) {
      const words = this.kernel.solverMates(
        this.solverHandle,
        this.modelKey(model),
        pose,
        family,
        parts,
      );
      const view = this.kernel.rows(words);
      for (let at = 0; at < words;) at = this.readRun(model, view, at, out);
    }
    if (family === SOLVER_NO_FAMILY || family === TRACK_FAMILY) {
      const from = out.count;
      this.trackMates(model, pose, out);
      out.assignFamily(from, TRACK_FAMILY);
    }
  }

  private readRun(model: WorldModel, view: Int32Array, run: number, out: WalkReport): number {
    const rows = view[run + RUN.rows] ?? 0;
    const from = out.count;
    let at = run + RUN.words;
    const engaged = view[run + RUN.stride] === SOLVER_ENGAGED_ROW_WORDS;
    const stride = engaged ? SOLVER_ENGAGED_ROW_WORDS : SOLVER_STUD_ROW_WORDS;
    for (let r = 0; r < rows; r++, at += stride) {
      const i = view[at + ROW.connector] ?? 0;
      const provenance = view[at + ROW.provenance] ?? 0;
      if (engaged) this.engage(model, i, view, at);
      out.push(
        i,
        model.shape[i] ?? 0,
        model.gender[i] ?? 0,
        view[at + ROW.partnerShape] ?? 0,
        view[at + ROW.partnerGender] ?? 0,
        (model.source[i] ?? 0) | (provenance & SOLVER_SOURCE_MASK),
        Math.max(model.status[i] ?? 0, provenance >>> SOLVER_STATUS_SHIFT),
        view[at + ROW.partner] ?? 0,
        model.instance[i] ?? NO_INSTANCE,
        engaged ? (view[at + ROW.partnerInstance] ?? NO_INSTANCE) : NO_INSTANCE,
        engaged ? this.engaged : null,
      );
    }
    out.assignFamily(from, view[run + RUN.family] ?? 0);
    return at;
  }

  private engage(model: WorldModel, i: number, view: Int32Array, at: number): void {
    const ownMale = model.gender[i] === GENDER_MALE;
    const own = model.shape[i] ?? 0;
    const theirs = view[at + ROW.partnerShape] ?? 0;
    const male = ownMale ? own : theirs;
    const female = ownMale ? theirs : own;
    const offset = view[at + ROW.offset] ?? 0;
    const shapes = this.shapes;
    this.span[0] = Math.max(0, offset);
    this.span[1] = Math.min(
      shapes.length(male) * SIXTEENTHS_PER_LDU,
      offset + shapes.length(female) * SIXTEENTHS_PER_LDU,
    );
    this.span[2] =
      Math.max(shapes.widest(male, true), shapes.widest(female, false)) * SIXTEENTHS_PER_LDU;
    const axis = view[at + ROW.axis] ?? 0;
    const maleAxis = ownMale ? axis : axis ^ 1;
    const along = maleAxis >> 1;
    const sign = (maleAxis & 1) === 0 ? 1 : -1;
    const from = ownMale ? at + ROW.at : at + ROW.partnerAt;
    const maleX = view[from] ?? 0;
    const maleY = view[from + 1] ?? 0;
    const maleZ = view[from + 2] ?? 0;
    const root = along === 0 ? maleX : along === 1 ? maleY : maleZ;
    const start = root + sign * (this.span[0] ?? 0);
    const end = root + sign * (this.span[1] ?? 0);
    this.engaged[0] = along;
    this.engaged[1] = along === 0 ? maleY : maleX;
    this.engaged[2] = along === 2 ? maleY : maleZ;
    this.engaged[3] = Math.min(start, end);
    this.engaged[4] = Math.max(start, end);
    this.engaged[5] = this.span[2] ?? 0;
  }

  add(placement: number, body: WorldBody, pose: LatticePose, item: string): void {
    if (this.placed.has(placement))
      throw new RangeError(`placement ${placement} is already placed`);
    const at: LatticePose = { x: pose.x, z: pose.z, yPlates: pose.yPlates, rot: pose.rot };
    this.kernel.volumesAdd(this.bodies, placement, this.bodyKey(body), at, this.itemOf(item));
    this.kernel.solverInsert(this.solverHandle, this.modelKey(body.model), at, placement);
    this.trackEnds.insert(body.model, at, placement);
    this.holes.insert(placement, body.model, at);
    this.kernel.restInsert(this.rests, placement, this.restKey(body.staged), at);
    const placed: Placed = { item, body, model: body.model, pose: at, sequence: this.sequence++ };
    this.placed.set(placement, placed);
    while (this.records.length < placement) this.records.push(undefined);
    this.records[placement] = placed;
    this.edits++;
  }

  remove(placement: number): void {
    const placed = this.placed.get(placement);
    if (!placed?.body) throw new RangeError(`placement ${placement} is not placed`);
    this.kernel.volumesRemove(this.bodies, placement);
    this.kernel.restRemove(this.rests, placement);
    this.kernel.solverRemove(
      this.solverHandle,
      this.modelKey(placed.model),
      placed.pose,
      placement,
    );
    this.kernel.networkRemoveOwner(placement);
    this.holes.remove(placement);
    this.placed.delete(placement);
    this.records[placement] = undefined;
    this.edits++;
  }

  insertFixed(owner: number, model: WorldModel): void {
    if (this.fixed.has(owner)) throw new RangeError(`fixed connectors ${owner} are already in`);
    this.kernel.solverInsert(this.solverHandle, this.modelKey(model), FIXED_POSE, owner);
    this.trackEnds.insert(model, FIXED_POSE, owner);
    this.fixed.set(owner, {
      item: "",
      body: null,
      model,
      pose: FIXED_POSE,
      sequence: this.sequence++,
    });
    this.edits++;
  }

  removeFixed(owner: number): void {
    const fixed = this.fixed.get(owner);
    if (!fixed) throw new RangeError(`fixed connectors ${owner} aren't in`);
    this.kernel.solverRemove(this.solverHandle, this.modelKey(fixed.model), FIXED_POSE, owner);
    this.kernel.networkRemoveOwner(owner);
    this.fixed.delete(owner);
    this.edits++;
  }

  clear(): void {
    if (this.placed.size > 0 || this.fixed.size > 0) {
      this.kernel.volumesClear(this.bodies);
      this.kernel.solverClear(this.solverHandle);
      for (const owner of this.placed.keys()) this.kernel.networkRemoveOwner(owner);
      for (const owner of this.fixed.keys()) this.kernel.networkRemoveOwner(owner);
      this.holes.clear();
      this.kernel.restClear(this.rests);
      this.placed.clear();
      this.fixed.clear();
      this.edits++;
    }
    this.records.length = 0;
    this.heldTrack = null;
  }

  bridgesChanged(): void {
    this.edits++;
  }

  pinModels(models: ReadonlySet<WorldModel>): void {
    this.pinned = models;
    const keys: number[] = [];
    for (const model of models) keys.push(this.modelKey(model));
    this.kernel.solverPin(this.solverHandle, keys);
  }

  settleWithdrawn(): void {
    if (this.withheld.size === 0) this.kernel.solverRestore(this.solverHandle);
  }

  cancel(): void {
    this.flying = false;
    this.flightOut = null;
    this.ticket++;
  }

  begin(
    body: WorldBody,
    window: PlacementWindow,
    tableYPlates: number,
    moving: number | null,
    out: PlacementChoice,
  ): number {
    this.cancel();
    if (
      this.walk.aim(body as never, window, tableYPlates, moving ?? NO_PLACEMENT, this.edits, out)
    ) {
      return SETTLED_AT_ONCE;
    }
    this.flying = true;
    this.flightRevision = this.edits;
    this.flightOut = out;
    return this.ticket;
  }

  search(
    body: WorldBody,
    window: PlacementWindow,
    tableYPlates: number,
    moving: number | null,
    out: PlacementChoice,
  ): void {
    const ticket = this.begin(body, window, tableYPlates, moving, out);
    if (ticket !== SETTLED_AT_ONCE) this.step(ticket, Number.POSITIVE_INFINITY);
  }

  has(placement: number): boolean {
    return this.placed.has(placement);
  }

  advance(ticket: number, deadlineMs: number): SearchStep {
    const out = this.flown(ticket);
    if (!out) return "stale";
    if (this.walk.advanceUntil(deadlineMs, out) !== "settled") return "running";
    this.cancel();
    return "settled";
  }

  step(ticket: number, budget: number): SearchStep {
    const out = this.flown(ticket);
    if (!out) return "stale";
    if (this.walk.advance(budget, out) !== "settled") return "running";
    this.cancel();
    return "settled";
  }

  private flown(ticket: number): PlacementChoice | null {
    if (ticket !== this.ticket || !this.flying) return null;
    if (this.flightRevision === this.edits) return this.flightOut;
    this.cancel();
    return null;
  }

  evaluate(model: WorldModel, pose: LatticePose, out: KernelMates): void {
    this.matesOf(model, pose, out, SOLVER_NO_FAMILY);
  }

  check(body: WorldBody, pose: LatticePose, tableYPlates: number, out: PlacementChoice): void {
    out.walked = 1;
    const answer = this.checker.run(
      "cursor",
      body as never,
      pose,
      tableYPlates,
      NO_PLACEMENT,
      this.answer,
    );
    out.x = pose.x;
    out.z = pose.z;
    out.yPlates = pose.yPlates;
    out.rot = pose.rot;
    out.votes = answer.votes;
    out.accepted = answer.accepted;
    out.footing = answer.footing as Footing;
    out.footedBy = answer.footedBy;
    if (answer.blocked) copyHit(answer.hit, out.overlap);
    else out.overlap.owner = NO_PLACEMENT;
  }

  accepts(
    body: WorldBody,
    pose: LatticePose,
    tableYPlates: number,
    overlap: PlacementChoice["overlap"],
  ): boolean {
    const answer = this.checker.run(
      "verdict",
      body as never,
      pose,
      tableYPlates,
      NO_PLACEMENT,
      this.answer,
    );
    if (answer.blocked) copyHit(answer.hit, overlap);
    else overlap.owner = NO_PLACEMENT;
    return answer.accepted;
  }

  restingOnInto(body: WorldBody, pose: LatticePose, moving: number | null, out: number[]): number {
    const count = this.kernel.volumesRestingOn(
      this.bodies,
      this.volumeKey(body.staged),
      pose,
      moving,
    );
    const rows = this.kernel.rows(count);
    for (let i = 0; i < count; i++) out[i] = rows[i] ?? 0;
    for (let i = 1; i < count; i++) {
      const owner = out[i] ?? NO_PLACEMENT;
      const resting = this.records[owner];
      if (!resting) continue;
      let j = i - 1;
      for (; j >= 0; j--) {
        const other = this.records[out[j] ?? NO_PLACEMENT];
        if (!other || !before(resting, other)) break;
        out[j + 1] = out[j] ?? NO_PLACEMENT;
      }
      out[j + 1] = owner;
    }
    return count;
  }

  private restOf(placed: Placed, moving: number): number {
    if (!placed.body) return 0;
    const count = this.kernel.restQuery(
      this.rests,
      this.restKey(placed.body.staged),
      placed.pose,
      moving,
    );
    const view = this.kernel.rows(count + 1);
    this.restOwners.length = 0;
    for (let k = 1; k <= count; k++) this.restOwners.push(view[k] ?? 0);
    return view[0] ?? 0;
  }

  private footprintsMeet(a: Placed, b: Placed): boolean {
    if (!a.body || !b.body) return false;
    const ca = a.body.staged.cells;
    const cb = b.body.staged.cells;
    const ax0 = turnedX(ca.minCellX, ca.minCellZ, a.pose);
    const az0 = turnedZ(ca.minCellX, ca.minCellZ, a.pose);
    const ax1 = turnedX(ca.maxCellX, ca.maxCellZ, a.pose);
    const az1 = turnedZ(ca.maxCellX, ca.maxCellZ, a.pose);
    const bx0 = turnedX(cb.minCellX, cb.minCellZ, b.pose);
    const bz0 = turnedZ(cb.minCellX, cb.minCellZ, b.pose);
    const bx1 = turnedX(cb.maxCellX, cb.maxCellZ, b.pose);
    const bz1 = turnedZ(cb.maxCellX, cb.maxCellZ, b.pose);
    return (
      Math.min(ax0, ax1) <= Math.max(bx0, bx1) &&
      Math.min(bx0, bx1) <= Math.max(ax0, ax1) &&
      Math.min(az0, az1) <= Math.max(bz0, bz1) &&
      Math.min(bz0, bz1) <= Math.max(az0, az1)
    );
  }

  strandedByRemoval(
    placements: ReadonlySet<number>,
    restsOnTable: (placement: number) => boolean,
  ): Stranding {
    for (const placement of placements) {
      if (!this.placed.has(placement) && !this.fixed.has(placement)) {
        throw new RangeError(`placement ${placement} is not placed`);
      }
    }
    if (this.withheld.size > 0) throw new Error("placements are already withdrawn");
    const candidates: number[] = [];
    const consider = (other: number): void => {
      if (!placements.has(other) && !candidates.includes(other)) candidates.push(other);
    };
    for (const removed of placements) {
      const fixed = this.fixed.get(removed);
      const placed = fixed ?? this.placed.get(removed);
      if (!placed) continue;
      this.matesOf(placed.model, placed.pose, this.report, SOLVER_NO_FAMILY);
      for (let k = 0; k < this.report.count; k++) {
        const partner = this.report.partner[k] ?? NO_PARTNER;
        if (partner !== NO_PARTNER) consider(partner);
      }
      if (fixed) continue;
      for (const [other, resting] of this.placed) {
        if (placements.has(other) || !this.footprintsMeet(resting, placed)) continue;
        if (this.restOf(resting, other) === REST_RESTS && this.restOwners.includes(removed))
          consider(other);
      }
    }
    let restsOnRemoved = 0;
    const kept: number[] = [];
    for (const other of candidates) {
      const placed = this.placed.get(other);
      if (!placed) continue;
      this.matesOf(placed.model, placed.pose, this.report, SOLVER_NO_FAMILY);
      let outside = false;
      for (let k = 0; k < this.report.count; k++) {
        if (!placements.has(this.report.partner[k] ?? NO_PARTNER)) outside = true;
      }
      if (this.report.count > 0 && outside) continue;
      const verdict = this.restOf(placed, other);
      if (verdict === REST_RESTS && !this.restOwners.some((owner) => placements.has(owner)))
        continue;
      if (this.report.count === 0 && verdict !== REST_RESTS) continue;
      if (verdict === REST_RESTS) restsOnRemoved++;
      kept.push(other);
    }
    if (restsOnRemoved > 0)
      for (const placement of placements) this.kernel.restRemove(this.rests, placement);
    let stranded = NO_PLACEMENT;
    let strandedPlaced: Placed | undefined;
    for (const other of kept) {
      const placed = this.placed.get(other);
      if (!placed) continue;
      if (strandedPlaced !== undefined && !before(placed, strandedPlaced)) continue;
      if (restsOnTable(other)) continue;
      if (restsOnRemoved > 0 && this.restOf(placed, other) === REST_RESTS) continue;
      stranded = other;
      strandedPlaced = placed;
    }
    if (restsOnRemoved > 0) {
      for (const placement of placements) {
        const placed = this.placed.get(placement);
        if (placed?.body)
          this.kernel.restInsert(
            this.rests,
            placement,
            this.restKey(placed.body.staged),
            placed.pose,
          );
      }
    }
    return stranded === NO_PLACEMENT ? NOT_STRANDED : { kind: "stranded", placement: stranded };
  }

  private readonly withdrawEntries: Array<[number, Placed]> = [];
  private withdrawOwners = new Uint32Array(16);
  private readonly noOwners = new Uint32Array(0);
  private readonly withdrawKeys = { keyOf: (model: WorldModel): number => this.modelKey(model) };

  withdrawn<T>(placements: ReadonlySet<number>, during: () => T): T {
    if (this.withheld.size > 0) throw new Error("placements are already withdrawn");
    const entries = this.withdrawEntries;
    let count = 0;
    if (this.withdrawOwners.length < placements.size) {
      this.withdrawOwners = new Uint32Array(placements.size * 2);
    }
    const owners = this.withdrawOwners;
    let owned = 0;
    for (const placement of placements) {
      owners[owned++] = placement;
      const placed = this.placed.get(placement) ?? this.fixed.get(placement);
      if (!placed) continue;
      const entry = entries[count];
      if (entry) {
        entry[0] = placement;
        entry[1] = placed;
      } else {
        entries.push([placement, placed]);
      }
      count++;
    }
    this.holes.withhold(placements);
    this.withheld = placements;
    this.kernel.volumesWithhold(this.bodies, owners, owned);
    for (let k = 0; k < count; k++) {
      const entry = entries[k];
      if (entry?.[1].body) this.kernel.restRemove(this.rests, entry[0]);
    }
    try {
      const afresh = this.kernel.solverWithdraw(
        this.solverHandle,
        entries,
        count,
        this.withdrawKeys,
      );
      if (afresh) {
        for (let k = 0; k < count; k++) {
          const entry = entries[k];
          if (entry) this.kernel.networkRemoveOwner(entry[0]);
        }
      }
      try {
        return during();
      } finally {
        this.kernel.solverWithdrawn(this.solverHandle);
        for (let k = 0; k < count; k++) {
          const entry = entries[k];
          if (entry && this.trackOf(entry[1].model).members.length > 0) {
            this.kernel.networkRemoveOwner(entry[0]);
            this.trackEnds.insert(entry[1].model, entry[1].pose, entry[0]);
          }
        }
      }
    } finally {
      for (let k = 0; k < count; k++) {
        const entry = entries[k];
        if (entry?.[1].body)
          this.kernel.restInsert(
            this.rests,
            entry[0],
            this.restKey(entry[1].body.staged),
            entry[1].pose,
          );
      }
      this.withheld = NO_PLACEMENTS;
      this.kernel.volumesWithhold(this.bodies, this.noOwners, 0);
      this.holes.release();
    }
  }

  private placedAt(placement: number): Placed {
    const placed = this.placed.get(placement) ?? this.fixed.get(placement);
    if (!placed) throw new RangeError(`placement ${placement} is not placed`);
    return placed;
  }

  holdingMates(placement: number, holders: Set<number>): number {
    const { model, pose } = this.placedAt(placement);
    this.matesOf(model, pose, this.report, SOLVER_NO_FAMILY);
    let holding = 0;
    for (let k = 0; k < this.report.count; k++) {
      const axis = model.axis[this.report.connector[k] ?? 0];
      if (this.report.family[k] === TRACK_FAMILY || axis === AXIS_POS_Y) continue;
      holders.add(this.report.partner[k] ?? NO_PARTNER);
      holding++;
    }
    return holding;
  }

  matedPartners(placement: number, out: Set<number>): void {
    const { model, pose } = this.placedAt(placement);
    this.matesOf(model, pose, this.report, SOLVER_NO_FAMILY);
    for (let k = 0; k < this.report.count; k++) out.add(this.report.partner[k] ?? NO_PARTNER);
  }

  partnersReaching(placement: number, region: Float64Array, out: Set<number>): void {
    const { model, pose } = this.placedAt(placement);
    out.clear();
    const subset = this.reaching(model, pose, region);
    if (subset.count + subset.trackEndCount === 0) return;
    this.matesOf(subset, pose, this.report, SOLVER_NO_FAMILY);
    for (let k = 0; k < this.report.count; k++) {
      const partner = this.report.partner[k] ?? NO_PARTNER;
      if (partner !== NO_PARTNER && partner !== placement) out.add(partner);
    }
  }

  private reaching(model: WorldModel, pose: LatticePose, region: Float64Array): WorldModel {
    const rot = pose.rot & 3;
    const cos = rot === 0 ? 1 : rot === 2 ? -1 : 0;
    const sin = rot === 1 ? 1 : rot === 3 ? -1 : 0;
    const x0 = (region[0] ?? 0) - pose.x * SIXTEENTHS_PER_LDU;
    const z0 = (region[2] ?? 0) - pose.z * SIXTEENTHS_PER_LDU;
    const x1 = (region[3] ?? 0) - pose.x * SIXTEENTHS_PER_LDU;
    const z1 = (region[5] ?? 0) - pose.z * SIXTEENTHS_PER_LDU;
    const lowX = Math.min(cos * x0 - sin * z0, cos * x1 - sin * z1);
    const highX = Math.max(cos * x0 - sin * z0, cos * x1 - sin * z1);
    const lowZ = Math.min(sin * x0 + cos * z0, sin * x1 + cos * z1);
    const highZ = Math.max(sin * x0 + cos * z0, sin * x1 + cos * z1);
    const lowY = (region[1] ?? 0) - pose.yPlates * PLATE_SIXTEENTHS;
    const highY = (region[4] ?? 0) - pose.yPlates * PLATE_SIXTEENTHS;
    const spans = this.spansOf(model);
    const kept: number[] = [];
    for (let i = 0; i < model.count; i++) {
      const at = i * 6;
      if (
        (spans[at + 3] ?? 0) < lowX ||
        (spans[at] ?? 0) > highX ||
        (spans[at + 4] ?? 0) < lowY ||
        (spans[at + 1] ?? 0) > highY ||
        (spans[at + 5] ?? 0) < lowZ ||
        (spans[at + 2] ?? 0) > highZ
      ) {
        continue;
      }
      kept.push(i);
    }
    if (kept.length === model.count) return model;
    const staged = model.staged;
    const n = kept.length;
    const pick = <T extends Uint16Array | Uint8Array | Int8Array | Uint32Array>(
      from: T,
      make: (n: number) => T,
    ): T => {
      const next = make(n);
      for (let k = 0; k < n; k++) next[k] = from[kept[k] ?? 0] ?? 0;
      return next;
    };
    const origin = new Int32Array(n * 3);
    const subSpans = new Float64Array(n * 6);
    for (let k = 0; k < n; k++) {
      const i = kept[k] ?? 0;
      origin.set(staged.origin.subarray(i * 3, i * 3 + 3), k * 3);
      subSpans.set(spans.subarray(i * 6, i * 6 + 6), k * 6);
    }
    const instanceStart = new Int32Array(staged.instanceStart.length);
    let cursor = 0;
    for (let s = 0; s < instanceStart.length; s++) {
      while (cursor < n && (staged.instance[kept[cursor] ?? 0] ?? 0) < s) cursor++;
      instanceStart[s] = cursor;
    }
    const subset = worldModel(
      {
        ...staged,
        count: n,
        shape: pick(staged.shape, (m) => new Uint16Array(m)),
        gender: pick(staged.gender, (m) => new Uint8Array(m)),
        source: pick(staged.source, (m) => new Uint8Array(m)),
        status: pick(staged.status, (m) => new Uint8Array(m)),
        axis: pick(staged.axis, (m) => new Int8Array(m)),
        instance: pick(staged.instance, (m) => new Uint32Array(m)),
        origin,
        instanceStart,
      },
      true,
    );
    this.spanCache.set(subset, subSpans);
    return subset;
  }

  private spansOf(model: WorldModel): Float64Array {
    const known = this.spanCache.get(model);
    if (known) return known;
    const spans = new Float64Array(model.count * 6);
    for (let i = 0; i < model.count; i++) {
      const at = i * 6;
      const axis = model.axis[i] ?? FREE_AXIS;
      for (let d = 0; d < 3; d++) {
        spans[at + d] = model.origin[i * 3 + d] ?? 0;
        spans[at + 3 + d] = model.origin[i * 3 + d] ?? 0;
      }
      const d = axis >> 1;
      if (d < 0 || d > 2) continue;
      const sign = (axis & 1) === 0 ? 1 : -1;
      const reach =
        this.shapes.length(model.shape[i] ?? 0) *
        SIXTEENTHS_PER_LDU *
        ((model.gender[i] ?? GENDER_MALE) === GENDER_MALE ? sign : -sign);
      const side = reach < 0 ? at + d : at + 3 + d;
      spans[side] = (spans[side] ?? 0) + reach;
    }
    this.spanCache.set(model, spans);
    return spans;
  }

  partnersOfConnectors(model: WorldModel, pose: LatticePose, out: Set<number>): void {
    out.clear();
    this.matesOf(model, pose, this.report, SOLVER_NO_FAMILY);
    for (let k = 0; k < this.report.count; k++) {
      const partner = this.report.partner[k] ?? NO_PARTNER;
      if (partner !== NO_PARTNER) out.add(partner);
    }
  }

  connections(placement: number): number {
    const { model, pose } = this.placedAt(placement);
    return this.connectionsAt(model, pose);
  }

  keepsConnectionsMoved(placement: number, dxLdu: number, dzLdu: number): boolean {
    const { model, pose } = this.placedAt(placement);
    return this.withdrawn(new Set([placement]), () => {
      const now = this.connectionsAt(model, pose);
      if (now === 0) return true;
      const moved = { x: pose.x + dxLdu, z: pose.z + dzLdu, yPlates: pose.yPlates, rot: pose.rot };
      return this.connectionsAt(model, moved) >= now;
    });
  }

  private connectionsAt(model: WorldModel, pose: LatticePose): number {
    this.matesOf(model, pose, this.report, SOLVER_NO_FAMILY);
    let connections = 0;
    for (let k = 0; k < this.report.count; k++) {
      if (this.report.family[k] !== TRACK_FAMILY) connections++;
    }
    return connections;
  }

  overlapOf(placement: number): number {
    const placed = this.placedAt(placement);
    if (!placed.body) return NO_PLACEMENT;
    this.kernel.solverRestore(this.solverHandle);
    const answer = this.checker.run(
      "overlap",
      placed.body as never,
      placed.pose,
      ANY_TABLE_Y_PLATES,
      placement,
      this.answer,
    );
    return answer.blocked ? answer.hit.owner : NO_PLACEMENT;
  }

  standsOnTable(
    placement: number,
    tableYPlates: number,
    covered: (x: number, z: number) => boolean,
  ): boolean {
    const placed = this.placedAt(placement);
    if (!placed.body) return false;
    const cells = placed.body.staged.cells;
    const key = this.volumeKey(placed.body.staged);
    const tableLdu = tableYPlates * PLATE_LDU;
    let from = 0;
    let next: number;
    do {
      next = this.kernel.volumesStandingCell(
        this.bodies,
        key,
        placed.pose,
        placement,
        tableLdu,
        from,
      );
      const end = next < 0 ? cells.count : next + 1;
      for (let c = from; c < end; c++) {
        const bottom = cells.bottomLdu[c] ?? 0;
        if (bottom > tableLdu || (cells.topLdu[c] ?? 0) <= bottom) continue;
        const x = turnedX(cells.cellX[c] ?? 0, cells.cellZ[c] ?? 0, placed.pose);
        const z = turnedZ(cells.cellX[c] ?? 0, cells.cellZ[c] ?? 0, placed.pose);
        if (!covered(x, z) && c === next) return true;
      }
      from = next + 1;
    } while (next >= 0);
    return false;
  }

  trackCountAt(model: WorldModel, pose: LatticePose): number {
    return this.trackCount(model, pose);
  }

  trackProposeAt(model: WorldModel, window: SnapWindow, out: KernelPoses): void {
    this.trackPropose(model, window, out);
  }
}

function samePose(a: NetworkMember["placement"], b: NetworkMember["placement"]): boolean {
  if (a.heading !== b.heading) return false;
  for (let k = 0; k < TRACK_COEFFICIENTS; k++) {
    if ((a.position[k] ?? 0n) !== (b.position[k] ?? 0n)) return false;
  }
  return true;
}

function sameLaid(a: NetworkMember, b: NetworkMember): boolean {
  if (
    a.owner !== b.owner ||
    a.piece !== b.piece ||
    a.instance !== b.instance ||
    a.frame !== b.frame ||
    a.yPlates !== b.yPlates ||
    a.ends.length !== b.ends.length ||
    !samePose(a.ownerFrame, b.ownerFrame) ||
    !samePose(a.placement, b.placement)
  ) {
    return false;
  }
  for (let k = 0; k < a.ends.length; k++) {
    const end = a.ends[k];
    const other = b.ends[k];
    if (!end || !other || end.risePlates !== other.risePlates || !samePose(end.pose, other.pose)) {
      return false;
    }
  }
  return true;
}

export class KernelWorldNetwork {
  constructor(private readonly kernel: LayoutKernel) {
    kernel.networkClear();
  }

  syncLaid(members: ReadonlyArray<NetworkMember>): void {
    const previous = this.laid;
    this.laid = members;
    for (let k = 0; k < Math.max(previous.length, members.length); k++) {
      const was = previous[k];
      const now = members[k];
      if (was && now && sameLaid(was, now)) continue;
      if (was) this.remove(was.owner, was.piece);
      if (now) this.insert(now);
    }
  }

  private laid: ReadonlyArray<NetworkMember> = [];

  remove(owner: number, piece: number): void {
    this.kernel.networkRemove(owner, piece);
  }

  insert(member: NetworkMember): void {
    const words = new Uint32Array(
      2 * NETWORK_POSE_WORDS + 1 + member.ends.length * (NETWORK_POSE_WORDS + 1),
    );
    writeNetworkPose(words, 0, member.ownerFrame);
    writeNetworkPose(words, NETWORK_POSE_WORDS, member.placement);
    words[2 * NETWORK_POSE_WORDS] = member.ends.length;
    member.ends.forEach((end, e) => {
      const at = 2 * NETWORK_POSE_WORDS + 1 + e * (NETWORK_POSE_WORDS + 1);
      writeNetworkPose(words, at, end.pose);
      words[at + NETWORK_POSE_WORDS] = end.risePlates >>> 0;
    });
    this.kernel.networkInsert(
      member.owner,
      member.piece,
      member.instance,
      member.frame,
      member.yPlates,
      words,
    );
  }

  partner(owner: number, piece: number, end: number): NetworkEndRef | null {
    const rows = this.kernel.networkPartner(owner >>> 0, piece >>> 0, end >>> 0);
    return rows.length < 3 ? null : { owner: rows[0] ?? 0, piece: rows[1] ?? 0, end: rows[2] ?? 0 };
  }

  pointHolders(owner: number, piece: number, end: number): ReadonlyArray<NetworkEndRef> {
    const rows = this.kernel.networkPoint(owner >>> 0, piece >>> 0, end >>> 0);
    const holders: NetworkEndRef[] = [];
    for (let at = 0; at < rows.length; at += 3) {
      holders.push({ owner: rows[at] ?? 0, piece: rows[at + 1] ?? 0, end: rows[at + 2] ?? 0 });
    }
    return holders;
  }

  get laidMembers(): ReadonlyArray<NetworkMember> {
    return this.laid;
  }

  get memberCount(): number {
    return this.kernel.networkMembers();
  }

  joins(): number {
    return this.kernel.networkJoins();
  }

  openEnds(): ReadonlyArray<NetworkEndRef> {
    const rows = this.kernel.networkOpenEnds();
    const open: NetworkEndRef[] = [];
    for (let at = 0; at < rows.length; at += 3) {
      open.push({ owner: rows[at] ?? 0, piece: rows[at + 1] ?? 0, end: rows[at + 2] ?? 0 });
    }
    return open;
  }
}

export const SOLVER_ALL_VOTES = SOLVER_VOTES.all;
