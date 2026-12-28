import { PLATE_LDU, STUD_LDU } from "@brr/math";
import type { SearchBody } from "../connect/body-index.ts";
import type { ConnectorTable } from "../connect/connector-table.ts";
import type { ModelConnectors, ModelTrackPiece } from "../connect/model-connectors.ts";
import type { FrozenVolumes, PlaceableColumns } from "../connect/placeable-volumes.ts";
import type { StudSources } from "../connect/stud-solids.ts";
import type { PartInstances } from "../connect/submodel-frames.ts";
import type { TrackEnd } from "../track/end-gaps.ts";
import type { OverlapHit } from "../volume-index.ts";
import type { PartTechnic } from "@brr/schema/bundle";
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
  type FaceColumns,
  type KernelModelTable,
  type ModelJobResult,
  stagedBodyWords,
  stagedRestWords,
  stagedVolumeWords,
  type EnvelopeParts,
  type KernelClearance,
  type KernelSeam,
  type TableCover,
  type KernelShapes,
  type KernelVolumesShape,
  type LayoutKernel,
} from "../layout-kernel.ts";
import type { NetworkEndRef, NetworkMember } from "../track/track-network.ts";
import { KernelEditChecks } from "./kernel-edit-checks.ts";
import { KernelHoleWorld } from "./kernel-hole-world.ts";
import {
  FoundBlockers,
  KernelPlacementCheck,
  PlacementCheckAnswer,
  copyHit,
} from "./kernel-placement-check.ts";
import {
  KernelPlacementWalk,
  type WalkPoses,
  type WalkProgress,
  type WalkReport,
  type WalkScratch,
  type WalkSolver,
} from "./kernel-placement-walk.ts";
import type {
  StagedBody,
  StagedCells,
  StagedModel,
  WantedShape,
  WorkerEditCheck,
} from "./layout-protocol.ts";
import { instanceRotations, withInstanceRotations } from "../instance-rotations.ts";
import { TwinProfiles } from "../layout-twin-profiles.ts";
import {
  packColumns,
  ATTRIBUTE,
  packedAttribute,
  scratchMatrices,
  startedInstance,
  subsetColumns,
  UNPACKED,
  unpackColumns,
  withoutPacked,
  type PackedColumns,
} from "./packed-columns.ts";

export const SETTLED_AT_ONCE = 0;

const NO_WANTED_SHAPES: ReadonlyArray<WantedShape> = [];

export type SearchStep = "settled" | "running" | "stale";

export type Footing = "mated" | "table" | "loose" | "tips" | "below-table" | "nothing";

export interface PlacementChoice {
  accepted: boolean;
  x: number;
  z: number;
  yPlates: number;
  rot: number;
  votes: number;
  walked: number;
  footing: Footing;
  footedBy: number;
  readonly overlap: OverlapHit;
}

export type Stranding =
  | { readonly kind: "none" }
  | { readonly kind: "stranded"; readonly placement: number };

export type RestsOnTable = (placement: number) => boolean;

export interface PlacementBody extends SearchBody {
  readonly model: ModelConnectors;
  readonly volumes: FrozenVolumes;
}

export interface PlacementWindow extends SnapWindow {
  readonly radiusLdu: number;
  readonly firstTurn: number;
}

export type TableColumns = { readonly [K in keyof ConnectorTable]: ConnectorTable[K] };

export interface BodyFacts extends PlaceableColumns {
  readonly tables: ReadonlyArray<TableColumns | null>;
  readonly instances: PartInstances;
  readonly trackEnds: ReadonlyArray<TrackEnd>;
  readonly trackPieces: ReadonlyArray<ModelTrackPiece>;
  readonly partBoxes: ArrayLike<number>;
  readonly technic: ReadonlyArray<PartTechnic | null>;
  readonly studParts: StudSources["parts"];
  readonly primitiveBoxes: ReadonlyArray<Float64Array>;
  readonly table?: KernelModelTable;
  readonly prebuiltVolumes?: ModelJobResult;
  readonly prebuiltStuds?: ModelJobResult;
  readonly prebuiltBoxes?: ModelJobResult;
}

const NO_PLACEMENT = -1;
const JOINED_ITEM_FLOATS = 8;
const NO_PARTNER = -1;
const NO_INSTANCE = -1;
const NO_SHAPE = -1;
const NOT_ENGAGED = -1;
const ENGAGEMENT_FLOATS = 6;
const ANY_TABLE_Y_PLATES = 0;
const SOURCE_SHADOW = COMPILER_WIRE.source.shadow;
const STATUS_VERIFIED = COMPILER_WIRE.status.verified;
const WORLD_TRACK_RUN = -1;
const FIRST_RUN_FRAME = 0x20000000;
const FIXED_POSE: LatticePose = { x: 0, z: 0, yPlates: 0, rot: 0 };
const NO_PLACEMENTS: ReadonlySet<number> = new Set();
const NOT_STRANDED: Stranding = { kind: "none" };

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

const SECTION_ROUND = COMPILER_WIRE.section.round;
const SECTION_FLARE_JOINS_PREVIOUS = COMPILER_WIRE.section.flareJoinsPrevious;
const SECTION_FLARE_JOINS_NEXT = COMPILER_WIRE.section.flareJoinsNext;
const NOT_A_FLARE = -2;
const NO_FLARE_PARTNER = -1;
const NO_TWIN_ROLE = -1;
const INITIAL_SECTIONS = 64;

function flarePartner(code: number, section: number, first: number, count: number): number {
  const neighbour =
    code === SECTION_FLARE_JOINS_PREVIOUS
      ? section - 1
      : code === SECTION_FLARE_JOINS_NEXT
        ? section + 1
        : NOT_A_FLARE;
  if (neighbour === NOT_A_FLARE) return NOT_A_FLARE;
  return neighbour >= first && neighbour < first + count ? neighbour : NO_FLARE_PARTNER;
}

function copiedBytes<T extends Uint8Array>(from: Uint8Array, to: T): T {
  to.set(from);
  return to;
}

export class KernelShapesTable extends TwinProfiles implements KernelShapes {
  count = 0;
  private sections = 0;
  private readonly capsOf: number[] = [];
  private readonly slideOf: boolean[] = [];
  private readonly firstOf: number[] = [];
  private readonly countOf: number[] = [];
  private readonly lengthOf: number[] = [];
  private readonly groupOf: number[] = [];
  private readonly groups = new Map<string, number>([["", 0]]);
  private readonly groupNames: string[] = [""];
  private readonly codes: number[] = [];
  private readonly sizes: number[] = [];
  private readonly spans: number[] = [];
  private readonly widestMaleOf: number[] = [];
  private readonly widestFemaleOf: number[] = [];
  private readonly twinRoleOf: number[] = [];
  private readonly twinFamilyOf: string[] = [];
  protected maleCodeOf = new Uint8Array(INITIAL_SECTIONS);
  protected femaleCodeOf = new Uint8Array(INITIAL_SECTIONS);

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
    const first = this.sections;
    this.capsOf.push(caps);
    this.slideOf.push(slides);
    this.firstOf.push(first);
    this.countOf.push(codes.length);
    this.groupOf.push(this.token(group ?? ""));
    this.twinRoleOf.push(NO_TWIN_ROLE);
    this.twinFamilyOf.push("");
    while (first + codes.length > this.maleCodeOf.length) {
      const capacity = this.maleCodeOf.length * 2;
      this.maleCodeOf = copiedBytes(this.maleCodeOf, new Uint8Array(capacity));
      this.femaleCodeOf = copiedBytes(this.femaleCodeOf, new Uint8Array(capacity));
    }
    let length = 0;
    for (let s = 0; s < codes.length; s++) {
      this.codes.push(codes[s] ?? 0);
      this.sizes.push(sizes[s] ?? 0);
      const span = lengths[s] ?? 0;
      this.spans.push(span);
      length += span;
    }
    for (let s = first; s < first + codes.length; s++) {
      const code = this.codes[s] ?? 0;
      const partner = flarePartner(code, s, first, codes.length);
      const flare = partner !== NOT_A_FLARE;
      const seated = flare && partner !== NO_FLARE_PARTNER && this.codes[partner] === SECTION_ROUND;
      this.maleCodeOf[s] = seated ? SECTION_ROUND : code;
      this.femaleCodeOf[s] = flare ? SECTION_ROUND : code;
    }
    this.lengthOf.push(length);
    this.sections += codes.length;
    return this.shaped(shape, this.group(shape), length);
  }

  override twin(shape: number, role: number, lead: number, reach: number, family: string): void {
    super.twin(shape, role, lead, reach, family);
    this.twinRoleOf[shape] = role;
    this.twinFamilyOf[shape] = family;
  }

  twinRole(shape: number): number {
    return this.twinRoleOf[shape] ?? NO_TWIN_ROLE;
  }

  twinFamily(shape: number): string {
    return this.twinFamilyOf[shape] ?? "";
  }

  group(shape: number): number {
    return this.groupOf[shape] ?? 0;
  }

  protected token(name: string): number {
    let token = this.groups.get(name);
    if (token === undefined) {
      token = this.groups.size;
      this.groups.set(name, token);
      this.groupNames.push(name);
    }
    return token;
  }

  copyFrom(other: KernelShapes & Partial<Pick<KernelShapesTable, "widest">>): void {
    for (let shape = this.count; shape < other.count; shape++) {
      const from = other.firstSection(shape);
      const sections = Array.from({ length: other.sectionCount(shape) }, (_, k) => from + k);
      const copied = this.add(
        other.caps(shape),
        other.slides(shape),
        sections.map((s) => other.internedCode(s)),
        sections.map((s) => other.internedSize(s)),
        sections.map((s) => other.span(s)),
        other.groupName(shape),
        other.widest?.(shape, true),
        other.widest?.(shape, false),
      );
      if (other instanceof KernelShapesTable) {
        this.twin(
          copied,
          other.twinRole(shape),
          other.spanLead(shape),
          other.spanReach(shape),
          other.twinFamily(shape),
        );
      }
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
    return this.groupNames[this.group(shape)] ?? "";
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
  readonly studs: { readonly model: object };
}

interface Placed {
  readonly item: string;
  readonly body: WorldBody | null;
  readonly model: WorldModel;
  readonly pose: LatticePose;
  readonly sequence: number;
}

function endsOf(model: WorldModel) {
  const track = model.staged.track;
  return {
    trackEndCount: model.trackEndCount,
    trackHeading: track.endHeading,
    trackPosition: track.endPosition,
    trackYPlates: track.endYPlates,
    trackInstance: track.endInstance,
  };
}

export function worldModel(staged: StagedModel, transient = false): WorldModel {
  const model: WorldModel = {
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
  if (staged.matrices) withInstanceRotations(model, staged.matrices);
  return model;
}

const packedModels = new WeakMap<
  object,
  { readonly model: WorldModel; readonly columns: PackedColumns }
>();

function packedWorldModel(staged: StagedModel): WorldModel {
  const packed = packColumns(staged);
  if (!packed) return worldModel(staged);
  const model = worldModel(withoutPacked(packed, staged));
  packedModels.set(model, { model, columns: packed });
  return model;
}

export function modelMatrices(model: WorldModel): Float64Array | undefined {
  const coded = packedModels.get(model)?.columns.matrices;
  return coded ? scratchMatrices(coded) : model.staged.matrices;
}

const subsetMatrices = new WeakMap<WorldModel, NonNullable<PackedColumns["matrices"]>>();

function columnsOf(model: WorldModel): WorldModel {
  const packed = packedModels.get(model);
  if (packed) {
    const columns = unpackColumns(packed.columns, model.staged);
    const matrices = packed.columns.matrices;
    return worldModel(
      matrices ? { ...columns, matrices: scratchMatrices(matrices) } : columns,
      model.transient,
    );
  }
  const matrices = subsetMatrices.get(model);
  return matrices
    ? worldModel({ ...model.staged, matrices: scratchMatrices(matrices) }, model.transient)
    : model;
}

export function modelFaces(faces: FaceColumns): FaceColumns {
  const packed = packedModels.get(faces);
  return packed ? unpackColumns(packed.columns, packed.model.staged) : faces;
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

function trackTemplates(given: WorldModel | ModelConnectors): TrackTemplates {
  const model = stagedModelOf(given);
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

const ENGAGED_SPAN = 14;
const ENGAGED_SPAN_WORDS = 6;

function copyReport(
  report: KernelMates,
  out: Pick<WalkReport, "clear" | "push" | "assignFamily">,
): void {
  out.clear();
  for (let k = 0; k < report.count; k++) {
    out.push(
      report.connector[k] ?? 0,
      report.shape[k] ?? 0,
      report.gender[k] ?? 0,
      report.partnerShape[k] ?? 0,
      report.partnerGender[k] ?? 0,
      report.sourceMask[k] ?? 0,
      report.status[k] ?? 0,
      report.partner[k] ?? 0,
      report.instance[k] ?? 0,
      report.partnerInstance[k] ?? 0,
      report.engagement.subarray(k * ENGAGEMENT_FLOATS, (k + 1) * ENGAGEMENT_FLOATS),
    );
    out.assignFamily(k, report.family[k] ?? 0);
  }
}

const sharedShapes = new WeakMap<LayoutKernel, KernelShapesTable>();
const stagedModels = new WeakMap<ModelConnectors, WorldModel>();
const restingVolumes = new WeakMap<object, StagedBody>();

function stagedModelOf(given: WorldModel | ModelConnectors): WorldModel {
  if ("staged" in given) return given;
  const known = stagedModels.get(given);
  if (known) return known;
  const model = given;
  const pieces = model.trackPieces;
  const stagedModel: StagedModel = {
    count: model.count,
    shape: model.shape,
    gender: model.gender,
    source: model.source,
    status: model.status,
    origin: model.origin,
    axis: model.axis,
    instance: model.instance,
    instanceStart: model.instanceStart,
    trackEndCount: model.trackEndCount,
    track: {
      pieceCount: pieces.count,
      pieceInstance: pieces.instance,
      pieceRun: pieces.run,
      pieceYPlates: pieces.yPlates,
      pieceEndStart: pieces.endStart,
      piecePosition: pieces.position,
      pieceHeading: Int32Array.from(pieces.heading),
      runCount: pieces.runCount,
      endHeading: model.trackHeading,
      endPosition: model.trackPosition,
      endYPlates: model.trackYPlates,
      endInstance: model.trackInstance,
    },
    matrices: instanceRotations(model),
  };
  const stagedWorld = worldModel(stagedModel);
  stagedModels.set(given, stagedWorld);
  return stagedWorld;
}

const stagedBodies = new WeakMap<PlacementBody, WorldBody>();
const NO_WORDS = new Uint32Array(0);
const NO_CELLS = new Int32Array(0);
const DROPPED_CELLS: StagedCells = {
  count: 0,
  cellX: NO_CELLS,
  cellZ: NO_CELLS,
  bottomLdu: NO_CELLS,
  topLdu: NO_CELLS,
  minCellX: 0,
  minCellZ: 0,
  maxCellX: 0,
  maxCellZ: 0,
};
const DROPPED_SHAPE: KernelVolumesShape = {
  cells: 0,
  groups: 0,
  entries: 0,
  turn: 0,
  sixteenthsUp: 0,
};

type OwnedBody = { -readonly [K in keyof StagedBody]: StagedBody[K] };

function loadable(words: Uint32Array): Uint32Array {
  if (words === NO_WORDS) throw new Error("this body's data was released after loading");
  return words;
}

function stagedBodyOf(given: WorldBody | PlacementBody): WorldBody {
  if ("staged" in given) return given;
  const known = stagedBodies.get(given);
  if (known) return known;
  const volumes = stagedVolumeWords(given.volumes);
  const rest = stagedRestWords(given.volumes);
  const staged: StagedBody = {
    volumes: volumes.words,
    volumeShape: volumes.shape,
    cells: {
      count: given.volumes.count,
      cellX: Int32Array.from(given.volumes.cellX),
      cellZ: Int32Array.from(given.volumes.cellZ),
      bottomLdu: Int32Array.from(given.volumes.bottomLdu),
      topLdu: Int32Array.from(given.volumes.topLdu),
      minCellX: given.volumes.minCellX,
      minCellZ: given.volumes.minCellZ,
      maxCellX: given.volumes.maxCellX,
      maxCellZ: given.volumes.maxCellZ,
    },
    body: stagedBodyWords(given),
    rest: rest.words,
    restTops: rest.tops,
    restBlocks: rest.blocks,
  };
  const body = {
    model: stagedModelOf(given.model),
    staged,
    volumes: staged,
    studs: { model: {} },
  };
  stagedBodies.set(given, body);
  return body;
}

export class KernelSearchWorld {
  seam(
    model: WorldModel | ModelConnectors,
    pose: LatticePose,
    except: number | null,
    heldTrack: boolean,
    out: KernelSeam,
  ): KernelSeam {
    if (heldTrack) this.holdTrack(model);
    return this.kernel.solverSeam(
      this.solverHandle,
      this.modelKey(model),
      pose,
      except,
      heldTrack,
      out,
    );
  }

  readonly shapes: KernelShapesTable;
  private shapeSource: (KernelShapes & Partial<Pick<KernelShapesTable, "widest">>) | null = null;
  readonly mates = new KernelMates();
  readonly candidates = new KernelPoses();
  readonly holes: KernelHoleWorld;
  readonly editChecks: KernelEditChecks;
  private editPayload = new Int32Array(16);
  readonly network: KernelWorldNetwork;
  private readonly solverHandle: number;
  private readonly bodies: number;
  private readonly rests: number;
  private readonly models = new WeakMap<WorldModel, number>();
  private readonly bodyKeys = new WeakMap<WorldBody, number>();
  private readonly volumeKeys = new WeakMap<StagedBody, number>();
  private readonly restKeys = new WeakMap<StagedBody, number>();
  private readonly releasedModels: FinalizationRegistry<number>;
  private readonly releasedBodies: FinalizationRegistry<number>;
  private readonly releasedVolumes: FinalizationRegistry<number>;
  private readonly releasedRests: FinalizationRegistry<number>;
  private readonly owned = new WeakMap<StagedBody, OwnedBody>();
  private nextKey = 1;
  private readonly placed = new Map<number, Placed>();
  private readonly fixed = new Map<number, Placed>();
  private readonly records: Array<Placed | undefined> = [];
  private readonly report = new KernelMates();
  private readonly plugged = new KernelMates();
  private readonly answer = new PlacementCheckAnswer();
  private readonly found = new FoundBlockers();
  private readonly walk: KernelPlacementWalk;
  private readonly checker: KernelPlacementCheck;
  private readonly engaged = new Float64Array(ENGAGEMENT_FLOATS);
  private readonly restOwners: number[] = [];
  private readonly strandedResults: Array<Stranding | undefined> = [];

  private strandedResult(placement: number): Stranding {
    let result = this.strandedResults[placement];
    if (result === undefined) {
      result = { kind: "stranded", placement };
      this.strandedResults[placement] = result;
    }
    return result;
  }
  private readonly trackRuns = new Map<number, number>();
  private nextRunFrame = FIRST_RUN_FRAME;
  private heldTrack: WorldModel | null = null;
  private readonly trackTemplates = new WeakMap<WorldModel, TrackTemplates>();
  private ticket = SETTLED_AT_ONCE;
  private flying = false;
  private flightRevision = 0;
  private flightOut: PlacementChoice | null = null;
  private flightBody: WorldBody | null = null;
  private edits = 0;
  private sequence = 0;
  private withheld: ReadonlySet<number> = NO_PLACEMENTS;
  private pinned: ReadonlySet<WorldModel> = new Set();
  private readonly items = new Map<string, number>();
  private readonly solverView: WalkSolver;
  private readonly wholeProposal = new Progress();
  readonly solver = {
    insert: (model: WorldModel | ModelConnectors, pose: LatticePose, owner: number): void => {
      this.kernel.solverInsert(this.solverHandle, this.modelKey(model), pose, owner);
      this.trackEnds.insert(model, pose, owner);
    },
    remove: (model: WorldModel | ModelConnectors, pose: LatticePose, owner: number): void => {
      this.kernel.solverRemove(this.solverHandle, this.modelKey(model), pose, owner);
      this.trackEnds.withdraw(model, pose, owner);
    },
    votes: (model: WorldModel | ModelConnectors, pose: LatticePose): number =>
      this.solver.proposalVotes(model, pose),
    rank: (model: WorldModel | ModelConnectors, window: SnapWindow, out: WalkPoses): void => {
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
    proposeMates: (
      model: WorldModel | ModelConnectors,
      window: SnapWindow,
      out: WalkPoses,
    ): void => {
      this.wholeProposal.restart();
      this.propose(model, window, out, this.wholeProposal, Number.POSITIVE_INFINITY);
    },
    proposalVotes: (model: WorldModel | ModelConnectors, pose: LatticePose): number =>
      this.kernel.solverVotes(
        this.solverHandle,
        this.modelKey(model),
        pose,
        SOLVER_VOTES.proposed,
      ) + this.trackCount(model, pose),
    evaluate: (model: WorldModel | ModelConnectors, pose: LatticePose, out: WalkReport): void =>
      this.matesOf(model, pose, out, SOLVER_NO_FAMILY),
    partMates: (
      model: WorldModel | ModelConnectors,
      pose: LatticePose,
      out: WalkReport | Pick<WalkReport, "clear" | "push" | "assignFamily">,
    ): void => {
      if ("count" in out) {
        this.matesOf(model, pose, out, SOLVER_NO_FAMILY, true);
        return;
      }
      this.matesOf(model, pose, this.report, SOLVER_NO_FAMILY, true);
      copyReport(this.report, out);
    },
  };

  constructor(
    private readonly kernel: LayoutKernel,
    now: () => number,
  ) {
    const shared = sharedShapes.get(kernel) ?? new KernelShapesTable();
    sharedShapes.set(kernel, shared);
    this.shapes = shared;
    this.holes = new KernelHoleWorld(kernel, modelFaces);
    this.holes.mirror(this.shapes);
    this.network = new KernelWorldNetwork(kernel);
    this.solverHandle = kernel.solverNew(SOLVER_FAMILIES);
    this.bodies = kernel.volumesNew();
    this.rests = kernel.restNew();
    this.releasedModels = kernel.finalizer<number>((key) =>
      kernel.solverUnload(this.solverHandle, key),
    );
    this.releasedBodies = kernel.finalizer<number>((key) =>
      kernel.volumesBodyUnload(this.bodies, key),
    );
    this.releasedVolumes = kernel.finalizer<number>((key) =>
      kernel.volumesUnload(this.bodies, key),
    );
    this.releasedRests = kernel.finalizer<number>((key) => kernel.restUnload(this.rests, key));
    this.editChecks = new KernelEditChecks(kernel, this.solverHandle, this.rests, this.bodies);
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
    return packedWorldModel(staged);
  }

  body(given: StagedBody, model: StagedModel): WorldBody {
    const staged: OwnedBody = { ...given, cells: DROPPED_CELLS };
    this.owned.set(staged, staged);
    return { model: packedWorldModel(model), staged, volumes: staged, studs: { model: {} } };
  }

  followShapes(source: KernelShapes & Partial<Pick<KernelShapesTable, "widest">>): void {
    this.shapeSource = source;
  }

  private modelKey(given: WorldModel | ModelConnectors): number {
    const model = stagedModelOf(given);
    const known = this.models.get(model);
    if (known !== undefined) return known;
    const key = this.nextKey++;
    if (this.shapeSource) this.shapes.copyFrom(this.shapeSource);
    this.kernel.mirror(this.shapes);
    this.kernel.solverLoad(this.solverHandle, key, columnsOf(model));
    this.models.set(model, key);
    this.releasedModels.register(model, key);
    return key;
  }

  private volumeKey(staged: StagedBody): number {
    const known = this.volumeKeys.get(staged);
    if (known !== undefined) return known;
    const key = this.nextKey++;
    this.kernel.volumesLoad(this.bodies, key, loadable(staged.volumes), staged.volumeShape);
    this.volumeKeys.set(staged, key);
    this.releasedVolumes.register(staged, key);
    const owned = this.owned.get(staged);
    if (owned) {
      owned.volumes = NO_WORDS;
      owned.volumeShape = DROPPED_SHAPE;
    }
    return key;
  }

  private bodyKey(body: WorldBody): number {
    const known = this.bodyKeys.get(body);
    if (known !== undefined) return known;
    const volumes = this.volumeKey(body.staged);
    const key = this.nextKey++;
    if (this.shapeSource) this.shapes.copyFrom(this.shapeSource);
    this.kernel.mirror(this.shapes);
    this.kernel.volumesBody(
      this.bodies,
      key,
      volumes,
      loadable(body.staged.body),
      body.staged.body.length,
      body,
    );
    this.bodyKeys.set(body, key);
    this.releasedBodies.register(body, key);
    const owned = this.owned.get(body.staged);
    if (owned) owned.body = NO_WORDS;
    return key;
  }

  private restKey(staged: StagedBody): number {
    const known = this.restKeys.get(staged);
    if (known !== undefined) return known;
    const key = this.nextKey++;
    this.kernel.restLoad(
      this.rests,
      key,
      loadable(staged.rest),
      staged.restTops,
      staged.restBlocks,
    );
    this.restKeys.set(staged, key);
    this.releasedRests.register(staged, key);
    const owned = this.owned.get(staged);
    if (owned) owned.rest = NO_WORDS;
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
    insert: (model: WorldModel | ModelConnectors, pose: LatticePose, owner: number): void =>
      this.insertTrack(model, pose, owner),
    withdraw: (_model: WorldModel | ModelConnectors, _pose: LatticePose, owner: number): void => {
      this.kernel.networkRemoveOwner(owner);
    },
  };

  private insertTrack(model: WorldModel | ModelConnectors, pose: LatticePose, owner: number): void {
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
      if (member.run === WORLD_TRACK_RUN) {
        this.kernel.networkInsertOwned(
          owner,
          member.piece,
          member.instance,
          0,
          pose.yPlates + member.yPlates,
          words,
          pose.x,
          pose.z,
          pose.rot,
        );
      } else {
        this.kernel.networkInsert(
          owner,
          member.piece,
          member.instance,
          firstRun + member.run,
          pose.yPlates + member.yPlates,
          words,
        );
      }
    }
  }

  private trackOf(given: WorldModel | ModelConnectors): TrackTemplates {
    const model = stagedModelOf(given);
    let track = this.trackTemplates.get(model);
    if (!track) {
      track = trackTemplates(model);
      this.trackTemplates.set(model, track);
    }
    return track;
  }

  private holdTrack(given: WorldModel | ModelConnectors): void {
    const model = stagedModelOf(given);
    if (this.heldTrack === model) return;
    this.kernel.networkHold(this.trackOf(model).held);
    this.heldTrack = model;
  }

  private placedOwner(given: WorldModel | ModelConnectors, pose: LatticePose): number {
    const model = stagedModelOf(given);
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

  private trackCount(given: WorldModel | ModelConnectors, pose: LatticePose): number {
    const model = stagedModelOf(given);
    if (model.trackEndCount === 0) return 0;
    this.holdTrack(model);
    const owner = this.placedOwner(model, pose);
    return this.kernel.networkCount(
      pose,
      owner === NO_PLACEMENT ? 0 : owner,
      owner === NO_PLACEMENT ? 0 : 1,
    );
  }

  private trackMates(
    given: WorldModel | ModelConnectors,
    pose: LatticePose,
    out: WalkReport,
  ): void {
    const model = stagedModelOf(given);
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

  private trackPropose(
    given: WorldModel | ModelConnectors,
    window: SnapWindow,
    out: WalkPoses,
  ): void {
    const model = stagedModelOf(given);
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
    model: WorldModel | ModelConnectors,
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
    model: WorldModel | ModelConnectors,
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

  private readRun(
    model: WorldModel | ModelConnectors,
    view: Int32Array,
    run: number,
    out: WalkReport,
  ): number {
    const rows = view[run + RUN.rows] ?? 0;
    const from = out.count;
    let at = run + RUN.words;
    const engaged = view[run + RUN.stride] === SOLVER_ENGAGED_ROW_WORDS;
    const stride = engaged ? SOLVER_ENGAGED_ROW_WORDS : SOLVER_STUD_ROW_WORDS;
    const packed = packedModels.get(model)?.columns;
    const coded = packed?.attributes ?? null;
    const starts = packed?.instancesFromStarts ? model.instanceStart : null;
    for (let r = 0; r < rows; r++, at += stride) {
      const i = view[at + ROW.connector] ?? 0;
      const provenance = view[at + ROW.provenance] ?? 0;
      if (engaged) this.engage(view, at);
      out.push(
        i,
        (coded ? packedAttribute(coded, i, ATTRIBUTE.shape) : model.shape[i]) ?? 0,
        (coded ? packedAttribute(coded, i, ATTRIBUTE.gender) : model.gender[i]) ?? 0,
        view[at + ROW.partnerShape] ?? 0,
        view[at + ROW.partnerGender] ?? 0,
        ((coded ? packedAttribute(coded, i, ATTRIBUTE.source) : model.source[i]) ?? 0) |
          (provenance & SOLVER_SOURCE_MASK),
        Math.max(
          (coded ? packedAttribute(coded, i, ATTRIBUTE.status) : model.status[i]) ?? 0,
          provenance >>> SOLVER_STATUS_SHIFT,
        ),
        view[at + ROW.partner] ?? 0,
        (starts ? startedInstance(starts, i) : model.instance[i]) ?? NO_INSTANCE,
        engaged ? (view[at + ROW.partnerInstance] ?? NO_INSTANCE) : NO_INSTANCE,
        engaged ? this.engaged : null,
      );
    }
    out.assignFamily(from, view[run + RUN.family] ?? 0);
    return at;
  }

  private engage(view: Int32Array, at: number): void {
    const from = at + ENGAGED_SPAN;
    for (let k = 0; k < ENGAGED_SPAN_WORDS; k++) this.engaged[k] = view[from + k] ?? 0;
  }

  add(placement: number, given: WorldBody | PlacementBody, pose: LatticePose, item: string): void {
    const body = stagedBodyOf(given);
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
    this.ownEnds(placement, body.model);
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
    this.disownEnds(placement);
    this.records[placement] = undefined;
    this.edits++;
  }

  insertFixed(owner: number, given: WorldModel | ModelConnectors): void {
    const model = stagedModelOf(given);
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
    this.fixedOwners.push(owner);
    this.ownEnds(owner, model);
    this.edits++;
  }

  removeFixed(owner: number): void {
    const fixed = this.fixed.get(owner);
    if (!fixed) throw new RangeError(`fixed connectors ${owner} aren't in`);
    this.kernel.solverRemove(this.solverHandle, this.modelKey(fixed.model), FIXED_POSE, owner);
    this.kernel.networkRemoveOwner(owner);
    this.fixed.delete(owner);
    this.disownEnds(owner);
    const at = this.fixedOwners.indexOf(owner);
    if (at >= 0) this.fixedOwners.splice(at, 1);
    this.edits++;
  }

  private readonly fixedOwners: number[] = [];

  private readonly requireStrandPlaced = (placement: number): void => {
    if (!this.placed.has(placement) && !this.fixed.has(placement)) {
      throw new RangeError(`placement ${placement} is not placed`);
    }
  };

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
      this.editChecks.clear();
      this.edits++;
    }
    this.records.length = 0;
    this.heldTrack = null;
  }

  bridgesChanged(): void {
    this.editChecks.networkChanged();
    this.edits++;
  }

  pinModels(models: ReadonlySet<WorldModel | ModelConnectors>): void {
    const pinned = new Set<WorldModel>();
    for (const model of models) pinned.add(stagedModelOf(model));
    this.pinned = pinned;
    const keys: number[] = [];
    for (const model of pinned) keys.push(this.modelKey(model));
    this.kernel.solverPin(this.solverHandle, keys);
  }

  settleWithdrawn(): void {
    if (this.withheld.size === 0) this.kernel.solverRestore(this.solverHandle);
  }

  cancel(): void {
    this.flying = false;
    this.flightOut = null;
    this.flightBody = null;
    this.ticket++;
  }

  begin(
    given: WorldBody | PlacementBody,
    window: PlacementWindow,
    tableYPlates: number,
    moving: number | null,
    out: PlacementChoice,
  ): number {
    const body = stagedBodyOf(given);
    this.cancel();
    if (
      this.walk.aim(body as never, window, tableYPlates, moving ?? NO_PLACEMENT, this.edits, out)
    ) {
      return SETTLED_AT_ONCE;
    }
    this.flying = true;
    this.flightRevision = this.edits;
    this.flightOut = out;
    this.flightBody = body;
    return this.ticket;
  }

  search(
    body: WorldBody | PlacementBody,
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

  evaluate(
    model: WorldModel | ModelConnectors,
    pose: LatticePose,
    out: WalkReport | Pick<WalkReport, "clear" | "push" | "assignFamily">,
  ): void {
    if (!("count" in out)) {
      this.matesOf(model, pose, this.report, SOLVER_NO_FAMILY);
      copyReport(this.report, out);
      return;
    }
    this.matesOf(model, pose, out, SOLVER_NO_FAMILY);
  }

  joinedComponents(
    items: Float64Array,
    models: ReadonlyArray<WorldModel | null>,
    poses: ReadonlyArray<LatticePose>,
  ): number[] {
    const count = models.length;
    this.kernel.joinedBegin(items, count);
    let status = this.kernel.joinedStep(0, null);
    const evaluate = (without: boolean): number => {
      const rows = this.kernel.rows(2);
      const item = rows[0] ?? 0;
      const model = models[item];
      const pose = poses[item];
      if (!model || !pose) throw new RangeError(`joined item ${item} wasn't given`);
      const report = this.mates;
      this.evaluate(model, pose, report);
      const partners =
        !without && model.trackEndCount === 0 ? report.partner.slice(0, report.count) : null;
      return this.kernel.joinedStep(report.count, partners);
    };
    while (status === 1) {
      const carrier = this.kernel.rows(2)[1] ?? -1;
      if (carrier < 0) {
        status = evaluate(false);
        continue;
      }
      const placement = items[carrier * JOINED_ITEM_FLOATS + 1] ?? 0;
      status = this.withdrawn(new Set([placement]), () => {
        let next = evaluate(true);
        while (next === 1 && (this.kernel.rows(2)[1] ?? -1) === carrier) {
          next = evaluate(true);
        }
        return next;
      });
    }
    return Array.from(this.kernel.rows(count).subarray(0, count));
  }

  check(
    given: WorldBody | PlacementBody,
    pose: LatticePose,
    tableYPlates: number,
    out: PlacementChoice,
  ): void {
    const body = stagedBodyOf(given);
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
    given: WorldBody | PlacementBody,
    pose: LatticePose,
    tableYPlates: number,
    overlap: PlacementChoice["overlap"],
  ): boolean {
    const body = stagedBodyOf(given);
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

  blockers(
    given: WorldBody | PlacementBody,
    pose: LatticePose,
    tableYPlates: number,
  ): FoundBlockers {
    const body = stagedBodyOf(given);
    const found = this.checker.blockers(body as never, pose, tableYPlates, this.found);
    return body.model.trackEndCount === 0 ? found : found.throughFirstTrack(this.records);
  }

  revision(): number {
    return this.edits;
  }

  restingOn(
    volumes: PlacementBody["volumes"],
    pose: LatticePose,
    moving: number | null,
  ): ReadonlyArray<number> {
    let known = restingVolumes.get(volumes);
    if (!known) {
      const staged = stagedVolumeWords(volumes);
      known = {
        volumes: staged.words,
        volumeShape: staged.shape,
        cells: {
          count: volumes.count,
          cellX: Int32Array.from(volumes.cellX),
          cellZ: Int32Array.from(volumes.cellZ),
          bottomLdu: Int32Array.from(volumes.bottomLdu),
          topLdu: Int32Array.from(volumes.topLdu),
          minCellX: volumes.minCellX,
          minCellZ: volumes.minCellZ,
          maxCellX: volumes.maxCellX,
          maxCellZ: volumes.maxCellZ,
        },
        body: new Uint32Array(0),
        rest: new Uint32Array(0),
        restTops: 0,
        restBlocks: 0,
      };
      restingVolumes.set(volumes, known);
    }
    const count = this.kernel.volumesRestingOn(this.bodies, this.volumeKey(known), pose, moving);
    const rows = this.kernel.rows(count);
    const out = Array.from({ length: count }, (_, i) => rows[i] ?? 0);
    out.sort((a, b) => {
      const left = this.records[a];
      const right = this.records[b];
      if (!left || !right) return a - b;
      return before(left, right) ? -1 : before(right, left) ? 1 : 0;
    });
    return out;
  }

  restingOnInto(
    given: WorldBody | PlacementBody,
    pose: LatticePose,
    moving: number | null,
    out: number[],
  ): number {
    const body = stagedBodyOf(given);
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

  envelopeCheckStart(
    envelope: number,
    job: number,
    parts: EnvelopeParts,
    bodies: ReadonlyArray<WorldBody | null>,
    model: number,
    first: number,
    budget: number,
    units: number,
  ): KernelClearance | null {
    const keys = bodies.map((body) => (body ? this.bodyKey(body) : 0));
    return this.kernel.envelopeCheckStart(
      envelope,
      job,
      parts,
      this.bodies,
      keys,
      model,
      first,
      budget,
      units,
    );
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

  private footprintsMeet(a: number, b: number): boolean {
    return this.kernel.volumesFootprintsMeet(this.bodies, a, b);
  }

  strandedByRemoval(
    placements: ReadonlySet<number>,
    restsOnTable: (placement: number) => boolean,
  ): Stranding {
    placements.forEach(this.requireStrandPlaced);
    if (this.withheld.size > 0) throw new Error("placements are already withdrawn");
    const payload = this.payload(placements.size + 1);
    payload[0] = placements.size;
    this.strandPayload = payload;
    this.strandAt = 1;
    placements.forEach(this.stageStrand);
    const stranded = this.editCheck("strand", payload, this.strandAt);
    const count = this.editChecks.answered;
    if (this.strandSeen.length < count) this.strandSeen = new Int32Array(count * 2);
    for (let k = 0; k < count; k++) this.strandSeen[k] = stranded[k] ?? NO_PLACEMENT;
    this.strandSeenCount = count;
    for (let k = 0; k < count; k++) {
      const other = stranded[k] ?? NO_PLACEMENT;
      if (!restsOnTable(other)) return this.strandedResult(other);
    }
    return NOT_STRANDED;
  }

  private strandPayload: Int32Array = new Int32Array(1);
  private strandSeen: Int32Array = new Int32Array(4);
  private strandSeenCount = 0;

  get strandEvaluated(): number[] {
    return Array.from(this.strandSeen.subarray(0, this.strandSeenCount));
  }
  private strandAt = 1;
  private readonly stageStrand = (placement: number): void => {
    this.strandPayload[this.strandAt++] = placement;
  };

  private readonly withdrawEntries: Array<[number, Placed]> = [];
  private withdrawOwners = new Uint32Array(16);
  private readonly noOwners = new Uint32Array(0);
  private readonly withdrawKeys = {
    keyOf: (model: WorldModel | ModelConnectors): number => this.modelKey(model),
  };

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
    this.kernel.restWithhold(this.rests, owners, owned);
    try {
      this.kernel.solverWithdraw(this.solverHandle, entries, count, this.withdrawKeys);
      for (let k = 0; k < count; k++) {
        const entry = entries[k];
        if (entry) this.kernel.networkRemoveOwner(entry[0]);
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
      this.withheld = NO_PLACEMENTS;
      this.kernel.volumesWithhold(this.bodies, this.noOwners, 0);
      this.kernel.restWithhold(this.rests, this.noOwners, 0);
      this.holes.release();
    }
  }

  private placedAt(placement: number): Placed {
    const placed = this.placed.get(placement) ?? this.fixed.get(placement);
    if (!placed) throw new RangeError(`placement ${placement} is not placed`);
    return placed;
  }

  wantedShapes(defined: ReadonlyMap<number, WorldBody>): ReadonlyArray<WantedShape> {
    const pairs = this.kernel.wantedShapes(this.bodies);
    if (pairs === null) return NO_WANTED_SHAPES;
    const bodyOfKey = new Map<number, number>();
    for (const [id, body] of defined) {
      const key = this.bodyKeys.get(body);
      if (key !== undefined) bodyOfKey.set(key, id);
    }
    const wanted: WantedShape[] = [];
    for (let at = 0; at < pairs.length; at += 2) {
      const body = bodyOfKey.get(pairs[at] ?? 0);
      if (body !== undefined) wanted.push({ body, instance: pairs[at + 1] ?? 0 });
    }
    return wanted;
  }

  slantedOf(body: WorldBody): object {
    this.bodyKey(body);
    return body.studs.model;
  }

  boxSeat(model: WorldModel, rot: number, ray: Float64Array, reach: number, out: Int32Array) {
    return this.kernel.solverBoxSeat(
      this.solverHandle,
      this.modelKey(model),
      rot,
      ray,
      reach,
      null,
      out,
    );
  }

  recheckNeighbours(owner: number): Int32Array {
    return this.kernel.volumesRecheck(this.bodies, owner);
  }

  heldBy(asked: Int32Array): Int32Array {
    const answered = this.editCheck("support", asked, asked.length);
    return answered.slice(0, this.editChecks.answered);
  }

  private ownEnds(owner: number, model: WorldModel): void {
    this.editChecks.track(owner, endsOf(model));
  }

  private disownEnds(owner: number): void {
    this.editChecks.untrack(owner);
  }

  private payload(length: number): Int32Array {
    if (this.editPayload.length < length) this.editPayload = new Int32Array(length * 2);
    return this.editPayload;
  }

  editCheck(op: WorkerEditCheck, payload: Int32Array, length: number): Int32Array {
    if (op === "riders") {
      const moving = payload[0] ?? 0;
      const staying = payload[1] ?? 0;
      const words = Array.from(payload.subarray(2, length), (word) => word >>> 0);
      const riders = this.kernel.supportRiders(this.rests, {
        moving: words.slice(0, moving),
        staying: words.slice(moving, moving + staying),
        loose: words.slice(moving + staying),
      });
      return Int32Array.from(riders);
    }
    if (this.withheld.size === 0) this.kernel.solverRestore(this.solverHandle);
    return this.editChecks.run(op, payload, length);
  }

  holdingMates(placement: number, holders: Set<number> = new Set()): number {
    this.placedAt(placement);
    const payload = this.payload(1);
    payload[0] = placement;
    const found = this.editCheck("holders", payload, 1);
    const count = this.editChecks.answered;
    for (let k = 1; k < count; k++) holders.add(found[k] ?? NO_PARTNER);
    return count - 1;
  }

  matedPartners(placement: number, out: Set<number>): void {
    this.placedAt(placement);
    const payload = this.payload(2);
    payload[0] = 1;
    payload[1] = placement;
    const partners = this.editCheck("partners", payload, 2);
    const count = this.editChecks.answered;
    for (let k = 0; k < count; k++) out.add(partners[k] ?? NO_PARTNER);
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

  private reaching(
    given: WorldModel | ModelConnectors,
    pose: LatticePose,
    region: Float64Array,
  ): WorldModel {
    const model = stagedModelOf(given);
    const count = this.kernel.solverReaching(this.solverHandle, this.modelKey(model), pose, region);
    const rows = this.kernel.rows(count);
    const kept: number[] = [];
    for (let k = 0; k < count; k++) kept.push(rows[k] ?? 0);
    if (kept.length === model.count) return model;
    const packed = packedModels.get(model)?.columns ?? UNPACKED;
    const columns = subsetColumns(packed, model.staged, kept);
    const instanceStart = new Int32Array(columns.instanceStart.length);
    let cursor = 0;
    for (let s = 0; s < instanceStart.length; s++) {
      while (cursor < kept.length && (columns.instance[cursor] ?? 0) < s) cursor++;
      instanceStart[s] = cursor;
    }
    const subset = worldModel({ ...columns, instanceStart }, true);
    if (packed.matrices) subsetMatrices.set(subset, packed.matrices);
    return subset;
  }

  partnersOfConnectors(
    model: WorldModel | ModelConnectors,
    pose: LatticePose,
    out: Set<number>,
  ): void {
    out.clear();
    this.matesOf(model, pose, this.report, SOLVER_NO_FAMILY);
    for (let k = 0; k < this.report.count; k++) {
      const partner = this.report.partner[k] ?? NO_PARTNER;
      if (partner !== NO_PARTNER) out.add(partner);
    }
  }

  connections(placement: number): number {
    this.placedAt(placement);
    const payload = this.payload(1);
    payload[0] = placement;
    return this.editCheck("holders", payload, 1)[0] ?? 0;
  }

  keepsConnectionsMoved(placement: number, dxLdu: number, dzLdu: number): boolean {
    this.placedAt(placement);
    if (this.withheld.size > 0) throw new Error("placements are already withdrawn");
    const payload = this.payload(4);
    payload[0] = 1;
    payload[1] = placement;
    payload[2] = dxLdu;
    payload[3] = dzLdu;
    return this.editCheck("keeps", payload, 4)[0] === 1;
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

  standsOnTable(placement: number, tableYPlates: number, cover: TableCover | null): number {
    const placed = this.placedAt(placement);
    if (!placed.body) return 0;
    const key = this.volumeKey(placed.body.staged);
    this.kernel.volumesStanding(
      this.bodies,
      key,
      placed.pose,
      placement,
      tableYPlates * PLATE_LDU,
      cover,
    );
    const answer = this.kernel.rows(2);
    return (answer[0] ?? 0) | ((answer[1] ?? 0) << 1);
  }

  trackCountAt(model: WorldModel | ModelConnectors, pose: LatticePose): number {
    return this.trackCount(model, pose);
  }

  trackProposeAt(model: WorldModel | ModelConnectors, window: SnapWindow, out: KernelPoses): void {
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

  private insertWords = new Uint32Array(2 * NETWORK_POSE_WORDS + 1);

  insert(member: NetworkMember): void {
    const ends = member.ends;
    const length = 2 * NETWORK_POSE_WORDS + 1 + ends.length * (NETWORK_POSE_WORDS + 1);
    if (this.insertWords.length < length) this.insertWords = new Uint32Array(length * 2);
    const words = this.insertWords;
    writeNetworkPose(words, 0, member.ownerFrame);
    writeNetworkPose(words, NETWORK_POSE_WORDS, member.placement);
    words[2 * NETWORK_POSE_WORDS] = ends.length;
    for (let e = 0; e < ends.length; e++) {
      const end = ends[e];
      if (!end) continue;
      const at = 2 * NETWORK_POSE_WORDS + 1 + e * (NETWORK_POSE_WORDS + 1);
      writeNetworkPose(words, at, end.pose);
      words[at + NETWORK_POSE_WORDS] = end.risePlates >>> 0;
    }
    this.kernel.networkInsert(
      member.owner,
      member.piece,
      member.instance,
      member.frame,
      member.yPlates,
      words,
      length,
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
