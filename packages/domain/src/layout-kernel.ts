import {
  SIXTEENTHS_PER_LDU,
  STUD_LDU,
  isRot90,
  type ExactRationalText,
  type Pose16,
  type Zeta16,
} from "@brr/math";
import { OUTLINE_UNITS_PER_LDU } from "@brr/schema/bundle";
import { TrackDrag, installTrackDrag, trackDragOf } from "./kernel-track-drag.ts";
import type { PartInstances } from "./connect/submodel-frames.ts";
import { instanceRotations } from "./instance-rotations.ts";

const MODEL_TRANSFORM_FLOATS = 12;
import { COMPILER_WIRE } from "@brr/schema/compiler-wire";
import { type TwinProfiles } from "./layout-twin-profiles.ts";
import type { RoadSurface } from "./road-joins.ts";
import {
  PROBE_RAYS,
  SOLID_BOX_FLOATS,
  SOLID_MATRIX_FLOATS,
  SOLID_TRIANGLE_FLOATS,
  type PartSolid,
  type StudSolid,
} from "./solid-contact.ts";

export function boxSeatOf<M>(
  engine: {
    readonly kernel: LayoutKernel;
    readonly handle: number;
    readonly keys: { keyOf(model: M): number };
  },
  model: M,
  rot: number,
  ray: ArrayLike<number>,
  reach: number,
  out: Int32Array,
): boolean {
  return engine.kernel.solverBoxSeat(
    engine.handle,
    engine.keys.keyOf(model),
    rot,
    ray,
    reach,
    null,
    out,
  );
}

export const LAYOUT_PROTOCOL = 80;
const UNDECIDED_COVER = -1;
export const UNKNOWN_COVER_SET = -186;
const BOUNDS_GROW_FLOATS = 8;

export interface BoundsGrowth {
  readonly lowStepsX: number;
  readonly farPastX: boolean;
  readonly lowStepsZ: number;
  readonly farPastZ: boolean;
}
export const SUPPORT_HELD = 0;
export const SUPPORT_NOT_HELD = 1;
export const SUPPORT_HELD_BY_UNHELD = 2;
export const LAID_TRACK_OWNER = 0xffffffff;
export const CONNECTOR_WORDS = 12;
export const CANDIDATE_WORDS = 15;
export const MAX_CANDIDATES = 16;
export const NO_ANCHOR = -18;
export const NO_TARGET = -19;
export const CANDIDATE_HELD = 0;
export const CANDIDATE_PLACEMENT = 1;
export const CANDIDATE_TARGET = 2;
export const CANDIDATE_JOINS = 3;
export const CANDIDATE_GAP = 4;
export const CANDIDATE_HEADING = 5;
export const CANDIDATE_HEIGHT = 6;
export const CANDIDATE_POSITION = 7;
export const CONNECTOR_KIND = 0;
export const CONNECTOR_GROUP = 1;
export const CONNECTOR_HEADING = 2;
export const CONNECTOR_HEIGHT = 3;
export const CONNECTOR_POSITION = 4;
const LOADED = 0;
const FORMAT_MISMATCH = -2;
const REFUSED = -3;
const BAD_ID = -4;
const REGISTRY_BROKEN = -5;
const NO_SUCH_PLUGIN = -6;
const UNKNOWN_KIND = -7;
const PLACED = -8;
const NOT_PLACED = -9;
const UNKNOWN_LATTICE = -10;
const UNKNOWN_PLACEMENT = -11;
const BAD_POSE = -12;
const LATTICE_UNKNOWN_PART = -21;
const LATTICE_PROVENANCE_OUT_OF_RANGE = -24;
const LATTICE_CLASSES_DISAGREE = -25;
const LATTICE_BAD_POSE = -32;
const LATTICE_BAD_STAGING = -33;
const LATTICE_NO_LEVEL = -26;
const LATTICE_TOO_MANY_STACKED = -27;
const LATTICE_NOTHING_TO_REMOVE = -28;
const LATTICE_NOT_IN_TILE = -29;
const LATTICE_NOT_IN_CELL = -30;
const LATTICE_UNKNOWN_PLACEMENT = -22;
const LATTICE_PLACED_TWICE = -23;
const LATTICE_PLACED_ELSEWHERE = -34;
const SPARSE_UNKNOWN_PART = -51;
const SPARSE_BAD_AXIS = -52;
const SPARSE_BAD_INSTANCE = -53;
const SPARSE_NOTHING_TO_REMOVE = -54;
const SPARSE_MOVED_WHILE_PAUSED = -55;
const SPARSE_BAD_INSTANCE_START = -56;
const UNKNOWN_RESTS = -70;
const REST_UNKNOWN_PART = -71;
const REST_UNKNOWN_PLACEMENT = -72;
const REST_PLACED_TWICE = -73;
const REST_PART_PLACED = -74;
const REST_BAD_BLOCK = -75;
export const REST_TOP_WORDS = 3;
export const REST_BLOCK_WORDS = 8;
export const NO_REST_PLACEMENT = -76;
const QUARTER_TURNS = 4;
const SOLVER_UNKNOWN = -130;
const SOLVER_ALREADY_WITHDRAWN = -131;
const SOLVER_UNKNOWN_FAMILY_KIND = -132;
const SOLVER_STUDS = 0;
const SOLVER_SPARSE = 1;
const SOLVER_CONNECTOR_WORDS = 9;
const INSTANCE_MATRIX_FLOATS = 12;
const ROTATION_FLOATS = 9;
const BOX_SEAT_FLOATS = 7;
const BOX_SEAT_WORDS = 7;
const SOLVER_PLACED_WORDS = 7;
const SOLVER_RANKED_WORDS = 5;
const SOLVER_PROGRESS_IN_WORDS = 6;
const SOLVER_NO_BUDGET = -57;
const SOLVER_NO_STAGED_CANDIDATES = -58;
const SOLVER_FORGOTTEN = 1;
const SOLVER_AFRESH = 1;
const SOLVER_PROGRESS_WORDS = 7;
const SOLVER_POSE_WORDS = 4;
export const SOLVER_MATE_RUN = { family: 0, rows: 1, stride: 2, words: 3 } as const;
export const SOLVER_MATE_ROW = {
  connector: 0,
  partnerShape: 1,
  partnerGender: 2,
  provenance: 3,
  partner: 4,
  partnerInstance: 5,
  offset: 6,
  axis: 7,
  at: 8,
  partnerAt: 11,
} as const;
export const SOLVER_STUD_ROW_WORDS = 5;
export const SOLVER_ENGAGED_ROW_WORDS = 20;
export const SOLVER_STATUS_SHIFT = 8;
export const SOLVER_SOURCE_MASK = 0xff;
export const SOLVER_NO_FAMILY = -59;
export const SOLVER_VOTES = { all: 0, dense: 1, proposed: 2 } as const;
const VOLUMES_UNKNOWN_WORLD = -60;
const VOLUMES_UNKNOWN = -61;
const VOLUMES_NOT_INDEXED = -62;
const VOLUMES_OUTSIDE_FOOTPRINT = -63;
const VOLUMES_SHAPE_CHANGED = -64;
const VOLUMES_MISSING_FROM_BUCKET = -65;
const VOLUMES_BAD_PARTS = -66;
const VOLUMES_UNKNOWN_BODY = -100;
const VOLUMES_UNKNOWN_ITEM = -101;
const VOLUMES_PLACED_TWICE = -102;
const VOLUMES_UNPLACED = -103;
const VOLUMES_BAD_HELD_CELL = -104;
const VOLUMES_BAD_TECHNIC = -105;
const VOLUMES_BAD_STUDS = -106;
const VOLUMES_NO_MOVING = -0x80000000;
const VOLUMES_NO_OVERLAP = -1;
export const VOLUME_CELL_WORDS = 5;
const SOLVER_MOST_BUDGET = 0x7fffffff;
const LATTICE_CLASS_OUT_OF_RANGE = -35;
const UNKNOWN_SHAPE = -120;
const BAD_GENDER = -121;
const POSE_OUT_OF_REACH = -13;
const MOST_STACKED = 255;
const FACES_REFUSED = -14;
const PART_PLACED = -15;
const UNKNOWN_PART = -16;
const PLACED_TWICE = -17;
const NOT_LOADED = -48;
const SHAPES_OUT_OF_STEP = -110;
const UNKNOWN_ROADS = -140;
const UNKNOWN_ROAD_SURFACE = -141;
const UNKNOWN_ROAD_BODY = -142;
const UNKNOWN_ROAD_VIEW = -143;
const UNKNOWN_ROAD_PLACEMENT = -144;
const BAD_ROAD_STAGING = -145;
const BAD_ROAD_POSE = -146;
const UNKNOWN_CHECK_SOLVER = -150;
const UNKNOWN_CHECK_BODIES = -151;
const UNKNOWN_CHECK_RESTS = -152;
const BAD_CHECK_POSE = -153;
const BAD_CHECK_STAGING = -154;
const BAD_CHECK_OP = -155;
const UNKNOWN_CHECK_CONNECTOR = -156;
const CHECK_ANSWER_WORDS = 14;
const CHECK_QUERY_WORDS = 27;
const CHECK_MATE_WORDS = 3;
const CHECK_PINS_AT = 16;
const CHECK_MATES_AT = CHECK_QUERY_WORDS;
const UNKNOWN_SEARCH = -170;
const UNKNOWN_SEARCH_SOLVER = -171;
const UNKNOWN_SEARCH_BODIES = -172;
const UNKNOWN_SEARCH_RESTS = -173;
const BAD_SEARCH_WINDOW = -174;
const BAD_SEARCH_STAGING = -175;
const SEARCH_IDLE = -176;
const SEARCH_MEMO_FULL = -177;
const BAD_TABLE_STAGING = -180;
const TABLE_REFUSED = -181;
const MODEL_UNKNOWN = -187;
const MODEL_UNKNOWN_SHAPE = -188;
const MODEL_BAD_OP = -189;
const BAD_EDITS_STAGING = -160;
const UNKNOWN_EDITS_SOLVER = -161;
const UNKNOWN_EDITS_RESTS = -162;
const UNKNOWN_EDITS_BODIES = -163;
const BAD_EDITS_OP = -164;
const UNKNOWN_EDITS_PLACEMENT = -165;
const SEARCH_ANSWER_WORDS = 21;
const SEARCH_AIM_WORDS = 37;
const SEARCH_PINS_AT = 21;
const SEARCH_COUNTS_AT = 31;
const SEARCH_RADIUS_AT = 35;
const SEARCH_POSE_WORDS = 4;
const SEARCH_AT_WORDS = 6;
const SEARCH_WHOLE_WALK = 0xffff_ffff;
const SEARCH_ASK_THE_HOST = 0xffff_fffe;
export const LIVE_ROAD_VIEW = 0;
export const ROAD_SURFACE_CELL_WORDS = 3;
export const ROAD_OCCUPIED_SHIFT = 8;
const ROAD_CELL_MASK = 0xff;
const ROAD_PARTS_HEADER_WORDS = 1;

export interface BuiltRoadSurface {
  readonly road: RoadSurface | null;
  readonly skippedRoadParts: number;
}

export interface RoadParts {
  readonly minX: number;
  readonly minZ: number;
  readonly columns: number;
  readonly rows: number;
  readonly floats: Float64Array;
  readonly words: Uint32Array;
}
export const ROAD_TOP_BOX_FLOATS = 5;
export const ROAD_CELL_VOLUME_WORDS = 4;
export const ROAD_FOOTPRINT_WORDS = 5;
export const ROAD_STEP_WORDS = 2;
export const ROAD_PLATE_WORDS = 2;
export const ROAD_REFILL_TILE_WORDS = 4;
export const TILING_HELD_WORDS = 2;
export const TILING_BOX_WORDS = 4;
export const TILING_PLATE_WORDS = 3;
export const TILING_EXCLUDED_WORDS = 3;
export const TILING_TILE_WORDS = 3;

export interface TilingInput {
  readonly held: ArrayLike<number>;
  readonly regions: ArrayLike<number>;
  readonly blocked: ArrayLike<number>;
  readonly plates: ArrayLike<number>;
  readonly excluded: ArrayLike<number>;
  readonly limit: number;
}

export interface TilingCover {
  bare: number;
  tiles: Int32Array;
}
const TILE_ALIGN_HEAD_WORDS = 9;
const TILE_ALIGN_NEIGHBOUR_WORDS = 6;
export const TILE_ALIGN_OUT_WORDS = 3;

export interface TileAlignInput {
  readonly head: Int32Array;
  readonly neighbours: Int32Array;
  readonly count: number;
}
export const ROAD_REPORT_HEADER_WORDS = 7;
export const ROAD_SEGMENT_WORDS = 8;
export const ROAD_STREET_SIDE_WORDS = 6;
export const ROAD_FIT_WORDS = 6;
export const ROAD_MEETING_WORDS = 8;
export const ROAD_SNAP_WORDS = 6;
const ROAD_PLACED_BOX_FLOATS = 4;
const ROAD_FIXED_HEIGHT = 1;
const ROAD_RESTING_HEIGHT = 0;

export interface RoadSurfaceCells {
  readonly minX: number;
  readonly minZ: number;
  readonly columns: number;
  readonly rows: number;
  readonly topSixteenths: ArrayLike<number>;
  readonly studSixteenths: ArrayLike<number>;
  readonly road: ArrayLike<number>;
  readonly occupied: ArrayLike<number>;
}

export interface RoadCellVolumes {
  readonly count: number;
  readonly cellX: ArrayLike<number>;
  readonly cellZ: ArrayLike<number>;
  readonly bottomLdu: ArrayLike<number>;
  readonly topLdu: ArrayLike<number>;
}

export interface RoadKernelPose {
  readonly x: number;
  readonly z: number;
  readonly yLdu: number;
  readonly rot: number;
}

export interface RoadPlacedBox {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}
const PART_LOADED = -111;
export const STAGED_SHAPE_WORDS = 4;
export const STAGED_SECTION_FLOATS = 2;
export const STAGED_FACE_WORDS = 7;
const RIDING_HEADER_WORDS = 7;
const WHEEL_PROFILE_FLOATS = 4;
const MODEL_FRAME_FLOATS = 6;
const RIDING_VEHICLE_FLOATS = 9;
const INSTANCE_FLOATS = 12;
const IDENTITY_INSTANCE = Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0);

function facesOf(coupler: KernelCoupler | null): number {
  return coupler ? stagedFaceCount(coupler.faces) : 0;
}
const ORIGIN_INTS = 3;
const FREE_AXIS = COMPILER_WIRE.free.axis;
const AXIS_CODES = Object.keys(COMPILER_WIRE.axis).length;
const SLANTED_SEAT_FLOATS = 23;
const PARTS_ONLY = 0xfffffffe;
const READ_SLANTED = 0xffffffff;
const SLANTED_SETTLE_FLOATS = 8;
const SLANTED_CONNECTOR_FLOATS = 11;
const SLANTED_JOINT_FLOATS = 7;
const NO_SLANTED_JOINTS = new Float64Array(0);
const CLEAR = 0;
const CROSSES = 1;
const PROPOSAL_HEADER_WORDS = 2;
const COMPLETION_WORDS = 18;
const UNMET_WORDS = 4;
const SOLID_PAIR_FLOATS = 2 * SOLID_MATRIX_FLOATS;
const LOADS_PER_PAIR = 2;
const HIGH_WORD = 2 ** 32;
const CLOSURE_EXACT = 0;
const CLOSURE_BLOCKED = 1;
const CLOSURE_LIMIT = 2;
const CLOSURE_NEEDS_SUPPORT = 3;
const CLOSURE_PENDING = 4;
const CLOSURE_NEEDS_CLEARING = 5;
const CLEARING_ASKED = 1;
const UNKNOWN_CLEARANCE = -40;
const UNKNOWN_KIT = -41;
const UNKNOWN_CLOSURE = -42;
const BAD_TRACK_STAGING = -43;
const CELL_OUT_OF_RANGE = -44;
const NOTHING_ASKED = -45;
const FRAME_NOT_IN_KIT = -46;
const ODD_OUTLINE = -47;
export const OUTER_LOOP_WONT_CLOSE = -182;
export const OUTER_LOOP_NO_SPACING = -183;
export const OUTER_LOOP_UNEVEN_SIDE = -184;
export const OUTER_LOOP_OFF_LATTICE = -185;
const MEMBER_TWICE = -90;
const UNKNOWN_MEMBER = -91;
const BAD_NETWORK_STAGING = -92;
const NOTHING_HELD = -93;
const NETWORK_END_WORDS = 3;
const NETWORK_AMONG_WORDS = 2;
export const NETWORK_SEAT_WORDS = 7;
const NETWORK_COEFFICIENT_WORDS = 2;
const ZETA_COEFFICIENTS = 8;
const NETWORK_POSITION_WORDS = NETWORK_COEFFICIENT_WORDS * ZETA_COEFFICIENTS;
export const NETWORK_POSE_WORDS = NETWORK_POSITION_WORDS + 1;
const NETWORK_WORD_SPAN = 2 ** 32;
const NETWORK_AMONG_END_WORDS = NETWORK_POSE_WORDS + 2;
const NETWORK_WORD_BITS = 32n;
const NETWORK_WORD_MASK = 0xffffffffn;
const NETWORK_COEFFICIENT_BITS = 64;
const INT64_MIN = -(1n << 63n);
const INT64_MAX = (1n << 63n) - 1n;
const INT32_MIN = -(2 ** 31);
const INT32_MAX = 2 ** 31 - 1;
const UINT32_MAX = 2 ** 32 - 1;
export const NOT_JOINED = 0xffffffff;

export interface NetworkAmongEnd {
  readonly pose: Pose16;
  readonly yPlates: number;
  readonly frame: number;
}

export interface NetworkEndsJoined {
  readonly partner: Uint32Array;
  readonly point: Uint32Array;
}

export function checkNetworkWord(value: number, what: string): number {
  if (!Number.isInteger(value) || value < INT32_MIN || value > INT32_MAX) {
    throw new RangeError(`${what} ${value} does not fit the track network's int32 words`);
  }
  return value;
}

export function checkNetworkId(value: number, what: string): number {
  if (!Number.isInteger(value) || value < 0 || value > UINT32_MAX) {
    throw new RangeError(`${what} ${value} is not a uint32 track network id`);
  }
  return value;
}

function writeNetworkCoefficients(
  words: Uint32Array,
  at: number,
  position: ReadonlyArray<bigint>,
): void {
  for (let k = 0; k < ZETA_COEFFICIENTS; k++) {
    const low = at + NETWORK_COEFFICIENT_WORDS * k;
    const coefficient = position[k] ?? 0n;
    const exact = Number(coefficient);
    if (Number.isSafeInteger(exact)) {
      const high = Math.floor(exact / NETWORK_WORD_SPAN);
      words[low] = exact - high * NETWORK_WORD_SPAN;
      words[low + 1] = high >>> 0;
      continue;
    }
    if (coefficient < INT64_MIN || coefficient > INT64_MAX) {
      throw new RangeError(`track coefficient ${coefficient} passes the network's 64-bit words`);
    }
    const bits = BigInt.asUintN(NETWORK_COEFFICIENT_BITS, coefficient);
    words[low] = Number(bits & NETWORK_WORD_MASK);
    words[low + 1] = Number(bits >> NETWORK_WORD_BITS);
  }
}

export interface TrackEndsOfModel {
  readonly trackEndCount: number;
  readonly trackHeading: ArrayLike<number>;
  readonly trackPosition: ArrayLike<number>;
  readonly trackYPlates: ArrayLike<number>;
  readonly trackInstance: ArrayLike<number>;
}

const EDIT_HELD_END_WORDS = NETWORK_POSE_WORDS + 2;

export function ownedEndsWords(model: TrackEndsOfModel): number {
  return 2 + model.trackEndCount * EDIT_HELD_END_WORDS;
}

export function writeOwnedEnds(
  words: Uint32Array,
  at: number,
  owner: number,
  model: TrackEndsOfModel,
): number {
  words[at++] = owner;
  words[at++] = model.trackEndCount;
  for (let e = 0; e < model.trackEndCount; e++) {
    for (let k = 0; k < ZETA_COEFFICIENTS; k++) {
      const coefficient = model.trackPosition[e * ZETA_COEFFICIENTS + k] ?? 0;
      words[at++] = coefficient >>> 0;
      words[at++] = coefficient < 0 ? UINT32_MAX : 0;
    }
    words[at++] = model.trackHeading[e] ?? 0;
    words[at++] = checkNetworkWord(model.trackYPlates[e] ?? 0, "height") >>> 0;
    words[at++] = checkNetworkId((model.trackInstance[e] ?? -1) >>> 0, "instance");
  }
  return at;
}

export function writeNetworkPose(words: Uint32Array, at: number, pose: Pose16): void {
  writeNetworkCoefficients(words, at, pose.position);
  words[at + NETWORK_POSITION_WORDS] = pose.heading;
}

export function writeNetworkCoefficient(
  words: Uint32Array,
  at: number,
  k: number,
  coefficient: number,
): void {
  const low = at + NETWORK_COEFFICIENT_WORDS * k;
  const high = Math.floor(coefficient / NETWORK_WORD_SPAN);
  words[low] = coefficient - high * NETWORK_WORD_SPAN;
  words[low + 1] = high >>> 0;
}

export function writeNetworkHeading(words: Uint32Array, at: number, heading: number): void {
  words[at + NETWORK_POSITION_WORDS] = heading;
}
const NO_RUN = 0xffffffff;
const DRAG_CHANNEL = 0xfffffffe;
const ROW_VIEW_ROOM = 1 << 12;
const NO_CLOSURE_SKIPS = { ids: new Int32Array(0), length: 0 };
const DRAG_BLOCKER = 3;
const KIT_HEADINGS = 16;
const FIT_MISS_FOUND = 1;
const STROKE_SIDE_FLOATS = 5;
const BRANCH_CHOICE_FLOATS = 12;
const RUN_HEADER_WORDS = 3;
const RUN_PLACEMENT_HEADER = 2;
const NO_PARTNER = 0xffffffff;

const UNMEASURED_RAIL = "-";
export const RAILS_MIXED = 2;
export const RAILS_BAND_ONLY = 3;
export interface KernelEndRail {
  readonly inner: string | null;
  readonly outer: string | null;
  readonly riders: ReadonlyArray<string> | null;
}

export interface KernelEndPose {
  readonly position: readonly [bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint];
  readonly heading: number;
}

export interface KernelTableSeam {
  readonly axis: number;
  readonly line: number;
  readonly from: number;
  readonly to: number;
}

export interface KernelSeamPose {
  readonly position: ArrayLike<bigint | number>;
  readonly heading: number;
}

function writeSeamPose(floats: Float64Array, at: number, pose: KernelSeamPose): void {
  const position = pose.position;
  for (let k = 0; k < ZETA_COEFFICIENTS; k++) floats[at + k] = position[k] as number;
  floats[at + ZETA_COEFFICIENTS] = pose.heading;
}

export interface KernelSeamFrame {
  readonly entry: KernelSeamPose;
  readonly exit: KernelSeamPose;
  readonly outline: KernelPlanOutline;
}
const BRANCH_DROP = 1;
const BRANCH_AIMS = { openGround: 0, laidTrack: 1, openEnd: 2 } as const;

export type KernelBranchAim = keyof typeof BRANCH_AIMS;

export interface KernelZetaPose {
  readonly position: ReadonlyArray<bigint>;
  readonly heading: number;
}

export interface KernelModelAt {
  x: number;
  z: number;
  plates: number;
  rot: number;
}

export interface KernelEndFit {
  along: number;
  aside: number;
  rise: number;
  turn: number;
  quarter: number;
  skewed: boolean;
  fitted: boolean;
  readonly fit: KernelModelAt;
}

export interface KernelPieceMove {
  readonly piece: number;
  readonly from: number;
  readonly to: number;
}

const UNJOINED_END = 0xffffffff;
const CUT_IN_FLOAT = new DataView(new ArrayBuffer(8));
const STRAIGHT_LEVEL = 1;
const STRAIGHT_RAMP = 2;
const INSERTIONS_PREPARE = 0;
const INSERTIONS_QUERY = 1;
const INSERTIONS_STRAIGHT = 2;

export type KernelStraight =
  | { readonly kind: "level"; readonly studs: number }
  | { readonly kind: "ramp" };

export interface KernelLaidEnds {
  readonly piece: number;
  readonly yPlates: number;
  readonly rise: number;
  readonly pose: Pose16;
  readonly ends: ReadonlyArray<Pose16>;
  readonly partners: ReadonlyArray<number>;
}

export interface KernelHeldBlueprint {
  readonly pieces: ReadonlyArray<{ readonly piece: number; readonly placement: Pose16 }>;
  readonly ends: ReadonlyArray<Pose16>;
}

export interface KernelCutIn {
  readonly placement: KernelZetaPose;
  readonly yPlates: number;
  readonly joins: number;
  readonly ends: readonly [number, number];
  readonly otherRuns: number;
  readonly offJointStuds: number | null;
  readonly line: KernelZetaPose;
  readonly bypass: -1 | 0 | 1;
  readonly replaces: ReadonlyArray<number>;
}

export interface KernelBesidePiece {
  readonly liftable: boolean;
  readonly routes: ReadonlyArray<KernelBesideRoute>;
  readonly ends: ReadonlyArray<KernelBesideEnd>;
}

export interface KernelBesideRoute {
  readonly from: number;
  readonly to: number;
}

export interface KernelBesideEnd {
  readonly pose: Pose16;
  readonly yPlates: number;
  readonly frame: number;
  readonly partner: number;
}

export interface KernelBesideCandidate {
  readonly routes: ReadonlyArray<KernelBesideRoute>;
  readonly ends: ReadonlyArray<Pose16>;
}

export interface KernelBeside {
  readonly start: number;
  readonly pieces: ReadonlyArray<KernelBesidePiece>;
  readonly candidates: ReadonlyArray<KernelBesideCandidate>;
}

export type KernelBesideRole = "turnout" | "crossing";

export type KernelBesideSite =
  | {
      readonly kind: "standing";
      readonly piece: number;
      readonly role: KernelBesideRole;
      readonly matched: readonly [number, number];
      readonly carries: readonly [number, number];
      readonly frame: number;
    }
  | { readonly kind: "liftable"; readonly piece: number }
  | { readonly kind: "reached"; readonly piece: number }
  | {
      readonly kind: "attached";
      readonly piece: number;
      readonly candidate: number;
      readonly role: KernelBesideRole;
      readonly matched: readonly [number, number];
      readonly carries: readonly [number, number];
      readonly frame: number;
      readonly placement: Pose16;
    };

const BESIDE_END_WORDS = NETWORK_POSE_WORDS + 3;
const BESIDE_SITE_HEAD = 9;
const BESIDE_SITE_WORDS = BESIDE_SITE_HEAD + NETWORK_POSE_WORDS;
const BESIDE_STANDING = 0;
const BESIDE_LIFTABLE = 1;
const BESIDE_REACHED = 3;
const BESIDE_CROSSING = 1;
const BESIDE_NO_PARTNER = 0xffffffff;

function networkPosition(words: Uint32Array, at: number): Zeta16 {
  const c = (k: number): bigint => {
    const low = BigInt(words[at + 2 * k] ?? 0);
    const high = BigInt(words[at + 2 * k + 1] ?? 0);
    return BigInt.asIntN(64, (high << NETWORK_WORD_BITS) | low);
  };
  return [c(0), c(1), c(2), c(3), c(4), c(5), c(6), c(7)];
}

export interface KernelLadder {
  readonly pieces: ReadonlyArray<ReadonlyArray<Pose16>>;
  readonly turnout: {
    readonly piece: number;
    readonly points: number;
    readonly straight: number;
    readonly branch: number;
  };
  readonly moves: ReadonlyArray<KernelPieceMove>;
  readonly sidings: number;
}

export interface KernelPoint {
  readonly x: number;
  readonly z: number;
}

export interface KernelBranchChoice {
  readonly lineFrom: KernelPoint;
  readonly lineTo: KernelPoint;
  readonly free: KernelPoint;
  readonly entry: KernelPoint;
  readonly exit: KernelPoint;
  readonly cost: number;
  readonly clear: boolean;
}

export interface KernelLaidRuns {
  readonly endStart: Int32Array;
  readonly endPartner: Int32Array;
  readonly endPlacement: Int32Array;
  readonly straight: ReadonlyArray<ReadonlyArray<Pose16>>;
}

export interface KernelBranchSide {
  readonly side: KernelPoint;
  readonly travel: KernelPoint;
  readonly merges: boolean;
  readonly choices: ReadonlyArray<KernelBranchChoice>;
}

const FRAME_OFFSET = new Float64Array(1);
const FRAME_OFFSET_WORDS = new Uint32Array(FRAME_OFFSET.buffer);

export interface KernelLaidTrackPiece {
  readonly piece: number;
  readonly placement: Pose16;
  readonly plates: number;
  readonly frameX: number;
  readonly frameZ: number;
}

export interface KernelOuterLoop {
  readonly pieces: ReadonlyArray<ReadonlyArray<Pose16>>;
  readonly turnout: KernelLadder["turnout"];
  readonly mirror: KernelLadder["turnout"];
  readonly moves: ReadonlyArray<KernelPieceMove>;
  readonly laid: ReadonlyArray<KernelLaidTrackPiece>;
  readonly plates: number;
}

export interface KernelOuterLoopLaid {
  readonly apart: number;
  readonly pieces: ReadonlyArray<KernelLaidPiece>;
}

export interface KernelLaidPiece {
  readonly piece: number;
  readonly placement: KernelZetaPose;
}

const LADDER_PIECE_WORDS = 2 + ZETA_COEFFICIENTS;

export interface KernelLaidAt {
  readonly pose: Pose16;
  readonly yPlates: number;
  readonly rise: number;
}

export interface KernelSwap {
  readonly freshEnds: ReadonlyArray<Pose16>;
  readonly laidEnds: ReadonlyArray<Pose16>;
  readonly laid: ReadonlyArray<KernelLaidAt>;
}

export interface KernelSwapped {
  readonly pose: KernelZetaPose;
  readonly yPlates: number;
  readonly rise: number;
}

const SWAP_WORDS = 1 + NETWORK_POSE_WORDS + 2;
const SWAPPED = 1;

export interface KernelFitMiss {
  readonly aside: number;
  readonly along: number;
  readonly nearer: boolean;
}
const WORD_SHIFT = 2;
const FLOAT_BYTES = 8;
const FLOAT_SHIFT = 3;
const PLAN_HEADER_WORDS = 4;
const PLAN_OUTLINE_HEADER_WORDS = 3;
const PLAN_EDGE_WORDS = 3;
const PLAN_POINT_FLOATS = 2;
const PLAN_RECT_FLOATS = 4;
const PLAN_REGION_HEADER_WORDS = 6;
const PLAN_REGION_LIMITS = 2;
const PLAN_LINE_FLOATS = 4;
const PLAN_SEAM_FLOATS = 5;
const NO_PLAN_FLOATS = new Float64Array(0);

export interface TrackPlanStaging {
  words: Uint32Array;
  floats: Float64Array;
  readonly cursor: Int32Array;
  pieceWord: number;
  pieceFloat: number;
  wordCount: number;
  floatCount: number;
  reserve(words: number, floats: number): void;
}

export function packTrackPlan(
  target: TrackPlanStaging,
  outlines: ReadonlyArray<KernelPlanOutline | undefined>,
  outlineCount: number,
  pieceCount: number,
  regions: ReadonlyArray<KernelPlanRegion>,
  ask: number,
): void {
  let words = PLAN_HEADER_WORDS + pieceCount * PLAN_PIECE_WORDS;
  let floats = pieceCount * PLAN_PIECE_FLOATS;
  for (let i = 0; i < outlineCount; i++) {
    const outline = outlines[i];
    if (outline === undefined) continue;
    words +=
      PLAN_OUTLINE_HEADER_WORDS +
      outline.from.length * PLAN_EDGE_WORDS +
      outline.ends.length * NETWORK_POSE_WORDS;
    floats += 1 + outline.x.length * PLAN_POINT_FLOATS;
  }
  for (let i = 0; i < regions.length; i++) {
    const region = regions[i];
    if (region === undefined) continue;
    words += PLAN_REGION_HEADER_WORDS;
    floats +=
      PLAN_RECT_FLOATS +
      PLAN_REGION_LIMITS +
      region.coverage.surfaceEdges.length +
      region.obstacleEdges.length +
      (region.seams.edges.length / PLAN_SEAM_FLOATS) * PLAN_LINE_FLOATS +
      (region.reach?.free.length ?? 0) +
      (region.walls?.surfaceEdges.length ?? 0);
  }
  target.reserve(words, floats);
  const staged = target.words;
  const planes = target.floats;
  const cursor = target.cursor;
  cursor[0] = 0;
  cursor[1] = 0;
  staged[cursor[0]++] = outlineCount;
  staged[cursor[0]++] = pieceCount;
  staged[cursor[0]++] = regions.length;
  staged[cursor[0]++] = ask;
  for (let i = 0; i < outlineCount; i++) {
    const outline = outlines[i];
    if (outline === undefined) {
      staged[cursor[0]++] = 0;
      staged[cursor[0]++] = 0;
      staged[cursor[0]++] = 0;
      planes[cursor[1]++] = OUTLINE_UNITS_PER_LDU;
      continue;
    }
    staged[cursor[0]++] = outline.x.length;
    staged[cursor[0]++] = outline.from.length;
    staged[cursor[0]++] = outline.ends.length;
    for (let e = 0; e < outline.from.length; e++) {
      staged[cursor[0]++] = outline.from[e] ?? 0;
      staged[cursor[0]++] = outline.to[e] ?? 0;
      staged[cursor[0]++] = (outline.weight[e] ?? 0) >>> 0;
    }
    for (let e = 0; e < outline.ends.length; e++) {
      const end = outline.ends[e];
      if (end !== undefined) writeNetworkPose(staged, cursor[0], end);
      cursor[0] += NETWORK_POSE_WORDS;
    }
    planes[cursor[1]++] = OUTLINE_UNITS_PER_LDU;
    for (let p = 0; p < outline.x.length; p++) {
      planes[cursor[1]++] = outline.x[p] ?? 0;
      planes[cursor[1]++] = outline.z[p] ?? 0;
    }
  }
  target.pieceWord = cursor[0];
  target.pieceFloat = cursor[1];
  cursor[0] += pieceCount * PLAN_PIECE_WORDS;
  cursor[1] += pieceCount * PLAN_PIECE_FLOATS;
  for (let i = 0; i < regions.length; i++) {
    const region = regions[i];
    if (region === undefined) continue;
    const free = region.reach?.free ?? NO_PLAN_FLOATS;
    staged[cursor[0]++] = region.coverage.surfaceEdges.length / PLAN_RECT_FLOATS;
    staged[cursor[0]++] = region.obstacleEdges.length / PLAN_RECT_FLOATS;
    staged[cursor[0]++] = region.seams.edges.length / PLAN_SEAM_FLOATS;
    staged[cursor[0]++] = free.length / PLAN_LINE_FLOATS;
    staged[cursor[0]++] = region.reach === null ? 0 : 1;
    const walls = region.walls?.surfaceEdges ?? NO_PLAN_FLOATS;
    staged[cursor[0]++] = walls.length / PLAN_RECT_FLOATS;
    const { room } = region;
    planes[cursor[1]++] = room.minX;
    planes[cursor[1]++] = room.minZ;
    planes[cursor[1]++] = room.maxX;
    planes[cursor[1]++] = room.maxZ;
    planes[cursor[1]++] = region.coverage.reachLdu;
    planes[cursor[1]++] = region.reach?.limitLdu ?? 0;
    for (let k = 0; k < free.length; k++) planes[cursor[1]++] = free[k] ?? 0;
    const surfaces = region.coverage.surfaceEdges;
    for (let k = 0; k < surfaces.length; k++) planes[cursor[1]++] = surfaces[k] ?? 0;
    const obstacles = region.obstacleEdges;
    for (let k = 0; k < obstacles.length; k++) planes[cursor[1]++] = obstacles[k] ?? 0;
    const seams = region.seams.edges;
    for (let k = 0; k < seams.length; k += PLAN_SEAM_FLOATS) {
      for (let j = 0; j < PLAN_LINE_FLOATS; j++) planes[cursor[1]++] = seams[k + j] ?? 0;
    }
    for (let k = 0; k < walls.length; k++) planes[cursor[1]++] = walls[k] ?? 0;
  }
  target.wordCount = words;
  target.floatCount = floats;
}

export const PLAN_TRACK_OVERHANGS = 1;
export const PLAN_TRACK_OFF_TABLES = 2;
export const PLAN_TRACK_OVER_OBSTACLE = 4;
export const PLAN_TRACK_CROSSES_SEAM = 8;
export const PLAN_TRACK_OUT_OF_REACH = 16;
export const PLAN_TRACK_CROSSES_PLAN_EDGE = 32;

export interface KernelPlanOutline {
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly from: Int32Array;
  readonly to: Int32Array;
  readonly weight: Int32Array;
  readonly ends: ReadonlyArray<Pose16>;
}

export const PLAN_ASK_FINDINGS = 0;
export const PLAN_ASK_SEAMS = 1;
export const PLAN_ASK_REACH = 2;
export const PLAN_ASK_ONE_TABLE = 3;
export const PLAN_ROOM_UNPLANNED = 0;
export const PLAN_ROOM_FITS = 1;
export const PLAN_ROOM_OFF_HERE = 2;
export const PLAN_ROOM_TURNED = 3;
export const PLAN_ROOM_TOO_BIG = 4;
export const PLAN_ROOM_WIDE = 0;
export const PLAN_ROOM_DEEP = 1;
export const PLAN_ROOM_TABLE_WIDE = 2;
export const PLAN_ROOM_TABLE_DEEP = 3;
export const PLAN_ROOM_FLOATS = 4;
export const PLAN_ROOM_BRANCHING = 2 + PLAN_ROOM_FLOATS * 2;
export const PLAN_ASK_PLACE = 4;
export const PLAN_PLACE_ON_TABLE = 1;
export const PLAN_PLACE_OVER_OBSTACLE = 2;
export const PLAN_MEETS_TABLE = 64;
export const PLAN_TRACK_MEETS_OR_OFF =
  PLAN_TRACK_OVERHANGS | PLAN_TRACK_OFF_TABLES | PLAN_TRACK_CROSSES_SEAM | PLAN_MEETS_TABLE;
export const PLAN_SEAM_CROSSED = 1;
export const PLAN_SEAM_JOINED = 2;
export const PLAN_PIECE_WORDS = 1 + NETWORK_POSE_WORDS;
export const PLAN_PIECE_FLOATS = 4;
interface KernelPlanRect {
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
}

export interface KernelPlanRegion {
  readonly room: KernelPlanRect;
  readonly walls: { readonly surfaceEdges: Float64Array } | null;
  readonly obstacleEdges: Float64Array;
  readonly coverage: { readonly surfaceEdges: Float64Array; readonly reachLdu: number };
  readonly seams: { readonly edges: Float64Array };
  readonly reach: { readonly limitLdu: number; readonly free: Float64Array } | null;
}
export const MAX_CLOSURE_WORK = 0x3fffffff;
export const SUPPORT_QUERY_FRAME = 0;
export const SUPPORT_QUERY_HEADING = 1;
export const SUPPORT_QUERY_COEFFICIENTS = 2;
export const SUPPORT_QUERY_WORK_LEFT = SUPPORT_QUERY_COEFFICIENTS + ZETA_COEFFICIENTS;
export const SUPPORT_QUERY_WORDS = SUPPORT_QUERY_WORK_LEFT + 1;
export const CLEAR_QUERY_BLOCKER = SUPPORT_QUERY_WORDS;
export const CLEAR_QUERY_PLACED_HEADING = CLEAR_QUERY_BLOCKER + 1;
export const CLEAR_QUERY_X_STUDS = CLEAR_QUERY_PLACED_HEADING + 1;
export const CLEAR_QUERY_Z_STUDS = CLEAR_QUERY_X_STUDS + 2;
export const CLEAR_QUERY_WORDS = CLEAR_QUERY_Z_STUDS + 2;

export type ClearsModel<Frame, Skips> = (
  id: number,
  frame: Frame,
  xStuds: number,
  zStuds: number,
  placedHeading: number,
  skips: Skips,
) => boolean;

const CLEAR_QUERY_BITS = new Int32Array(2);
const CLEAR_QUERY_FLOAT = new Float64Array(CLEAR_QUERY_BITS.buffer);
const ENTRY_FLOATS = ZETA_COEFFICIENTS + 1;
const CLEARING_FIELDS = 4;

export function clearQueryStuds(query: Int32Array, at: number): number {
  CLEAR_QUERY_BITS[0] = query[at] ?? 0;
  CLEAR_QUERY_BITS[1] = query[at + 1] ?? 0;
  return CLEAR_QUERY_FLOAT[0] ?? 0;
}
const ENVELOPE_CLEAR = 0;
const ENVELOPE_CONFLICT = 1;
const ENVELOPE_UNSURE = 2;
const UNKNOWN_GUIDEWAY = -80;
const UNKNOWN_ENVELOPE = -81;
const BAD_ENVELOPE_STAGING = -82;
const BAD_SECTION = -83;
const WORK_PENDING = -84;
const NO_CHECK = -85;
const MAX_UNITS = 0xffff_ffff;
const ROUTE_WORDS = 2 * (ZETA_COEFFICIENTS + 1) + 2;
const ROUTE_FLOATS = 5;
const SEGMENT_FLOATS = 3;
const SEGMENT_ARC = 1;
const SECTION_WORDS = 7;
const GUIDE_FLOATS = 4;
const BOGIE_FLOATS = 5;
export const ENVELOPE_BOX_FLOATS = 6;
export const ENVELOPE_SEGMENT_FLOATS = 4;
const GUIDE_AXLE = 0;
const GUIDE_BOGIE = 1;
const WITNESS_WORDS = 3;
const WITNESS_REACHED_COUNT = 2;

type Call = (...args: number[]) => number;

export interface LayoutExports {
  readonly memory: { readonly buffer: ArrayBuffer };
  readonly brr_layout_protocol: Call;
  readonly brr_layout_words: Call;
  readonly brr_layout_text: Call;
  readonly brr_layout_floats: Call;
  readonly brr_layout_detail: Call;
  readonly brr_layout_plugins: Call;
  readonly brr_layout_plugin_id: Call;
  readonly brr_layout_plugin_format: Call;
  readonly brr_layout_shapes: Call;
  readonly brr_layout_model_table: Call;
  readonly brr_layout_out: Call;
  readonly brr_layout_part_load: Call;
  readonly brr_layout_part_unload: Call;
  readonly brr_layout_place_part: Call;
  readonly brr_layout_unplace_part: Call;
  readonly brr_layout_propose: Call;
  readonly brr_layout_propose_held: Call;
  readonly brr_layout_count_held: Call;
  readonly brr_layout_tip_held: Call;
  readonly brr_layout_clearance_new: Call;
  readonly brr_layout_clearance_drop: Call;
  readonly brr_layout_clearance_count: Call;
  readonly brr_layout_clearance_truncate: Call;
  readonly brr_layout_clearance_add: Call;
  readonly brr_layout_track_studded_rest: Call;
  readonly brr_layout_track_kit_new: Call;
  readonly brr_layout_track_kit_drop: Call;
  readonly brr_layout_track_branch_end: Call;
  readonly brr_layout_track_end_fit: Call;
  readonly brr_layout_track_fit_miss: Call;
  readonly brr_layout_track_rail_meetings: Call;
  readonly brr_layout_track_ladder: Call;
  readonly brr_layout_track_swap: Call;
  readonly brr_layout_track_run_frame: Call;
  readonly brr_layout_track_plan: Call;
  readonly brr_layout_track_branch_side: Call;
  readonly brr_layout_track_straight_run: Call;
  readonly brr_layout_track_descent: Call;
  readonly brr_layout_track_beside: Call;
  readonly brr_layout_track_room: Call;
  readonly brr_layout_track_seam_runs: Call;
  readonly brr_layout_track_seam_kit_new: Call;
  readonly brr_layout_track_seams_set: Call;
  readonly brr_layout_track_insertions: Call;
  readonly brr_layout_track_outer_loop: Call;
  readonly brr_layout_track_outer_loop_at: Call;
  readonly brr_layout_closure_begin: Call;
  readonly brr_layout_closure_advance: Call;
  readonly brr_layout_closure_answer: Call;
  readonly brr_layout_closure_drop: Call;
  readonly brr_layout_out_floats: Call;
  readonly brr_layout_bounds_grow: Call;
  readonly brr_layout_routes_new: Call;
  readonly brr_layout_routes_drop: Call;
  readonly brr_layout_routes_find: Call;
  readonly brr_layout_routes_assign: Call;
  readonly brr_layout_routes_dispatch: Call;
  readonly brr_layout_routes_follow: Call;
  readonly brr_layout_routes_motion: Call;
  readonly brr_layout_routes_turned: Call;
  readonly brr_layout_guideway_new: Call;
  readonly brr_layout_guideway_refused: Call;
  readonly brr_layout_guideway_riding: Call;
  readonly brr_layout_guideway_drop: Call;
  readonly brr_layout_envelope_new: Call;
  readonly brr_layout_envelope_size: Call;
  readonly brr_layout_envelope_check: Call;
  readonly brr_layout_envelope_resume: Call;
  readonly brr_layout_envelope_outline: Call;
  readonly brr_layout_envelope_outline_routes: Call;
  readonly brr_layout_envelope_drop: Call;
  readonly brr_layout_solver_new: Call;
  readonly brr_layout_solver_reach: Call;
  readonly brr_layout_solver_load: Call;
  readonly brr_layout_solver_load_rotated: Call;
  readonly brr_layout_solver_unload: Call;
  readonly brr_layout_solver_pin: Call;
  readonly brr_layout_solver_insert: Call;
  readonly brr_layout_solver_remove: Call;
  readonly brr_layout_solver_clear: Call;
  readonly brr_layout_solver_withdraw: Call;
  readonly brr_layout_solver_withdrawn: Call;
  readonly brr_layout_solver_restore: Call;
  readonly brr_layout_solver_revision: Call;
  readonly brr_layout_solver_box_seat: Call;
  readonly brr_layout_solver_votes: Call;
  readonly brr_layout_solver_reaching: Call;
  readonly brr_layout_solver_stranded: Call;
  readonly brr_layout_solver_holding: Call;
  readonly brr_layout_solver_mates: Call;
  readonly brr_layout_solver_joins: Call;
  readonly brr_layout_solver_seam: Call;
  readonly brr_layout_solver_propose: Call;
  readonly brr_layout_solver_rank: Call;
  readonly brr_layout_solver_propose_from: Call;
  readonly brr_layout_rest_new: Call;
  readonly brr_layout_rest_drop: Call;
  readonly brr_layout_rest_load: Call;
  readonly brr_layout_rest_unload: Call;
  readonly brr_layout_rest_insert: Call;
  readonly brr_layout_rest_remove: Call;
  readonly brr_layout_rest_clear: Call;
  readonly brr_layout_rest_query: Call;
  readonly brr_layout_rest_levels: Call;
  readonly brr_layout_support_set: Call;
  readonly brr_layout_support_remove: Call;
  readonly brr_layout_support_clear: Call;
  readonly brr_layout_support_holdees: Call;
  readonly brr_layout_support_settle: Call;
  readonly brr_layout_edits: Call;
  readonly brr_layout_cover: Call;
  readonly brr_layout_volumes_new: Call;
  readonly brr_layout_volumes_drop: Call;
  readonly brr_layout_volumes_load: Call;
  readonly brr_layout_volumes_unload: Call;
  readonly brr_layout_volumes_body: Call;
  readonly brr_layout_volumes_body_unload: Call;
  readonly brr_layout_slanted_body: Call;
  readonly brr_layout_slanted_seat: Call;
  readonly brr_layout_slanted_model: Call;
  readonly brr_layout_slanted_joints: Call;
  readonly brr_layout_slanted_settle: Call;
  readonly brr_layout_volumes_item: Call;
  readonly brr_layout_volumes_add: Call;
  readonly brr_layout_volumes_recheck: Call;
  readonly brr_layout_volumes_remove: Call;
  readonly brr_layout_volumes_footprints_meet: Call;
  readonly brr_layout_volumes_clear: Call;
  readonly brr_layout_tile_align: Call;
  readonly brr_layout_volumes_withhold: Call;
  readonly brr_layout_volumes_resting_on: Call;
  readonly brr_layout_volumes_standing_cell: Call;
  readonly brr_layout_network_clear: Call;
  readonly brr_layout_network_insert: Call;
  readonly brr_layout_network_insert_owned: Call;
  readonly brr_layout_network_remove: Call;
  readonly brr_layout_network_remove_owner: Call;
  readonly brr_layout_network_hold: Call;
  readonly brr_layout_network_propose: Call;
  readonly brr_layout_network_count: Call;
  readonly brr_layout_network_mates: Call;
  readonly brr_layout_network_joins_part: Call;
  readonly brr_layout_network_open_ends: Call;
  readonly brr_layout_network_partner: Call;
  readonly brr_layout_network_point: Call;
  readonly brr_layout_network_joins: Call;
  readonly brr_layout_network_members: Call;
  readonly brr_layout_network_among: Call;
  readonly brr_layout_network_seat_model: Call;
  readonly brr_layout_network_seat: Call;
  readonly brr_layout_kind: Call;
  readonly brr_layout_lattice: Call;
  readonly brr_layout_place: Call;
  readonly brr_layout_unplace: Call;
  readonly brr_layout_clear: Call;
  readonly brr_layout_changes_hold: Call;
  readonly brr_layout_changes_release: Call;
  readonly brr_layout_changes_compare: Call;
  readonly brr_layout_changes_out: Call;
  readonly brr_layout_hold: Call;
  readonly brr_layout_release: Call;
  readonly brr_layout_snap: Call;
  readonly brr_layout_snap_joins: Call;
  readonly brr_layout_candidates: Call;
  readonly brr_layout_solids_reset: Call;
  readonly brr_layout_part_solid: Call;
  readonly brr_layout_solids_cross: Call;
  readonly brr_layout_roads_new: Call;
  readonly brr_layout_roads_drop: Call;
  readonly brr_layout_roads_surface: Call;
  readonly brr_layout_roads_parts: Call;
  readonly brr_layout_roads_surface_unload: Call;
  readonly brr_layout_roads_street_sides: Call;
  readonly brr_layout_roads_body: Call;
  readonly brr_layout_roads_body_unload: Call;
  readonly brr_layout_roads_cells: Call;
  readonly brr_layout_roads_cells_unload: Call;
  readonly brr_layout_roads_place: Call;
  readonly brr_layout_roads_unplace: Call;
  readonly brr_layout_roads_unplace_all: Call;
  readonly brr_layout_roads_add: Call;
  readonly brr_layout_roads_remove: Call;
  readonly brr_layout_roads_clear: Call;
  readonly brr_layout_roads_touch: Call;
  readonly brr_layout_roads_report: Call;
  readonly brr_layout_roads_view: Call;
  readonly brr_layout_roads_view_drop: Call;
  readonly brr_layout_roads_fit: Call;
  readonly brr_layout_roads_clean: Call;
  readonly brr_layout_roads_overlap: Call;
  readonly brr_layout_roads_describe: Call;
  readonly brr_layout_roads_snaps: Call;
  readonly brr_layout_roads_resting: Call;
  readonly brr_layout_roads_lift: Call;
  readonly brr_layout_roads_refill: Call;
  readonly brr_layout_tiling_fill: Call;
  readonly brr_layout_check: Call;
  readonly brr_layout_search_new: Call;
  readonly brr_layout_search_drop: Call;
  readonly brr_layout_search_aim: Call;
  readonly brr_layout_search_advance: Call;
  readonly brr_layout_model: Call;
}

export type LayoutExportName = Exclude<keyof LayoutExports, "memory">;

export const LAYOUT_EXPORT_NAMES: ReadonlyArray<LayoutExportName> = [
  "brr_layout_protocol",
  "brr_layout_words",
  "brr_layout_text",
  "brr_layout_floats",
  "brr_layout_detail",
  "brr_layout_plugins",
  "brr_layout_plugin_id",
  "brr_layout_plugin_format",
  "brr_layout_shapes",
  "brr_layout_model_table",
  "brr_layout_out",
  "brr_layout_part_load",
  "brr_layout_part_unload",
  "brr_layout_place_part",
  "brr_layout_unplace_part",
  "brr_layout_propose",
  "brr_layout_propose_held",
  "brr_layout_count_held",
  "brr_layout_tip_held",
  "brr_layout_clearance_new",
  "brr_layout_clearance_drop",
  "brr_layout_clearance_count",
  "brr_layout_clearance_truncate",
  "brr_layout_clearance_add",
  "brr_layout_track_studded_rest",
  "brr_layout_track_kit_new",
  "brr_layout_track_kit_drop",
  "brr_layout_track_branch_end",
  "brr_layout_track_end_fit",
  "brr_layout_track_fit_miss",
  "brr_layout_track_rail_meetings",
  "brr_layout_track_ladder",
  "brr_layout_track_swap",
  "brr_layout_track_run_frame",
  "brr_layout_track_plan",
  "brr_layout_track_branch_side",
  "brr_layout_track_straight_run",
  "brr_layout_track_descent",
  "brr_layout_track_beside",
  "brr_layout_track_room",
  "brr_layout_track_seam_runs",
  "brr_layout_track_seam_kit_new",
  "brr_layout_track_seams_set",
  "brr_layout_track_insertions",
  "brr_layout_track_outer_loop",
  "brr_layout_track_outer_loop_at",
  "brr_layout_closure_begin",
  "brr_layout_closure_advance",
  "brr_layout_closure_answer",
  "brr_layout_closure_drop",
  "brr_layout_out_floats",
  "brr_layout_bounds_grow",
  "brr_layout_routes_new",
  "brr_layout_routes_drop",
  "brr_layout_routes_find",
  "brr_layout_routes_assign",
  "brr_layout_routes_dispatch",
  "brr_layout_routes_follow",
  "brr_layout_routes_motion",
  "brr_layout_routes_turned",
  "brr_layout_guideway_new",
  "brr_layout_guideway_refused",
  "brr_layout_guideway_riding",
  "brr_layout_guideway_drop",
  "brr_layout_envelope_new",
  "brr_layout_envelope_size",
  "brr_layout_envelope_check",
  "brr_layout_envelope_resume",
  "brr_layout_envelope_outline",
  "brr_layout_envelope_outline_routes",
  "brr_layout_envelope_drop",
  "brr_layout_solver_new",
  "brr_layout_solver_reach",
  "brr_layout_solver_load",
  "brr_layout_solver_load_rotated",
  "brr_layout_solver_unload",
  "brr_layout_solver_pin",
  "brr_layout_solver_insert",
  "brr_layout_solver_remove",
  "brr_layout_solver_clear",
  "brr_layout_solver_withdraw",
  "brr_layout_solver_withdrawn",
  "brr_layout_solver_restore",
  "brr_layout_solver_revision",
  "brr_layout_solver_box_seat",
  "brr_layout_solver_votes",
  "brr_layout_solver_reaching",
  "brr_layout_solver_stranded",
  "brr_layout_solver_holding",
  "brr_layout_solver_mates",
  "brr_layout_solver_joins",
  "brr_layout_solver_seam",
  "brr_layout_solver_propose",
  "brr_layout_solver_rank",
  "brr_layout_solver_propose_from",
  "brr_layout_rest_new",
  "brr_layout_rest_drop",
  "brr_layout_rest_load",
  "brr_layout_rest_unload",
  "brr_layout_rest_insert",
  "brr_layout_rest_remove",
  "brr_layout_rest_clear",
  "brr_layout_rest_query",
  "brr_layout_rest_levels",
  "brr_layout_support_set",
  "brr_layout_support_remove",
  "brr_layout_support_clear",
  "brr_layout_support_holdees",
  "brr_layout_support_settle",
  "brr_layout_edits",
  "brr_layout_cover",
  "brr_layout_volumes_new",
  "brr_layout_volumes_drop",
  "brr_layout_volumes_load",
  "brr_layout_volumes_unload",
  "brr_layout_volumes_body",
  "brr_layout_slanted_body",
  "brr_layout_slanted_seat",
  "brr_layout_slanted_model",
  "brr_layout_slanted_joints",
  "brr_layout_slanted_settle",
  "brr_layout_volumes_body_unload",
  "brr_layout_volumes_item",
  "brr_layout_volumes_add",
  "brr_layout_volumes_recheck",
  "brr_layout_volumes_remove",
  "brr_layout_volumes_footprints_meet",
  "brr_layout_volumes_clear",
  "brr_layout_tile_align",
  "brr_layout_volumes_withhold",
  "brr_layout_volumes_resting_on",
  "brr_layout_volumes_standing_cell",
  "brr_layout_network_clear",
  "brr_layout_network_insert",
  "brr_layout_network_insert_owned",
  "brr_layout_network_remove",
  "brr_layout_network_remove_owner",
  "brr_layout_network_hold",
  "brr_layout_network_propose",
  "brr_layout_network_count",
  "brr_layout_network_mates",
  "brr_layout_network_joins_part",
  "brr_layout_network_open_ends",
  "brr_layout_network_partner",
  "brr_layout_network_point",
  "brr_layout_network_joins",
  "brr_layout_network_members",
  "brr_layout_network_among",
  "brr_layout_network_seat_model",
  "brr_layout_network_seat",
  "brr_layout_kind",
  "brr_layout_lattice",
  "brr_layout_place",
  "brr_layout_unplace",
  "brr_layout_clear",
  "brr_layout_changes_hold",
  "brr_layout_changes_release",
  "brr_layout_changes_compare",
  "brr_layout_changes_out",
  "brr_layout_hold",
  "brr_layout_release",
  "brr_layout_snap",
  "brr_layout_snap_joins",
  "brr_layout_candidates",
  "brr_layout_solids_reset",
  "brr_layout_part_solid",
  "brr_layout_solids_cross",
  "brr_layout_roads_new",
  "brr_layout_roads_drop",
  "brr_layout_roads_surface",
  "brr_layout_roads_parts",
  "brr_layout_roads_surface_unload",
  "brr_layout_roads_street_sides",
  "brr_layout_roads_body",
  "brr_layout_roads_body_unload",
  "brr_layout_roads_cells",
  "brr_layout_roads_cells_unload",
  "brr_layout_roads_place",
  "brr_layout_roads_unplace",
  "brr_layout_roads_unplace_all",
  "brr_layout_roads_add",
  "brr_layout_roads_remove",
  "brr_layout_roads_clear",
  "brr_layout_roads_touch",
  "brr_layout_roads_report",
  "brr_layout_roads_view",
  "brr_layout_roads_view_drop",
  "brr_layout_roads_fit",
  "brr_layout_roads_clean",
  "brr_layout_roads_overlap",
  "brr_layout_roads_describe",
  "brr_layout_roads_snaps",
  "brr_layout_roads_resting",
  "brr_layout_roads_lift",
  "brr_layout_roads_refill",
  "brr_layout_tiling_fill",
  "brr_layout_check",
  "brr_layout_search_new",
  "brr_layout_search_drop",
  "brr_layout_search_aim",
  "brr_layout_search_advance",
  "brr_layout_model",
];

type ExportedCall = (...args: number[]) => number;

function isExportedMemory(value: unknown): value is { readonly buffer: ArrayBuffer } {
  return (
    typeof value === "object" &&
    value !== null &&
    "buffer" in value &&
    value.buffer instanceof ArrayBuffer
  );
}

function isExportedCall(value: unknown): value is ExportedCall {
  return typeof value === "function";
}

export function layoutExportsFrom(instance: Readonly<Record<string, unknown>>): LayoutExports {
  const memory = instance["memory"];
  if (!isExportedMemory(memory))
    throw new Error("module is not the brick-layout module (no memory)");
  const take = (name: LayoutExportName): ExportedCall => {
    const call = instance[name];
    if (!isExportedCall(call))
      throw new Error(`module is not the brick-layout module (no ${name})`);
    return call;
  };
  const exports: LayoutExports = {
    memory,
    brr_layout_protocol: take("brr_layout_protocol"),
    brr_layout_words: take("brr_layout_words"),
    brr_layout_text: take("brr_layout_text"),
    brr_layout_floats: take("brr_layout_floats"),
    brr_layout_detail: take("brr_layout_detail"),
    brr_layout_plugins: take("brr_layout_plugins"),
    brr_layout_plugin_id: take("brr_layout_plugin_id"),
    brr_layout_plugin_format: take("brr_layout_plugin_format"),
    brr_layout_shapes: take("brr_layout_shapes"),
    brr_layout_model_table: take("brr_layout_model_table"),
    brr_layout_out: take("brr_layout_out"),
    brr_layout_part_load: take("brr_layout_part_load"),
    brr_layout_part_unload: take("brr_layout_part_unload"),
    brr_layout_place_part: take("brr_layout_place_part"),
    brr_layout_unplace_part: take("brr_layout_unplace_part"),
    brr_layout_propose: take("brr_layout_propose"),
    brr_layout_propose_held: take("brr_layout_propose_held"),
    brr_layout_count_held: take("brr_layout_count_held"),
    brr_layout_tip_held: take("brr_layout_tip_held"),
    brr_layout_clearance_new: take("brr_layout_clearance_new"),
    brr_layout_clearance_drop: take("brr_layout_clearance_drop"),
    brr_layout_clearance_count: take("brr_layout_clearance_count"),
    brr_layout_clearance_truncate: take("brr_layout_clearance_truncate"),
    brr_layout_clearance_add: take("brr_layout_clearance_add"),
    brr_layout_track_studded_rest: take("brr_layout_track_studded_rest"),
    brr_layout_track_kit_new: take("brr_layout_track_kit_new"),
    brr_layout_track_kit_drop: take("brr_layout_track_kit_drop"),
    brr_layout_track_branch_end: take("brr_layout_track_branch_end"),
    brr_layout_track_end_fit: take("brr_layout_track_end_fit"),
    brr_layout_track_fit_miss: take("brr_layout_track_fit_miss"),
    brr_layout_track_rail_meetings: take("brr_layout_track_rail_meetings"),
    brr_layout_track_ladder: take("brr_layout_track_ladder"),
    brr_layout_track_swap: take("brr_layout_track_swap"),
    brr_layout_track_run_frame: take("brr_layout_track_run_frame"),
    brr_layout_track_plan: take("brr_layout_track_plan"),
    brr_layout_track_branch_side: take("brr_layout_track_branch_side"),
    brr_layout_track_straight_run: take("brr_layout_track_straight_run"),
    brr_layout_track_descent: take("brr_layout_track_descent"),
    brr_layout_track_beside: take("brr_layout_track_beside"),
    brr_layout_track_room: take("brr_layout_track_room"),
    brr_layout_track_seam_runs: take("brr_layout_track_seam_runs"),
    brr_layout_track_seam_kit_new: take("brr_layout_track_seam_kit_new"),
    brr_layout_track_seams_set: take("brr_layout_track_seams_set"),
    brr_layout_track_insertions: take("brr_layout_track_insertions"),
    brr_layout_track_outer_loop: take("brr_layout_track_outer_loop"),
    brr_layout_track_outer_loop_at: take("brr_layout_track_outer_loop_at"),
    brr_layout_closure_begin: take("brr_layout_closure_begin"),
    brr_layout_closure_advance: take("brr_layout_closure_advance"),
    brr_layout_closure_answer: take("brr_layout_closure_answer"),
    brr_layout_closure_drop: take("brr_layout_closure_drop"),
    brr_layout_out_floats: take("brr_layout_out_floats"),
    brr_layout_bounds_grow: take("brr_layout_bounds_grow"),
    brr_layout_routes_new: take("brr_layout_routes_new"),
    brr_layout_routes_drop: take("brr_layout_routes_drop"),
    brr_layout_routes_find: take("brr_layout_routes_find"),
    brr_layout_routes_assign: take("brr_layout_routes_assign"),
    brr_layout_routes_dispatch: take("brr_layout_routes_dispatch"),
    brr_layout_routes_follow: take("brr_layout_routes_follow"),
    brr_layout_routes_motion: take("brr_layout_routes_motion"),
    brr_layout_routes_turned: take("brr_layout_routes_turned"),
    brr_layout_guideway_new: take("brr_layout_guideway_new"),
    brr_layout_guideway_refused: take("brr_layout_guideway_refused"),
    brr_layout_guideway_riding: take("brr_layout_guideway_riding"),
    brr_layout_guideway_drop: take("brr_layout_guideway_drop"),
    brr_layout_envelope_new: take("brr_layout_envelope_new"),
    brr_layout_envelope_size: take("brr_layout_envelope_size"),
    brr_layout_envelope_check: take("brr_layout_envelope_check"),
    brr_layout_envelope_resume: take("brr_layout_envelope_resume"),
    brr_layout_envelope_outline: take("brr_layout_envelope_outline"),
    brr_layout_envelope_outline_routes: take("brr_layout_envelope_outline_routes"),
    brr_layout_envelope_drop: take("brr_layout_envelope_drop"),
    brr_layout_volumes_new: take("brr_layout_volumes_new"),
    brr_layout_volumes_drop: take("brr_layout_volumes_drop"),
    brr_layout_volumes_load: take("brr_layout_volumes_load"),
    brr_layout_volumes_unload: take("brr_layout_volumes_unload"),
    brr_layout_volumes_body: take("brr_layout_volumes_body"),
    brr_layout_slanted_body: take("brr_layout_slanted_body"),
    brr_layout_slanted_seat: take("brr_layout_slanted_seat"),
    brr_layout_slanted_model: take("brr_layout_slanted_model"),
    brr_layout_slanted_joints: take("brr_layout_slanted_joints"),
    brr_layout_slanted_settle: take("brr_layout_slanted_settle"),
    brr_layout_volumes_body_unload: take("brr_layout_volumes_body_unload"),
    brr_layout_volumes_item: take("brr_layout_volumes_item"),
    brr_layout_volumes_add: take("brr_layout_volumes_add"),
    brr_layout_volumes_recheck: take("brr_layout_volumes_recheck"),
    brr_layout_volumes_remove: take("brr_layout_volumes_remove"),
    brr_layout_volumes_footprints_meet: take("brr_layout_volumes_footprints_meet"),
    brr_layout_volumes_clear: take("brr_layout_volumes_clear"),
    brr_layout_tile_align: take("brr_layout_tile_align"),
    brr_layout_volumes_withhold: take("brr_layout_volumes_withhold"),
    brr_layout_volumes_resting_on: take("brr_layout_volumes_resting_on"),
    brr_layout_volumes_standing_cell: take("brr_layout_volumes_standing_cell"),
    brr_layout_solver_new: take("brr_layout_solver_new"),
    brr_layout_solver_reach: take("brr_layout_solver_reach"),
    brr_layout_solver_load: take("brr_layout_solver_load"),
    brr_layout_solver_load_rotated: take("brr_layout_solver_load_rotated"),
    brr_layout_solver_unload: take("brr_layout_solver_unload"),
    brr_layout_solver_pin: take("brr_layout_solver_pin"),
    brr_layout_solver_insert: take("brr_layout_solver_insert"),
    brr_layout_solver_remove: take("brr_layout_solver_remove"),
    brr_layout_solver_clear: take("brr_layout_solver_clear"),
    brr_layout_solver_withdraw: take("brr_layout_solver_withdraw"),
    brr_layout_solver_withdrawn: take("brr_layout_solver_withdrawn"),
    brr_layout_solver_restore: take("brr_layout_solver_restore"),
    brr_layout_solver_revision: take("brr_layout_solver_revision"),
    brr_layout_solver_box_seat: take("brr_layout_solver_box_seat"),
    brr_layout_solver_votes: take("brr_layout_solver_votes"),
    brr_layout_solver_reaching: take("brr_layout_solver_reaching"),
    brr_layout_solver_stranded: take("brr_layout_solver_stranded"),
    brr_layout_solver_holding: take("brr_layout_solver_holding"),
    brr_layout_solver_mates: take("brr_layout_solver_mates"),
    brr_layout_solver_joins: take("brr_layout_solver_joins"),
    brr_layout_solver_seam: take("brr_layout_solver_seam"),
    brr_layout_solver_propose: take("brr_layout_solver_propose"),
    brr_layout_solver_rank: take("brr_layout_solver_rank"),
    brr_layout_solver_propose_from: take("brr_layout_solver_propose_from"),
    brr_layout_rest_new: take("brr_layout_rest_new"),
    brr_layout_rest_drop: take("brr_layout_rest_drop"),
    brr_layout_rest_load: take("brr_layout_rest_load"),
    brr_layout_rest_unload: take("brr_layout_rest_unload"),
    brr_layout_rest_insert: take("brr_layout_rest_insert"),
    brr_layout_rest_remove: take("brr_layout_rest_remove"),
    brr_layout_rest_clear: take("brr_layout_rest_clear"),
    brr_layout_rest_query: take("brr_layout_rest_query"),
    brr_layout_rest_levels: take("brr_layout_rest_levels"),
    brr_layout_support_set: take("brr_layout_support_set"),
    brr_layout_support_remove: take("brr_layout_support_remove"),
    brr_layout_support_clear: take("brr_layout_support_clear"),
    brr_layout_support_holdees: take("brr_layout_support_holdees"),
    brr_layout_support_settle: take("brr_layout_support_settle"),
    brr_layout_edits: take("brr_layout_edits"),
    brr_layout_cover: take("brr_layout_cover"),
    brr_layout_network_clear: take("brr_layout_network_clear"),
    brr_layout_network_insert: take("brr_layout_network_insert"),
    brr_layout_network_insert_owned: take("brr_layout_network_insert_owned"),
    brr_layout_network_remove: take("brr_layout_network_remove"),
    brr_layout_network_remove_owner: take("brr_layout_network_remove_owner"),
    brr_layout_network_hold: take("brr_layout_network_hold"),
    brr_layout_network_propose: take("brr_layout_network_propose"),
    brr_layout_network_count: take("brr_layout_network_count"),
    brr_layout_network_mates: take("brr_layout_network_mates"),
    brr_layout_network_joins_part: take("brr_layout_network_joins_part"),
    brr_layout_network_open_ends: take("brr_layout_network_open_ends"),
    brr_layout_network_partner: take("brr_layout_network_partner"),
    brr_layout_network_point: take("brr_layout_network_point"),
    brr_layout_network_joins: take("brr_layout_network_joins"),
    brr_layout_network_members: take("brr_layout_network_members"),
    brr_layout_network_among: take("brr_layout_network_among"),
    brr_layout_network_seat_model: take("brr_layout_network_seat_model"),
    brr_layout_network_seat: take("brr_layout_network_seat"),
    brr_layout_kind: take("brr_layout_kind"),
    brr_layout_lattice: take("brr_layout_lattice"),
    brr_layout_place: take("brr_layout_place"),
    brr_layout_unplace: take("brr_layout_unplace"),
    brr_layout_clear: take("brr_layout_clear"),
    brr_layout_changes_hold: take("brr_layout_changes_hold"),
    brr_layout_changes_release: take("brr_layout_changes_release"),
    brr_layout_changes_compare: take("brr_layout_changes_compare"),
    brr_layout_changes_out: take("brr_layout_changes_out"),
    brr_layout_hold: take("brr_layout_hold"),
    brr_layout_release: take("brr_layout_release"),
    brr_layout_snap: take("brr_layout_snap"),
    brr_layout_snap_joins: take("brr_layout_snap_joins"),
    brr_layout_candidates: take("brr_layout_candidates"),
    brr_layout_solids_reset: take("brr_layout_solids_reset"),
    brr_layout_part_solid: take("brr_layout_part_solid"),
    brr_layout_solids_cross: take("brr_layout_solids_cross"),
    brr_layout_roads_new: take("brr_layout_roads_new"),
    brr_layout_roads_drop: take("brr_layout_roads_drop"),
    brr_layout_roads_surface: take("brr_layout_roads_surface"),
    brr_layout_roads_parts: take("brr_layout_roads_parts"),
    brr_layout_roads_surface_unload: take("brr_layout_roads_surface_unload"),
    brr_layout_roads_street_sides: take("brr_layout_roads_street_sides"),
    brr_layout_roads_body: take("brr_layout_roads_body"),
    brr_layout_roads_body_unload: take("brr_layout_roads_body_unload"),
    brr_layout_roads_cells: take("brr_layout_roads_cells"),
    brr_layout_roads_cells_unload: take("brr_layout_roads_cells_unload"),
    brr_layout_roads_place: take("brr_layout_roads_place"),
    brr_layout_roads_unplace: take("brr_layout_roads_unplace"),
    brr_layout_roads_unplace_all: take("brr_layout_roads_unplace_all"),
    brr_layout_roads_add: take("brr_layout_roads_add"),
    brr_layout_roads_remove: take("brr_layout_roads_remove"),
    brr_layout_roads_clear: take("brr_layout_roads_clear"),
    brr_layout_roads_touch: take("brr_layout_roads_touch"),
    brr_layout_roads_report: take("brr_layout_roads_report"),
    brr_layout_roads_view: take("brr_layout_roads_view"),
    brr_layout_roads_view_drop: take("brr_layout_roads_view_drop"),
    brr_layout_roads_fit: take("brr_layout_roads_fit"),
    brr_layout_roads_clean: take("brr_layout_roads_clean"),
    brr_layout_roads_overlap: take("brr_layout_roads_overlap"),
    brr_layout_roads_describe: take("brr_layout_roads_describe"),
    brr_layout_roads_snaps: take("brr_layout_roads_snaps"),
    brr_layout_roads_resting: take("brr_layout_roads_resting"),
    brr_layout_roads_lift: take("brr_layout_roads_lift"),
    brr_layout_roads_refill: take("brr_layout_roads_refill"),
    brr_layout_tiling_fill: take("brr_layout_tiling_fill"),
    brr_layout_check: take("brr_layout_check"),
    brr_layout_search_new: take("brr_layout_search_new"),
    brr_layout_search_drop: take("brr_layout_search_drop"),
    brr_layout_search_aim: take("brr_layout_search_aim"),
    brr_layout_search_advance: take("brr_layout_search_advance"),
    brr_layout_model: take("brr_layout_model"),
  };
  return exports;
}

export interface LayoutPluginInfo {
  readonly id: string;
  readonly format: number;
}

export interface FaceColumns {
  readonly count: number;
  readonly shape: ArrayLike<number>;
  readonly gender: ArrayLike<number>;
  readonly origin: ArrayLike<number>;
  readonly axis: ArrayLike<number>;
  readonly kept?: number;
  readonly kernel?: LayoutKernel | null;
}

export interface KernelShapes extends TwinProfiles {
  readonly count: number;
  caps(shape: number): number;
  slides(shape: number): boolean;
  firstSection(shape: number): number;
  sectionCount(shape: number): number;
  groupName(shape: number): string;
  internedCode(section: number): number;
  internedSize(section: number): number;
  span(section: number): number;
}

const TWIN_PROFILE_WORDS = 7;
const twinBits = new DataView(new ArrayBuffer(8));

function twinDouble(rows: Int32Array, at: number): number {
  twinBits.setInt32(0, rows[at] ?? 0, true);
  twinBits.setInt32(4, rows[at + 1] ?? 0, true);
  return twinBits.getFloat64(0, true);
}

function readTwinProfiles(shapes: KernelShapes, first: number, rows: Int32Array): void {
  if (!shapes.twin) return;
  for (let k = 0; k < shapes.count - first; k++) {
    const at = k * TWIN_PROFILE_WORDS;
    const head = rows[at] ?? 0;
    const directionless = (head & 1) === 1;
    const role = (head & 2) !== 0 ? (head >>> 8) & 0xff : -1;
    const family = directionless ? `${rows[at + 6] ?? 0}:${rows[at + 5] ?? 0}` : "";
    shapes.twin(first + k, role, twinDouble(rows, at + 1), twinDouble(rows, at + 3), family);
  }
}

export interface StagedShapeCounts {
  readonly shapes: number;
  readonly sections: number;
  readonly groupUnits: number;
}

export function stagedFaceCount(faces: FaceColumns): number {
  let kept = 0;
  for (let i = 0; i < faces.count; i++) if ((faces.axis[i] ?? FREE_AXIS) !== FREE_AXIS) kept++;
  return kept;
}

export function stageFaces(faces: FaceColumns, words: Uint32Array, from: number): void {
  let at = from;
  for (let i = 0; i < faces.count; i++) {
    const axis = faces.axis[i] ?? FREE_AXIS;
    if (axis === FREE_AXIS) continue;
    const origin = i * ORIGIN_INTS;
    words[at] = i;
    words[at + 1] = faces.shape[i] ?? 0;
    words[at + 2] = faces.gender[i] ?? 0;
    words[at + 3] = axis >= AXIS_CODES ? axis - AXIS_CODES : axis;
    words[at + 4] = faces.origin[origin] ?? 0;
    words[at + 5] = faces.origin[origin + 1] ?? 0;
    words[at + 6] = faces.origin[origin + 2] ?? 0;
    at += STAGED_FACE_WORDS;
  }
}

export type StagedShapes = Pick<
  KernelShapes,
  | "count"
  | "caps"
  | "slides"
  | "firstSection"
  | "sectionCount"
  | "groupName"
  | "internedCode"
  | "internedSize"
  | "span"
>;

export function stagedShapeCounts(shapes: StagedShapes, first: number): StagedShapeCounts {
  let sections = 0;
  let groupUnits = 0;
  for (let s = first; s < shapes.count; s++) {
    sections += shapes.sectionCount(s);
    groupUnits += shapes.groupName(s).length;
  }
  return { shapes: shapes.count - first, sections, groupUnits };
}

function hasUnmodelledSection(shapes: KernelShapes): boolean {
  for (let s = 0; s < shapes.count; s++) {
    const end = shapes.firstSection(s) + shapes.sectionCount(s);
    for (let section = shapes.firstSection(s); section < end; section++) {
      if (shapes.internedCode(section) > LAST_SECTION_CODE) return true;
    }
  }
  return false;
}

export function stagedShapeWords(counts: StagedShapeCounts): number {
  return counts.shapes * STAGED_SHAPE_WORDS + counts.sections + counts.groupUnits;
}

export function stageShapes(
  shapes: StagedShapes,
  first: number,
  counts: StagedShapeCounts,
  words: Uint32Array,
  wordsFrom: number,
  floats: Float64Array,
  floatsFrom: number,
): void {
  let head = wordsFrom;
  let code = head + counts.shapes * STAGED_SHAPE_WORDS;
  let unit = code + counts.sections;
  let float = floatsFrom;
  for (let s = first; s < shapes.count; s++) {
    const group = shapes.groupName(s);
    const firstSection = shapes.firstSection(s);
    const sectionEnd = firstSection + shapes.sectionCount(s);
    words[head++] = shapes.caps(s);
    words[head++] = shapes.slides(s) ? 1 : 0;
    words[head++] = sectionEnd - firstSection;
    words[head++] = group.length;
    for (let k = 0; k < group.length; k++) words[unit++] = group.charCodeAt(k);
    for (let section = firstSection; section < sectionEnd; section++) {
      words[code++] = shapes.internedCode(section);
      floats[float++] = shapes.internedSize(section);
      floats[float++] = shapes.span(section);
    }
  }
}

export interface KernelTablePart {
  readonly count: number;
  readonly shape: ArrayLike<number>;
  readonly gender: ArrayLike<number>;
  readonly source: ArrayLike<number>;
  readonly status: ArrayLike<number>;
  readonly axis: ArrayLike<number>;
  readonly origin: ArrayLike<number>;
  readonly originFree: ArrayLike<number>;
  readonly axisFree: ArrayLike<number>;
  readonly piece: ArrayLike<number>;
}

export interface KernelTableInstances {
  readonly count: number;
  readonly partIndex: ArrayLike<number>;
  readonly matrices: Float64Array;
  readonly submodels?: {
    readonly count: number;
    readonly parent: ArrayLike<number>;
    readonly matrices: Float64Array;
    readonly ofPart: ArrayLike<number>;
  };
}

export interface StagedModelTable {
  readonly words: Uint32Array;
  readonly floats: Float64Array;
  readonly shapes: StagedShapeCounts;
  readonly parts: number;
  readonly faces: number;
  readonly instances: number;
  readonly submodels: number;
  readonly jobs?: ReadonlyArray<ModelJob>;
}

export interface KernelModelTable {
  readonly count: number;
  readonly instance: Uint32Array;
  readonly connector: Uint32Array;
  readonly axis: Int8Array;
  readonly origin: Int32Array;
  readonly instanceStart: Int32Array;
  readonly clipRow: Uint32Array;
  readonly clipFrom: Int32Array;
  readonly clipTo: Int32Array;
  readonly clipCloses: Uint8Array;
  readonly maleInstance: Uint32Array;
  readonly femaleInstance: Uint32Array;
  readonly maleConnector: Uint32Array;
  readonly femaleConnector: Uint32Array;
  readonly matePass: Uint8Array;
  readonly mateAxis: Int8Array;
  readonly mateOffset: Int32Array;
  readonly offLattice: number;
  readonly instancesWithoutConnectors: number;
}

export const MODEL_TABLE_CLIP_TO_END = 0x7fffffff;
const TABLE_FACE_WORDS = 7;
const TABLE_FACE_FLOATS = 6;
const TABLE_HEADER_WORDS = 5;
const TABLE_ROW_WORDS = 6;
const TABLE_CLIP_WORDS = 4;
const TABLE_MATE_WORDS = 7;
const TABLE_TRANSFORM_FLOATS = 12;
const NO_TABLE_PART = 0xffffffff;

function listedShapes(shapes: KernelShapes, ids: ReadonlyArray<number>): StagedShapes {
  const id = (s: number): number => ids[s] ?? 0;
  return {
    count: ids.length,
    caps: (s) => shapes.caps(id(s)),
    slides: (s) => shapes.slides(id(s)),
    firstSection: (s) => shapes.firstSection(id(s)),
    sectionCount: (s) => shapes.sectionCount(id(s)),
    groupName: (s) => shapes.groupName(id(s)),
    internedCode: (section) => shapes.internedCode(section),
    internedSize: (section) => shapes.internedSize(section),
    span: (section) => shapes.span(section),
  };
}

export function stageModelTable(
  parts: ReadonlyArray<KernelTablePart | null>,
  instances: KernelTableInstances,
  shapes: KernelShapes,
): StagedModelTable {
  const slots = new Map<number, number>();
  const staged: KernelTablePart[] = [];
  const shapeSlots = new Map<number, number>();
  let faces = 0;
  for (let i = 0; i < instances.count; i++) {
    const index = instances.partIndex[i] ?? -1;
    const part = parts[index];
    if (part === undefined) {
      throw new RangeError(`instance ${i} names part ${index}, outside the table`);
    }
    if (part === null || slots.has(index)) continue;
    slots.set(index, staged.length);
    staged.push(part);
    faces += part.count;
    for (let c = 0; c < part.count; c++) {
      const shape = part.shape[c] ?? 0;
      if (!shapeSlots.has(shape)) shapeSlots.set(shape, shapeSlots.size);
    }
  }
  const matrixFloats = instances.count * TABLE_TRANSFORM_FLOATS;
  if (instances.matrices.length < matrixFloats) {
    throw new RangeError(
      `${instances.count} instances need ${TABLE_TRANSFORM_FLOATS} matrix doubles each`,
    );
  }
  const nested = instances.submodels?.count ? instances.submodels : null;
  const submodels = nested?.count ?? 0;
  if (nested && nested.matrices.length < submodels * TABLE_TRANSFORM_FLOATS) {
    throw new RangeError(
      `${submodels} sub-model instances need ${TABLE_TRANSFORM_FLOATS} matrix doubles each`,
    );
  }
  const listed = listedShapes(shapes, [...shapeSlots.keys()]);
  const counts = stagedShapeCounts(listed, 0);
  const shapeWords = stagedShapeWords(counts);
  const words = new Uint32Array(
    shapeWords +
      staged.length +
      1 +
      faces * TABLE_FACE_WORDS +
      instances.count +
      submodels +
      (nested ? instances.count : 0),
  );
  const ints = new Int32Array(words.buffer);
  const floats = new Float64Array(
    counts.sections * STAGED_SECTION_FLOATS +
      faces * TABLE_FACE_FLOATS +
      matrixFloats +
      submodels * TABLE_TRANSFORM_FLOATS,
  );
  stageShapes(listed, 0, counts, words, 0, floats, 0);
  let w = shapeWords;
  let f = counts.sections * STAGED_SECTION_FLOATS;
  let start = 0;
  for (const part of staged) {
    words[w++] = start;
    start += part.count;
  }
  words[w++] = start;
  for (const part of staged) {
    for (let c = 0; c < part.count; c++) {
      words[w++] = shapeSlots.get(part.shape[c] ?? 0) ?? 0;
      words[w++] = part.gender[c] ?? 0;
      ints[w++] = part.axis[c] ?? FREE_AXIS;
      for (let k = 0; k < ORIGIN_INTS; k++) ints[w++] = part.origin[c * ORIGIN_INTS + k] ?? 0;
      words[w++] = part.piece[c] ?? 0;
      for (let k = 0; k < ORIGIN_INTS; k++) floats[f++] = part.originFree[c * ORIGIN_INTS + k] ?? 0;
      for (let k = 0; k < ORIGIN_INTS; k++) floats[f++] = part.axisFree[c * ORIGIN_INTS + k] ?? 0;
    }
  }
  for (let i = 0; i < instances.count; i++) {
    words[w++] = slots.get(instances.partIndex[i] ?? -1) ?? NO_TABLE_PART;
  }
  floats.set(instances.matrices.subarray(0, matrixFloats), f);
  if (nested) {
    for (let n = 0; n < submodels; n++) ints[w++] = nested.parent[n] ?? 0;
    for (let i = 0; i < instances.count; i++) ints[w++] = nested.ofPart[i] ?? 0;
    floats.set(nested.matrices.subarray(0, submodels * TABLE_TRANSFORM_FLOATS), f + matrixFloats);
  }
  return {
    words,
    floats,
    shapes: counts,
    parts: staged.length,
    faces,
    instances: instances.count,
    submodels,
  };
}

function modelTableWords(out: Uint32Array, at: number, instances: number): number {
  const rows = out[at] ?? 0;
  const clips = out[at + 1] ?? 0;
  const mates = out[at + 2] ?? 0;
  return (
    TABLE_HEADER_WORDS +
    rows * TABLE_ROW_WORDS +
    instances +
    1 +
    clips * TABLE_CLIP_WORDS +
    mates * TABLE_MATE_WORDS
  );
}

function packModelJobs(table: Uint32Array, results: ReadonlyArray<ModelJobResult>): Uint32Array {
  let length = table.length + 1;
  for (const result of results) length += 2 + result.out.length;
  const packed = new Uint32Array(length);
  packed.set(table);
  let at = table.length;
  packed[at++] = results.length;
  for (const result of results) {
    packed[at++] = result.status >>> 0;
    packed[at++] = result.out.length;
    packed.set(result.out, at);
    at += result.out.length;
  }
  return packed;
}

export function readModelJobs(out: Uint32Array, instances: number): ModelJobResult[] {
  let at = modelTableWords(out, 0, instances);
  const count = out[at++] ?? 0;
  const results: ModelJobResult[] = [];
  for (let k = 0; k < count; k++) {
    const status = out[at++] ?? 0;
    const length = out[at++] ?? 0;
    results.push({ status, out: out.slice(at, at + length) });
    at += length;
  }
  return results;
}

export function readModelTable(out: Uint32Array, instances: number): KernelModelTable {
  const ints = new Int32Array(out.buffer, out.byteOffset, out.length);
  const count = out[0] ?? 0;
  const clips = out[1] ?? 0;
  const mates = out[2] ?? 0;
  const instance = new Uint32Array(count);
  const connector = new Uint32Array(count);
  const axis = new Int8Array(count);
  const origin = new Int32Array(count * ORIGIN_INTS);
  let w = TABLE_HEADER_WORDS;
  for (let r = 0; r < count; r++) {
    instance[r] = out[w++] ?? 0;
    connector[r] = out[w++] ?? 0;
    axis[r] = ints[w++] ?? FREE_AXIS;
    for (let k = 0; k < ORIGIN_INTS; k++) origin[r * ORIGIN_INTS + k] = ints[w++] ?? 0;
  }
  const instanceStart = Int32Array.from(ints.subarray(w, w + instances + 1));
  w += instances + 1;
  const clipRow = new Uint32Array(clips);
  const clipFrom = new Int32Array(clips);
  const clipTo = new Int32Array(clips);
  const clipCloses = new Uint8Array(clips);
  for (let k = 0; k < clips; k++) {
    clipRow[k] = out[w++] ?? 0;
    clipFrom[k] = ints[w++] ?? 0;
    clipTo[k] = ints[w++] ?? 0;
    clipCloses[k] = out[w++] ?? 0;
  }
  const maleInstance = new Uint32Array(mates);
  const femaleInstance = new Uint32Array(mates);
  const maleConnector = new Uint32Array(mates);
  const femaleConnector = new Uint32Array(mates);
  const matePass = new Uint8Array(mates);
  const mateAxis = new Int8Array(mates);
  const mateOffset = new Int32Array(mates);
  for (let k = 0; k < mates; k++) {
    maleInstance[k] = out[w++] ?? 0;
    femaleInstance[k] = out[w++] ?? 0;
    maleConnector[k] = out[w++] ?? 0;
    femaleConnector[k] = out[w++] ?? 0;
    matePass[k] = out[w++] ?? 0;
    mateAxis[k] = ints[w++] ?? FREE_AXIS;
    mateOffset[k] = ints[w++] ?? 0;
  }
  return {
    count,
    instance,
    connector,
    axis,
    origin,
    instanceStart,
    clipRow,
    clipFrom,
    clipTo,
    clipCloses,
    maleInstance,
    femaleInstance,
    maleConnector,
    femaleConnector,
    matePass,
    mateAxis,
    mateOffset,
    offLattice: out[3] ?? 0,
    instancesWithoutConnectors: out[4] ?? 0,
  };
}

export type PartLoad =
  | { readonly kind: "loaded"; readonly faces: number }
  | { readonly kind: "refused"; readonly code: number }
  | { readonly kind: "already-loaded" };

export type Placing = "placed" | "unknown-part" | "placed-twice";

export type SolverFamily = "studs" | "sparse";

export const SOLVER_FAMILIES: ReadonlyArray<SolverFamily> = ["studs", "sparse"];

export const TRACK_FAMILY = SOLVER_FAMILIES.length;

export interface KernelProposalProgress {
  finder: number;
  turn: number;
  cell: number;
  slot: number;
  resumed: boolean;
  revision: number;
}

export interface KernelConnectorColumns {
  readonly count: number;
  readonly origin: Int32Array;
  readonly axis: Int8Array;
  readonly gender: Uint8Array;
  readonly source: Uint8Array;
  readonly status: Uint8Array;
  readonly instance: Uint32Array;
  readonly shape: Uint16Array;
  readonly instanceStart: Int32Array;
  readonly transient: boolean;
  readonly trackHeading?: object;
}

export type KernelWithdrawn<T> = readonly [
  number,
  { readonly model: T; readonly pose: KernelPose },
];

export interface KernelKeyOf<T> {
  keyOf(model: T): number;
}

export interface KernelCandidates {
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

const SURFACES_MARK = 0x53555246;

interface VolumeSurfaces {
  readonly surfaces?: {
    readonly vertices: Float32Array;
    readonly indices: Uint32Array;
    readonly meshes: Uint32Array;
    readonly instanceMesh: Uint32Array;
    readonly instanceMatrix: Float32Array;
    readonly width: number;
  };
}

export interface BodyStaging {
  readonly boxes: { readonly boxes: Int32Array };
  readonly technic: {
    readonly count: number;
    readonly itemOfInstance: ArrayLike<number>;
    readonly kind: ArrayLike<number>;
    readonly box: ArrayLike<number>;
    readonly featureStart: ArrayLike<number>;
    readonly axis: ArrayLike<number>;
    readonly atU: ArrayLike<number>;
    readonly atV: ArrayLike<number>;
    readonly from: ArrayLike<number>;
    readonly bins: ArrayLike<number>;
    readonly radiusStart: ArrayLike<number>;
    readonly radii: ArrayLike<number>;
  };
  readonly studs: {
    readonly count: number;
    readonly instance: ArrayLike<number>;
    readonly solid: Int32Array;
    readonly axis: ArrayLike<number>;
    readonly lineStart: Int32Array;
    readonly lineConnector: Int32Array;
    readonly model: {
      readonly count: number;
      readonly origin: ArrayLike<number>;
      readonly axis: ArrayLike<number>;
      readonly gender: ArrayLike<number>;
      readonly shape: ArrayLike<number>;
    };
  };
}

export interface VolumeStaging {
  readonly count: number;
  readonly cellX: ArrayLike<number>;
  readonly cellZ: ArrayLike<number>;
  readonly bottomLdu: ArrayLike<number>;
  readonly topLdu: ArrayLike<number>;
  readonly partsAt: ArrayLike<number>;
  readonly turn: number;
  readonly sixteenthsUp: number;
  readonly parts: {
    readonly start: ArrayLike<number>;
    readonly instance: ArrayLike<number>;
    readonly cellBox: ArrayLike<number>;
    readonly heightBox: ArrayLike<number>;
  };
}

const STAGED_BOX_INTS = 6;
const STAGED_FEATURE_WORDS = 6;
const STAGED_CONNECTOR_WORDS = 6;
const STAGED_BODY_HEADER_WORDS = 8;
const STAGED_COORDINATES = 3;

export function stagedBodyWords(body: BodyStaging): Uint32Array {
  const { boxes, technic, studs } = body;
  const model = studs.model;
  const instances = boxes.boxes.length / STAGED_BOX_INTS;
  const lines = studs.lineConnector.length;
  const technicSize =
    technic.itemOfInstance.length +
    technic.count +
    technic.count * STAGED_BOX_INTS +
    technic.count +
    1 +
    technic.axis.length * STAGED_FEATURE_WORDS +
    technic.radii.length;
  const words = new Uint32Array(
    STAGED_BODY_HEADER_WORDS +
      boxes.boxes.length +
      technicSize +
      studs.count * (2 + STAGED_BOX_INTS) +
      studs.count +
      1 +
      lines +
      model.count * STAGED_CONNECTOR_WORDS,
  );
  let at = 0;
  for (const count of [
    instances,
    technic.count,
    technic.axis.length,
    technic.radii.length,
    technic.itemOfInstance.length,
    studs.count,
    lines,
    model.count,
  ]) {
    words[at++] = count;
  }
  words.set(boxes.boxes, at);
  at += boxes.boxes.length;
  for (let i = 0; i < technic.itemOfInstance.length; i++) {
    words[at++] = technic.itemOfInstance[i] ?? 0;
  }
  for (let item = 0; item < technic.count; item++) words[at++] = technic.kind[item] ?? 0;
  for (let k = 0; k < technic.count * STAGED_BOX_INTS; k++) {
    words[at++] = (technic.box[k] ?? 0) * SIXTEENTHS_PER_LDU;
  }
  for (let item = 0; item <= technic.count; item++) words[at++] = technic.featureStart[item] ?? 0;
  for (let f = 0; f < technic.axis.length; f++) {
    words[at++] = technic.axis[f] ?? 0;
    words[at++] = technic.atU[f] ?? 0;
    words[at++] = technic.atV[f] ?? 0;
    words[at++] = technic.from[f] ?? 0;
    words[at++] = technic.bins[f] ?? 0;
    words[at++] = technic.radiusStart[f] ?? 0;
  }
  for (let r = 0; r < technic.radii.length; r++) words[at++] = technic.radii[r] ?? 0;
  for (let s = 0; s < studs.count; s++) words[at++] = studs.instance[s] ?? 0;
  words.set(studs.solid.subarray(0, studs.count * STAGED_BOX_INTS), at);
  at += studs.count * STAGED_BOX_INTS;
  for (let s = 0; s < studs.count; s++) words[at++] = studs.axis[s] ?? 0;
  words.set(studs.lineStart.subarray(0, studs.count + 1), at);
  at += studs.count + 1;
  words.set(studs.lineConnector, at);
  at += lines;
  for (let c = 0; c < model.count; c++) {
    words[at++] = model.origin[c * STAGED_COORDINATES] ?? 0;
    words[at++] = model.origin[c * STAGED_COORDINATES + 1] ?? 0;
    words[at++] = model.origin[c * STAGED_COORDINATES + 2] ?? 0;
    words[at++] = model.axis[c] ?? 0;
    words[at++] = model.gender[c] ?? 0;
    words[at++] = model.shape[c] ?? 0;
  }
  return words;
}

export function stagedVolumeWords(local: VolumeStaging): {
  readonly words: Uint32Array;
  readonly shape: KernelVolumesShape;
} {
  const parts = local.parts;
  const groups = parts.start.length - 1;
  const entries = parts.instance.length;
  const words = new Uint32Array(
    local.count * VOLUME_CELL_WORDS + groups + 1 + entries + entries * 4 + entries * 2,
  );
  let at = 0;
  for (let c = 0; c < local.count; c++) {
    words[at++] = local.cellX[c] ?? 0;
    words[at++] = local.cellZ[c] ?? 0;
    words[at++] = local.bottomLdu[c] ?? 0;
    words[at++] = local.topLdu[c] ?? 0;
    words[at++] = local.partsAt[c] ?? 0;
  }
  for (let g = 0; g <= groups; g++) words[at++] = parts.start[g] ?? 0;
  for (let e = 0; e < entries; e++) words[at++] = parts.instance[e] ?? 0;
  for (let e = 0; e < entries * 4; e++) words[at++] = parts.cellBox[e] ?? 0;
  for (let e = 0; e < entries * 2; e++) words[at++] = parts.heightBox[e] ?? 0;
  return {
    words,
    shape: {
      cells: local.count,
      groups,
      entries,
      turn: local.turn,
      sixteenthsUp: local.sixteenthsUp,
      parts,
    },
  };
}

export interface RestStaging extends VolumeStaging {
  readonly road: {
    readonly road: ArrayLike<number>;
    readonly studSixteenths: ArrayLike<number>;
    readonly topSixteenths: ArrayLike<number>;
    readonly minX: number;
    readonly minZ: number;
    readonly columns: number;
  } | null;
}

const STAGED_NO_STUD = -0x4000_0000;
const STAGED_CELL_BOX_INTS = 4;
const STAGED_HEIGHT_BOX_INTS = 2;

export function stagedRestWords(model: RestStaging): {
  readonly words: Uint32Array;
  readonly tops: number;
  readonly blocks: number;
} {
  const { road, parts } = model;
  let tops = 0;
  if (road) {
    for (let cell = 0; cell < road.road.length; cell++) {
      if (road.road[cell] === 1 && road.studSixteenths[cell] === STAGED_NO_STUD) tops++;
    }
  }
  let blocks = 0;
  for (let c = 0; c < model.count; c++) {
    const at = model.partsAt[c] ?? VOLUMES_NO_OVERLAP;
    if (at === VOLUMES_NO_OVERLAP) continue;
    blocks += (parts.start[at + 1] ?? 0) - (parts.start[at] ?? 0);
  }
  const ints = new Int32Array(tops * REST_TOP_WORDS + blocks * REST_BLOCK_WORDS);
  let at = 0;
  if (road) {
    const cellX0 = road.minX / STUD_LDU;
    const cellZ0 = road.minZ / STUD_LDU;
    for (let cell = 0; cell < road.road.length; cell++) {
      if (road.road[cell] !== 1 || road.studSixteenths[cell] !== STAGED_NO_STUD) continue;
      ints[at++] = cellX0 + (cell % road.columns);
      ints[at++] = cellZ0 + Math.floor(cell / road.columns);
      ints[at++] = road.topSixteenths[cell] ?? 0;
    }
  }
  for (let c = 0; c < model.count; c++) {
    const partsAt = model.partsAt[c] ?? VOLUMES_NO_OVERLAP;
    if (partsAt === VOLUMES_NO_OVERLAP) continue;
    for (let h = parts.start[partsAt] ?? 0; h < (parts.start[partsAt + 1] ?? 0); h++) {
      ints[at++] = model.cellX[c] ?? 0;
      ints[at++] = model.cellZ[c] ?? 0;
      for (let k = 0; k < STAGED_CELL_BOX_INTS; k++) {
        ints[at++] = parts.cellBox[h * STAGED_CELL_BOX_INTS + k] ?? 0;
      }
      for (let k = 0; k < STAGED_HEIGHT_BOX_INTS; k++) {
        ints[at++] = (parts.heightBox[h * STAGED_HEIGHT_BOX_INTS + k] ?? 0) + model.sixteenthsUp;
      }
    }
  }
  return { words: new Uint32Array(ints.buffer), tops, blocks };
}

export interface KernelVolumesShape {
  readonly cells: number;
  readonly groups: number;
  readonly entries: number;
  readonly turn: number;
  readonly sixteenthsUp: number;
  readonly parts?: object;
}

const SURFACE_TAILS = new WeakMap<object, Uint32Array>();
const NO_TAIL = new Uint32Array(0);

function surfaceTail(carrier: object | undefined): Uint32Array {
  if (!carrier) return NO_TAIL;
  const known = SURFACE_TAILS.get(carrier);
  if (known) return known;
  const shared = (carrier as VolumeSurfaces).surfaces;
  if (
    !shared ||
    shared.meshes.length === 0 ||
    shared.instanceMesh.length === 0 ||
    shared.width <= 0
  ) {
    SURFACE_TAILS.set(carrier, NO_TAIL);
    return NO_TAIL;
  }
  const { vertices, indices, meshes, instanceMesh, instanceMatrix } = shared;
  const words = new Uint32Array(
    6 +
      vertices.length +
      indices.length +
      meshes.length +
      instanceMesh.length +
      instanceMatrix.length,
  );
  const floats = new Float32Array(words.buffer);
  words[0] = SURFACES_MARK;
  words[1] = shared.width;
  words[2] = vertices.length;
  words[3] = indices.length;
  words[4] = meshes.length;
  words[5] = instanceMesh.length;
  let at = 6;
  floats.set(vertices, at);
  at += vertices.length;
  words.set(indices, at);
  at += indices.length;
  words.set(meshes, at);
  at += meshes.length;
  words.set(instanceMesh, at);
  at += instanceMesh.length;
  floats.set(instanceMatrix, at);
  SURFACE_TAILS.set(carrier, words);
  return words;
}

export interface KernelSnapWindow extends KernelPose {
  readonly turns: number;
  readonly cells: number;
  readonly plates: number;
}

export const SEAM_WORDS = 8;
const SEAM_OWNER = 0;
const SEAM_MET = 1;
const SEAM_PLACES = 2;
const SEAM_JOINED = 3;
const SEAM_MISSED = 4;
const SEAM_ALONG = 5;
const SEAM_ASIDE = 6;
const SEAM_PLATES = 7;
const SEAM_MISSED_COUNT = 0x7fffffff;

export class KernelSeam {
  count = 0;
  owner = new Uint32Array(0);
  met = new Int32Array(0);
  places = new Int32Array(0);
  endsJoined = new Int32Array(0);
  endsMissed = new Int32Array(0);
  missPinned = new Uint8Array(0);
  missAlongLdu = new Int32Array(0);
  missAsideLdu = new Int32Array(0);
  missPlates = new Int32Array(0);

  read(rows: Int32Array, count: number): void {
    if (this.owner.length < count) this.grow(count * 2);
    for (let k = 0; k < count; k++) {
      const at = k * SEAM_WORDS;
      this.owner[k] = rows[at + SEAM_OWNER] ?? 0;
      this.met[k] = rows[at + SEAM_MET] ?? 0;
      this.places[k] = rows[at + SEAM_PLACES] ?? 0;
      this.endsJoined[k] = rows[at + SEAM_JOINED] ?? 0;
      const missed = rows[at + SEAM_MISSED] ?? 0;
      this.endsMissed[k] = missed & SEAM_MISSED_COUNT;
      this.missPinned[k] = missed < 0 ? 1 : 0;
      this.missAlongLdu[k] = rows[at + SEAM_ALONG] ?? 0;
      this.missAsideLdu[k] = rows[at + SEAM_ASIDE] ?? 0;
      this.missPlates[k] = rows[at + SEAM_PLATES] ?? 0;
    }
    this.count = count;
  }

  private grow(capacity: number): void {
    this.owner = new Uint32Array(capacity);
    this.met = new Int32Array(capacity);
    this.places = new Int32Array(capacity);
    this.endsJoined = new Int32Array(capacity);
    this.endsMissed = new Int32Array(capacity);
    this.missPinned = new Uint8Array(capacity);
    this.missAlongLdu = new Int32Array(capacity);
    this.missAsideLdu = new Int32Array(capacity);
    this.missPlates = new Int32Array(capacity);
  }
}

export interface KernelPose {
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly rot: number;
}

export interface KernelHeldPart {
  readonly placement: number;
  readonly part: number;
}

export interface KernelHeld extends KernelHeldPart {
  readonly pose: KernelPose;
}

export interface KernelKitFrame {
  readonly delta: ArrayLike<number>;
  readonly turn: number;
  readonly lengthLdu: number;
  readonly boxes: ArrayLike<number>;
  readonly outlines: ReadonlyArray<ArrayLike<number>>;
  readonly move: KernelKitMove;
}

export interface KernelKitMove {
  readonly from: number;
  readonly piece: {
    readonly connectors: ReadonlyArray<{
      readonly position: ArrayLike<bigint>;
      readonly heading: number;
    }>;
  };
}

export interface KernelKit {
  readonly frames: ReadonlyArray<KernelKitFrame>;
  readonly maxStepLdu: number;
  readonly minLengthLdu: number;
  readonly basisX: ArrayLike<number>;
  readonly basisZ: ArrayLike<number>;
}

const DESCENT_CANDIDATES = 3;
const NO_DESCENT_OBSTACLES: ReadonlyArray<boolean> = [];

export interface KernelDescent {
  readonly kit: number;
  readonly plates: number;
  readonly risePerPiece: number;
  readonly heading: number;
  readonly obstacles: ReadonlyArray<boolean> | null;
}

export interface KernelDescentPlan {
  readonly chosen: number;
  readonly loopsAt: ReadonlyArray<number | null>;
  readonly yPlates: Int16Array;
  readonly rises: Int8Array;
}

export interface KernelClosureBegin {
  readonly kit: number;
  readonly clearance: number;
  readonly studlessTops: number;
  readonly startHeading: number;
  readonly originX: number;
  readonly originZ: number;
  readonly finalCoefficients: ArrayLike<number>;
  readonly finalHeading: number;
  readonly startOwner: number;
  readonly goalOwner: number;
  readonly run: ReadonlyArray<number> | null;
  readonly fewestPieces: number;
  readonly withinTurns: ReadonlyArray<ReadonlyArray<number>>;
  readonly asksClearing: boolean;
  readonly arcLeftLdu?: number;
}

export type KernelClosureStatus =
  | "exact"
  | "blocked"
  | "limit"
  | "support"
  | "clearing"
  | "pending";

export interface KernelTrackPose {
  readonly coefficients: ArrayLike<number>;
  readonly heading: number;
}

export type KernelSegment =
  | { readonly kind: "straight"; readonly lengthLdu: number }
  | { readonly kind: "arc"; readonly radiusLdu: number; readonly sweepRadians: number };

export interface KernelRoute {
  readonly start: KernelTrackPose;
  readonly end: KernelTrackPose;
  readonly segments: ReadonlyArray<KernelSegment>;
  readonly railLowLdu: number;
  readonly railHighLdu: number;
  readonly slope: number;
  readonly frameXLdu: number;
  readonly frameZLdu: number;
  readonly owner: number;
}

export interface KernelGuideway {
  readonly routes: ReadonlyArray<KernelRoute>;
  readonly successorStart: ArrayLike<number>;
  readonly successors: ArrayLike<number>;
}

type KernelShift = readonly [number, number, number];

export interface KernelModelFrame {
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly rot: number;
  readonly shift: KernelShift;
}

export interface KernelCoupler {
  readonly instance: ArrayLike<number>;
  readonly faces: FaceColumns;
}

export interface KernelAuthoredVehicle {
  readonly model: number;
  readonly origin: readonly [number, number];
  readonly yaw: number;
  readonly axles: ReadonlyArray<ArrayLike<number>>;
  readonly front: ArrayLike<number>;
  readonly rear: ArrayLike<number>;
  readonly frontCoupler: KernelCoupler | null;
  readonly rearCoupler: KernelCoupler | null;
  readonly contacts: ReadonlyArray<{
    readonly rail: number;
    readonly top: number;
    readonly spread: number;
  }>;
  readonly frontJoint: readonly [number, number, number] | null;
  readonly rearJoint: readonly [number, number, number] | null;
  readonly wheels: ReadonlyArray<KernelWheel | null>;
}

export type KernelExact = number | ExactRationalText;
export type KernelRadius = KernelExact | { readonly root: KernelExact };

export interface KernelRollingRow {
  readonly axis: number;
  readonly at: readonly [number, number];
  readonly from: KernelExact;
  readonly to: KernelExact;
  readonly radii: readonly [KernelRadius, KernelRadius];
}

export interface KernelWheel {
  readonly instance: ArrayLike<number>;
  readonly rows: ReadonlyArray<KernelRollingRow>;
  readonly profiles: ArrayLike<number>;
}

const ROOT_MARK = "r:";

function exactText(value: KernelExact): string {
  return typeof value === "number" ? String(value) : `${value.numerator}/${value.denominator}`;
}

function radiusText(value: KernelRadius): string {
  return typeof value === "object" && "root" in value
    ? `${ROOT_MARK}${exactText(value.root)}`
    : exactText(value);
}

function rowText(row: KernelRollingRow): string {
  return [
    row.axis,
    row.at[0],
    row.at[1],
    exactText(row.from),
    exactText(row.to),
    radiusText(row.radii[0]),
    radiusText(row.radii[1]),
  ].join(" ");
}

export interface KernelRiding {
  readonly trains: ReadonlyArray<KernelRidingTrain>;
  readonly offRails: ReadonlyArray<number>;
  readonly unidentified: ReadonlyArray<number>;
}

export interface KernelRidingLink {
  readonly vehicle: number;
  readonly reversed: boolean;
}

export interface KernelRidingTrain {
  readonly edge: number;
  readonly offsetLdu: number;
  readonly links: ReadonlyArray<KernelRidingLink>;
  readonly legs: ReadonlyArray<readonly [number, number]>;
}

export interface KernelRouteGraph {
  readonly successorStart: ArrayLike<number>;
  readonly successors: ArrayLike<number>;
  readonly edgePlacement: ArrayLike<number>;
  readonly edgeLengthLdu: ArrayLike<number>;
}

export interface KernelTrainRoute {
  readonly kind: "loop" | "shuttle";
  readonly behind: boolean;
  readonly lengthLdu: number;
  readonly edges: Int32Array;
}

const UNKNOWN_ROUTES = -86;
const BAD_ROUTES_STAGING = -87;
const UNKNOWN_TRAIN = -88;
export const ROUTE_FOLLOW_OFF = -89;
export const ROUTE_FOLLOW_TURN = -94;
export const ROUTE_MOTION_MANUAL = 0;
export const ROUTE_MOTION_RUN = 1;
export const ROUTE_MOTION_HOLD = 2;
export const ROUTE_MOTION_TURN = 3;
export const ROUTE_MOTION_LOST = 4;
const ROUTE_HEADER_WORDS = 5;
const ROUTE_KIND_SHUTTLE = 1;

export type KernelGuide =
  | { readonly kind: "axle"; readonly xLdu: number; readonly zLdu: number }
  | { readonly kind: "bogie"; readonly bogie: number };

export interface KernelBogie {
  readonly leadLdu: number;
  readonly trailLdu: number;
  readonly axleZLdu: number;
  readonly pivotXLdu: number;
  readonly pivotZLdu: number;
  readonly boxes: Float64Array;
}

export interface KernelTrainSection {
  readonly front: KernelGuide;
  readonly rear: KernelGuide;
  readonly bogies: ReadonlyArray<KernelBogie>;
  readonly body: Float64Array;
  readonly starts: ReadonlyArray<number>;
}

export type KernelClearance =
  | { readonly kind: "clear" }
  | { readonly kind: "unsure" }
  | { readonly kind: "cancelled" }
  | {
      readonly kind: "conflict";
      readonly sections: ReadonlyArray<number>;
      readonly edge: number;
      readonly run: number;
      readonly s: number;
      readonly xLdu: number;
      readonly zLdu: number;
    };

const CLEARANCE_CLEAR: KernelClearance = { kind: "clear" };
const CLEARANCE_UNSURE: KernelClearance = { kind: "unsure" };

function boxCount(boxes: Float64Array): number {
  if (boxes.length % ENVELOPE_BOX_FLOATS !== 0) {
    throw new RangeError(`${boxes.length} floats are not whole boxes of ${ENVELOPE_BOX_FLOATS}`);
  }
  return boxes.length / ENVELOPE_BOX_FLOATS;
}

function guideWords(guide: KernelGuide): readonly [number, number] {
  return guide.kind === "bogie" ? [GUIDE_BOGIE, guide.bogie] : [GUIDE_AXLE, 0];
}

function guideFloats(guide: KernelGuide): readonly [number, number] {
  return guide.kind === "axle" ? [guide.xLdu, guide.zLdu] : [0, 0];
}

export interface KernelRegion {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

export type CheckOp = "cursor" | "verdict" | "overlap";

const CHECK_OPS: Readonly<Record<CheckOp, number>> = {
  cursor: 0,
  verdict: 1,
  overlap: 2,
};
const UNSEATABLE_OP = 3;
const WARM_UNSEATABLE_OP = 4;
const UNWARM_UNSEATABLE_OP = 5;
const COPY_UNSEATABLE_OP = 6;
const UNCOPY_UNSEATABLE_OP = 7;
const UNSEATABLE_HEADER = 7;
const UNSEATABLE_PLACED = 7;
export const UNSEATABLE_CONNECTOR_FLOATS = 11;
export const UNSEATABLE_SECTION_FLOATS = 3;

export interface KernelEncodedConnectors {
  readonly count: number;
  readonly floats: Float64Array;
}

export interface KernelConnectorModel {
  owner: number;
  pose: {
    readonly x: number;
    readonly z: number;
    readonly yPlates: number;
    readonly rot: number;
  };
  shift: readonly [number, number, number];
  connectors: KernelEncodedConnectors;
  sites: KernelEncodedConnectors;
}

export type EditCheckOp = "strand" | "support" | "keeps" | "holders" | "partners";

const EDIT_CHECK_OP: Readonly<Record<EditCheckOp, number>> = {
  strand: 0,
  support: 1,
  keeps: 2,
  holders: 3,
  partners: 4,
};

export interface EditsStaging {
  words: Uint32Array;
  at: number;
}

export const CHECK_ANSWER = {
  votes: 0,
  accepted: 1,
  blocked: 2,
  footing: 3,
  footedBy: 4,
  hit: 5,
} as const;

export interface KernelHeldPins {
  readonly placement: number;
  readonly part: number;
  readonly near: KernelRegion;
}

export interface KernelPluginMates {
  readonly count: number;
  readonly partner: ArrayLike<number>;
  readonly instance: ArrayLike<number>;
  readonly partnerInstance: ArrayLike<number>;
}

const NEVER_PAUSES = (): boolean => false;

class LayoutPause {
  asking: () => boolean = NEVER_PAUSES;
  readonly pause = (): number => (this.asking() ? 1 : 0);
}

const LAYOUT_PAUSE = new LayoutPause();

export const LAYOUT_IMPORTS = { brr: { pause: LAYOUT_PAUSE.pause } } as const;

export const SEARCH_ANSWER = {
  settled: 0,
  status: 0,
  walked: 1,
  chosen: 2,
  x: 3,
  z: 4,
  yPlates: 5,
  rot: 6,
  votes: 7,
  footing: 8,
  footedBy: 9,
  accepted: 10,
  blocked: 11,
  hit: 12,
} as const;

export interface KernelSearchWindow extends KernelPose {
  readonly cells: number;
  readonly plates: number;
  readonly turns: number;
  readonly firstTurn: number;
  readonly radiusLdu: number;
}

export interface KernelPoseList {
  readonly count: number;
  readonly x: ArrayLike<number>;
  readonly z: ArrayLike<number>;
  readonly yPlates: ArrayLike<number>;
  readonly rot: ArrayLike<number>;
}

export interface KernelPluginPoses extends KernelPoseList {
  readonly votes: ArrayLike<number>;
  readonly matesEnd: ArrayLike<number>;
  readonly mates: KernelPluginMates;
}

export interface KernelSearchAim {
  readonly solver: number;
  readonly solverPart: number;
  readonly bodies: number;
  readonly body: number;
  readonly rests: number;
  readonly restPart: number;
  readonly window: KernelSearchWindow;
  readonly tableYPlates: number;
  readonly moving: number;
  readonly revision: number;
  readonly pins: KernelHeldPins | null;
  readonly cursorVotes: number;
  readonly cursorMates: KernelPluginMates;
  readonly held: KernelPoseList;
  readonly turned: KernelPoseList;
  readonly at: KernelPluginPoses;
}

export interface KernelCheckQuery {
  readonly solver: number;
  readonly solverPart: number;
  readonly bodies: number;
  readonly body: number;
  readonly rests: number;
  readonly restPart: number;
  readonly pose: KernelPose;
  readonly tableYPlates: number;
  readonly moving: number;
  readonly pluginVotes: number;
  readonly pluginMates: KernelPluginMates;
  readonly pins: KernelHeldPins | null;
}

export type KernelJoin = readonly [placement: number, connector: number];

export interface KernelCompletion {
  readonly part: number;
  readonly pose: KernelPose;
  readonly orientation: number;
  readonly offset: readonly [number, number, number];
  readonly joins: readonly [KernelJoin, KernelJoin];
  readonly rank: readonly [number, number, number, number];
}

export interface KernelProposals {
  readonly completions: ReadonlyArray<KernelCompletion>;
  readonly unmet: ReadonlyArray<readonly [KernelJoin, KernelJoin]>;
}

const ALREADY_LOADED: PartLoad = { kind: "already-loaded" };

export interface SnapAim {
  xSixteenths: number;
  zSixteenths: number;
  heightSixteenths: number;
  heading: number;
  anchor: number;
  reachSixteenths: number;
  behindSixteenths: number;
  riseSixteenths: number;
  targetPlacement: number;
  target: number;
  screen: Float64Array | null;
}

export const SCREEN_REACH = { xToX: 0, zToX: 1, xToY: 2, zToY: 3, px: 4 } as const;
export const SCREEN_FLOATS = 5;
const UNLIMITED_SNAP_SIXTEENTHS = 2 ** 30 - 1;

function checkWindow(window: KernelSnapWindow): void {
  const whole =
    Number.isInteger(window.x) &&
    Number.isInteger(window.z) &&
    Number.isInteger(window.yPlates) &&
    Number.isInteger(window.cells) &&
    Number.isInteger(window.plates) &&
    Number.isInteger(window.turns);
  const inRange =
    window.cells >= 0 && window.plates >= 0 && window.turns >= 1 && window.turns <= QUARTER_TURNS;
  if (!whole || !inRange || !isRot90(window.rot)) {
    throw new RangeError(
      `snap window at ${window.x}, ${window.z}, ${window.yPlates} of ${window.cells} cells, ${window.plates} plates and ${window.turns} turns from rotation ${window.rot} is not valid`,
    );
  }
}

const FOOTPRINT_LATTICE = 0;
const FOOTPRINT_FIELD = 1;
const FOOTPRINT_HEADER_WORDS = 26;
const FIELD_Z_WORD = 2 + 4 * 2;
const CHANGE_SEGMENT_FLOATS = 7;
const BAD_CHANGES_STAGING = -200;
const FOOTPRINT_GROWTH = 1024;
const LONG_SPAN = 2 ** 32;
const UINT32_MASK = 0xffffffffn;
const WORD_BITS = 32n;

export const FOOTPRINT_SEGMENT_FLOATS = CHANGE_SEGMENT_FLOATS;

export class VersionChanges {
  added = 0;
  removed = 0;
  moved = 0;
  segments = new Float64Array(FOOTPRINT_SEGMENT_FLOATS * 16);
  segmentCount = 0;
}

export class FootprintColumns {
  words = new Uint32Array(FOOTPRINT_GROWTH);
  floats = new Float64Array(FOOTPRINT_GROWTH);
  wordCount = 0;
  floatCount = 0;
  private ringsAt = 0;

  reset(): void {
    this.wordCount = 1;
    this.floatCount = 0;
    this.words[0] = 0;
  }

  private room(words: number, floats: number): void {
    if (this.wordCount + words > this.words.length) {
      const grown = new Uint32Array(Math.max(this.words.length * 2, this.wordCount + words));
      grown.set(this.words.subarray(0, this.wordCount));
      this.words = grown;
    }
    if (this.floatCount + floats > this.floats.length) {
      const grown = new Float64Array(Math.max(this.floats.length * 2, this.floatCount + floats));
      grown.set(this.floats.subarray(0, this.floatCount));
      this.floats = grown;
    }
  }

  private header(
    item: number,
    frame: number,
    turn: number,
    yPlates: number,
    risePlates: number,
    unitsPerLdu: number,
  ): number {
    this.room(FOOTPRINT_HEADER_WORDS, 0);
    const at = this.wordCount;
    const words = this.words;
    words.fill(0, at, at + FOOTPRINT_HEADER_WORDS);
    words[at] = item;
    words[at + 1] = frame;
    words[at + 18] = turn;
    words[at + 19] = yPlates;
    words[at + 20] = risePlates;
    words[at + 21] = unitsPerLdu;
    this.ringsAt = at + 25;
    this.wordCount = at + FOOTPRINT_HEADER_WORDS;
    words[0] = (words[0] ?? 0) + 1;
    return at;
  }

  private coefficient(at: number, value: bigint): void {
    const bits = BigInt.asUintN(64, value);
    this.words[at] = Number(bits & UINT32_MASK);
    this.words[at + 1] = Number(bits >> WORD_BITS);
  }

  lattice(
    item: number,
    x: number,
    z: number,
    yPlates: number,
    rot: number,
    minX: number,
    minZ: number,
    maxX: number,
    maxZ: number,
  ): void {
    const at = this.header(item, FOOTPRINT_LATTICE, rot, yPlates, 0, 1);
    this.writeLong(at + 2, x);
    this.writeLong(at + FIELD_Z_WORD, z);
    this.localBox(minX, minZ, maxX, maxZ);
  }

  private writeLong(at: number, value: number): void {
    const high = Math.floor(value / LONG_SPAN);
    this.words[at] = value - high * LONG_SPAN;
    this.words[at + 1] = high;
  }

  seat(offsetLdu: number, seat: number): void {
    const at = this.ringsAt - 25;
    this.words[at + 22] = offsetLdu;
    this.words[at + 23] = seat;
  }

  localBox(minX: number, minZ: number, maxX: number, maxZ: number): void {
    if (!(minX <= maxX && minZ <= maxZ)) return;
    this.room(1, 8);
    const words = this.words;
    words[this.ringsAt] = 1;
    words[this.wordCount++] = 4;
    const floats = this.floats;
    let f = this.floatCount;
    floats[f++] = minX;
    floats[f++] = minZ;
    floats[f++] = maxX;
    floats[f++] = minZ;
    floats[f++] = maxX;
    floats[f++] = maxZ;
    floats[f++] = minX;
    floats[f++] = maxZ;
    this.floatCount = f;
  }

  placed(outlines: Float64Array, stride: number, count: number): void {
    const at = this.ringsAt - 25;
    this.words[at + 21] = 1;
    this.words[at + 24] = 1;
    this.room(count, count * stride);
    const words = this.words;
    const floats = this.floats;
    words[this.ringsAt] = count;
    for (let r = 0; r < count; r++) {
      words[this.wordCount++] = stride / 2;
      for (let k = 0; k < stride; k++) floats[this.floatCount++] = outlines[r * stride + k] ?? 0;
    }
  }

  field(
    item: number,
    position: ReadonlyArray<bigint>,
    heading: number,
    yPlates: number,
    risePlates: number,
    unitsPerLdu: number,
    rings: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
  ): void {
    const at = this.header(item, FOOTPRINT_FIELD, heading, yPlates, risePlates, unitsPerLdu);
    for (let k = 0; k < ZETA_COEFFICIENTS; k++) {
      const value = position[k] ?? 0n;
      const exact = Number(value);
      if (Number.isSafeInteger(exact)) this.writeLong(at + 2 + 2 * k, exact);
      else this.coefficient(at + 2 + 2 * k, value);
    }
    let points = 0;
    for (let r = 0; r < rings.length; r++) points += rings[r]?.length ?? 0;
    this.room(rings.length, 2 * points);
    const words = this.words;
    const floats = this.floats;
    words[this.ringsAt] = rings.length;
    for (let r = 0; r < rings.length; r++) {
      const ring = rings[r] ?? [];
      words[this.wordCount++] = ring.length;
      for (let v = 0; v < ring.length; v++) {
        const point = ring[v];
        floats[this.floatCount++] = point?.[0] ?? 0;
        floats[this.floatCount++] = point?.[1] ?? 0;
      }
    }
  }
}

export const MODEL_PART = 0;
export const MODEL_PRIMITIVES = 1;
export const MODEL_KEEP_CONNECTORS = 2;
export const MODEL_VOLUMES = 3;
export const MODEL_STUDS = 4;
export const MODEL_BOXES = 5;
const MODEL_MATE_SHAPES = 14;
const LAST_SECTION_CODE = COMPILER_WIRE.section.sphere;
const ROUND_SECTION = 0;
const MODEL_OUT_LEN = 15;
const MODEL_CLEAR = 17;
export const MODEL_TRACK_CATALOG = 9;
export const MODEL_TRACK = 10;
export const MODEL_MATE = 12;
const MATE_OUT_WORDS = 256;
export type ModelOp =
  | typeof MODEL_MATE
  | typeof MODEL_PART
  | typeof MODEL_PRIMITIVES
  | typeof MODEL_KEEP_CONNECTORS
  | typeof MODEL_VOLUMES
  | typeof MODEL_STUDS
  | typeof MODEL_BOXES
  | typeof MODEL_CLEAR
  | typeof MODEL_TRACK_CATALOG
  | typeof MODEL_TRACK;

export interface KernelVolumeColumns {
  readonly cells: {
    readonly cellX0: number;
    readonly cellZ0: number;
    readonly width: number;
    readonly depth: number;
    readonly columnBottom: ArrayLike<number>;
    readonly columnTop: ArrayLike<number>;
    readonly parts: {
      readonly start: ArrayLike<number>;
      readonly instance: ArrayLike<number>;
      readonly cellBox: ArrayLike<number>;
      readonly heightBox: ArrayLike<number>;
    };
  };
  readonly slabBoxes: Float32Array;
  readonly road?: RoadSurfaceCells | null;
}

export interface KernelModelVolumes {
  readonly count: number;
  readonly minCellX: number;
  readonly minCellZ: number;
  readonly maxCellX: number;
  readonly maxCellZ: number;
  readonly cellX: Int32Array;
  readonly cellZ: Int32Array;
  readonly bottomLdu: Int32Array;
  readonly topLdu: Int32Array;
  readonly partsAt: Int32Array;
  readonly grid: Int32Array;
}

export function stageModelVolumes(
  engine: ModelEngine,
  source: KernelVolumeColumns,
  noStud = -0x4000_0000,
): void {
  const { cells, slabBoxes } = source;
  const road = source.road ?? null;
  const area = cells.width * cells.depth;
  const parts = cells.parts;
  const groups = parts.start.length - 1;
  const entries = parts.instance.length;
  const slabs = Math.floor(slabBoxes.length / 6);
  const roadCells = road ? road.road.length : 0;
  const { words, floats } = engine.modelStage(
    12 + 2 * area + groups + entries * 7 + 3 * roadCells,
    slabs * 6 + 2,
  );
  let w = 0;
  words[w++] = cells.cellX0;
  words[w++] = cells.cellZ0;
  words[w++] = cells.width;
  words[w++] = cells.depth;
  words[w++] = slabs;
  for (let c = 0; c < area; c++) words[w++] = cells.columnBottom[c] ?? 0;
  for (let c = 0; c < area; c++) words[w++] = cells.columnTop[c] ?? -1;
  words[w++] = groups;
  words[w++] = entries;
  for (let g = 0; g <= groups; g++) words[w++] = parts.start[g] ?? 0;
  for (let e = 0; e < entries; e++) words[w++] = parts.instance[e] ?? 0;
  for (let e = 0; e < entries * 4; e++) words[w++] = parts.cellBox[e] ?? 0;
  for (let e = 0; e < entries * 2; e++) words[w++] = parts.heightBox[e] ?? 0;
  words[w++] = road ? 1 : 0;
  floats.set(slabBoxes.subarray(0, slabs * 6), 0);
  if (road) {
    words[w++] = road.columns;
    words[w++] = noStud;
    words[w++] = roadCells;
    floats[slabs * 6] = road.minX;
    floats[slabs * 6 + 1] = road.minZ;
    for (let c = 0; c < roadCells; c++) words[w++] = road.road[c] ?? 0;
    for (let c = 0; c < roadCells; c++) words[w++] = road.studSixteenths[c] ?? 0;
    for (let c = 0; c < roadCells; c++) words[w++] = road.topSixteenths[c] ?? 0;
  }
  engine.modelCall(MODEL_VOLUMES);
}

export function readModelVolumes(words: ArrayLike<number>): KernelModelVolumes {
  const out = (i: number): number => (words[i] ?? 0) | 0;
  const count = out(4);
  const cellX = new Int32Array(count);
  const cellZ = new Int32Array(count);
  const bottomLdu = new Int32Array(count);
  const topLdu = new Int32Array(count);
  const partsAt = new Int32Array(count);
  let at = 5;
  for (let n = 0; n < count; n++, at += 5) {
    cellX[n] = out(at);
    cellZ[n] = out(at + 1);
    bottomLdu[n] = out(at + 2);
    topLdu[n] = out(at + 3);
    partsAt[n] = out(at + 4);
  }
  const grid = new Int32Array(words.length - at);
  for (let i = 0; i < grid.length; i++) grid[i] = out(at + i);
  return {
    count,
    minCellX: out(0),
    minCellZ: out(1),
    maxCellX: out(2),
    maxCellZ: out(3),
    cellX,
    cellZ,
    bottomLdu,
    topLdu,
    partsAt,
    grid,
  };
}

export interface ModelStaging {
  readonly words: Uint32Array;
  readonly floats: Float64Array;
}

export interface ModelJob {
  readonly op: ModelOp;
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly words: Uint32Array;
  readonly floats: Float64Array;
}

export interface ModelJobResult {
  readonly status: number;
  readonly out: Uint32Array;
}

export class ModelJobs {
  readonly jobs: ModelJob[] = [];
  private words = new Uint32Array(1);
  private floats = new Float64Array(1);

  modelStage(words: number, floats: number): ModelStaging {
    this.words = new Uint32Array(Math.max(1, words));
    this.floats = new Float64Array(Math.max(1, floats));
    return { words: this.words, floats: this.floats };
  }

  modelCall(op: ModelOp, a = 0, b = 0, c = 0): number {
    this.jobs.push({ op, a, b, c, words: this.words, floats: this.floats });
    return this.jobs.length - 1;
  }
}

export interface ModelEngine {
  modelStage(words: number, floats: number): ModelStaging;
  modelCall(op: ModelOp, a?: number, b?: number, c?: number): number;
}

const shapesKernels = new WeakMap<object, LayoutKernel>();
const mateBackends = new WeakMap<object, LayoutKernel>();

export function bindShapeMates(
  shapes: object,
  backend: Pick<LayoutKernel, "mateShapes" | "modelMate" | "modelTable">,
): void {
  mateBackends.set(shapes, backend as LayoutKernel);
}

export type NetworkAmongKernel = Pick<LayoutKernel, "networkAmong">;

export type ConnectorKernel = Pick<
  LayoutKernel,
  | "kind"
  | "lattice"
  | "connectorWords"
  | "place"
  | "clearConnectors"
  | "hold"
  | "snap"
  | "candidates"
  | "snapJoins"
>;

export type ClosureKernel = Pick<
  LayoutKernel,
  | "clearanceNew"
  | "clearanceDrop"
  | "clearanceCount"
  | "clearanceTruncate"
  | "clearanceAdd"
  | "trackKitNew"
  | "trackKitDrop"
  | "closureBegin"
  | "closureAdvance"
  | "closureAnswer"
  | "closureRun"
  | "closureBlocker"
  | "closureDrop"
>;

export class LayoutKernel {
  readonly plugins: ReadonlyArray<LayoutPluginInfo>;
  private words: Uint32Array;
  private ints: Int32Array;
  private floats: Float64Array;
  private readonly progressWords = new Uint32Array(SOLVER_PROGRESS_IN_WORDS);
  private readonly planCursor = new Int32Array(4);
  private planFound = new Int32Array(8);
  private planFoundCount = 0;
  trackPlanWords: Uint32Array = new Uint32Array(0);
  private readonly planRoomBits = new Uint32Array(2);
  private readonly planRoomValue = new Float64Array(this.planRoomBits.buffer);
  trackPlanFloats: Float64Array = new Float64Array(0);
  trackPlanPieceWord = 0;
  trackPlanPieceFloat = 0;
  private readonly radiusBits = new Float64Array(1);
  private readonly radiusWords = new Uint32Array(this.radiusBits.buffer);
  private withdrawnKeys = new Float64Array(0);
  private coverBase = 0;
  private coverByteView = new Uint8Array(0);
  private rowBuffer: ArrayBuffer | null = null;
  private rowAt = -1;
  private rowView = new Int32Array(0);
  private candidateView: Int32Array = new Int32Array(0);
  private candidateBuffer: ArrayBuffer | null = null;
  private floatView = new Float64Array(0);
  private wordView = new Uint32Array(0);
  private readonly editsStaged: EditsStaging = { words: new Uint32Array(0), at: 0 };
  private solidPrimitives: ReadonlyArray<StudSolid> | null = null;
  private readonly loadedSolids = new Set<number>();
  private mateView = new Int32Array(0);
  private nextModelSlot = 0;
  modelPrimitivesKey: object | null = null;
  private mirrored: KernelShapes | null = null;
  private followed: TwinProfiles | null = null;
  private readonly slantedRaw = new WeakMap<object, Float64Array>();
  private readonly slantedModels: object[] = [];
  private readonly slantedParts = new WeakMap<object, Float64Array>();
  private anySlanted = false;
  private readonly slantedOpen = new WeakMap<object, Float64Array>();
  private readonly slantedBodies = new WeakMap<object, readonly [number, number]>();
  private shapesSent = 0;
  private mated: KernelShapes | null = null;
  private mateSent = 0;

  constructor(private readonly exports: LayoutExports) {
    this.words = new Uint32Array(exports.memory.buffer);
    this.ints = new Int32Array(exports.memory.buffer);
    this.floats = new Float64Array(exports.memory.buffer);
    const protocol = exports.brr_layout_protocol();
    if (protocol !== LAYOUT_PROTOCOL) {
      throw new Error(
        `the layout module speaks protocol ${protocol}, but this app speaks protocol ${LAYOUT_PROTOCOL}`,
      );
    }
    this.plugins = this.listPlugins();
    installTrackDrag(this);
  }

  static ofShapes(shapes: object): LayoutKernel {
    const kernel = shapesKernels.get(shapes) ?? mateBackends.get(shapes);
    if (kernel === undefined) {
      throw new Error("these snap shapes have no layout module to mate in");
    }
    return kernel;
  }

  bindShapes<S extends object>(shapes: S): S {
    shapesKernels.set(shapes, this);
    return shapes;
  }

  partLoad(part: number, faces: FaceColumns, shapes: KernelShapes): PartLoad {
    const [low, high] = partHalves(part);
    this.mirror(shapes);
    const kept = stagedFaceCount(faces);
    const from = this.reserveWords(kept * STAGED_FACE_WORDS);
    stageFaces(faces, this.wordView, from);
    const status = this.exports.brr_layout_part_load(low, high, kept);
    if (status >= 0) return { kind: "loaded", faces: status };
    if (status === PART_LOADED) return ALREADY_LOADED;
    if (status === REFUSED)
      return { kind: "refused", code: this.exports.brr_layout_detail() >>> 0 };
    throw this.failure(status);
  }

  modelTable(staged: StagedModelTable): Uint32Array {
    const wordsAt = this.reserveWords(staged.words.length);
    const floatsAt = this.stageFloats(staged.floats.length);
    this.wordView.set(staged.words, wordsAt);
    this.floatView.set(staged.floats, floatsAt);
    const status = this.exports.brr_layout_model_table(
      staged.shapes.shapes,
      staged.shapes.sections,
      staged.shapes.groupUnits,
      staged.parts,
      staged.faces,
      staged.instances,
      staged.submodels,
    );
    if (status < 0) throw this.failure(status);
    const at = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const words = this.memoryWords();
    const table = words.slice(at, at + modelTableWords(words, at, staged.instances));
    if (!staged.jobs || staged.jobs.length === 0) {
      this.modelCall(MODEL_CLEAR);
      return table;
    }
    const results = this.runModelJobs(staged.jobs);
    this.modelCall(MODEL_CLEAR);
    return packModelJobs(table, results);
  }

  mirror(shapes: KernelShapes): void {
    if (this.followed !== shapes) {
      this.followed = shapes;
      shapes.follow?.(() => this.mirror(shapes));
      return;
    }
    if (this.mirrored !== shapes) {
      if (this.mirrored !== null) {
        throw new Error("the layout module already mirrors another table of snap shapes");
      }
      this.mirrored = shapes;
    }
    if (shapesKernels.get(shapes) === undefined) shapesKernels.set(shapes, this);
    const first = this.shapesSent;
    if (shapes.count === first) return;
    const counts = stagedShapeCounts(shapes, first);
    const wordsFrom = this.reserveWords(stagedShapeWords(counts));
    const floatsFrom = this.stageFloats(counts.sections * STAGED_SECTION_FLOATS);
    stageShapes(shapes, first, counts, this.wordView, wordsFrom, this.floatView, floatsFrom);
    const status = this.exports.brr_layout_shapes(
      first,
      counts.shapes,
      counts.sections,
      counts.groupUnits,
    );
    if (status !== shapes.count) throw this.failure(status);
    this.shapesSent = shapes.count;
    readTwinProfiles(shapes, first, this.rows(counts.shapes * TWIN_PROFILE_WORDS));
  }

  follow(shapes: KernelShapes | TwinProfiles): void {
    if (this.followed === shapes) return;
    this.followed = shapes;
    shapes.follow(() => this.mirror(shapes));
  }

  modelSlot(): number {
    return this.nextModelSlot++;
  }

  modelStage(words: number, floats: number): ModelStaging {
    const wordsAt = this.reserveWords(Math.max(1, words));
    const floatsAt = this.stageFloats(Math.max(1, floats));
    return {
      words: this.wordView.subarray(wordsAt, wordsAt + Math.max(1, words)),
      floats: this.floatView.subarray(floatsAt, floatsAt + Math.max(1, floats)),
    };
  }

  modelCall(op: ModelOp, a = 0, b = 0, c = 0): number {
    const status = this.exports.brr_layout_model(op, a, b, c);
    this.memoryWords();
    if (status < 0) {
      throw new Error(`the layout module refused model tables (op ${op}, code ${status})`);
    }
    return status;
  }

  mateShapes(shapes: KernelShapes): void {
    if (this.mated === null && !hasUnmodelledSection(shapes)) {
      this.mirror(shapes);
      return;
    }
    if (this.mated !== shapes) {
      if (this.mated !== null) {
        throw new Error("the layout module already mates another table of snap shapes");
      }
      this.mated = shapes;
    }
    const first = this.mateSent;
    if (shapes.count === first) return;
    const counts = stagedShapeCounts(shapes, first);
    const staged = stagedShapeWords(counts);
    const wordsFrom = this.reserveWords(staged + counts.shapes);
    const floatsFrom = this.stageFloats(counts.sections * STAGED_SECTION_FLOATS);
    stageShapes(shapes, first, counts, this.wordView, wordsFrom, this.floatView, floatsFrom);
    const words = this.wordView;
    let code = wordsFrom + counts.shapes * STAGED_SHAPE_WORDS;
    for (let s = first; s < shapes.count; s++) {
      let unmodelled = 0;
      const end = code + shapes.sectionCount(s);
      for (; code < end; code++) {
        if ((words[code] ?? 0) > LAST_SECTION_CODE) {
          words[code] = ROUND_SECTION;
          unmodelled = 1;
        }
      }
      words[wordsFrom + staged + s - first] = unmodelled;
    }
    const status = this.exports.brr_layout_model(
      MODEL_MATE_SHAPES,
      counts.shapes,
      counts.sections,
      counts.groupUnits,
    );
    this.memoryWords();
    if (status !== shapes.count) {
      throw new Error(`the layout module refused mating shapes (code ${status})`);
    }
    this.mateSent = shapes.count;
  }

  modelMate(male: number, female: number, offset: number): Int32Array {
    const status = this.exports.brr_layout_model(MODEL_MATE, male, female, offset);
    if (status < 0 && status > -1000) {
      throw new Error(`the layout module refused a mating query (code ${status})`);
    }
    this.memoryWords();
    const memory = this.exports.memory.buffer;
    const at = status >>> 0;
    const view = this.mateView;
    if (view.buffer !== memory || view.byteOffset !== at) {
      this.mateView = new Int32Array(memory, at, MATE_OUT_WORDS);
    }
    return this.mateView;
  }

  runModelJobs(jobs: ReadonlyArray<ModelJob>): ModelJobResult[] {
    return jobs.map((job) => {
      const { words, floats } = this.modelStage(job.words.length, job.floats.length);
      words.set(job.words);
      floats.set(job.floats);
      const status = this.modelCall(job.op, job.a, job.b, job.c);
      const out = this.modelOut();
      return { status, out: Uint32Array.from(out.subarray(0, this.outLength())) };
    });
  }

  private outLength(): number {
    return this.exports.brr_layout_model(MODEL_OUT_LEN, 0, 0, 0) >>> 0;
  }

  modelResult(): Int32Array {
    const result = this.modelOut().slice(0, this.outLength());
    this.modelCall(MODEL_CLEAR);
    return result;
  }

  modelOut(): Int32Array {
    const at = this.exports.brr_layout_out() >>> 0;
    const buffer = this.exports.memory.buffer;
    return new Int32Array(buffer, at);
  }

  modelVolumes(source: KernelVolumeColumns, noStud: number): KernelModelVolumes {
    stageModelVolumes(this, source, noStud);
    this.modelCall(MODEL_VOLUMES);
    const volumes = readModelVolumes(this.modelOut().subarray(0, this.outLength()));
    this.modelCall(MODEL_CLEAR);
    return volumes;
  }

  partUnload(part: number): "unloaded" | "placed" | "unknown" {
    const status = this.exports.brr_layout_part_unload(lowHalf(part), highHalf(part));
    if (status === LOADED) return "unloaded";
    if (status === PART_PLACED) return "placed";
    if (status === UNKNOWN_PART) return "unknown";
    throw this.failure(status);
  }

  placePart(placement: number, part: number, pose: KernelPose): Placing {
    const status = this.exports.brr_layout_place_part(
      placement,
      lowHalf(part),
      highHalf(part),
      pose.x,
      pose.z,
      pose.yPlates,
      pose.rot,
    );
    if (status === LOADED) return "placed";
    if (status === UNKNOWN_PART) return "unknown-part";
    if (status === PLACED_TWICE) return "placed-twice";
    throw this.failure(status);
  }

  unplacePart(placement: number): boolean {
    const status = this.exports.brr_layout_unplace_part(placement);
    if (status === LOADED) return true;
    if (status === UNKNOWN_PLACEMENT) return false;
    throw this.failure(status);
  }

  propose(near: KernelRegion): KernelProposals {
    const completions = this.exports.brr_layout_propose(...near.min, ...near.max);
    if (completions < 0) throw this.failure(completions);
    return this.proposals(completions);
  }

  proposeHeld(held: KernelHeld, near: KernelRegion): KernelProposals | "unknown-part" {
    const { pose } = held;
    const completions = this.exports.brr_layout_propose_held(
      held.placement,
      ...partHalves(held.part),
      pose.x,
      pose.z,
      pose.yPlates,
      pose.rot,
      ...near.min,
      ...near.max,
    );
    if (completions === UNKNOWN_PART) return "unknown-part";
    if (completions < 0) throw this.failure(completions);
    return this.proposals(completions);
  }

  tipHeld(part: number, onto: number, near: KernelRegion): number | null | "unknown-part" {
    const found = this.exports.brr_layout_tip_held(
      lowHalf(part),
      highHalf(part),
      onto,
      near.min[0],
      near.min[1],
      near.min[2],
      near.max[0],
      near.max[1],
      near.max[2],
    );
    if (found === UNKNOWN_PART) return "unknown-part";
    if (found < 0) throw this.failure(found);
    return found === 0 ? null : found - 1;
  }

  countHeld(held: KernelHeld, near: KernelRegion): number | "unknown-part" {
    const { pose } = held;
    const count = this.exports.brr_layout_count_held(
      held.placement,
      lowHalf(held.part),
      highHalf(held.part),
      pose.x,
      pose.z,
      pose.yPlates,
      pose.rot,
      near.min[0],
      near.min[1],
      near.min[2],
      near.max[0],
      near.max[1],
      near.max[2],
    );
    if (count === UNKNOWN_PART) return "unknown-part";
    if (count < 0) throw this.failure(count);
    return count;
  }

  kind(name: string): number | null {
    const status = this.exports.brr_layout_kind(this.stageText(name));
    if (status === UNKNOWN_KIND) return null;
    if (status < 0) throw this.failure(status);
    return status;
  }

  lattice(name: string): number | null {
    const status = this.exports.brr_layout_lattice(this.stageText(name));
    if (status === UNKNOWN_LATTICE) return null;
    if (status < 0) throw this.failure(status);
    return status;
  }

  connectorWords(count: number): Int32Array {
    const length = count * CONNECTOR_WORDS;
    const at = this.exports.brr_layout_words(length) >>> 0;
    return new Int32Array(this.exports.memory.buffer, at, length);
  }

  place(placement: number, count: number): void {
    const status = this.exports.brr_layout_place(placement, count);
    if (status !== LOADED) throw this.failure(status);
  }

  unplace(placement: number): boolean {
    const status = this.exports.brr_layout_unplace(placement);
    if (status === NOT_PLACED) return false;
    if (status !== LOADED) throw this.failure(status);
    return true;
  }

  clearConnectors(): void {
    const status = this.exports.brr_layout_clear();
    if (status !== LOADED) throw this.failure(status);
  }

  hold(lattice: number, count: number): void {
    const status = this.exports.brr_layout_hold(lattice, count);
    if (status !== LOADED) throw this.failure(status);
  }

  release(): void {
    const status = this.exports.brr_layout_release();
    if (status !== LOADED) throw this.failure(status);
  }

  snap(aim: SnapAim): number {
    const screen = aim.screen;
    const onScreen =
      screen !== null &&
      (screen[SCREEN_REACH.px] ?? 0) > 0 &&
      aim.reachSixteenths < UNLIMITED_SNAP_SIXTEENTHS;
    if (onScreen) {
      const at = this.stageFloats(SCREEN_FLOATS);
      for (let i = 0; i < SCREEN_REACH.px; i++) {
        this.floatView[at + i] = (screen[i] ?? 0) / SIXTEENTHS_PER_LDU;
      }
      this.floatView[at + SCREEN_REACH.px] = screen[SCREEN_REACH.px] ?? 0;
    }
    const count = this.exports.brr_layout_snap(
      aim.xSixteenths,
      aim.zSixteenths,
      aim.heightSixteenths,
      aim.heading,
      aim.anchor,
      onScreen ? -Math.max(1, aim.behindSixteenths) : aim.reachSixteenths,
      aim.behindSixteenths,
      aim.riseSixteenths,
      aim.targetPlacement,
      aim.target,
    );
    if (count < 0) throw this.failure(count);
    return count;
  }

  snapJoins(
    xSixteenths: number,
    zSixteenths: number,
    heightSixteenths: number,
    heading: number,
  ): number {
    const joins = this.exports.brr_layout_snap_joins(
      xSixteenths,
      zSixteenths,
      heightSixteenths,
      heading,
    );
    if (joins < 0) throw this.failure(joins);
    return joins;
  }

  settleMemory(): void {
    this.memoryWords();
    this.memoryInts();
    this.memoryFloats();
    this.viewMemory();
  }

  private memoryWords(): Uint32Array {
    const { buffer } = this.exports.memory;
    if (this.words.buffer !== buffer) this.words = new Uint32Array(buffer);
    return this.words;
  }

  private memoryInts(): Int32Array {
    const { buffer } = this.exports.memory;
    if (this.ints.buffer !== buffer) this.ints = new Int32Array(buffer);
    return this.ints;
  }

  private memoryFloats(): Float64Array {
    const { buffer } = this.exports.memory;
    if (this.floats.buffer !== buffer) this.floats = new Float64Array(buffer);
    return this.floats;
  }

  private proposals(completions: number): KernelProposals {
    const at = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const words = this.memoryInts();
    const unmetCount = (words[at + 1] ?? 0) >>> 0;
    const word = (index: number): number => words[at + index] ?? 0;
    const join = (index: number): KernelJoin => [word(index) >>> 0, word(index + 1) >>> 0];
    const found: KernelCompletion[] = [];
    for (let c = 0; c < completions; c++) {
      const k = PROPOSAL_HEADER_WORDS + c * COMPLETION_WORDS;
      found.push({
        part: (word(k) >>> 0) + (word(k + 1) >>> 0) * HIGH_WORD,
        pose: { x: word(k + 2), z: word(k + 3), yPlates: word(k + 4), rot: word(k + 5) },
        orientation: word(k + 6),
        offset: [word(k + 7), word(k + 8), word(k + 9)],
        joins: [join(k + 10), join(k + 12)],
        rank: [word(k + 14), word(k + 15), word(k + 16), word(k + 17)],
      });
    }
    const unmet: Array<readonly [KernelJoin, KernelJoin]> = [];
    for (let u = 0; u < unmetCount; u++) {
      const k = PROPOSAL_HEADER_WORDS + completions * COMPLETION_WORDS + u * UNMET_WORDS;
      unmet.push([join(k), join(k + 2)]);
    }
    return { completions: found, unmet };
  }

  clearanceNew(): number {
    const handle = this.exports.brr_layout_clearance_new();
    if (handle < 0) throw this.failure(handle);
    return handle;
  }

  clearanceDrop(handle: number): void {
    this.exports.brr_layout_clearance_drop(handle);
  }

  clearanceCount(handle: number): number {
    const count = this.exports.brr_layout_clearance_count(handle);
    if (count < 0) throw this.failure(count);
    return count;
  }

  clearanceTruncate(handle: number, count: number): number {
    const kept = this.exports.brr_layout_clearance_truncate(handle, count);
    if (kept < 0) throw this.failure(kept);
    return kept;
  }

  clearanceAdd(handle: number, outlines: ReadonlyArray<Float64Array>): number {
    const lengths = new Uint32Array(outlines.length);
    let floats = 0;
    outlines.forEach((outline, i) => {
      lengths[i] = outline.length;
      floats += outline.length;
    });
    const points = this.floatsView(floats);
    let at = 0;
    for (const outline of outlines) {
      points.set(outline, at);
      at += outline.length;
    }
    this.stageWords(lengths);
    const count = this.exports.brr_layout_clearance_add(handle, outlines.length, floats);
    if (count < 0) throw this.failure(count);
    return count;
  }

  trackStuddedRest(
    studlessTops: number,
    outline: Float64Array,
    studCells: Uint32Array,
    studs: number,
  ): boolean {
    this.floatsView(outline.length).set(outline);
    this.stageWords(studCells, 2 * studs);
    const rests = this.exports.brr_layout_track_studded_rest(studlessTops, outline.length, studs);
    if (rests < 0) throw this.failure(rests);
    return rests === 1;
  }

  trackKitNew(kit: KernelKit): number {
    const frameFloats = ZETA_COEFFICIENTS + 2 + KIT_HEADINGS * 4;
    const lengths = new Uint32Array(kit.frames.length * KIT_HEADINGS);
    let outlineFloats = 0;
    kit.frames.forEach((frame, f) => {
      frame.outlines.forEach((outline, heading) => {
        lengths[f * KIT_HEADINGS + heading] = outline.length;
        outlineFloats += outline.length;
      });
    });
    const header = 2 + 2 * ZETA_COEFFICIENTS;
    const total =
      header + kit.frames.length * frameFloats + outlineFloats + kit.frames.length * ENTRY_FLOATS;
    const floats = this.floatsView(total);
    floats[0] = kit.maxStepLdu;
    floats[1] = kit.minLengthLdu;
    for (let k = 0; k < ZETA_COEFFICIENTS; k++) {
      floats[2 + k] = kit.basisX[k] ?? 0;
      floats[2 + ZETA_COEFFICIENTS + k] = kit.basisZ[k] ?? 0;
    }
    let at = header;
    for (const frame of kit.frames) {
      for (let k = 0; k < ZETA_COEFFICIENTS; k++) floats[at + k] = frame.delta[k] ?? 0;
      floats[at + ZETA_COEFFICIENTS] = frame.turn;
      floats[at + ZETA_COEFFICIENTS + 1] = frame.lengthLdu;
      for (let b = 0; b < KIT_HEADINGS * 4; b++) {
        floats[at + ZETA_COEFFICIENTS + 2 + b] = frame.boxes[b] ?? 0;
      }
      at += frameFloats;
    }
    for (const frame of kit.frames) {
      for (const outline of frame.outlines) {
        for (let p = 0; p < outline.length; p++) floats[at++] = outline[p] ?? 0;
      }
    }
    for (const frame of kit.frames) {
      const entry = frame.move.piece.connectors[frame.move.from];
      if (!entry) throw new RangeError(`a track kit frame has no connector ${frame.move.from}`);
      for (let k = 0; k < ZETA_COEFFICIENTS; k++) floats[at++] = Number(entry.position[k] ?? 0);
      floats[at++] = entry.heading;
    }
    this.stageWords(lengths);
    const handle = this.exports.brr_layout_track_kit_new(kit.frames.length, total);
    if (handle < 0) throw this.failure(handle);
    return handle;
  }

  trackKitDrop(handle: number): void {
    this.exports.brr_layout_track_kit_drop(handle);
  }

  trackBranchEnd(branched: boolean, aim: KernelBranchAim, finished: boolean): boolean {
    const code = this.exports.brr_layout_track_branch_end(
      branched ? 1 : 0,
      BRANCH_AIMS[aim],
      finished ? 1 : 0,
    );
    if (code < 0) throw this.failure(code);
    return code === BRANCH_DROP;
  }

  trackRailMeetings(rails: ReadonlyArray<KernelEndRail>): Uint8Array {
    const text = rails
      .map(
        (rail) =>
          `${rail.inner ?? UNMEASURED_RAIL} ${rail.outer ?? UNMEASURED_RAIL} ${rail.riders === null ? UNMEASURED_RAIL : rail.riders.join(",")}`,
      )
      .join("\n");
    const count = this.exports.brr_layout_track_rail_meetings(rails.length, this.stageText(text));
    if (count < 0) throw this.failure(count);
    const at = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const words = this.memoryInts();
    return Uint8Array.from({ length: count * count }, (_, i) => words[at + i] ?? 0);
  }

  trackEndFit(
    model: KernelModelAt,
    local: KernelZetaPose,
    localPlates: number,
    open: KernelZetaPose,
    openPlates: number,
    out: KernelEndFit,
  ): boolean {
    this.stagePositions(local, open);
    const code = this.exports.brr_layout_track_end_fit(
      local.heading,
      localPlates,
      open.heading,
      openPlates,
      model.x,
      model.z,
      model.plates,
      model.rot,
    );
    if (code < 0) throw this.failure(code);
    if (code !== FIT_MISS_FOUND) return false;
    const at = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const words = this.memoryInts();
    const flags = words[at + 5] ?? 0;
    out.along = words[at] ?? 0;
    out.aside = words[at + 1] ?? 0;
    out.rise = words[at + 2] ?? 0;
    out.turn = words[at + 3] ?? 0;
    out.quarter = words[at + 4] ?? 0;
    out.skewed = (flags & 1) !== 0;
    out.fitted = (flags & 2) !== 0;
    out.fit.x = words[at + 6] ?? 0;
    out.fit.z = words[at + 7] ?? 0;
    out.fit.plates = words[at + 8] ?? 0;
    out.fit.rot = words[at + 9] ?? 0;
    return true;
  }

  trackFitMiss(
    anchor: KernelZetaPose,
    entry: KernelZetaPose,
    straightStuds: number,
  ): KernelFitMiss | null {
    this.stagePositions(anchor, entry);
    const code = this.exports.brr_layout_track_fit_miss(
      anchor.heading,
      entry.heading,
      straightStuds,
    );
    if (code < 0) throw this.failure(code);
    if (code !== FIT_MISS_FOUND) return null;
    const at = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const words = this.memoryInts();
    return { aside: words[at] ?? 0, along: words[at + 1] ?? 0, nearer: words[at + 2] === 1 };
  }

  trackOuterLoopAt(cursorX: number, cursorZ: number): number {
    return this.exports.brr_layout_track_outer_loop_at(cursorX, cursorZ);
  }

  trackOuterLoop({
    pieces,
    turnout,
    mirror,
    moves,
    laid,
    plates,
  }: KernelOuterLoop): ReadonlyArray<KernelOuterLoopLaid | null> {
    const ends = pieces.reduce((sum, piece) => sum + piece.length, 0);
    const words = new Uint32Array(
      1 +
        pieces.length +
        ends * NETWORK_POSE_WORDS +
        8 +
        1 +
        3 * moves.length +
        1 +
        laid.length * (6 + NETWORK_POSE_WORDS),
    );
    let at = 0;
    words[at++] = pieces.length;
    for (const piece of pieces) {
      words[at++] = piece.length;
      for (const end of piece) {
        writeNetworkPose(words, at, end);
        at += NETWORK_POSE_WORDS;
      }
    }
    for (const switchPiece of [turnout, mirror]) {
      for (const word of [
        switchPiece.piece,
        switchPiece.points,
        switchPiece.straight,
        switchPiece.branch,
      ]) {
        words[at++] = word;
      }
    }
    words[at++] = moves.length;
    for (const { piece, from, to } of moves) {
      words[at++] = piece;
      words[at++] = from;
      words[at++] = to;
    }
    words[at++] = laid.length;
    for (const piece of laid) {
      words[at++] = piece.piece;
      writeNetworkPose(words, at, piece.placement);
      at += NETWORK_POSE_WORDS;
      words[at++] = piece.plates;
      for (const offset of [piece.frameX, piece.frameZ]) {
        FRAME_OFFSET[0] = offset;
        words[at++] = FRAME_OFFSET_WORDS[0] ?? 0;
        words[at++] = FRAME_OFFSET_WORDS[1] ?? 0;
      }
    }
    this.stageWords(words);
    const count = this.exports.brr_layout_track_outer_loop(plates, words.length);
    if (count < 0) throw this.failure(count);
    const ints = this.memoryInts();
    let out = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const candidates: Array<KernelOuterLoopLaid | null> = [];
    for (let c = 0; c < count; c++) {
      const apart = ints[out] ?? 0;
      const length = ints[out + 1] ?? 0;
      out += 2;
      if (length === 0) {
        candidates.push(null);
        continue;
      }
      const laidPieces: KernelLaidPiece[] = [];
      for (let k = 0; k < length; k++) {
        const position = Array.from({ length: ZETA_COEFFICIENTS }, (_unused, n) =>
          BigInt(ints[out + 1 + n] ?? 0),
        );
        laidPieces.push({
          piece: ints[out] ?? 0,
          placement: { position, heading: ints[out + 1 + ZETA_COEFFICIENTS] ?? 0 },
        });
        out += LADDER_PIECE_WORDS;
      }
      candidates.push({ apart, pieces: laidPieces });
    }
    return candidates;
  }

  runFrame(input: Float64Array): Float64Array {
    const at =
      (this.exports.brr_layout_floats(input.length) >>> 0) / Float64Array.BYTES_PER_ELEMENT;
    this.memoryFloats().set(input, at);
    const count = this.exports.brr_layout_track_run_frame(input.length);
    if (count < 0) throw this.failure(count);
    return new Float64Array(
      this.exports.memory.buffer,
      this.exports.brr_layout_floats(count) >>> 0,
      count,
    ).slice();
  }

  trackPlanOpen(
    outlines: ReadonlyArray<KernelPlanOutline | undefined>,
    outlineCount: number,
    pieceCount: number,
    regions: ReadonlyArray<KernelPlanRegion>,
    ask: number,
  ): void {
    let words = PLAN_HEADER_WORDS + pieceCount * PLAN_PIECE_WORDS;
    let floats = pieceCount * PLAN_PIECE_FLOATS;
    for (let i = 0; i < outlineCount; i++) {
      const outline = outlines[i];
      if (outline === undefined) continue;
      words +=
        PLAN_OUTLINE_HEADER_WORDS +
        outline.from.length * PLAN_EDGE_WORDS +
        outline.ends.length * NETWORK_POSE_WORDS;
      floats += 1 + outline.x.length * PLAN_POINT_FLOATS;
    }
    for (let i = 0; i < regions.length; i++) {
      const region = regions[i];
      if (region === undefined) continue;
      words += PLAN_REGION_HEADER_WORDS;
      floats +=
        PLAN_RECT_FLOATS +
        PLAN_REGION_LIMITS +
        region.coverage.surfaceEdges.length +
        region.obstacleEdges.length +
        (region.seams.edges.length / PLAN_SEAM_FLOATS) * PLAN_LINE_FLOATS +
        (region.reach?.free.length ?? 0) +
        (region.walls?.surfaceEdges.length ?? 0);
    }
    this.exports.brr_layout_words(words);
    this.exports.brr_layout_floats(floats);
    const staged = this.memoryWords();
    const planes = this.memoryFloats();
    this.trackPlanWords = staged;
    this.trackPlanFloats = planes;
    const cursor = this.planCursor;
    cursor[0] = this.exports.brr_layout_words(words) >>> WORD_SHIFT;
    cursor[1] = this.exports.brr_layout_floats(floats) >>> FLOAT_SHIFT;
    staged[cursor[0]++] = outlineCount;
    staged[cursor[0]++] = pieceCount;
    staged[cursor[0]++] = regions.length;
    staged[cursor[0]++] = ask;
    for (let i = 0; i < outlineCount; i++) {
      const outline = outlines[i];
      if (outline === undefined) {
        staged[cursor[0]++] = 0;
        staged[cursor[0]++] = 0;
        staged[cursor[0]++] = 0;
        planes[cursor[1]++] = OUTLINE_UNITS_PER_LDU;
        continue;
      }
      staged[cursor[0]++] = outline.x.length;
      staged[cursor[0]++] = outline.from.length;
      staged[cursor[0]++] = outline.ends.length;
      for (let e = 0; e < outline.from.length; e++) {
        staged[cursor[0]++] = outline.from[e] ?? 0;
        staged[cursor[0]++] = outline.to[e] ?? 0;
        staged[cursor[0]++] = (outline.weight[e] ?? 0) >>> 0;
      }
      for (let e = 0; e < outline.ends.length; e++) {
        const end = outline.ends[e];
        if (end !== undefined) writeNetworkPose(staged, cursor[0], end);
        cursor[0] += NETWORK_POSE_WORDS;
      }
      planes[cursor[1]++] = OUTLINE_UNITS_PER_LDU;
      for (let p = 0; p < outline.x.length; p++) {
        planes[cursor[1]++] = outline.x[p] ?? 0;
        planes[cursor[1]++] = outline.z[p] ?? 0;
      }
    }
    this.trackPlanPieceWord = cursor[0];
    this.trackPlanPieceFloat = cursor[1];
    cursor[0] += pieceCount * PLAN_PIECE_WORDS;
    cursor[1] += pieceCount * PLAN_PIECE_FLOATS;
    for (let i = 0; i < regions.length; i++) {
      const region = regions[i];
      if (region === undefined) continue;
      const free = region.reach?.free ?? NO_PLAN_FLOATS;
      staged[cursor[0]++] = region.coverage.surfaceEdges.length / PLAN_RECT_FLOATS;
      staged[cursor[0]++] = region.obstacleEdges.length / PLAN_RECT_FLOATS;
      staged[cursor[0]++] = region.seams.edges.length / PLAN_SEAM_FLOATS;
      staged[cursor[0]++] = free.length / PLAN_LINE_FLOATS;
      staged[cursor[0]++] = region.reach === null ? 0 : 1;
      const walls = region.walls?.surfaceEdges ?? NO_PLAN_FLOATS;
      staged[cursor[0]++] = walls.length / PLAN_RECT_FLOATS;
      const { room } = region;
      planes[cursor[1]++] = room.minX;
      planes[cursor[1]++] = room.minZ;
      planes[cursor[1]++] = room.maxX;
      planes[cursor[1]++] = room.maxZ;
      planes[cursor[1]++] = region.coverage.reachLdu;
      planes[cursor[1]++] = region.reach?.limitLdu ?? 0;
      for (let k = 0; k < free.length; k++) planes[cursor[1]++] = free[k] ?? 0;
      const surfaces = region.coverage.surfaceEdges;
      for (let k = 0; k < surfaces.length; k++) planes[cursor[1]++] = surfaces[k] ?? 0;
      const obstacles = region.obstacleEdges;
      for (let k = 0; k < obstacles.length; k++) planes[cursor[1]++] = obstacles[k] ?? 0;
      const seams = region.seams.edges;
      for (let k = 0; k < seams.length; k += PLAN_SEAM_FLOATS) {
        for (let j = 0; j < PLAN_LINE_FLOATS; j++) planes[cursor[1]++] = seams[k + j] ?? 0;
      }
      for (let k = 0; k < walls.length; k++) planes[cursor[1]++] = walls[k] ?? 0;
    }
    cursor[2] = words;
    cursor[3] = floats;
  }

  trackPlanStaged(words: Uint32Array, floats: Float64Array): Int32Array {
    const wordAt = this.exports.brr_layout_words(words.length) >>> WORD_SHIFT;
    const floatAt = this.exports.brr_layout_floats(floats.length) >>> FLOAT_SHIFT;
    this.memoryWords().set(words, wordAt);
    this.memoryFloats().set(floats, floatAt);
    this.planCursor[2] = words.length;
    this.planCursor[3] = floats.length;
    const found = this.trackPlanRun();
    return found.slice(0, this.planFoundCount);
  }

  trackPlanRun(): Int32Array {
    const cursor = this.planCursor;
    const count = this.exports.brr_layout_track_plan(cursor[2] ?? 0, cursor[3] ?? 0);
    if (count < 0) throw this.failure(count);
    this.planFoundCount = count;
    const out = this.exports.brr_layout_out() >>> WORD_SHIFT;
    if (this.planFound.length < count) this.planFound = new Int32Array(count * 2);
    const ints = this.memoryInts();
    for (let k = 0; k < count; k++) this.planFound[k] = ints[out + k] ?? 0;
    return this.planFound;
  }

  trackStraightRun(runs: KernelLaidRuns, placement: number): ReadonlyArray<number> {
    const placements = runs.straight.length;
    const ends = runs.endPartner.length;
    const routes = runs.straight.reduce((sum, lines) => sum + lines.length, 0);
    const words = new Uint32Array(
      RUN_HEADER_WORDS +
        placements * RUN_PLACEMENT_HEADER +
        routes * NETWORK_POSE_WORDS +
        1 +
        2 * ends,
    );
    let at = 0;
    words[at++] = placement;
    words[at++] = placements;
    words[at++] = ends;
    for (let p = 0; p < placements; p++) {
      const lines = runs.straight[p] ?? [];
      words[at++] = runs.endStart[p] ?? 0;
      words[at++] = lines.length;
      for (const line of lines) {
        writeNetworkPose(words, at, line);
        at += NETWORK_POSE_WORDS;
      }
    }
    words[at++] = runs.endStart[placements] ?? ends;
    for (let end = 0; end < ends; end++) {
      const partner = runs.endPartner[end] ?? -1;
      words[at++] = partner < 0 ? NO_PARTNER : partner;
    }
    for (let end = 0; end < ends; end++) words[at++] = runs.endPlacement[end] ?? 0;
    this.stageWords(words);
    const count = this.exports.brr_layout_track_straight_run(words.length);
    if (count < 0) throw this.failure(count);
    const out = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const ints = this.memoryInts();
    return Array.from({ length: count }, (_, k) => ints[out + k] ?? 0);
  }

  trackBranchSide({ side, travel, merges, choices }: KernelBranchSide): ReadonlyArray<number> {
    const count = STROKE_SIDE_FLOATS + choices.length * BRANCH_CHOICE_FLOATS;
    const floats = this.floatsView(count);
    floats.set([side.x, side.z, travel.x, travel.z, merges ? 1 : 0]);
    choices.forEach((choice, k) => {
      const at = STROKE_SIDE_FLOATS + k * BRANCH_CHOICE_FLOATS;
      floats[at] = choice.lineFrom.x;
      floats[at + 1] = choice.lineFrom.z;
      floats[at + 2] = choice.lineTo.x;
      floats[at + 3] = choice.lineTo.z;
      floats[at + 4] = choice.free.x;
      floats[at + 5] = choice.free.z;
      floats[at + 6] = choice.entry.x;
      floats[at + 7] = choice.entry.z;
      floats[at + 8] = choice.exit.x;
      floats[at + 9] = choice.exit.z;
      floats[at + 10] = choice.cost;
      floats[at + 11] = choice.clear ? 1 : 0;
    });
    const kept = this.exports.brr_layout_track_branch_side(count);
    if (kept < 0) throw this.failure(kept);
    const out = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const words = this.memoryInts();
    return Array.from({ length: kept }, (_, k) => words[out + k] ?? 0);
  }

  trackBeside({ start, pieces, candidates }: KernelBeside): ReadonlyArray<KernelBesideSite> {
    let length = 2;
    for (const piece of pieces) {
      length += 3 + 2 * piece.routes.length + piece.ends.length * BESIDE_END_WORDS;
    }
    for (const candidate of candidates) {
      length += 2 + 2 * candidate.routes.length + candidate.ends.length * NETWORK_POSE_WORDS;
    }
    const words = new Uint32Array(length);
    let at = 0;
    const routes = (list: ReadonlyArray<KernelBesideRoute>) => {
      words[at++] = list.length;
      for (const route of list) {
        words[at++] = route.from;
        words[at++] = route.to;
      }
    };
    words[at++] = pieces.length;
    words[at++] = candidates.length;
    for (const piece of pieces) {
      words[at++] = piece.liftable ? 1 : 0;
      routes(piece.routes);
      words[at++] = piece.ends.length;
      for (const end of piece.ends) {
        writeNetworkPose(words, at, end.pose);
        at += NETWORK_POSE_WORDS;
        words[at++] = end.yPlates >>> 0;
        words[at++] = end.frame;
        words[at++] = end.partner < 0 ? BESIDE_NO_PARTNER : end.partner;
      }
    }
    for (const candidate of candidates) {
      routes(candidate.routes);
      words[at++] = candidate.ends.length;
      for (const end of candidate.ends) {
        writeNetworkPose(words, at, end);
        at += NETWORK_POSE_WORDS;
      }
    }
    this.stageWords(words);
    const count = this.exports.brr_layout_track_beside(start, words.length);
    if (count < 0) throw this.failure(count);
    const out = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const memory = this.memoryWords();
    const sites: KernelBesideSite[] = [];
    for (let k = 0; k < count; k++) {
      const first = out + k * BESIDE_SITE_WORDS;
      const kind = memory[first] ?? BESIDE_STANDING;
      const piece = memory[first + 1] ?? 0;
      if (kind === BESIDE_LIFTABLE || kind === BESIDE_REACHED) {
        sites.push({ kind: kind === BESIDE_LIFTABLE ? "liftable" : "reached", piece });
        continue;
      }
      const role: KernelBesideRole = memory[first + 3] === BESIDE_CROSSING ? "crossing" : "turnout";
      const matched = [memory[first + 4] ?? 0, memory[first + 5] ?? 0] as const;
      const carries = [memory[first + 6] ?? 0, memory[first + 7] ?? 0] as const;
      const frame = memory[first + 8] ?? 0;
      if (kind === BESIDE_STANDING) {
        sites.push({ kind: "standing", piece, role, matched, carries, frame });
        continue;
      }
      const pose = first + BESIDE_SITE_HEAD;
      sites.push({
        kind: "attached",
        piece,
        candidate: memory[first + 2] ?? 0,
        role,
        matched,
        carries,
        frame,
        placement: {
          position: networkPosition(memory, pose),
          heading: memory[pose + NETWORK_POSITION_WORDS] ?? 0,
        },
      });
    }
    return sites;
  }

  trackRoomRun(turnable: boolean): Int32Array {
    const cursor = this.planCursor;
    const count = this.exports.brr_layout_track_room(
      cursor[2] ?? 0,
      cursor[3] ?? 0,
      turnable ? 1 : 0,
    );
    if (count < 0) throw this.failure(count);
    const out = this.exports.brr_layout_out() >>> WORD_SHIFT;
    if (this.planFound.length < count) this.planFound = new Int32Array(count * 2);
    const ints = this.memoryInts();
    for (let k = 0; k < count; k++) this.planFound[k] = ints[out + k] ?? 0;
    return this.planFound;
  }

  trackPlanRoom(pieces: number, sizes: Float64Array): void {
    const words = this.planFound;
    const bits = this.planRoomBits;
    for (let k = 0; k < PLAN_ROOM_FLOATS; k++) {
      const at = pieces + 2 + k * 2;
      bits[0] = (words[at] ?? 0) >>> 0;
      bits[1] = (words[at + 1] ?? 0) >>> 0;
      sizes[k] = this.planRoomValue[0] ?? Number.NaN;
    }
  }

  trackSeamKitNew(kit: number, frames: ReadonlyArray<KernelSeamFrame>): number {
    const out: number[] = [frames.length];
    const pose = ({ position, heading }: KernelSeamPose) => {
      for (let k = 0; k < ZETA_COEFFICIENTS; k++) out.push(Number(position[k] ?? 0));
      out.push(heading);
    };
    for (const frame of frames) {
      pose(frame.entry);
      pose(frame.exit);
      const { outline } = frame;
      out.push(OUTLINE_UNITS_PER_LDU, outline.x.length, outline.from.length, outline.ends.length);
      for (let p = 0; p < outline.x.length; p++) out.push(outline.x[p] ?? 0, outline.z[p] ?? 0);
      for (let e = 0; e < outline.from.length; e++) {
        out.push(outline.from[e] ?? 0, outline.to[e] ?? 0, outline.weight[e] ?? 0);
      }
      for (const end of outline.ends) pose(end);
    }
    this.floatsView(out.length).set(out);
    const handle = this.exports.brr_layout_track_seam_kit_new(kit, out.length);
    if (handle < 0) throw this.failure(handle);
    return handle;
  }

  trackSeamsSet(seams: ReadonlyArray<KernelTableSeam>): void {
    const floats = this.floatsView(seams.length * 4);
    seams.forEach((seam, s) => {
      floats[4 * s] = seam.axis;
      floats[4 * s + 1] = seam.line;
      floats[4 * s + 2] = seam.from;
      floats[4 * s + 3] = seam.to;
    });
    const count = this.exports.brr_layout_track_seams_set(seams.length * 4);
    if (count < 0) throw this.failure(count);
  }

  trackSeamRuns(
    kit: number,
    start: KernelSeamPose,
    goal: KernelSeamPose | null,
    run: ArrayLike<number>,
    length: number,
  ): number {
    const at = this.exports.brr_layout_words(length + 1) >>> WORD_SHIFT;
    const words = this.memoryWords();
    words[at] = length;
    for (let k = 0; k < length; k++) words[at + 1 + k] = run[k] ?? 0;
    const poseFloats = ZETA_COEFFICIENTS + 1;
    const staged = goal === null ? poseFloats : 2 * poseFloats;
    const floatAt = (this.exports.brr_layout_floats(staged) >>> 0) / 8;
    const floats = this.memoryFloats();
    writeSeamPose(floats, floatAt, start);
    if (goal !== null) writeSeamPose(floats, floatAt + poseFloats, goal);
    const count = this.exports.brr_layout_track_seam_runs(kit, staged, length + 1);
    if (count < 0) throw this.failure(count);
    const out = this.exports.brr_layout_out() >>> WORD_SHIFT;
    return this.memoryInts()[out + 1] ?? 0;
  }

  trackLadder({ pieces, turnout, moves, sidings }: KernelLadder): ReadonlyArray<KernelLaidPiece> {
    const ends = pieces.reduce((sum, piece) => sum + piece.length, 0);
    const words = new Uint32Array(
      1 + pieces.length + ends * NETWORK_POSE_WORDS + 4 + 1 + 3 * moves.length,
    );
    let at = 0;
    words[at++] = pieces.length;
    for (const piece of pieces) {
      words[at++] = piece.length;
      for (const end of piece) {
        writeNetworkPose(words, at, end);
        at += NETWORK_POSE_WORDS;
      }
    }
    for (const word of [turnout.piece, turnout.points, turnout.straight, turnout.branch]) {
      words[at++] = word;
    }
    words[at++] = moves.length;
    for (const { piece, from, to } of moves) {
      words[at++] = piece;
      words[at++] = from;
      words[at++] = to;
    }
    this.stageWords(words);
    const count = this.exports.brr_layout_track_ladder(sidings, words.length);
    if (count < 0) throw this.failure(count);
    const out = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const ints = this.memoryInts();
    return Array.from({ length: count }, (_, k) => {
      const first = out + k * LADDER_PIECE_WORDS;
      const position = Array.from({ length: ZETA_COEFFICIENTS }, (_unused, c) =>
        BigInt(ints[first + 1 + c] ?? 0),
      );
      return {
        piece: ints[first] ?? 0,
        placement: { position, heading: ints[first + 1 + ZETA_COEFFICIENTS] ?? 0 },
      };
    });
  }

  trackSwap({ freshEnds, laidEnds, laid }: KernelSwap): ReadonlyArray<KernelSwapped | null> {
    const words = new Uint32Array(
      3 +
        (freshEnds.length + laidEnds.length) * NETWORK_POSE_WORDS +
        laid.length * (NETWORK_POSE_WORDS + 2),
    );
    let at = 0;
    const putEnds = (ends: ReadonlyArray<Pose16>): void => {
      words[at++] = ends.length;
      for (const end of ends) {
        writeNetworkPose(words, at, end);
        at += NETWORK_POSE_WORDS;
      }
    };
    putEnds(freshEnds);
    putEnds(laidEnds);
    words[at++] = laid.length;
    for (const { pose, yPlates, rise } of laid) {
      writeNetworkPose(words, at, pose);
      at += NETWORK_POSE_WORDS;
      words[at++] = yPlates;
      words[at++] = rise;
    }
    this.stageWords(words);
    const count = this.exports.brr_layout_track_swap(words.length);
    if (count < 0) throw this.failure(count);
    const out = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const ints = this.memoryInts();
    const unsigned = this.memoryWords();
    return Array.from({ length: count }, (_, k) => {
      const first = out + k * SWAP_WORDS;
      if ((unsigned[first] ?? 0) !== SWAPPED) return null;
      const position = Array.from({ length: ZETA_COEFFICIENTS }, (_unused, c) => {
        const low = first + 1 + NETWORK_COEFFICIENT_WORDS * c;
        return BigInt.asIntN(
          NETWORK_COEFFICIENT_BITS,
          (BigInt(unsigned[low + 1] ?? 0) << NETWORK_WORD_BITS) | BigInt(unsigned[low] ?? 0),
        );
      });
      const headingAt = first + NETWORK_POSE_WORDS;
      return {
        pose: { position, heading: ints[headingAt] ?? 0 },
        yPlates: ints[headingAt + 1] ?? 0,
        rise: ints[headingAt + 2] ?? 0,
      };
    });
  }

  trackDescent(descent: KernelDescent): KernelDescentPlan | null {
    const obstacles = descent.obstacles ?? NO_DESCENT_OBSTACLES;
    this.stageWords(Uint32Array.from(obstacles, (blocked) => (blocked ? 1 : 0)));
    const count = this.exports.brr_layout_track_descent(
      descent.kit,
      descent.plates,
      descent.risePerPiece,
      descent.heading,
      obstacles.length,
    );
    if (count < 0) throw this.failure(count);
    if (count === 0) return null;
    const out = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const ints = this.memoryInts();
    const heights = out + 2 + DESCENT_CANDIDATES;
    return {
      chosen: ints[out + 1] ?? 0,
      loopsAt: Array.from({ length: DESCENT_CANDIDATES }, (_, c) => {
        const at = ints[out + 2 + c] ?? -1;
        return at < 0 ? null : at;
      }),
      yPlates: Int16Array.from({ length: count }, (_, i) => ints[heights + 2 * i] ?? 0),
      rises: Int8Array.from({ length: count }, (_, i) => ints[heights + 2 * i + 1] ?? 0),
    };
  }

  trackInsertionsPrepare(laid: ReadonlyArray<KernelLaidEnds>): void {
    const words: number[] = [laid.length];
    for (const placement of laid) {
      words.push(placement.piece, placement.yPlates >>> 0, placement.rise >>> 0);
      this.pushZetaPose(words, placement.pose);
      words.push(placement.ends.length);
      placement.ends.forEach((end, k) => {
        this.pushZetaPose(words, end);
        const partner = placement.partners[k] ?? -1;
        words.push(partner < 0 ? UNJOINED_END : partner);
      });
    }
    this.trackInsertionsCall(INSERTIONS_PREPARE, 0, 0, words);
  }

  trackInsertions(
    held: KernelHeldBlueprint,
    liftable: number,
    through: number,
  ): ReadonlyArray<KernelCutIn> {
    const words: number[] = [held.ends.length];
    for (const end of held.ends) this.pushZetaPose(words, end);
    words.push(held.pieces.length);
    for (const { piece, placement } of held.pieces) {
      words.push(piece);
      this.pushZetaPose(words, placement);
    }
    const read = this.trackInsertionsCall(INSERTIONS_QUERY, through, liftable, words);
    const cuts: KernelCutIn[] = [];
    for (let c = 0; c < read.count; c++) {
      const placement = read.pose();
      const yPlates = read.word() | 0;
      const joins = read.word();
      const ends = [read.word(), read.word()] as const;
      const otherRuns = read.word();
      const off = read.word() === 1;
      const offStuds = read.float();
      const line = read.pose();
      const bypass = (read.word() | 0) as -1 | 0 | 1;
      const replaces = Array.from({ length: read.word() }, () => read.word());
      const offJointStuds = off ? offStuds : null;
      cuts.push({
        placement,
        yPlates,
        joins,
        ends,
        otherRuns,
        offJointStuds,
        line,
        bypass,
        replaces,
      });
    }
    return cuts;
  }

  trackStraightThrough(liftable: number, through: number): KernelStraight | null {
    const read = this.trackInsertionsCall(INSERTIONS_STRAIGHT, through, liftable, []);
    const kind = read.word();
    const studs = read.float();
    if (kind === STRAIGHT_LEVEL) return { kind: "level", studs };
    return kind === STRAIGHT_RAMP ? { kind: "ramp" } : null;
  }

  private pushZetaPose(words: number[], at: KernelZetaPose): void {
    for (let k = 0; k < ZETA_COEFFICIENTS; k++) {
      const bits = BigInt.asUintN(NETWORK_COEFFICIENT_BITS, at.position[k] ?? 0n);
      words.push(Number(bits & NETWORK_WORD_MASK), Number(bits >> NETWORK_WORD_BITS));
    }
    words.push(at.heading >>> 0);
  }

  private trackInsertionsCall(mode: number, through: number, liftable: number, words: number[]) {
    this.stageWords(Uint32Array.from(words));
    const count = this.exports.brr_layout_track_insertions(mode, through, liftable, words.length);
    if (count < 0) throw this.failure(count);
    const memory = this.memoryWords();
    let at = (this.exports.brr_layout_out() >>> WORD_SHIFT) + 1;
    const word = (): number => memory[at++] ?? 0;
    const float = (): number => {
      const low = BigInt(word());
      CUT_IN_FLOAT.setBigUint64(0, (BigInt(word()) << 32n) | low, true);
      return CUT_IN_FLOAT.getFloat64(0, true);
    };
    const pose = (): KernelZetaPose => {
      const position = Array.from({ length: ZETA_COEFFICIENTS }, () => {
        const low = BigInt(word());
        return BigInt.asIntN(64, (BigInt(word()) << 32n) | low);
      });
      return { position, heading: word() | 0 };
    };
    return { count, word, float, pose };
  }

  private stagePositions(first: KernelZetaPose, second: KernelZetaPose): void {
    const at = this.exports.brr_layout_words(2 * NETWORK_POSITION_WORDS) >>> WORD_SHIFT;
    const words = this.memoryWords();
    writeNetworkCoefficients(words, at, first.position);
    writeNetworkCoefficients(words, at + NETWORK_POSITION_WORDS, second.position);
  }

  closureBegin(begin: KernelClosureBegin): number {
    const floats = this.floatsView(2 + ZETA_COEFFICIENTS + 1);
    floats[0] = begin.originX;
    floats[1] = begin.originZ;
    for (let k = 0; k < ZETA_COEFFICIENTS; k++) floats[2 + k] = begin.finalCoefficients[k] ?? 0;
    floats[2 + ZETA_COEFFICIENTS] = begin.fewestPieces;
    const words: number[] = [];
    if (begin.run === null) words.push(NO_RUN);
    else words.push(begin.run.length, ...begin.run);
    words.push(begin.withinTurns.length);
    for (const run of begin.withinTurns) words.push(run.length, ...run);
    if (begin.asksClearing) words.push(CLEARING_ASKED);
    this.stageWords(Uint32Array.from(words));
    const handle = this.exports.brr_layout_closure_begin(
      begin.kit,
      begin.clearance,
      begin.studlessTops,
      begin.startHeading,
      begin.finalHeading,
      begin.startOwner,
      begin.goalOwner,
      words.length,
      begin.arcLeftLdu ?? Number.POSITIVE_INFINITY,
    );
    if (handle < 0) throw this.failure(handle);
    return handle;
  }

  closureAdvance(handle: number, budget: number, query: Int32Array): KernelClosureStatus {
    if (!Number.isInteger(budget) || budget < 0 || budget > MAX_CLOSURE_WORK) {
      throw new RangeError(`closure work ${budget} is not a whole number from 0 to 2^30 - 1`);
    }
    if (query.length < SUPPORT_QUERY_WORDS) {
      throw new RangeError(
        `a support query needs ${SUPPORT_QUERY_WORDS} words, not ${query.length}`,
      );
    }
    const status = this.exports.brr_layout_closure_advance(handle, budget);
    switch (status) {
      case CLOSURE_EXACT:
        return "exact";
      case CLOSURE_BLOCKED:
        return "blocked";
      case CLOSURE_LIMIT:
        return "limit";
      case CLOSURE_PENDING:
        return "pending";
      case CLOSURE_NEEDS_SUPPORT:
        this.readClosureQuery(query, SUPPORT_QUERY_WORDS);
        return "support";
      case CLOSURE_NEEDS_CLEARING:
        this.readClosureQuery(query, CLEAR_QUERY_WORDS);
        return "clearing";
      default:
        throw this.failure(status);
    }
  }

  private readClosureQuery(query: Int32Array, length: number): void {
    if (query.length < length) {
      throw new RangeError(`a clearing query needs ${length} words, not ${query.length}`);
    }
    const at = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const words = this.memoryInts();
    for (let w = 0; w < length; w++) query[w] = words[at + w] ?? 0;
  }

  trackDrag(
    op: number,
    kit: number,
    clearance: number,
    studlessTops: number,
    startHeading: number,
    finalHeading: number,
    startOwner: number,
    goalOwner: number,
    words: Uint32Array,
    wordCount: number,
    floats: Float64Array,
    floatCount: number,
  ): number {
    const floatAt = this.exports.brr_layout_floats(floatCount) >>> 3;
    const staged = this.memoryFloats();
    for (let k = 0; k < floatCount; k++) staged[floatAt + k] = floats[k] ?? 0;
    const length = 3 + wordCount;
    const at = this.exports.brr_layout_words(length) >>> WORD_SHIFT;
    const memory = this.memoryWords();
    memory[at] = DRAG_CHANNEL;
    memory[at + 1] = op;
    memory[at + 2] = floatCount;
    for (let k = 0; k < wordCount; k++) memory[at + 3 + k] = words[k] ?? 0;
    const status = this.exports.brr_layout_closure_begin(
      kit,
      clearance,
      studlessTops,
      startHeading,
      finalHeading,
      startOwner,
      goalOwner,
      length,
    );
    if (status < 0) throw this.failure(status);
    return status;
  }

  trackDragBlocker(
    clearance: number,
    joinedIn: number,
    heading: number,
    words: Uint32Array,
    wordCount: number,
    floats: Float64Array,
    floatCount: number,
  ): number {
    const floatAt = this.exports.brr_layout_floats(floatCount) >>> 3;
    const staged = this.memoryFloats();
    for (let k = 0; k < floatCount; k++) staged[floatAt + k] = floats[k] ?? 0;
    const length = 3 + wordCount;
    const at = this.exports.brr_layout_words(length) >>> WORD_SHIFT;
    const memory = this.memoryWords();
    memory[at] = DRAG_CHANNEL;
    memory[at + 1] = DRAG_BLOCKER;
    memory[at + 2] = floatCount;
    for (let k = 0; k < wordCount; k++) memory[at + 3 + k] = words[k] ?? 0;
    const status = this.exports.brr_layout_closure_begin(
      0,
      clearance,
      joinedIn,
      heading,
      0,
      0,
      0,
      length,
    );
    if (status < 0) throw this.failure(status);
    return this.closureBlocker();
  }

  trackClearanceAppend(handle: number, outline: Float64Array): void {
    const wordAt = this.exports.brr_layout_words(1) >>> WORD_SHIFT;
    this.memoryWords()[wordAt] = outline.length;
    const floatAt = this.exports.brr_layout_floats(outline.length) >>> 3;
    const staged = this.memoryFloats();
    for (let k = 0; k < outline.length; k++) staged[floatAt + k] = outline[k] ?? 0;
    const count = this.exports.brr_layout_clearance_add(handle, 1, outline.length);
    if (count < 0) throw this.failure(count);
  }

  trackDragStep(handle: number): number {
    const status = this.exports.brr_layout_closure_advance(handle, 0);
    if (status < 0) throw this.failure(status);
    return status;
  }

  trackDragStart(): number {
    return this.exports.brr_layout_out() >>> WORD_SHIFT;
  }

  trackDragInts(): Int32Array {
    return this.memoryInts();
  }

  trackDragQuery(
    op: number,
    clearance: number,
    studlessTops: number,
    floatA: number,
    floatB: number,
    floats: Float64Array,
    floatCount: number,
  ): number {
    const floatAt = this.exports.brr_layout_floats(floatCount) >>> 3;
    const staged = this.memoryFloats();
    staged[floatAt] = floatA;
    staged[floatAt + 1] = floatB;
    for (let k = 2; k < floatCount; k++) staged[floatAt + k] = floats[k] ?? 0;
    const at = this.exports.brr_layout_words(3) >>> WORD_SHIFT;
    const memory = this.memoryWords();
    memory[at] = DRAG_CHANNEL;
    memory[at + 1] = op;
    memory[at + 2] = floatCount;
    const status = this.exports.brr_layout_closure_begin(0, clearance, studlessTops, 0, 0, 0, 0, 3);
    if (status < 0) throw this.failure(status);
    return status;
  }

  private trackOutView: Int32Array | null = null;
  private trackOutAt = -1;

  trackOut(): Int32Array {
    const at = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const ints = this.memoryInts();
    if (
      this.trackOutView === null ||
      this.trackOutView.buffer !== ints.buffer ||
      this.trackOutAt !== at
    ) {
      this.trackOutAt = at;
      this.trackOutView = ints.subarray(at);
    }
    return this.trackOutView;
  }

  closureRun(): number[] {
    const at = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const words = this.memoryInts();
    const length = words[at] ?? 0;
    const frames: number[] = [];
    for (let k = 1; k <= length; k++) frames.push(words[at + k] ?? 0);
    return frames;
  }

  closureBlocker(): number {
    return this.memoryInts()[this.exports.brr_layout_out() >>> WORD_SHIFT] ?? 0;
  }

  readonly clearing = new Float64Array(CLEARING_FIELDS);

  closureEnd(start: { readonly position: ArrayLike<bigint> }, query: Int32Array): KernelEndPose {
    return closureEndOf(start, query);
  }

  closureClearing(query: Int32Array): Float64Array {
    return closureClearingOf(query, this.clearing);
  }

  closureAnswer(
    handle: number,
    supported: boolean,
    skips: { readonly ids: Int32Array; readonly length: number } = NO_CLOSURE_SKIPS,
  ): void {
    const count = supported ? skips.length : 0;
    if (count > 0) {
      const at = this.exports.brr_layout_words(count) >>> WORD_SHIFT;
      const memory = this.memoryInts();
      for (let k = 0; k < count; k++) memory[at + k] = skips.ids[k] ?? -1;
    }
    const status = this.exports.brr_layout_closure_answer(handle, supported ? 1 : 0, count);
    if (status < 0) throw this.failure(status);
  }

  closureDrop(handle: number): void {
    this.exports.brr_layout_closure_drop(handle);
  }

  guidewayNew(guideway: KernelGuideway): {
    readonly handle: number;
    readonly refused: ReadonlyArray<number>;
  } {
    const { routes, successorStart, successors } = guideway;
    let floatCount = 0;
    for (const route of routes) floatCount += ROUTE_FLOATS + route.segments.length * SEGMENT_FLOATS;
    const words = new Uint32Array(
      routes.length * ROUTE_WORDS + successorStart.length + successors.length,
    );
    const floats = this.floatsView(floatCount);
    let w = 0;
    let f = 0;
    for (const route of routes) {
      for (const pose of [route.start, route.end]) {
        for (let k = 0; k < ZETA_COEFFICIENTS; k++) words[w++] = (pose.coefficients[k] ?? 0) >>> 0;
        words[w++] = pose.heading;
      }
      words[w++] = route.owner;
      words[w++] = route.segments.length;
      floats[f++] = route.railLowLdu;
      floats[f++] = route.railHighLdu;
      floats[f++] = route.slope;
      floats[f++] = route.frameXLdu;
      floats[f++] = route.frameZLdu;
      for (const segment of route.segments) {
        if (segment.kind === "arc") {
          floats[f++] = SEGMENT_ARC;
          floats[f++] = segment.radiusLdu;
          floats[f++] = segment.sweepRadians;
        } else {
          floats[f++] = 0;
          floats[f++] = segment.lengthLdu;
          floats[f++] = 0;
        }
      }
    }
    for (let k = 0; k < successorStart.length; k++) words[w++] = successorStart[k] ?? 0;
    for (let k = 0; k < successors.length; k++) words[w++] = successors[k] ?? 0;
    this.stageWords(words);
    const handle = this.exports.brr_layout_guideway_new(routes.length, successors.length);
    if (handle < 0) throw this.failure(handle);
    const refusedCount = this.exports.brr_layout_guideway_refused(handle);
    if (refusedCount < 0) throw this.failure(refusedCount);
    const refused = Array.from(
      new Uint32Array(
        this.exports.memory.buffer,
        this.exports.brr_layout_out() >>> 0,
        refusedCount,
      ),
    );
    return { handle, refused };
  }

  guidewayRiding(
    guideway: number,
    rails: Uint32Array,
    identified: Uint32Array,
    edges: Float64Array,
    chosen: Uint32Array,
    models: ReadonlyArray<KernelModelFrame>,
    vehicles: ReadonlyArray<KernelAuthoredVehicle>,
    shapes: KernelShapes,
    bands: ReadonlyArray<readonly [string, string] | null>,
  ): KernelRiding {
    this.mirror(shapes);
    const wheelWords = vehicles.reduce(
      (sum, vehicle) => sum + 1 + vehicle.wheels.reduce((own, wheel) => own + (wheel ? 3 : 1), 0),
      1 + bands.length,
    );
    const wheelFloats = vehicles.reduce(
      (sum, vehicle) =>
        sum +
        vehicle.wheels.reduce(
          (own, wheel) => own + (wheel ? INSTANCE_FLOATS + wheel.profiles.length : 0),
          0,
        ),
      0,
    );
    const wordCount =
      wheelWords +
      rails.length +
      chosen.length +
      identified.length +
      1 +
      models.length +
      vehicles.reduce(
        (sum, vehicle) =>
          sum +
          RIDING_HEADER_WORDS +
          vehicle.contacts.length +
          (facesOf(vehicle.frontCoupler) + facesOf(vehicle.rearCoupler)) * STAGED_FACE_WORDS,
        0,
      );
    const floatCount =
      wheelFloats +
      edges.length +
      models.length * MODEL_FRAME_FLOATS +
      vehicles.reduce(
        (sum, vehicle) =>
          sum +
          RIDING_VEHICLE_FLOATS +
          3 * vehicle.axles.length +
          2 * vehicle.contacts.length +
          6 +
          2 * INSTANCE_FLOATS,
        0,
      );
    const words = new Uint32Array(wordCount);
    words.set(rails, 0);
    words.set(chosen, rails.length);
    words.set(identified, rails.length + chosen.length);
    const floats = new Float64Array(floatCount);
    let w = rails.length + chosen.length + identified.length;
    let f = 0;
    floats.set(edges, 0);
    f += edges.length;
    words[w++] = models.length;
    for (const model of models) {
      words[w++] = model.rot;
      floats[f++] = model.x;
      floats[f++] = model.z;
      floats[f++] = model.yPlates;
      floats.set(model.shift, f);
      f += 3;
    }
    for (const vehicle of vehicles) {
      const frontFaces = facesOf(vehicle.frontCoupler);
      const rearFaces = facesOf(vehicle.rearCoupler);
      words[w++] = vehicle.model;
      words[w++] = vehicle.axles.length;
      words[w++] = vehicle.contacts.length;
      words[w++] = frontFaces;
      words[w++] = rearFaces;
      words[w++] = vehicle.frontJoint ? 1 : 0;
      words[w++] = vehicle.rearJoint ? 1 : 0;
      for (const contact of vehicle.contacts) words[w++] = contact.rail;
      floats[f++] = vehicle.origin[0];
      floats[f++] = vehicle.origin[1];
      floats[f++] = vehicle.yaw;
      for (let k = 0; k < 3; k++) floats[f++] = vehicle.front[k] ?? 0;
      for (let k = 0; k < 3; k++) floats[f++] = vehicle.rear[k] ?? 0;
      for (const axle of vehicle.axles) {
        for (let k = 0; k < 3; k++) floats[f++] = axle[k] ?? 0;
      }
      for (const contact of vehicle.contacts) floats[f++] = contact.top;
      for (const contact of vehicle.contacts) floats[f++] = contact.spread;
      for (const joint of [vehicle.frontJoint, vehicle.rearJoint]) {
        for (let k = 0; k < 3; k++) floats[f++] = joint?.[k] ?? 0;
      }
      for (const coupler of [vehicle.frontCoupler, vehicle.rearCoupler]) {
        if (coupler) {
          stageFaces(coupler.faces, words, w);
          w += stagedFaceCount(coupler.faces) * STAGED_FACE_WORDS;
          for (let k = 0; k < INSTANCE_FLOATS; k++) floats[f++] = coupler.instance[k] ?? 0;
        } else {
          floats.set(IDENTITY_INSTANCE, f);
          f += INSTANCE_FLOATS;
        }
      }
    }
    const exact: string[] = [];
    words[w++] = bands.length;
    for (const band of bands) {
      words[w++] = band === null ? 0 : 1;
      if (band) exact.push(band[0], band[1]);
    }
    for (const vehicle of vehicles) {
      words[w++] = vehicle.wheels.length;
      for (const wheel of vehicle.wheels) {
        if (!wheel) {
          words[w++] = 0;
          continue;
        }
        words[w++] = 1;
        words[w++] = wheel.rows.length;
        words[w++] = wheel.profiles.length / WHEEL_PROFILE_FLOATS;
        for (const values of [wheel.instance, wheel.profiles]) {
          for (let k = 0; k < values.length; k++) floats[f++] = values[k] ?? 0;
        }
        for (const row of wheel.rows) exact.push(rowText(row));
      }
    }
    this.stageWords(words);
    this.floatsView(floatCount).set(floats);
    const count = this.exports.brr_layout_guideway_riding(
      guideway,
      vehicles.length,
      this.stageText(exact.join(" ")),
    );
    if (count < 0) throw this.failure(count);
    const out = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const outFloats = (this.exports.brr_layout_out_floats() >>> 0) / Float64Array.BYTES_PER_ELEMENT;
    const readWords = this.memoryWords().slice(out);
    const readFloats = this.memoryFloats().slice(outFloats, outFloats + count);
    const trains: KernelRidingTrain[] = [];
    let at = 0;
    for (let t = 0; t < count; t++) {
      const edge = readWords[at++] ?? 0;
      const linkCount = readWords[at++] ?? 0;
      const legCount = readWords[at++] ?? 0;
      const links: KernelRidingLink[] = [];
      for (let k = 0; k < linkCount; k++) {
        links.push({ vehicle: readWords[at++] ?? 0, reversed: (readWords[at++] ?? 0) === 1 });
      }
      const legs: [number, number][] = [];
      for (let k = 0; k < legCount; k++) {
        legs.push([readWords[at++] ?? 0, readWords[at++] ?? 0]);
      }
      trains.push({ edge, offsetLdu: readFloats[t] ?? 0, links, legs });
    }
    const offCount = readWords[at++] ?? 0;
    const offRails = Array.from({ length: offCount }, () => readWords[at++] ?? 0);
    const unidentifiedCount = readWords[at++] ?? 0;
    const unidentified = Array.from({ length: unidentifiedCount }, () => readWords[at++] ?? 0);
    return { trains, offRails, unidentified };
  }

  guidewayDrop(handle: number): void {
    this.exports.brr_layout_guideway_drop(handle);
  }

  envelopeNew(guideway: number, trains: ReadonlyArray<KernelTrainSection>): number | "refused" {
    const words: number[] = [];
    let floatCount = 0;
    for (const train of trains) {
      floatCount += GUIDE_FLOATS + train.bogies.length * BOGIE_FLOATS + train.body.length;
      for (const bogie of train.bogies) floatCount += bogie.boxes.length;
    }
    const floats = this.floatsView(floatCount);
    let f = 0;
    for (const train of trains) {
      words.push(
        ...guideWords(train.front),
        ...guideWords(train.rear),
        train.bogies.length,
        boxCount(train.body),
        train.starts.length,
      );
      for (const bogie of train.bogies) words.push(boxCount(bogie.boxes));
      words.push(...train.starts);
      for (const value of [...guideFloats(train.front), ...guideFloats(train.rear)]) {
        floats[f++] = value;
      }
      for (const bogie of train.bogies) {
        floats[f++] = bogie.leadLdu;
        floats[f++] = bogie.trailLdu;
        floats[f++] = bogie.axleZLdu;
        floats[f++] = bogie.pivotXLdu;
        floats[f++] = bogie.pivotZLdu;
      }
      floats.set(train.body, f);
      f += train.body.length;
      for (const bogie of train.bogies) {
        floats.set(bogie.boxes, f);
        f += bogie.boxes.length;
      }
    }
    if (words.length < trains.length * SECTION_WORDS) throw new Error("envelope staging is short");
    this.stageWords(Uint32Array.from(words));
    const handle = this.exports.brr_layout_envelope_new(guideway, trains.length);
    if (handle === BAD_SECTION) return "refused";
    if (handle < 0) throw this.failure(handle);
    return handle;
  }

  envelopeSize(handle: number): number {
    const size = this.exports.brr_layout_envelope_size(handle);
    if (size < 0) throw this.failure(size);
    return size;
  }

  envelopeCheck(handle: number, boxes: Float64Array, budget: number): KernelClearance {
    const verdict = this.envelopeCheckStart(handle, boxes, boxCount(boxes), budget, MAX_UNITS);
    if (!verdict) throw this.failure(WORK_PENDING);
    return verdict;
  }

  envelopeCheckStart(
    handle: number,
    boxes: Float64Array,
    count: number,
    budget: number,
    units: number,
  ): KernelClearance | null {
    const floats = count * ENVELOPE_BOX_FLOATS;
    if (!Number.isSafeInteger(count) || count < 0 || floats > boxes.length) {
      throw new RangeError(`${count} boxes don't fit in ${boxes.length} floats`);
    }
    const at =
      (this.exports.brr_layout_floats(boxes.length) >>> 0) / Float64Array.BYTES_PER_ELEMENT;
    this.memoryFloats().set(boxes, at);
    return this.clearanceOf(this.exports.brr_layout_envelope_check(handle, count, budget, units));
  }

  envelopeCheckResume(handle: number, units: number): KernelClearance | null {
    return this.clearanceOf(this.exports.brr_layout_envelope_resume(handle, units));
  }

  private clearanceOf(verdict: number): KernelClearance | null {
    switch (verdict) {
      case WORK_PENDING:
        return null;
      case ENVELOPE_CLEAR:
        return CLEARANCE_CLEAR;
      case ENVELOPE_UNSURE:
        return CLEARANCE_UNSURE;
      case ENVELOPE_CONFLICT: {
        const floats = this.memoryFloats();
        const words = this.memoryWords();
        const w = (this.exports.brr_layout_out() >>> 0) / Uint32Array.BYTES_PER_ELEMENT;
        const f = (this.exports.brr_layout_out_floats() >>> 0) / Float64Array.BYTES_PER_ELEMENT;
        const reachedBy = words[w + WITNESS_REACHED_COUNT] ?? 0;
        const sections: number[] = [];
        for (let k = 0; k < reachedBy; k++) sections.push(words[w + WITNESS_WORDS + k] ?? 0);
        return {
          kind: "conflict",
          sections,
          edge: words[w] ?? 0,
          run: words[w + 1] ?? 0,
          s: floats[f] ?? 0,
          xLdu: floats[f + 1] ?? 0,
          zLdu: floats[f + 2] ?? 0,
        };
      }
      default:
        throw this.failure(verdict);
    }
  }

  envelopeOutline(handle: number, stepLdu: number, pairs: number): Float64Array | null {
    const segments = this.exports.brr_layout_envelope_outline(handle, stepLdu, pairs);
    if (segments === WORK_PENDING) return null;
    if (segments < 0) throw this.failure(segments);
    return new Float64Array(
      this.exports.memory.buffer,
      this.exports.brr_layout_out_floats() >>> 0,
      segments * ENVELOPE_SEGMENT_FLOATS,
    ).slice();
  }

  envelopeOutlineRoutes(count: number): Uint32Array {
    return new Uint32Array(
      this.exports.memory.buffer,
      this.exports.brr_layout_envelope_outline_routes() >>> 0,
      count,
    ).slice();
  }

  envelopeDrop(handle: number): void {
    this.exports.brr_layout_envelope_drop(handle);
  }

  routesNew(graph: KernelRouteGraph, trains: number): number {
    const edges = graph.edgeLengthLdu.length;
    const successors = graph.successors.length;
    const words = new Uint32Array(edges * 2 + 1 + successors);
    let w = 0;
    for (let e = 0; e <= edges; e++) words[w++] = graph.successorStart[e] ?? 0;
    for (let s = 0; s < successors; s++) words[w++] = graph.successors[s] ?? 0;
    for (let e = 0; e < edges; e++) words[w++] = graph.edgePlacement[e] ?? 0;
    const floats = this.floatsView(edges);
    for (let e = 0; e < edges; e++) floats[e] = graph.edgeLengthLdu[e] ?? 0;
    this.stageWords(words);
    const handle = this.exports.brr_layout_routes_new(edges, successors, trains);
    if (handle < 0) throw this.failure(handle);
    return handle;
  }

  routesDrop(handle: number): void {
    this.exports.brr_layout_routes_drop(handle);
  }

  routesFind(handle: number, train: number, edge: number): KernelTrainRoute[] {
    const count = this.exports.brr_layout_routes_find(handle, train, edge);
    if (count < 0) throw this.failure(count);
    const at = this.exports.brr_layout_out() >>> 0;
    const buffer = this.exports.memory.buffer;
    const words = new Uint32Array(buffer, at);
    const view = new DataView(buffer, at);
    const found: KernelTrainRoute[] = [];
    let w = 0;
    for (let r = 0; r < count; r++) {
      const size = words[w + 4] ?? 0;
      found.push({
        kind: words[w] === ROUTE_KIND_SHUTTLE ? "shuttle" : "loop",
        behind: words[w + 1] === 1,
        lengthLdu: view.getFloat64(w * 4 + 8, true),
        edges: Int32Array.from(
          words.subarray(w + ROUTE_HEADER_WORDS, w + ROUTE_HEADER_WORDS + size),
        ),
      });
      w += ROUTE_HEADER_WORDS + size;
    }
    return found;
  }

  routesAssign(handle: number, train: number, route: number, front: number): boolean {
    const status = this.exports.brr_layout_routes_assign(handle, train, route, front);
    if (status < 0) throw this.failure(status);
    return status === 1;
  }

  routesDispatch(handle: number, fronts: ArrayLike<number>, chosen: Int32Array): number {
    this.stageWords(Uint32Array.from(fronts));
    const status = this.exports.brr_layout_routes_dispatch(handle);
    if (status < 0) throw this.failure(status);
    const at = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const words = this.memoryInts();
    for (let t = 0; t < chosen.length; t++) chosen[t] = words[at + t] ?? -1;
    return status;
  }

  routesFollow(handle: number, train: number, edge: number): number {
    return this.exports.brr_layout_routes_follow(handle, train, edge);
  }

  routesMotion(
    handle: number,
    train: number,
    front: number,
    offsetLdu: number,
    stopped: boolean,
  ): number {
    return this.exports.brr_layout_routes_motion(handle, train, front, offsetLdu, stopped ? 1 : 0);
  }

  routesTurned(handle: number, train: number, front: number): void {
    const status = this.exports.brr_layout_routes_turned(handle, train, front);
    if (status < 0) throw this.failure(status);
  }

  private floatsView(count: number): Float64Array {
    const at = this.exports.brr_layout_floats(count) >>> 0;
    return new Float64Array(this.exports.memory.buffer, at, count);
  }

  private slantedView: Float64Array = new Float64Array(0);
  private slantedViewAt = -1;

  private slantedFloats(count: number): Float64Array {
    const at = this.exports.brr_layout_floats(count) >>> 0;
    if (
      this.slantedView.buffer !== this.exports.memory.buffer ||
      this.slantedViewAt !== at ||
      this.slantedView.length < count
    ) {
      this.slantedView = new Float64Array(this.exports.memory.buffer, at, count);
      this.slantedViewAt = at;
    }
    return this.slantedView;
  }

  solverNew(families: ReadonlyArray<SolverFamily>, shapes?: KernelShapes): number {
    if (shapes) {
      this.mirror(shapes);
      this.bindShapes(shapes);
    }
    const at = this.exports.brr_layout_words(families.length) >>> WORD_SHIFT;
    const words = this.memoryWords();
    for (let f = 0; f < families.length; f++) {
      words[at + f] = families[f] === "sparse" ? SOLVER_SPARSE : SOLVER_STUDS;
    }
    return this.solver(this.exports.brr_layout_solver_new(families.length));
  }

  solverReach(handle: number): number {
    return this.solver(this.exports.brr_layout_solver_reach(handle));
  }

  solverLoad(handle: number, part: number, model: KernelConnectorColumns): void {
    const count = model.count;
    const instances = model.instanceStart.length - 1;
    const at = this.exports.brr_layout_words(count * SOLVER_CONNECTOR_WORDS + instances + 1);
    const words = this.memoryWords();
    let w = at >>> WORD_SHIFT;
    for (let i = 0; i < count; i++) {
      words[w++] = model.origin[i * 3] ?? 0;
      words[w++] = model.origin[i * 3 + 1] ?? 0;
      words[w++] = model.origin[i * 3 + 2] ?? 0;
      words[w++] = (model.axis[i] ?? 0) % AXIS_CODES;
      words[w++] = model.gender[i] ?? 0;
      words[w++] = model.source[i] ?? 0;
      words[w++] = model.status[i] ?? 0;
      words[w++] = model.instance[i] ?? 0;
      words[w++] = model.shape[i] ?? 0;
    }
    for (let k = 0; k <= instances; k++) words[w++] = model.instanceStart[k] ?? 0;
    const matrices = instanceRotations(model);
    const rotations = this.stageFloats(instances * ROTATION_FLOATS);
    const floats = this.floatView;
    for (let k = 0; k < instances; k++) {
      const from = k * INSTANCE_MATRIX_FLOATS;
      const to = rotations + k * ROTATION_FLOATS;
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
          floats[to + r * 3 + c] =
            matrices.length >= from + INSTANCE_MATRIX_FLOATS
              ? (matrices[from + r * 4 + c] ?? 0)
              : Number(r === c);
        }
      }
    }
    this.solver(
      this.exports.brr_layout_solver_load_rotated(
        handle,
        lowHalf(part),
        highHalf(part),
        count,
        instances,
        model.transient ? 1 : 0,
      ),
    );
  }

  solverUnload(handle: number, part: number): void {
    this.solver(this.exports.brr_layout_solver_unload(handle, lowHalf(part), highHalf(part)));
  }

  solverPin(handle: number, parts: ReadonlyArray<number>): void {
    const words = new Uint32Array(parts.length * 2);
    parts.forEach((part, i) => words.set(partHalves(part), i * 2));
    this.stageWords(words);
    this.solver(this.exports.brr_layout_solver_pin(handle, parts.length));
  }

  solverInsert(handle: number, part: number, pose: KernelPose, owner: number): void {
    this.solver(
      this.exports.brr_layout_solver_insert(
        handle,
        lowHalf(part),
        highHalf(part),
        pose.x,
        pose.z,
        pose.yPlates,
        pose.rot,
        owner,
      ),
    );
  }

  solverRemove(handle: number, part: number, pose: KernelPose, owner: number): boolean {
    return (
      this.solver(
        this.exports.brr_layout_solver_remove(
          handle,
          lowHalf(part),
          highHalf(part),
          pose.x,
          pose.z,
          pose.yPlates,
          pose.rot,
          owner,
        ),
      ) === SOLVER_FORGOTTEN
    );
  }

  solverClear(handle: number): void {
    this.solver(this.exports.brr_layout_solver_clear(handle));
  }

  solverWithdraw<T extends object>(
    handle: number,
    placements: ReadonlyArray<KernelWithdrawn<T> | undefined>,
    count: number,
    keys: KernelKeyOf<T>,
  ): boolean {
    let staged = 0;
    if (this.withdrawnKeys.length < count) this.withdrawnKeys = new Float64Array(count * 2);
    for (let k = 0; k < count; k++) {
      const entry = placements[k];
      if (entry) this.withdrawnKeys[k] = keys.keyOf(entry[1].model);
    }
    let w = this.exports.brr_layout_words(count * SOLVER_PLACED_WORDS) >>> WORD_SHIFT;
    const words = this.memoryWords();
    for (let k = 0; k < count; k++) {
      const entry = placements[k];
      if (!entry) continue;
      const { pose } = entry[1];
      const part = this.withdrawnKeys[k] ?? 0;
      words[w++] = entry[0];
      words[w++] = lowHalf(part);
      words[w++] = highHalf(part);
      words[w++] = pose.x;
      words[w++] = pose.z;
      words[w++] = pose.yPlates;
      words[w++] = pose.rot;
      staged++;
    }
    return this.solver(this.exports.brr_layout_solver_withdraw(handle, staged)) === SOLVER_AFRESH;
  }

  solverWithdrawn(handle: number): void {
    this.solver(this.exports.brr_layout_solver_withdrawn(handle));
  }

  solverRestore(handle: number): void {
    this.solver(this.exports.brr_layout_solver_restore(handle));
  }

  solverRevision(handle: number): number {
    return this.solver(this.exports.brr_layout_solver_revision(handle));
  }

  solverBoxSeat(
    handle: number,
    part: number,
    rot: number,
    ray: ArrayLike<number>,
    reach: number,
    skipOwner: number | null,
    out: Int32Array,
  ): boolean {
    const at = this.stageFloats(BOX_SEAT_FLOATS);
    const floats = this.floatView;
    for (let k = 0; k < 6; k++) floats[at + k] = ray[k] ?? 0;
    floats[at + 6] = reach;
    const found = this.solver(
      this.exports.brr_layout_solver_box_seat(
        handle,
        lowHalf(part),
        highHalf(part),
        rot,
        skipOwner ?? 0,
        skipOwner === null ? 0 : 1,
      ),
    );
    if (found !== 1) return false;
    const from = this.exports.brr_layout_out() >>> WORD_SHIFT;
    out.set(this.memoryInts().subarray(from, from + BOX_SEAT_WORDS));
    return true;
  }

  solverVotes(handle: number, part: number, pose: KernelPose, which: number): number {
    return this.solver(
      this.exports.brr_layout_solver_votes(
        handle,
        lowHalf(part),
        highHalf(part),
        pose.x,
        pose.z,
        pose.yPlates,
        pose.rot,
        which,
      ),
    );
  }

  solverReaching(
    handle: number,
    part: number,
    pose: KernelPose,
    region: ArrayLike<number>,
  ): number {
    const at = this.exports.brr_layout_words(6) >>> WORD_SHIFT;
    const words = this.memoryWords();
    for (let k = 0; k < 6; k++) words[at + k] = region[k] ?? 0;
    return this.solver(
      this.exports.brr_layout_solver_reaching(
        handle,
        lowHalf(part),
        highHalf(part),
        pose.x,
        pose.z,
        pose.yPlates,
        pose.rot,
      ),
    );
  }

  solverStranded(
    solver: number,
    volumes: number,
    rests: number,
    removed: Int32Array,
    removedCount: number,
    onTable: Int32Array,
    onTableCount: number,
  ): number {
    const at = this.exports.brr_layout_words(removedCount * 2 + 1 + onTableCount) >>> WORD_SHIFT;
    const words = this.memoryInts();
    for (let k = 0; k < removedCount; k++) {
      words[at + k * 2] = removed[k] ?? 0;
      words[at + k * 2 + 1] = 0;
    }
    words[at + removedCount * 2] = onTableCount;
    for (let k = 0; k < onTableCount; k++) {
      words[at + removedCount * 2 + 1 + k] = onTable[k] ?? 0;
    }
    return (
      this.solver(this.exports.brr_layout_solver_stranded(solver, volumes, rests, removedCount)) - 1
    );
  }

  solverHolding(handle: number, part: number, pose: KernelPose): number {
    return this.solver(
      this.exports.brr_layout_solver_holding(
        handle,
        lowHalf(part),
        highHalf(part),
        pose.x,
        pose.z,
        pose.yPlates,
        pose.rot,
      ),
    );
  }

  solverMates(
    handle: number,
    part: number,
    pose: KernelPose,
    family: number,
    naming: boolean,
  ): number {
    return this.solver(
      this.exports.brr_layout_solver_mates(
        handle,
        lowHalf(part),
        highHalf(part),
        pose.x,
        pose.z,
        pose.yPlates,
        pose.rot,
        family,
        naming ? 1 : 0,
      ),
    );
  }

  solverJoins(
    handle: number,
    part: number,
    pose: KernelPose,
    instance: number,
    partner: number,
    partnerInstance: number,
  ): boolean {
    return (
      this.solver(
        this.exports.brr_layout_solver_joins(
          handle,
          lowHalf(part),
          highHalf(part),
          pose.x,
          pose.z,
          pose.yPlates,
          pose.rot,
          instance,
          partner,
          partnerInstance,
        ),
      ) === 1
    );
  }

  solverSeam(
    handle: number,
    part: number,
    pose: KernelPose,
    except: number | null,
    heldTrack: boolean,
    out: KernelSeam,
  ): KernelSeam {
    const rows = this.solver(
      this.exports.brr_layout_solver_seam(
        handle,
        lowHalf(part),
        highHalf(part),
        pose.x,
        pose.z,
        pose.yPlates,
        pose.rot,
        except ?? 0,
        except === null ? 0 : 1,
        heldTrack ? 1 : 0,
      ),
    );
    out.read(this.rows(rows * SEAM_WORDS), rows);
    return out;
  }

  solverPropose(
    handle: number,
    part: number,
    window: KernelSnapWindow,
    out: KernelCandidates,
  ): void {
    checkWindow(window);
    const proposed = this.solver(
      this.exports.brr_layout_solver_propose(
        handle,
        lowHalf(part),
        highHalf(part),
        window.x,
        window.z,
        window.yPlates,
        window.rot,
        window.turns,
        window.cells,
        window.plates,
      ),
    );
    this.readPoses(proposed, 0, SOLVER_POSE_WORDS, out);
  }

  solverRank(
    handle: number,
    part: number,
    window: KernelSnapWindow,
    staged: boolean,
    out: KernelCandidates,
  ): void {
    checkWindow(window);
    if (staged) {
      let w = this.exports.brr_layout_words(out.count * SOLVER_RANKED_WORDS) >>> WORD_SHIFT;
      const words = this.memoryWords();
      for (let i = 0; i < out.count; i++) {
        words[w++] = out.x[i] ?? 0;
        words[w++] = out.z[i] ?? 0;
        words[w++] = out.yPlates[i] ?? 0;
        words[w++] = out.rot[i] ?? 0;
        words[w++] = out.votes[i] ?? 0;
      }
    }
    const ranked = this.solver(
      this.exports.brr_layout_solver_rank(
        handle,
        lowHalf(part),
        highHalf(part),
        window.x,
        window.z,
        window.yPlates,
        window.rot,
        window.turns,
        window.cells,
        window.plates,
        staged ? out.count : SOLVER_NO_STAGED_CANDIDATES,
      ),
    );
    out.clear();
    const rows = this.readPoses(ranked, 0, SOLVER_RANKED_WORDS, out);
    for (let i = 0; i < ranked; i++) {
      out.setVotes(i, rows[i * SOLVER_RANKED_WORDS + SOLVER_POSE_WORDS] ?? 0);
    }
  }

  solverProposeFrom(
    handle: number,
    part: number,
    window: KernelSnapWindow,
    progress: KernelProposalProgress,
    slotBudget: number,
    out: KernelCandidates,
  ): void {
    checkWindow(window);
    const words = this.progressWords;
    words[0] = progress.finder;
    words[1] = progress.turn;
    words[2] = progress.cell;
    words[3] = progress.slot >>> 0;
    words[4] = progress.resumed ? 1 : 0;
    words[5] = progress.revision >>> 0;
    this.stageWords(words);
    const budget = Number.isFinite(slotBudget)
      ? Math.max(0, Math.min(SOLVER_MOST_BUDGET, Math.floor(slotBudget)))
      : SOLVER_NO_BUDGET;
    const walked = this.solver(
      this.exports.brr_layout_solver_propose_from(
        handle,
        lowHalf(part),
        highHalf(part),
        window.x,
        window.z,
        window.yPlates,
        window.rot,
        window.turns,
        window.cells,
        window.plates,
        budget,
      ),
    );
    const view = this.readPoses(walked, SOLVER_PROGRESS_WORDS, SOLVER_POSE_WORDS, out);
    progress.finder = view[1] ?? 0;
    progress.turn = view[2] ?? 0;
    progress.cell = view[3] ?? 0;
    progress.slot = view[4] ?? 0;
    progress.resumed = view[5] === 1;
    progress.revision = (view[6] ?? 0) >>> 0;
  }

  private readPoses(
    count: number,
    first: number,
    stride: number,
    out: KernelCandidates,
  ): Int32Array {
    const rows = this.rows(first + count * stride);
    for (let i = 0; i < count; i++) {
      const at = first + i * stride;
      out.add(rows[at] ?? 0, rows[at + 1] ?? 0, rows[at + 2] ?? 0, rows[at + 3] ?? 0);
    }
    return rows;
  }

  private solver(status: number): number {
    this.memoryWords();
    if (status >= 0) return status;
    switch (status) {
      case SOLVER_UNKNOWN:
        throw new RangeError("the layout module has no such connection solver");
      case SOLVER_ALREADY_WITHDRAWN:
        throw new Error("connectors are already withdrawn");
      case SOLVER_UNKNOWN_FAMILY_KIND:
        throw new RangeError("the layout module has no such mate family");
      default:
        return this.sparse(status);
    }
  }

  restNew(): number {
    return this.rest(this.exports.brr_layout_rest_new());
  }

  restDrop(index: number): void {
    this.exports.brr_layout_rest_drop(index);
  }

  restLoad(index: number, part: number, words: Uint32Array, tops: number, blocks: number): void {
    this.stageWords(words);
    this.rest(
      this.exports.brr_layout_rest_load(index, lowHalf(part), highHalf(part), tops, blocks),
    );
  }

  restUnload(index: number, part: number): void {
    this.rest(this.exports.brr_layout_rest_unload(index, lowHalf(part), highHalf(part)));
  }

  restInsert(index: number, placement: number, part: number, pose: KernelPose): void {
    this.rest(
      this.exports.brr_layout_rest_insert(
        index,
        placement,
        lowHalf(part),
        highHalf(part),
        pose.x,
        pose.z,
        pose.yPlates,
        pose.rot,
      ),
    );
  }

  restRemove(index: number, placement: number): void {
    this.rest(this.exports.brr_layout_rest_remove(index, placement));
  }

  restClear(index: number): void {
    this.rest(this.exports.brr_layout_rest_clear(index));
  }

  restQuery(index: number, part: number, pose: KernelPose, moving: number): number {
    return this.rest(
      this.exports.brr_layout_rest_query(
        index,
        lowHalf(part),
        highHalf(part),
        pose.x,
        pose.z,
        pose.yPlates,
        pose.rot,
        moving,
      ),
    );
  }

  restLevels(
    index: number,
    part: number,
    window: KernelPose,
    cells: number,
    plates: number,
    moving: number,
  ): number {
    return this.rest(
      this.exports.brr_layout_rest_levels(
        index,
        lowHalf(part),
        highHalf(part),
        window.x,
        window.z,
        window.yPlates,
        window.rot,
        cells,
        plates,
        moving,
      ),
    );
  }

  volumesNew(): number {
    return this.volumes(this.exports.brr_layout_volumes_new());
  }

  volumesDrop(world: number): void {
    this.exports.brr_layout_volumes_drop(world);
  }

  volumesLoad(world: number, key: number, staged: Uint32Array, shape: KernelVolumesShape): void {
    const tail = surfaceTail(shape.parts);
    const at = this.exports.brr_layout_words(staged.length + tail.length) >>> WORD_SHIFT;
    const memory = this.memoryWords();
    memory.set(staged, at);
    memory.set(tail, at + staged.length);
    this.volumes(
      this.exports.brr_layout_volumes_load(
        world,
        lowHalf(key),
        highHalf(key),
        shape.cells,
        shape.groups,
        shape.entries,
        shape.turn,
        shape.sixteenthsUp,
      ),
    );
  }

  volumesUnload(world: number, key: number): void {
    this.volumes(this.exports.brr_layout_volumes_unload(world, lowHalf(key), highHalf(key)));
  }

  volumesBody(
    world: number,
    key: number,
    volumes: number,
    staged: Uint32Array,
    length: number,
    body?: { readonly studs: { readonly model: object } },
  ): void {
    this.stageLeadingWords(staged, length);
    this.volumes(
      this.exports.brr_layout_volumes_body(
        world,
        lowHalf(key),
        highHalf(key),
        lowHalf(volumes),
        highHalf(volumes),
        length,
      ),
    );
    if (body === undefined) return;
    const known = this.slantedBodies.get(body.studs.model);
    if (known !== undefined && known[0] === world && known[1] === key) return;
    this.slantedBodies.set(body.studs.model, [world, key]);
    this.slantedLoaded.delete(body.studs.model);
    this.loadSlanted(body.studs.model);
  }

  private loadSlanted(model: object): void {
    if (!this.anySlanted) return;
    const at = this.slantedBodies.get(model);
    if (at === undefined) return;
    const parts = this.slantedParts.get(model);
    if (this.slantedLoaded.has(model) && !this.slantedOpen.has(model)) {
      if (parts !== undefined) this.slantedBody(at[0], at[1], parts, PARTS_ONLY);
      return;
    }
    const slanted = this.slantedOf(model);
    if (slanted === null) return;
    this.slantedLoaded.set(model, slanted.length);
    if (slanted.length === 0) return;
    if (parts === undefined) {
      this.slantedBody(at[0], at[1], slanted, slanted.length / SLANTED_CONNECTOR_FLOATS);
    } else {
      const length = slanted.length + parts.length;
      if (this.slantedStaged.length < length) this.slantedStaged = new Float64Array(length);
      const staged = this.slantedStaged;
      staged.set(slanted);
      staged.set(parts, slanted.length);
      this.slantedBody(at[0], at[1], staged, slanted.length / SLANTED_CONNECTOR_FLOATS, length);
    }
    if (model !== this.slantedHeldModel) this.slantedOpen.delete(model);
  }

  slantedBodyOf(model: object): readonly [number, number] | undefined {
    return this.slantedBodies.get(model);
  }

  private slantedHeldModel: object | null = null;

  holdSlantedOpen(model: object): Float64Array | null {
    const previous = this.slantedHeldModel;
    if (previous !== null && previous !== model) this.slantedOpen.delete(previous);
    this.slantedHeldModel = model;
    return this.slantedOf(model);
  }

  private slantedStaged = new Float64Array(0);

  holdSlantedParts(model: object, parts: Float64Array): void {
    this.slantedParts.set(model, parts);
    if (this.mirrored !== null) this.loadSlanted(model);
  }

  holdSlanted(model: object, raw: Float64Array, slanted: boolean): void {
    if (!this.anySlanted && !this.slantedRaw.has(model)) this.slantedModels.push(model);
    this.slantedRaw.set(model, raw);
    this.slantedOpen.delete(model);
    this.slantedLoaded.delete(model);
    if (slanted && !this.anySlanted) {
      this.anySlanted = true;
      for (const known of this.slantedModels) {
        if (this.mirrored !== null) this.loadSlanted(known);
      }
      this.slantedModels.length = 0;
      return;
    }
    if (this.anySlanted && this.mirrored !== null) this.loadSlanted(model);
  }

  private readonly slantedLoaded = new WeakMap<object, number>();

  slantedOf(model: object): Float64Array | null {
    if (!this.anySlanted) return null;
    const known = this.slantedOpen.get(model);
    if (known !== undefined) return known;
    const at = this.slantedBodies.get(model);
    if (at !== undefined && this.slantedLoaded.has(model)) {
      const count = this.exports.brr_layout_slanted_body(
        at[0],
        lowHalf(at[1]),
        highHalf(at[1]),
        READ_SLANTED,
        0,
      );
      if (count < 0) this.volumes(count);
      const open = this.slantedFloats(count * SLANTED_CONNECTOR_FLOATS).slice(
        0,
        count * SLANTED_CONNECTOR_FLOATS,
      );
      this.slantedOpen.set(model, open);
      return open;
    }
    const raw = this.slantedRaw.get(model);
    if (raw === undefined) return null;
    this.slantedFloats(raw.length).set(raw);
    const count = this.volumes(this.exports.brr_layout_slanted_model());
    const open = this.slantedFloats(count * SLANTED_CONNECTOR_FLOATS).slice(
      0,
      count * SLANTED_CONNECTOR_FLOATS,
    );
    this.slantedRaw.delete(model);
    this.slantedOpen.set(model, open);
    return open;
  }

  slantedOpenCount(model: object): number {
    const loaded = this.slantedLoaded.get(model);
    if (loaded !== undefined) return loaded;
    return this.slantedOf(model)?.length ?? 0;
  }

  slantedBody(
    world: number,
    key: number,
    staged: Float64Array,
    count: number,
    length: number = staged.length,
  ): void {
    const view = this.slantedFloats(length);
    for (let i = 0; i < length; i++) view[i] = staged[i] ?? 0;
    this.volumes(
      this.exports.brr_layout_slanted_body(world, lowHalf(key), highHalf(key), count, length),
    );
  }

  slantedJoints(
    model: object,
    pose: {
      readonly x: number;
      readonly z: number;
      readonly yPlates: number;
      readonly rot: number;
    },
  ): Float64Array {
    const at = this.slantedBodies.get(model);
    this.slantedJointCount = 0;
    if (at === undefined) return NO_SLANTED_JOINTS;
    const count = this.volumes(
      this.exports.brr_layout_slanted_joints(
        at[0],
        lowHalf(at[1]),
        highHalf(at[1]),
        pose.x,
        pose.z,
        pose.yPlates,
        pose.rot & 3,
      ),
    );
    if (count === 0) return NO_SLANTED_JOINTS;
    const length = count * SLANTED_JOINT_FLOATS;
    if (this.slantedJointsOut.length < length) this.slantedJointsOut = new Float64Array(length);
    const view = this.slantedFloats(length);
    for (let i = 0; i < length; i++) this.slantedJointsOut[i] = view[i] ?? 0;
    this.slantedJointCount = count;
    return this.slantedJointsOut;
  }

  slantedJointLength(): number {
    return this.slantedJointCount * SLANTED_JOINT_FLOATS;
  }

  private slantedJointsOut = new Float64Array(SLANTED_JOINT_FLOATS);
  private slantedJointCount = 0;
  private readonly slantedSettleOut = new Float64Array(SLANTED_SETTLE_FLOATS);
  private readonly slantedSeatOut = new Float64Array(SLANTED_SEAT_FLOATS);

  slantedSettle(staged: Float64Array): Float64Array {
    this.slantedFloats(staged.length).set(staged);
    this.volumes(this.exports.brr_layout_slanted_settle());
    const view = this.slantedFloats(SLANTED_SETTLE_FLOATS);
    for (let i = 0; i < SLANTED_SETTLE_FLOATS; i++) this.slantedSettleOut[i] = view[i] ?? 0;
    return this.slantedSettleOut;
  }

  slantedSeat(staged: Float64Array): Float64Array | null {
    const at =
      (this.exports.brr_layout_floats(staged.length) >>> 0) / Float64Array.BYTES_PER_ELEMENT;
    this.memoryFloats().set(staged, at);
    const found = this.volumes(this.exports.brr_layout_slanted_seat());
    if (found === 0) return null;
    const view = this.slantedFloats(SLANTED_SEAT_FLOATS);
    for (let i = 0; i < SLANTED_SEAT_FLOATS; i++) this.slantedSeatOut[i] = view[i] ?? 0;
    return this.slantedSeatOut;
  }

  releaseSlanted(model: object): void {
    this.slantedRaw.delete(model);
    this.slantedOpen.delete(model);
    this.slantedParts.delete(model);
    this.slantedBodies.delete(model);
    this.slantedLoaded.delete(model);
    if (this.slantedHeldModel === model) this.slantedHeldModel = null;
    const index = this.slantedModels.indexOf(model);
    if (index >= 0) this.slantedModels.splice(index, 1);
  }

  volumesBodyUnload(world: number, key: number): void {
    this.volumes(this.exports.brr_layout_volumes_body_unload(world, lowHalf(key), highHalf(key)));
  }

  volumesItem(world: number, item: number, name: string): void {
    const at = this.reserveWords(name.length);
    for (let c = 0; c < name.length; c++) this.wordView[at + c] = name.charCodeAt(c);
    this.volumes(this.exports.brr_layout_volumes_item(world, item, name.length));
  }

  volumesAdd(world: number, owner: number, body: number, pose: KernelPose, item: number): number {
    return this.volumes(
      this.exports.brr_layout_volumes_add(
        world,
        owner,
        lowHalf(body),
        highHalf(body),
        pose.x,
        pose.z,
        pose.yPlates,
        pose.rot,
        item,
      ),
    );
  }

  volumesRecheck(world: number, owner: number): Int32Array {
    const count = this.volumes(this.exports.brr_layout_volumes_recheck(world, owner));
    const at = this.exports.brr_layout_out() >>> WORD_SHIFT;
    return this.memoryInts().slice(at, at + count);
  }

  volumesRemove(world: number, owner: number): void {
    this.volumes(this.exports.brr_layout_volumes_remove(world, owner));
  }

  volumesFootprintsMeet(world: number, a: number, b: number): boolean {
    return this.volumes(this.exports.brr_layout_volumes_footprints_meet(world, a, b)) === 1;
  }

  volumesClear(world: number): void {
    this.volumes(this.exports.brr_layout_volumes_clear(world));
  }

  volumesWithhold(world: number, owners: Uint32Array, count: number): void {
    this.stageLeadingWords(owners, count);
    this.volumes(this.exports.brr_layout_volumes_withhold(world, count));
  }

  volumesRestingOn(world: number, key: number, pose: KernelPose, moving: number | null): number {
    return this.volumes(
      this.exports.brr_layout_volumes_resting_on(
        world,
        lowHalf(key),
        highHalf(key),
        pose.x,
        pose.z,
        pose.yPlates,
        pose.rot,
        moving ?? VOLUMES_NO_MOVING,
      ),
    );
  }

  volumesStandingCell(
    world: number,
    key: number,
    pose: KernelPose,
    standing: number,
    tableLdu: number,
    from: number,
  ): number {
    const at = this.exports.brr_layout_volumes_standing_cell(
      world,
      lowHalf(key),
      highHalf(key),
      pose.x,
      pose.z,
      pose.yPlates,
      pose.rot,
      standing,
      tableLdu,
      from,
    );
    return at >= VOLUMES_NO_OVERLAP ? at : this.volumes(at);
  }

  rows(ints: number): Int32Array {
    const at = this.exports.brr_layout_out() >>> 0;
    const buffer = this.exports.memory.buffer;
    if (buffer !== this.rowBuffer || at !== this.rowAt || this.rowView.length < ints) {
      const room = Math.min(Math.max(ints, ROW_VIEW_ROOM), (buffer.byteLength - at) >>> 2);
      this.rowView = new Int32Array(buffer, at, room);
      this.rowBuffer = buffer;
      this.rowAt = at;
    }
    return this.rowView;
  }

  private latticeStatus(status: number): number {
    if (status >= 0) return status;
    const detail = this.rows(2);
    const a = detail[0] ?? 0;
    const b = detail[1] ?? 0;
    switch (status) {
      case LATTICE_NO_LEVEL:
        throw new RangeError(`no placed connector to remove at cell ${a}, ${b}`);
      case LATTICE_TOO_MANY_STACKED:
        throw new RangeError(`more than ${MOST_STACKED} connectors share cell ${a}, ${b}`);
      case LATTICE_NOTHING_TO_REMOVE:
        throw new RangeError(`no connector to remove at cell ${a}, ${b}`);
      case LATTICE_NOT_IN_TILE:
        throw new RangeError(`placement ${a} has no connector in this tile`);
      case LATTICE_NOT_IN_CELL:
        throw new RangeError(`placement ${a} has no connector in this cell`);
      case LATTICE_UNKNOWN_PLACEMENT:
        throw new RangeError(`placement ${a} has no connectors in the stud lattice`);
      case LATTICE_PLACED_TWICE:
        throw new RangeError(`placement ${a} is already in the stud lattice`);
      case LATTICE_PLACED_ELSEWHERE:
        throw new RangeError(`placement ${a} isn't at that pose in the stud lattice`);
      case POSE_OUT_OF_REACH:
        throw new RangeError(`pose ${a}, ${b} or its height is past the stud lattice's reach`);
      case LATTICE_CLASS_OUT_OF_RANGE:
        throw new RangeError(`connector class ${a} is past the ${b} classes in the stud lattice`);
      case UNKNOWN_SHAPE:
        throw new RangeError(`a connector names shape ${a}, but the module mirrors ${b} shapes`);
      case BAD_GENDER:
        throw new RangeError(`a connector has gender ${a}`);
      default:
        throw new Error(`the layout module's stud lattice answered ${status}`);
    }
  }

  private sparse(status: number): number {
    if (status >= 0) return status;
    const detail = this.rows(3);
    switch (status) {
      case SPARSE_UNKNOWN_PART:
        throw new RangeError("the layout module's sparse finder has no such part");
      case SPARSE_BAD_AXIS:
        throw new RangeError(`a connector has axis ${detail[0] ?? 0}`);
      case SPARSE_BAD_INSTANCE:
        throw new RangeError(`a connector has instance ${detail[0] ?? 0}`);
      case SPARSE_NOTHING_TO_REMOVE:
        throw new RangeError(
          `no placed connector to remove at ${detail[0] ?? 0}, ${detail[1] ?? 0}, ${detail[2] ?? 0}`,
        );
      case SPARSE_MOVED_WHILE_PAUSED:
        throw new RangeError("the placed connectors changed while a proposal walk was paused");
      case SPARSE_BAD_INSTANCE_START:
        throw new RangeError(
          `instance start ${detail[0] ?? 0} breaks the run from 0 forwards to the part's connector count`,
        );
      default:
        return this.latticeStatus(status);
    }
  }

  private rest(status: number): number {
    if (status >= 0) return status;
    switch (status) {
      case UNKNOWN_RESTS:
        throw new RangeError("the layout module has no such rest-face index");
      case REST_UNKNOWN_PART:
        throw new RangeError("the layout module's rest faces have no such part");
      case REST_UNKNOWN_PLACEMENT:
        throw new RangeError("the layout module's rest faces have no such placement");
      case REST_PLACED_TWICE:
        throw new RangeError("a placement is already in the layout module's rest faces");
      case REST_PART_PLACED:
        throw new RangeError("a part's rest faces can't change while it's placed");
      case REST_BAD_BLOCK:
        throw new RangeError("a cell block reaches outside its cell");
      case POSE_OUT_OF_REACH:
        throw new RangeError("the layout module's rest faces refused a pose past their reach");
      default:
        return this.latticeStatus(status);
    }
  }

  private volumes(status: number): number {
    return status >= 0 ? status : this.volumesFailure(status);
  }

  private volumesFailure(status: number): number {
    const detail = this.rows(2);
    switch (status) {
      case VOLUMES_UNKNOWN_WORLD:
        throw new RangeError("the layout module has no such volume world");
      case VOLUMES_UNKNOWN:
        throw new RangeError("the layout module's volume world has no such volumes");
      case VOLUMES_NOT_INDEXED:
        throw new RangeError(`placement ${detail[0] ?? 0} has no volume in the layout module`);
      case VOLUMES_OUTSIDE_FOOTPRINT:
        throw new RangeError(`cell ${detail[0] ?? 0}, ${detail[1] ?? 0} is outside its footprint`);
      case VOLUMES_SHAPE_CHANGED:
        throw new RangeError("a placed footprint changed shape under translation");
      case VOLUMES_MISSING_FROM_BUCKET:
        throw new RangeError(`footprint ${detail[0] ?? 0} is missing from its bucket`);
      case VOLUMES_BAD_PARTS:
        throw new RangeError("a volume's part table does not fit its cells");
      case VOLUMES_UNKNOWN_BODY:
        throw new RangeError("the layout module's volume world has no such body");
      case VOLUMES_UNKNOWN_ITEM:
        throw new RangeError(`the layout module's volume world has no item ${detail[0] ?? 0}`);
      case VOLUMES_PLACED_TWICE:
        throw new RangeError(`placement ${detail[0] ?? 0} already has a body`);
      case VOLUMES_UNPLACED:
        throw new RangeError(`placement ${detail[0] ?? 0} has volume but no body`);
      case VOLUMES_BAD_HELD_CELL:
        throw new RangeError(`held cell ${detail[0] ?? 0} is past the held volume's cells`);
      case VOLUMES_BAD_TECHNIC:
        throw new RangeError(`a body's holes and shafts don't fit together (${detail[0] ?? 0})`);
      case VOLUMES_BAD_STUDS:
        throw new RangeError(`a body's studs don't fit its connectors (${detail[0] ?? 0})`);
      default:
        return this.latticeStatus(status);
    }
  }

  networkClear(): void {
    this.exports.brr_layout_network_clear();
  }

  networkInsertOwned(
    owner: number,
    piece: number,
    instance: number,
    frame: number,
    yPlates: number,
    words: Uint32Array,
    x: number,
    z: number,
    rot: number,
  ): void {
    this.stageWords(words, words.length);
    const status = this.exports.brr_layout_network_insert_owned(
      owner,
      piece,
      instance,
      frame,
      yPlates,
      words.length,
      x,
      z,
      rot,
    );
    if (status !== 0) throw this.failure(status);
  }

  networkInsert(
    owner: number,
    piece: number,
    instance: number,
    frame: number,
    yPlates: number,
    words: Uint32Array,
    length = words.length,
  ): void {
    this.stageWords(words, length);
    const status = this.exports.brr_layout_network_insert(
      owner,
      piece,
      instance,
      frame,
      yPlates,
      length,
    );
    if (status !== 0) throw this.failure(status);
  }

  networkRemove(owner: number, piece: number): void {
    const status = this.exports.brr_layout_network_remove(owner, piece);
    if (status !== 0) throw this.failure(status);
  }

  networkRemoveOwner(owner: number): number {
    return this.exports.brr_layout_network_remove_owner(owner);
  }

  networkHold(words: Uint32Array): number {
    this.stageWords(words);
    const count = this.exports.brr_layout_network_hold(words.length);
    if (count < 0) throw this.failure(count);
    return count;
  }

  networkPropose(
    pose: KernelPose,
    turns: number,
    cells: number,
    except: number,
    hasExcept: number,
  ): number {
    const count = this.exports.brr_layout_network_propose(
      pose.x,
      pose.z,
      pose.yPlates,
      pose.rot,
      turns,
      cells,
      except,
      hasExcept,
    );
    if (count < 0) throw this.failure(count);
    return count;
  }

  outSignedWords(): Int32Array {
    return this.memoryInts();
  }

  outAt(): number {
    return (this.exports.brr_layout_out() >>> 0) / Uint32Array.BYTES_PER_ELEMENT;
  }

  networkCount(pose: KernelPose, except: number, hasExcept: number): number {
    const count = this.exports.brr_layout_network_count(
      pose.x,
      pose.z,
      pose.yPlates,
      pose.rot,
      except,
      hasExcept,
    );
    if (count < 0) throw this.failure(count);
    return count;
  }

  networkMates(pose: KernelPose, except: number, hasExcept: number): number {
    const count = this.exports.brr_layout_network_mates(
      pose.x,
      pose.z,
      pose.yPlates,
      pose.rot,
      except,
      hasExcept,
    );
    if (count < 0) throw this.failure(count);
    return count;
  }

  networkJoinsPart(
    pose: KernelPose,
    except: number,
    hasExcept: number,
    instance: number,
    partner: number,
    partnerInstance: number,
  ): boolean {
    const joins = this.exports.brr_layout_network_joins_part(
      pose.x,
      pose.z,
      pose.yPlates,
      pose.rot,
      except,
      hasExcept,
      instance,
      partner,
      partnerInstance,
    );
    if (joins < 0) throw this.failure(joins);
    return joins === 1;
  }

  networkOpenEnds(): Uint32Array {
    const count = this.exports.brr_layout_network_open_ends();
    return new Uint32Array(
      this.exports.memory.buffer,
      this.exports.brr_layout_out() >>> 0,
      count * NETWORK_END_WORDS,
    );
  }

  networkPartner(owner: number, piece: number, end: number): Uint32Array {
    const count = this.exports.brr_layout_network_partner(owner, piece, end);
    return new Uint32Array(
      this.exports.memory.buffer,
      this.exports.brr_layout_out() >>> 0,
      count * NETWORK_END_WORDS,
    );
  }

  networkPoint(owner: number, piece: number, end: number): Uint32Array {
    const count = this.exports.brr_layout_network_point(owner, piece, end);
    return new Uint32Array(
      this.exports.memory.buffer,
      this.exports.brr_layout_out() >>> 0,
      count * NETWORK_END_WORDS,
    );
  }

  supportSet(node: number, anchored: boolean, holders: Uint32Array, count: number): void {
    const at = this.reserveWords(count);
    for (let h = 0; h < count; h++) this.wordView[at + h] = holders[h] ?? 0;
    const status = this.exports.brr_layout_support_set(node, anchored ? 1 : 0, count);
    if (status < 0) throw this.failure(status);
  }

  editsStaging(length: number): EditsStaging {
    const staging = this.editsStaged;
    staging.at = this.reserveWords(length);
    staging.words = this.wordView;
    return staging;
  }

  edits(op: EditCheckOp, length: number): number {
    const status = this.exports.brr_layout_edits(EDIT_CHECK_OP[op], length);
    if (status < 0) throw this.failure(status);
    return status;
  }

  supportRemove(node: number): void {
    this.exports.brr_layout_support_remove(node);
  }

  supportClear(): void {
    this.exports.brr_layout_support_clear();
  }

  supportHoldees(node: number, visit: (holdee: number) => void): void {
    const count = this.exports.brr_layout_support_holdees(node);
    const at = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const words = this.memoryWords();
    for (let h = 0; h < count; h++) visit(words[at + h] ?? 0);
  }

  supportSettle(visit: (node: number, support: number) => void): void {
    const count = this.exports.brr_layout_support_settle();
    const at = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const words = this.memoryWords();
    for (let n = 0; n < count; n++) visit(words[at + 2 * n] ?? 0, words[at + 2 * n + 1] ?? 0);
  }

  coverStage(length: number): number {
    this.coverBase = this.stageFloats(length);
    return this.coverBase;
  }

  coverFloats(): Float64Array {
    return this.floatView;
  }

  coverBytes(): Uint8Array {
    if (this.coverByteView.buffer !== this.floatView.buffer) {
      this.coverByteView = new Uint8Array(this.floatView.buffer);
    }
    return this.coverByteView;
  }

  coverAt(): number {
    return this.coverBase;
  }

  cover(op: number, set: number, count: number, by: number, regrow: boolean): number {
    const status = this.exports.brr_layout_cover(op, set, count, by);
    if (regrow) this.coverBase = this.stageFloats(0);
    else if (this.floatView.buffer !== this.exports.memory.buffer)
      this.coverBase = this.stageFloats(0);
    else this.viewMemory();
    if (status < UNDECIDED_COVER && status !== UNKNOWN_COVER_SET) throw this.failure(status);
    return status;
  }

  networkJoins(): number {
    return this.exports.brr_layout_network_joins();
  }

  networkMembers(): number {
    return this.exports.brr_layout_network_members();
  }

  networkAmong(ends: ReadonlyArray<NetworkAmongEnd>): NetworkEndsJoined {
    const words = new Uint32Array(1 + ends.length * NETWORK_AMONG_END_WORDS);
    words[0] = ends.length;
    ends.forEach((end, e) => {
      const at = 1 + e * NETWORK_AMONG_END_WORDS;
      writeNetworkPose(words, at, end.pose);
      words[at + NETWORK_POSE_WORDS] = checkNetworkWord(end.yPlates, "height") >>> 0;
      words[at + NETWORK_POSE_WORDS + 1] = checkNetworkId(end.frame, "frame");
    });
    this.stageWords(words);
    const count = this.exports.brr_layout_network_among(words.length);
    if (count < 0) throw this.failure(count);
    const rows = new Uint32Array(
      this.exports.memory.buffer,
      this.exports.brr_layout_out() >>> 0,
      count * NETWORK_AMONG_WORDS,
    );
    const partner = new Uint32Array(count);
    const point = new Uint32Array(count);
    for (let e = 0; e < count; e++) {
      partner[e] = rows[NETWORK_AMONG_WORDS * e] ?? NOT_JOINED;
      point[e] = rows[NETWORK_AMONG_WORDS * e + 1] ?? e;
    }
    return { partner, point };
  }

  holdFootprints(columns: FootprintColumns): void {
    this.stageFootprints(columns);
    const held = this.exports.brr_layout_changes_hold(columns.wordCount, columns.floatCount);
    if (held < 0) throw this.failure(held);
  }

  releaseFootprints(): void {
    this.exports.brr_layout_changes_release();
  }

  compareFootprints(columns: FootprintColumns, guideY: number, changes: VersionChanges): void {
    this.stageFootprints(columns);
    const count = this.exports.brr_layout_changes_compare(
      columns.wordCount,
      columns.floatCount,
      guideY,
    );
    if (count < 0) throw this.failure(count);
    const at = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const ints = this.memoryInts();
    changes.added = ints[at] ?? 0;
    changes.removed = ints[at + 1] ?? 0;
    changes.moved = ints[at + 2] ?? 0;
    const length = count * CHANGE_SEGMENT_FLOATS;
    if (changes.segments.length < length) changes.segments = new Float64Array(length * 2);
    const memory = this.memoryFloats();
    const from = (this.exports.brr_layout_changes_out() >>> 0) / FLOAT_BYTES;
    const segments = changes.segments;
    for (let k = 0; k < length; k++) segments[k] = memory[from + k] ?? 0;
    changes.segmentCount = count;
  }

  private stageFootprints(columns: FootprintColumns): void {
    const from = (this.exports.brr_layout_floats(columns.floatCount) >>> 0) / FLOAT_BYTES;
    const memory = this.memoryFloats();
    const floats = columns.floats;
    for (let k = 0; k < columns.floatCount; k++) memory[from + k] = floats[k] ?? 0;
    this.stageLeadingWords(columns.words, columns.wordCount);
  }

  networkSeatModel(words: Uint32Array): Int32Array {
    this.stageWords(words);
    const count = this.exports.brr_layout_network_seat_model(words.length);
    if (count < 0) throw this.failure(count);
    const at = this.outAt();
    return this.outSignedWords().slice(at, at + 2 * count);
  }

  networkSeat(pose: KernelPose, cells: number, out: Int32Array): boolean {
    const found = this.exports.brr_layout_network_seat(
      pose.x,
      pose.z,
      pose.yPlates,
      pose.rot,
      cells,
    );
    if (found < 0) throw this.failure(found);
    if (found === 0) return false;
    const at = this.outAt();
    const words = this.outSignedWords();
    for (let k = 0; k < NETWORK_SEAT_WORDS; k++) out[k] = words[at + k] ?? 0;
    return true;
  }

  private stageWords(words: Uint32Array, length = words.length): void {
    const at = this.exports.brr_layout_words(length) >>> WORD_SHIFT;
    const memory = this.memoryWords();
    if (length === words.length) memory.set(words, at);
    else for (let k = 0; k < length; k++) memory[at + k] = words[k] ?? 0;
  }

  private stageLeadingWords(words: Uint32Array, length: number): void {
    if (length > words.length) throw new RangeError(`${length} words staged from ${words.length}`);
    const at = this.exports.brr_layout_words(length) >>> WORD_SHIFT;
    const memory = this.memoryWords();
    for (let w = 0; w < length; w++) memory[at + w] = words[w] ?? 0;
  }

  candidates(): Int32Array {
    const buffer = this.exports.memory.buffer;
    if (buffer !== this.candidateBuffer) {
      const at = this.exports.brr_layout_candidates() >>> 0;
      this.candidateView = new Int32Array(buffer, at, MAX_CANDIDATES * CANDIDATE_WORDS);
      this.candidateBuffer = buffer;
    }
    return this.candidateView;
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
    if (solidA.primitives !== this.solidPrimitives) {
      this.resetSolids(solidA.primitives);
      this.loadedSolids.clear();
    }
    for (let loads = 0; ; loads++) {
      const at = this.stageFloats(SOLID_PAIR_FLOATS);
      const floats = this.floatView;
      for (let i = 0; i < SOLID_MATRIX_FLOATS; i++) {
        floats[at + i] = ma[maAt + i] ?? 0;
        floats[at + SOLID_MATRIX_FLOATS + i] = mb[mbAt + i] ?? 0;
      }
      const status = this.exports.brr_layout_solids_cross(a, b);
      if (status === CROSSES) return true;
      if (status === CLEAR) return false;
      if (status !== NOT_LOADED || loads === LOADS_PER_PAIR) throw this.failure(status);
      const missing = this.exports.brr_layout_detail() >>> 0;
      this.loadSolid(missing, missing === a ? solidA : solidB);
    }
  }

  ensureSolid(part: number, solid: PartSolid): void {
    if (solid.primitives !== this.solidPrimitives) {
      this.resetSolids(solid.primitives);
      this.loadedSolids.clear();
    }
    if (this.loadedSolids.has(part)) return;
    this.loadSolid(part, solid);
    this.loadedSolids.add(part);
  }

  private resetSolids(primitives: ReadonlyArray<StudSolid>): void {
    let length = PROBE_RAYS.length;
    for (const primitive of primitives) length += SOLID_BOX_FLOATS + primitive.triangles.length;
    const wordsAt = this.reserveWords(primitives.length);
    let at = this.stageFloats(length);
    this.floatView.set(PROBE_RAYS, at);
    at += PROBE_RAYS.length;
    primitives.forEach((primitive, p) => {
      this.wordView[wordsAt + p] = primitive.triangles.length / SOLID_TRIANGLE_FLOATS;
      this.floatView.set(primitive.box, at);
      this.floatView.set(primitive.triangles, at + SOLID_BOX_FLOATS);
      at += SOLID_BOX_FLOATS + primitive.triangles.length;
    });
    const status = this.exports.brr_layout_solids_reset(primitives.length);
    if (status !== LOADED) throw this.failure(status);
    this.solidPrimitives = primitives;
  }

  private loadSolid(part: number, solid: PartSolid): void {
    const studs = solid.studPrimitive.length;
    const wordsAt = this.reserveWords(studs);
    const at = this.stageFloats(
      SOLID_BOX_FLOATS + solid.triangles.length + studs * SOLID_MATRIX_FLOATS,
    );
    this.floatView.set(solid.box, at);
    this.floatView.set(solid.triangles, at + SOLID_BOX_FLOATS);
    this.floatView.set(solid.studFrames, at + SOLID_BOX_FLOATS + solid.triangles.length);
    this.wordView.set(solid.studPrimitive, wordsAt);
    const status = this.exports.brr_layout_part_solid(
      part,
      solid.triangles.length / SOLID_TRIANGLE_FLOATS,
      solid.bodyTriangles,
      studs,
    );
    if (status !== LOADED) throw this.failure(status);
  }

  boundsGrow(
    lowX: number,
    highX: number,
    wantedLowX: number,
    wantedHighX: number,
    lowZ: number,
    highZ: number,
    wantedLowZ: number,
    wantedHighZ: number,
    step: number,
  ): BoundsGrowth {
    const at = this.stageFloats(BOUNDS_GROW_FLOATS);
    const floats = this.floatView;
    floats[at] = lowX;
    floats[at + 1] = highX;
    floats[at + 2] = wantedLowX;
    floats[at + 3] = wantedHighX;
    floats[at + 4] = lowZ;
    floats[at + 5] = highZ;
    floats[at + 6] = wantedLowZ;
    floats[at + 7] = wantedHighZ;
    const status = this.exports.brr_layout_bounds_grow(step);
    if (status < 0) throw this.failure(status);
    const out = this.memoryFloats();
    return {
      lowStepsX: out[at] ?? 0,
      farPastX: out[at + 1] === 1,
      lowStepsZ: out[at + 2] ?? 0,
      farPastZ: out[at + 3] === 1,
    };
  }

  private stageFloats(length: number): number {
    const at = this.exports.brr_layout_floats(length) >>> 0;
    this.viewMemory();
    return at / Float64Array.BYTES_PER_ELEMENT;
  }

  private reserveWords(length: number): number {
    const at = this.exports.brr_layout_words(length) >>> 0;
    this.viewMemory();
    return at / Uint32Array.BYTES_PER_ELEMENT;
  }

  private viewMemory(): void {
    const buffer = this.exports.memory.buffer;
    if (this.floatView.buffer === buffer) return;
    this.floatView = new Float64Array(buffer);
    this.wordView = new Uint32Array(buffer);
  }

  private listPlugins(): ReadonlyArray<LayoutPluginInfo> {
    const count = this.exports.brr_layout_plugins();
    if (count < 0) throw this.failure(count);
    const plugins: LayoutPluginInfo[] = [];
    for (let index = 0; index < count; index++) {
      const length = this.exports.brr_layout_plugin_id(index);
      const format = this.exports.brr_layout_plugin_format(index);
      if (length < 0) throw this.failure(length);
      if (format < 0) throw this.failure(format);
      const at = this.exports.brr_layout_text(length) >>> 0;
      const bytes = new Uint8Array(this.exports.memory.buffer, at, length);
      plugins.push({ id: String.fromCharCode(...bytes), format });
    }
    return plugins;
  }

  private stageText(text: string): number {
    const at = this.exports.brr_layout_text(text.length) >>> 0;
    const bytes = new Uint8Array(this.exports.memory.buffer, at, text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    return text.length;
  }

  roadsNew(): number {
    return this.roads(this.exports.brr_layout_roads_new());
  }

  roadsDrop(world: number): void {
    this.exports.brr_layout_roads_drop(world);
  }

  roadsSurface(key: number, surface: RoadSurfaceCells): void {
    const cells = surface.columns * surface.rows;
    const at = this.reserveWords(cells * ROAD_SURFACE_CELL_WORDS);
    const words = this.wordView;
    for (let c = 0; c < cells; c++) {
      const w = at + c * ROAD_SURFACE_CELL_WORDS;
      words[w] = surface.topSixteenths[c] ?? 0;
      words[w + 1] = surface.studSixteenths[c] ?? 0;
      words[w + 2] = (surface.road[c] ?? 0) | ((surface.occupied[c] ?? 0) << ROAD_OCCUPIED_SHIFT);
    }
    this.roads(
      this.exports.brr_layout_roads_surface(
        lowHalf(key),
        highHalf(key),
        surface.minX,
        surface.minZ,
        surface.columns,
        surface.rows,
      ),
    );
  }

  roadsParts(parts: RoadParts): BuiltRoadSurface {
    const floatAt = this.stageFloats(parts.floats.length);
    this.floatView.set(parts.floats, floatAt);
    const wordAt = this.reserveWords(parts.words.length);
    this.wordView.set(parts.words, wordAt);
    const built = this.roads(
      this.exports.brr_layout_roads_parts(parts.floats.length, parts.words.length),
    );
    const words = this.outSignedWords();
    const header = this.outAt();
    const skippedRoadParts = words[header] ?? 0;
    if (built === ROAD_PARTS_HEADER_WORDS) return { road: null, skippedRoadParts };
    const cells = parts.columns * parts.rows;
    const from = header + ROAD_PARTS_HEADER_WORDS;
    const topSixteenths = new Int32Array(cells);
    const studSixteenths = new Int32Array(cells);
    const road = new Uint8Array(cells);
    const occupied = new Uint8Array(cells);
    for (let c = 0; c < cells; c++) {
      const w = from + c * ROAD_SURFACE_CELL_WORDS;
      const flags = words[w + 2] ?? 0;
      topSixteenths[c] = words[w] ?? 0;
      studSixteenths[c] = words[w + 1] ?? 0;
      road[c] = flags & ROAD_CELL_MASK;
      occupied[c] = (flags >> ROAD_OCCUPIED_SHIFT) & ROAD_CELL_MASK;
    }
    const surface: RoadSurface = {
      minX: parts.minX,
      minZ: parts.minZ,
      columns: parts.columns,
      rows: parts.rows,
      topSixteenths,
      studSixteenths,
      road,
      occupied,
    };
    return { road: surface, skippedRoadParts };
  }

  roadsSurfaceUnload(key: number): void {
    this.roads(this.exports.brr_layout_roads_surface_unload(lowHalf(key), highHalf(key)));
  }

  roadsStreetSides(key: number): number {
    return this.roads(this.exports.brr_layout_roads_street_sides(lowHalf(key), highHalf(key)));
  }

  roadsBody(
    world: number,
    key: number,
    boxes: ArrayLike<number>,
    count: number,
    road: boolean,
  ): void {
    const at = this.stageFloats(count * ROAD_TOP_BOX_FLOATS);
    const floats = this.floatView;
    for (let f = 0; f < count * ROAD_TOP_BOX_FLOATS; f++) floats[at + f] = boxes[f] ?? 0;
    this.roads(
      this.exports.brr_layout_roads_body(world, lowHalf(key), highHalf(key), count, road ? 1 : 0),
    );
  }

  roadsBodyUnload(world: number, key: number): void {
    this.roads(this.exports.brr_layout_roads_body_unload(world, lowHalf(key), highHalf(key)));
  }

  roadsCells(world: number, key: number, volumes: RoadCellVolumes): void {
    const at = this.reserveWords(volumes.count * ROAD_CELL_VOLUME_WORDS);
    const words = this.wordView;
    for (let c = 0; c < volumes.count; c++) {
      const w = at + c * ROAD_CELL_VOLUME_WORDS;
      words[w] = volumes.cellX[c] ?? 0;
      words[w + 1] = volumes.cellZ[c] ?? 0;
      words[w + 2] = volumes.bottomLdu[c] ?? 0;
      words[w + 3] = volumes.topLdu[c] ?? 0;
    }
    this.roads(
      this.exports.brr_layout_roads_cells(world, lowHalf(key), highHalf(key), volumes.count),
    );
  }

  roadsCellsUnload(world: number, key: number): void {
    this.roads(this.exports.brr_layout_roads_cells_unload(world, lowHalf(key), highHalf(key)));
  }

  roadsPlace(world: number, id: number, key: number, pose: KernelPose, box: RoadPlacedBox): void {
    const at = this.stageFloats(ROAD_PLACED_BOX_FLOATS);
    const floats = this.floatView;
    floats[at] = box.minX;
    floats[at + 1] = box.maxX;
    floats[at + 2] = box.minZ;
    floats[at + 3] = box.maxZ;
    this.roads(
      this.exports.brr_layout_roads_place(
        world,
        id,
        lowHalf(key),
        highHalf(key),
        pose.x,
        pose.z,
        pose.yPlates,
        pose.rot,
      ),
    );
  }

  roadsUnplace(world: number, id: number): boolean {
    return this.roads(this.exports.brr_layout_roads_unplace(world, id)) === 1;
  }

  roadsUnplaceAll(world: number): void {
    this.roads(this.exports.brr_layout_roads_unplace_all(world));
  }

  roadsAdd(world: number, id: number, key: number, pose: RoadKernelPose): void {
    this.roads(
      this.exports.brr_layout_roads_add(
        world,
        id,
        lowHalf(key),
        highHalf(key),
        pose.x,
        pose.z,
        pose.yLdu,
        pose.rot,
      ),
    );
  }

  roadsRemove(world: number, id: number): void {
    this.roads(this.exports.brr_layout_roads_remove(world, id));
  }

  roadsClear(world: number): void {
    this.roads(this.exports.brr_layout_roads_clear(world));
  }

  roadsTouch(world: number, minX: number, minZ: number, maxX: number, maxZ: number): void {
    this.roads(this.exports.brr_layout_roads_touch(world, minX, minZ, maxX, maxZ));
  }

  roadsReport(world: number): number {
    return this.roads(this.exports.brr_layout_roads_report(world));
  }

  roadsView(world: number, exempt: ArrayLike<number>, count: number, carryLdu: number): number {
    const at = this.reserveWords(count);
    const words = this.wordView;
    for (let e = 0; e < count; e++) words[at + e] = exempt[e] ?? 0;
    return this.roads(this.exports.brr_layout_roads_view(world, count, carryLdu));
  }

  roadsViewDrop(world: number, view: number): void {
    this.roads(this.exports.brr_layout_roads_view_drop(world, view));
  }

  roadsFit(world: number, view: number, key: number, pose: RoadKernelPose): void {
    this.roads(
      this.exports.brr_layout_roads_fit(
        world,
        view,
        lowHalf(key),
        highHalf(key),
        pose.x,
        pose.z,
        pose.yLdu,
        pose.rot,
      ),
    );
  }

  roadsClean(
    world: number,
    view: number,
    key: number,
    pose: RoadKernelPose,
    contact: boolean,
  ): boolean {
    const clean = this.exports.brr_layout_roads_clean(
      world,
      view,
      lowHalf(key),
      highHalf(key),
      pose.x,
      pose.z,
      pose.yLdu,
      pose.rot,
      contact ? 1 : 0,
    );
    return this.roads(clean) === 1;
  }

  roadsOverlap(
    world: number,
    view: number,
    key: number,
    pose: RoadKernelPose,
    enough: number,
  ): number {
    return this.roads(
      this.exports.brr_layout_roads_overlap(
        world,
        view,
        lowHalf(key),
        highHalf(key),
        pose.x,
        pose.z,
        pose.yLdu,
        pose.rot,
        enough,
      ),
    );
  }

  roadsDescribe(
    world: number,
    view: number,
    key: number,
    pose: RoadKernelPose,
    surroundings: boolean,
  ): number {
    return this.roads(
      this.exports.brr_layout_roads_describe(
        world,
        view,
        lowHalf(key),
        highHalf(key),
        pose.x,
        pose.z,
        pose.yLdu,
        pose.rot,
        surroundings ? 1 : 0,
      ),
    );
  }

  roadsSnaps(
    world: number,
    view: number,
    key: number,
    turn: { readonly preferredRot: number; readonly direction: number; readonly turns: number },
    cursorX: number,
    cursorZ: number,
    fixedYLdu: number | null,
    tablePlates: number,
  ): number {
    return this.roads(
      this.exports.brr_layout_roads_snaps(
        world,
        view,
        lowHalf(key),
        highHalf(key),
        turn.preferredRot,
        turn.direction,
        cursorX,
        cursorZ,
        turn.turns,
        fixedYLdu === null ? ROAD_RESTING_HEIGHT : ROAD_FIXED_HEIGHT,
        fixedYLdu ?? tablePlates,
      ),
    );
  }

  check(op: CheckOp, query: KernelCheckQuery): Int32Array {
    const { pose, pins, pluginMates: mates } = query;
    const at = this.reserveWords(CHECK_QUERY_WORDS + mates.count * CHECK_MATE_WORDS);
    const words = this.wordView;
    words[at] = query.solver;
    words[at + 1] = lowHalf(query.solverPart);
    words[at + 2] = highHalf(query.solverPart);
    words[at + 3] = query.bodies;
    words[at + 4] = lowHalf(query.body);
    words[at + 5] = highHalf(query.body);
    words[at + 6] = query.rests;
    words[at + 7] = lowHalf(query.restPart);
    words[at + 8] = highHalf(query.restPart);
    words[at + 9] = pose.x;
    words[at + 10] = pose.z;
    words[at + 11] = pose.yPlates;
    words[at + 12] = pose.rot;
    words[at + 13] = query.tableYPlates;
    words[at + 14] = query.moving;
    words[at + 15] = query.pluginVotes;
    words.fill(0, at + CHECK_PINS_AT, at + CHECK_QUERY_WORDS);
    if (pins) {
      words[at + CHECK_PINS_AT] = 1;
      words[at + CHECK_PINS_AT + 1] = pins.placement;
      words[at + CHECK_PINS_AT + 2] = lowHalf(pins.part);
      words[at + CHECK_PINS_AT + 3] = highHalf(pins.part);
      words.set(pins.near.min, at + CHECK_PINS_AT + 4);
      words.set(pins.near.max, at + CHECK_PINS_AT + 7);
    }
    for (let k = 0, w = at + CHECK_MATES_AT; k < mates.count; k++, w += CHECK_MATE_WORDS) {
      words[w] = mates.instance[k] ?? 0;
      words[w + 1] = mates.partner[k] ?? 0;
      words[w + 2] = mates.partnerInstance[k] ?? 0;
    }
    const status = this.exports.brr_layout_check(CHECK_OPS[op], mates.count);
    if (status !== CHECK_ANSWER_WORDS) throw this.failure(status);
    return this.rows(CHECK_ANSWER_WORDS);
  }

  unseatableOwner(
    held: KernelConnectorModel,
    placed: ReadonlyArray<KernelConnectorModel>,
    placedCount: number,
    warm: number | null = null,
  ): number {
    const wordsAt = this.reserveWords(UNSEATABLE_HEADER + placedCount * UNSEATABLE_PLACED);
    let floatCount = 3 + held.connectors.floats.length + held.sites.floats.length;
    for (let i = 0; i < placedCount; i++) {
      const model = placed[i] as KernelConnectorModel;
      floatCount += 3 + model.connectors.floats.length + model.sites.floats.length;
    }
    let f = this.stageFloats(floatCount);
    const words = this.wordView;
    const floats = this.floatView;
    for (let i = -1; i < placedCount; i++) {
      const model = i < 0 ? held : (placed[i] as KernelConnectorModel);
      const w = i < 0 ? wordsAt : wordsAt + UNSEATABLE_HEADER + i * UNSEATABLE_PLACED;
      const counts = i < 0 ? w + 4 : w + 5;
      words[w] = model.pose.x;
      words[w + 1] = model.pose.z;
      words[w + 2] = model.pose.yPlates;
      words[w + 3] = model.pose.rot;
      if (i < 0) words[w + 6] = placedCount;
      else words[w + 4] = model.owner;
      words[counts] = model.connectors.count;
      words[counts + 1] = model.sites.count;
      floats[f] = model.shift[0];
      floats[f + 1] = model.shift[1];
      floats[f + 2] = model.shift[2];
      f += 3;
      floats.set(model.connectors.floats, f);
      f += model.connectors.floats.length;
      floats.set(model.sites.floats, f);
      f += model.sites.floats.length;
    }
    const status =
      warm === null
        ? this.exports.brr_layout_check(UNSEATABLE_OP, 0)
        : this.exports.brr_layout_check(WARM_UNSEATABLE_OP, warm);
    if (status !== 1) throw this.failure(status);
    return this.rows(1)[0] ?? -1;
  }

  unseatableRelease(token: number): void {
    const status = this.exports.brr_layout_check(UNWARM_UNSEATABLE_OP, token);
    if (status !== 1) throw this.failure(status);
  }

  unseatableCopy(copy: number, token: number | null): void {
    const wordsAt = this.reserveWords(1);
    this.wordView[wordsAt] = token ?? 0;
    const status = this.exports.brr_layout_check(
      token === null ? UNCOPY_UNSEATABLE_OP : COPY_UNSEATABLE_OP,
      copy,
    );
    if (status !== 1) throw this.failure(status);
  }

  searchNew(): number {
    const handle = this.exports.brr_layout_search_new();
    if (handle < 0) throw this.failure(handle);
    return handle;
  }

  searchDrop(handle: number): void {
    this.exports.brr_layout_search_drop(handle);
  }

  searchAim(handle: number, aim: KernelSearchAim): Int32Array {
    const { window, pins, cursorMates, held, turned, at: plugged } = aim;
    const length =
      SEARCH_AIM_WORDS +
      cursorMates.count * CHECK_MATE_WORDS +
      (held.count + turned.count) * SEARCH_POSE_WORDS +
      plugged.count * SEARCH_AT_WORDS +
      plugged.mates.count * CHECK_MATE_WORDS;
    const at = this.reserveWords(length);
    const words = this.wordView;
    words[at] = aim.solver;
    words[at + 1] = lowHalf(aim.solverPart);
    words[at + 2] = highHalf(aim.solverPart);
    words[at + 3] = aim.bodies;
    words[at + 4] = lowHalf(aim.body);
    words[at + 5] = highHalf(aim.body);
    words[at + 6] = aim.rests;
    words[at + 7] = lowHalf(aim.restPart);
    words[at + 8] = highHalf(aim.restPart);
    words[at + 9] = window.x;
    words[at + 10] = window.z;
    words[at + 11] = window.yPlates;
    words[at + 12] = window.rot;
    words[at + 13] = window.cells;
    words[at + 14] = window.plates;
    words[at + 15] = window.turns;
    words[at + 16] = window.firstTurn;
    words[at + 17] = aim.tableYPlates;
    words[at + 18] = aim.moving;
    words[at + 19] = aim.revision;
    words[at + 20] = aim.cursorVotes;
    words.fill(0, at + SEARCH_PINS_AT, at + SEARCH_AIM_WORDS);
    if (pins) {
      words[at + SEARCH_PINS_AT] = 1;
      words[at + SEARCH_PINS_AT + 1] = pins.placement;
      words[at + SEARCH_PINS_AT + 2] = lowHalf(pins.part);
      words[at + SEARCH_PINS_AT + 3] = highHalf(pins.part);
      words.set(pins.near.min, at + SEARCH_PINS_AT + 4);
      words.set(pins.near.max, at + SEARCH_PINS_AT + 7);
    }
    words[at + SEARCH_COUNTS_AT] = cursorMates.count;
    words[at + SEARCH_COUNTS_AT + 1] = held.count;
    words[at + SEARCH_COUNTS_AT + 2] = turned.count;
    words[at + SEARCH_COUNTS_AT + 3] = plugged.count;
    this.radiusBits[0] = window.radiusLdu;
    words[at + SEARCH_RADIUS_AT] = this.radiusWords[0] ?? 0;
    words[at + SEARCH_RADIUS_AT + 1] = this.radiusWords[1] ?? 0;
    let w = this.stageMates(cursorMates, 0, cursorMates.count, at + SEARCH_AIM_WORDS);
    w = this.stageSearchPoses(held, w);
    w = this.stageSearchPoses(turned, w);
    for (let k = 0; k < plugged.count; k++) {
      const from = k === 0 ? 0 : (plugged.matesEnd[k - 1] ?? 0);
      const to = plugged.matesEnd[k] ?? from;
      words[w++] = plugged.x[k] ?? 0;
      words[w++] = plugged.z[k] ?? 0;
      words[w++] = plugged.yPlates[k] ?? 0;
      words[w++] = plugged.rot[k] ?? 0;
      words[w++] = plugged.votes[k] ?? 0;
      words[w++] = to - from;
      w = this.stageMates(plugged.mates, from, to, w);
    }
    return this.searchAnswer(this.exports.brr_layout_search_aim(handle, length));
  }

  searchAdvance(handle: number, budget: number): Int32Array {
    const pauses = Number.isFinite(budget) ? budget : SEARCH_WHOLE_WALK;
    return this.searchAnswer(this.exports.brr_layout_search_advance(handle, pauses));
  }

  searchAdvanceUntil(handle: number, pastDeadline: () => boolean): Int32Array {
    LAYOUT_PAUSE.asking = pastDeadline;
    try {
      return this.searchAnswer(this.exports.brr_layout_search_advance(handle, SEARCH_ASK_THE_HOST));
    } finally {
      LAYOUT_PAUSE.asking = NEVER_PAUSES;
    }
  }

  private searchAnswer(status: number): Int32Array {
    if (status !== SEARCH_ANSWER_WORDS) throw this.failure(status);
    return this.rows(SEARCH_ANSWER_WORDS);
  }

  private stageMates(mates: KernelPluginMates, from: number, to: number, at: number): number {
    const words = this.wordView;
    let w = at;
    for (let k = from; k < to; k++) {
      words[w++] = mates.instance[k] ?? 0;
      words[w++] = mates.partner[k] ?? 0;
      words[w++] = mates.partnerInstance[k] ?? 0;
    }
    return w;
  }

  private stageSearchPoses(poses: KernelPoseList, at: number): number {
    const words = this.wordView;
    let w = at;
    for (let k = 0; k < poses.count; k++) {
      words[w++] = poses.x[k] ?? 0;
      words[w++] = poses.z[k] ?? 0;
      words[w++] = poses.yPlates[k] ?? 0;
      words[w++] = poses.rot[k] ?? 0;
    }
    return w;
  }

  roadsResting(world: number, x: number, z: number, tablePlates: number): number {
    return this.exports.brr_layout_roads_resting(world, x, z, tablePlates);
  }

  roadsLift(
    world: number,
    held: number,
    pose: KernelPose,
    footprints: ArrayLike<number>,
    footprintCount: number,
    steps: ArrayLike<number>,
    stepCount: number,
  ): number {
    const footprintWords = footprintCount * ROAD_FOOTPRINT_WORDS;
    const stepWords = stepCount * ROAD_STEP_WORDS;
    const at = this.reserveWords(footprintWords + stepWords);
    const words = this.wordView;
    for (let w = 0; w < footprintWords; w++) words[at + w] = footprints[w] ?? 0;
    for (let w = 0; w < stepWords; w++) words[at + footprintWords + w] = steps[w] ?? 0;
    return this.roads(
      this.exports.brr_layout_roads_lift(
        world,
        lowHalf(held),
        highHalf(held),
        pose.x,
        pose.z,
        pose.rot,
        footprintCount,
        stepCount,
      ),
    );
  }

  roadsRefill(
    world: number,
    held: number,
    pose: KernelPose,
    lifted: ArrayLike<number>,
    liftedCount: number,
    plates: ReadonlyArray<number>,
    steps: ArrayLike<number>,
    stepCount: number,
  ): number {
    const liftedWords = liftedCount * ROAD_FOOTPRINT_WORDS;
    const plateWords = plates.length * ROAD_PLATE_WORDS;
    const stepWords = stepCount * ROAD_STEP_WORDS;
    const at = this.reserveWords(liftedWords + plateWords + stepWords);
    const words = this.wordView;
    for (let w = 0; w < liftedWords; w++) words[at + w] = lifted[w] ?? 0;
    for (let p = 0; p < plates.length; p++) {
      const key = plates[p] ?? 0;
      words[at + liftedWords + p * ROAD_PLATE_WORDS] = lowHalf(key);
      words[at + liftedWords + p * ROAD_PLATE_WORDS + 1] = highHalf(key);
    }
    const stepsAt = at + liftedWords + plateWords;
    for (let w = 0; w < stepWords; w++) words[stepsAt + w] = steps[w] ?? 0;
    return this.roads(
      this.exports.brr_layout_roads_refill(
        world,
        lowHalf(held),
        highHalf(held),
        pose.x,
        pose.z,
        pose.rot,
        liftedCount,
        plates.length,
        stepCount,
      ),
    );
  }

  tilingFill(input: TilingInput, into: TilingCover): void {
    const { held, regions, blocked, plates, excluded, limit } = input;
    const regionCount = regions.length / TILING_BOX_WORDS;
    const blockedCount = blocked.length / TILING_BOX_WORDS;
    const plateCount = plates.length / TILING_PLATE_WORDS;
    const excludedCount = excluded.length / TILING_EXCLUDED_WORDS;
    const at = this.reserveWords(
      TILING_HELD_WORDS + regions.length + blocked.length + plates.length + excluded.length,
    );
    const words = this.wordView;
    let w = at;
    for (const list of [held, regions, blocked, plates, excluded]) {
      for (let i = 0; i < list.length; i++) words[w++] = list[i] ?? 0;
    }
    const count = this.roads(
      this.exports.brr_layout_tiling_fill(
        regionCount,
        blockedCount,
        plateCount,
        excludedCount,
        limit,
      ),
    );
    const out = this.outSignedWords();
    const first = this.outAt();
    into.bare = out[first] ?? 0;
    const tiles = (count - 1) / TILING_TILE_WORDS;
    into.tiles = Int32Array.from(out.subarray(first + 1, first + 1 + tiles * TILING_TILE_WORDS));
  }

  tileAlign(input: TileAlignInput, into: Int32Array): void {
    const beside = input.count * TILE_ALIGN_NEIGHBOUR_WORDS;
    const at = this.reserveWords(TILE_ALIGN_HEAD_WORDS + beside);
    const words = this.wordView;
    for (let i = 0; i < TILE_ALIGN_HEAD_WORDS; i++) words[at + i] = input.head[i] ?? 0;
    for (let i = 0; i < beside; i++) {
      words[at + TILE_ALIGN_HEAD_WORDS + i] = input.neighbours[i] ?? 0;
    }
    const status = this.exports.brr_layout_tile_align(input.count);
    if (status < 0) throw this.failure(status);
    const out = this.exports.brr_layout_out() >>> WORD_SHIFT;
    const memory = this.memoryInts();
    for (let i = 0; i < TILE_ALIGN_OUT_WORDS; i++) into[i] = memory[out + i] ?? 0;
  }

  private roads(status: number): number {
    if (status < 0) throw this.failure(status);
    return status;
  }

  private failure(status: number): Error {
    switch (status) {
      case FORMAT_MISMATCH:
        return new Error("the layout module refused a staged format it does not read");
      case REFUSED:
        return new Error("the layout module refused the request");
      case BAD_ID:
        return new Error("the layout module could not read the id, words or floats staged for it");
      case NO_SUCH_PLUGIN:
        return new Error("the layout module was asked for a plugin it was not built with");
      case LATTICE_UNKNOWN_PART:
        return new Error("the layout module's lattice has no part with that handle");
      case LATTICE_PROVENANCE_OUT_OF_RANGE:
        return new RangeError("the layout module's lattice refused a provenance out of range");
      case LATTICE_CLASSES_DISAGREE:
        return new RangeError("the layout module's lattice found stud classes that disagree");
      case LATTICE_BAD_POSE:
        return new RangeError("the layout module's lattice refused a pose");
      case LATTICE_BAD_STAGING:
        return new RangeError("the layout module's lattice could not read what was staged for it");
      case UNKNOWN_CLEARANCE:
        return new Error("the layout module has no track clearance with that handle");
      case UNKNOWN_KIT:
        return new Error("the layout module has no track kit with that handle");
      case UNKNOWN_CLOSURE:
        return new Error("the layout module has no track closure with that handle");
      case BAD_TRACK_STAGING:
        return new RangeError("the layout module could not read the staged track");
      case NOTHING_ASKED:
        return new RangeError("the layout module was asked for no track");
      case OUTER_LOOP_WONT_CLOSE:
        return new RangeError("the layout module found an outer loop that won't close");
      case OUTER_LOOP_NO_SPACING:
        return new RangeError("the layout module found an outer loop with no spacing");
      case OUTER_LOOP_UNEVEN_SIDE:
        return new RangeError("the layout module found an outer loop with an uneven side");
      case OUTER_LOOP_OFF_LATTICE:
        return new RangeError("the layout module found an outer loop off the lattice");
      case UNKNOWN_ROUTES:
        return new Error("the layout module has no routes with that handle");
      case BAD_ROUTES_STAGING:
        return new RangeError("the layout module could not read the staged routes");
      case UNKNOWN_TRAIN:
        return new Error("the layout module has no train with that handle");
      case BAD_EDITS_STAGING:
        return new RangeError("the layout module could not read the staged edits");
      case UNKNOWN_EDITS_SOLVER:
        return new Error("the layout module's edits have no solver with that handle");
      case UNKNOWN_EDITS_RESTS:
        return new Error("the layout module's edits have no rests with that handle");
      case UNKNOWN_EDITS_BODIES:
        return new Error("the layout module's edits have no bodies with that handle");
      case BAD_EDITS_OP:
        return new RangeError("the layout module refused an edit operation it does not know");
      case UNKNOWN_EDITS_PLACEMENT:
        return new Error("the layout module's edits have no placement with that handle");
      case MODEL_UNKNOWN:
        return new Error("the layout module has no model with that handle");
      case MODEL_UNKNOWN_SHAPE:
        return new Error("the layout module's model names a shape it does not hold");
      case MODEL_BAD_OP:
        return new RangeError("the layout module refused a model operation it does not know");
      case REGISTRY_BROKEN:
        return new Error("the layout module's plugins did not seal into one engine");
      case BAD_POSE:
        return new RangeError("the layout module refused a pose that isn't a quarter turn");
      case POSE_OUT_OF_REACH:
        return new RangeError("the layout module refused a pose past its reach");
      case CELL_OUT_OF_RANGE:
        return new RangeError("the layout module refused an outline outside the int32 LDU world");
      case FRAME_NOT_IN_KIT:
        return new RangeError(
          "the layout module refused a staged run naming a frame its kit lacks",
        );
      case ODD_OUTLINE:
        return new RangeError("the layout module refused an outline with an odd number of floats");
      case UNKNOWN_GUIDEWAY:
        return new Error("the layout module has no guideway with that handle");
      case UNKNOWN_ENVELOPE:
        return new Error("the layout module has no envelope with that handle");
      case BAD_CHANGES_STAGING:
        return new RangeError("the layout module could not read the staged footprints");
      case BAD_ENVELOPE_STAGING:
        return new RangeError("the layout module could not read the staged guideway or envelope");
      case WORK_PENDING:
        return new Error("the layout module had more work left than it was given");
      case NO_CHECK:
        return new Error("the layout module has no clearance check under way for that envelope");
      case MEMBER_TWICE:
        return new RangeError("the track network already holds that member");
      case UNKNOWN_MEMBER:
        return new RangeError("the track network holds no such member");
      case BAD_NETWORK_STAGING:
        return new Error("the layout module could not read the staged track network words");
      case NOTHING_HELD:
        return new Error("the track network was asked about a held model before one was held");
      case UNKNOWN_KIND:
        return new Error("the layout module was given a connector kind it doesn't register");
      case UNKNOWN_LATTICE:
        return new Error("the layout module was given a pose lattice it doesn't register");
      case PLACED:
        return new Error("the layout module already holds connectors for that placement");
      case NOT_LOADED:
        return new Error("the layout module holds no solid for a part it was just given");
      case FACES_REFUSED:
        return new RangeError(
          `the layout module refused the staged faces or snap shapes (code ${this.exports.brr_layout_detail() >>> 0})`,
        );
      case SHAPES_OUT_OF_STEP:
        return new Error(
          `the layout module holds ${this.exports.brr_layout_detail() >>> 0} snap shapes, not the ones this driver sent`,
        );
      case PART_LOADED:
        return new Error("the layout module already holds faces for that part");
      case UNKNOWN_ROADS:
        return new Error("the layout module has no road world with that handle");
      case UNKNOWN_ROAD_SURFACE:
        return new Error("the road world holds no road surface for that key");
      case UNKNOWN_ROAD_BODY:
        return new Error("the road world holds no tops or cell volumes for that key");
      case UNKNOWN_ROAD_VIEW:
        return new Error("the road world holds no view with that handle");
      case UNKNOWN_ROAD_PLACEMENT:
        return new RangeError("the road network holds no such road placement to remove");
      case BAD_ROAD_STAGING:
        return new RangeError("the road world could not read the staged road words or floats");
      case BAD_ROAD_POSE:
        return new RangeError(
          "the road world refused a road pose that isn't whole LDU, a quarter turn or in reach",
        );
      case UNKNOWN_CHECK_SOLVER:
        return new Error(
          "the placement check named a connection solver the layout module doesn't hold",
        );
      case UNKNOWN_CHECK_BODIES:
        return new Error("the placement check named a body world the layout module doesn't hold");
      case UNKNOWN_CHECK_RESTS:
        return new Error("the placement check named a rest index the layout module doesn't hold");
      case BAD_CHECK_POSE:
        return new RangeError("the placement check refused a pose that isn't a quarter turn");
      case BAD_CHECK_STAGING:
        return new RangeError("the placement check could not read the staged query words");
      case BAD_CHECK_OP:
        return new RangeError("the placement check was asked for a check it doesn't make");
      case UNKNOWN_CHECK_CONNECTOR:
        return new RangeError(
          `the placement check met connector ${this.rows(1)[0] ?? 0}, which the held model doesn't have`,
        );
      case UNKNOWN_SEARCH:
        return new Error("the layout module has no placement search with that handle");
      case UNKNOWN_SEARCH_SOLVER:
        return new Error(
          "the placement search named a connection solver the layout module doesn't hold",
        );
      case UNKNOWN_SEARCH_BODIES:
        return new Error("the placement search named a body world the layout module doesn't hold");
      case UNKNOWN_SEARCH_RESTS:
        return new Error("the placement search named a rest index the layout module doesn't hold");
      case BAD_SEARCH_WINDOW:
        return new RangeError(
          "the placement search refused a window that isn't a quarter turn, one to four turns, or a reach it can walk",
        );
      case BAD_SEARCH_STAGING:
        return new RangeError("the placement search could not read the staged aim words");
      case SEARCH_IDLE:
        return new Error("the placement search was advanced with no walk aimed");
      case SEARCH_MEMO_FULL:
        return new RangeError("the placement search walked more poses than its memo holds");
      case BAD_TABLE_STAGING:
        return new RangeError(
          `the layout module could not read the staged model parts (detail ${this.exports.brr_layout_detail()})`,
        );
      case TABLE_REFUSED:
        return new RangeError(
          `the layout module refused the staged model's parts or sub-models (detail ${this.exports.brr_layout_detail()})`,
        );
      default:
        return new Error(`the layout module answered ${status}`);
    }
  }
}

function partKey(part: number): number {
  if (!Number.isSafeInteger(part) || part < 0) {
    throw new RangeError(`part key ${part} is not a whole number from 0 to 2^53 - 1`);
  }
  return part;
}

function lowHalf(part: number): number {
  return partKey(part) % HIGH_WORD;
}

function highHalf(part: number): number {
  return Math.floor(partKey(part) / HIGH_WORD);
}

function partHalves(part: number): [number, number] {
  return [lowHalf(part), highHalf(part)];
}

export function stageStudSolids(
  engine: ModelEngine,
  sources: {
    readonly instances: { readonly count: number; readonly partIndex: ArrayLike<number> };
    readonly parts: ReadonlyArray<ModelStudSource | undefined>;
    readonly tables: ReadonlyArray<KernelTablePart | null>;
    readonly primitiveBoxes: ReadonlyArray<ArrayLike<number>>;
  },
): void {
  const { instances, parts, tables, primitiveBoxes } = sources;
  const { floats } = engine.modelStage(1, primitiveBoxes.length * 6);
  primitiveBoxes.forEach((box, p) => {
    for (let k = 0; k < 6; k++) floats[p * 6 + k] = box[k] ?? 0;
  });
  engine.modelCall(MODEL_PRIMITIVES, primitiveBoxes.length);
  const used = new Set<number>();
  for (let i = 0; i < instances.count; i++) {
    const index = instances.partIndex[i] ?? -1;
    if (index >= 0) used.add(index);
  }
  stageModelParts(engine, tables, parts, used);
  const { words } = engine.modelStage(instances.count, 1);
  for (let i = 0; i < instances.count; i++) {
    const index = instances.partIndex[i] ?? -1;
    words[i] = index >= 0 && parts[index] ? index : 0xffffffff;
  }
  engine.modelCall(MODEL_STUDS);
}

const NO_SLOT = 0xffffffff;
const HAS_CONNECTORS = 1;
const HAS_STUDS = 2;
const PART_CONNECTOR_WORDS = 7;
const FREE_FLOATS = 6;
const KEPT_CONNECTOR_WORDS = 8;

export interface ModelStudSource {
  readonly studPrimitiveIndex: ArrayLike<number>;
  readonly studMatrices: ArrayLike<number>;
}

export function stageModelParts(
  engine: ModelEngine,
  parts: ReadonlyArray<KernelTablePart | null>,
  studs: ReadonlyArray<ModelStudSource | undefined>,
  used?: ReadonlySet<number>,
): void {
  for (let index = 0; index < parts.length; index++) {
    if (used && !used.has(index)) continue;
    const table = parts[index] ?? null;
    const source = studs[index] ?? null;
    const count = table?.count ?? 0;
    const studCount = source ? source.studPrimitiveIndex.length : 0;
    const { words, floats } = engine.modelStage(
      3 + count * PART_CONNECTOR_WORDS + studCount,
      count * FREE_FLOATS + studCount * MODEL_TRANSFORM_FLOATS,
    );
    words[0] = (table ? HAS_CONNECTORS : 0) | (source ? HAS_STUDS : 0);
    words[1] = count;
    words[2] = studCount;
    let w = 3;
    if (table)
      for (let c = 0; c < count; c++) {
        words[w++] = table.shape[c] ?? 0;
        words[w++] =
          (table.gender[c] ?? 0) | ((table.source[c] ?? 0) << 8) | ((table.status[c] ?? 0) << 16);
        words[w++] = table.axis[c] ?? -1;
        words[w++] = table.piece[c] ?? 0;
        words[w++] = table.origin[c * 3] ?? 0;
        words[w++] = table.origin[c * 3 + 1] ?? 0;
        words[w++] = table.origin[c * 3 + 2] ?? 0;
      }
    if (source)
      for (let s = 0; s < studCount; s++) {
        words[w++] = source.studPrimitiveIndex[s] ?? 0;
        for (let k = 0; k < MODEL_TRANSFORM_FLOATS; k++) {
          floats[count * FREE_FLOATS + s * MODEL_TRANSFORM_FLOATS + k] =
            source.studMatrices[s * MODEL_TRANSFORM_FLOATS + k] ?? 0;
        }
      }
    engine.modelCall(MODEL_PART, index);
  }
}

export function keepModelConnectors(
  kernel: LayoutKernel,
  model: KernelKeptConnectors,
  instances: PartInstances,
): void {
  const n = model.count;
  const count = Math.max(instances.count, model.instanceStart.length - 1);
  const { words, floats } = kernel.modelStage(
    2 + count + n * KEPT_CONNECTOR_WORDS + count + 1,
    count * MODEL_TRANSFORM_FLOATS,
  );
  words[0] = count;
  let w = 1;
  for (let i = 0; i < count; i++) {
    const index = instances.partIndex[i] ?? -1;
    words[w++] = index >= 0 ? index : NO_SLOT;
  }
  words[w++] = n;
  for (let c = 0; c < n; c++) {
    words[w++] = model.origin[c * 3] ?? 0;
    words[w++] = model.origin[c * 3 + 1] ?? 0;
    words[w++] = model.origin[c * 3 + 2] ?? 0;
    words[w++] = model.axis[c] ?? -1;
    words[w++] =
      (model.gender[c] ?? 0) | ((model.source[c] ?? 0) << 8) | ((model.status[c] ?? 0) << 16);
    words[w++] = model.instance[c] ?? 0;
    words[w++] = model.shape[c] ?? 0;
    words[w++] = model.connector[c] ?? 0;
  }
  for (let i = 0; i <= count; i++) words[w++] = model.instanceStart[i] ?? 0;
  floats.set(instances.matrices.subarray(0, count * MODEL_TRANSFORM_FLOATS));
  kernel.modelCall(MODEL_KEEP_CONNECTORS);
}

interface KernelKeptConnectors {
  readonly count: number;
  readonly origin: ArrayLike<number>;
  readonly axis: ArrayLike<number>;
  readonly gender: ArrayLike<number>;
  readonly source: ArrayLike<number>;
  readonly status: ArrayLike<number>;
  readonly instance: ArrayLike<number>;
  readonly shape: ArrayLike<number>;
  readonly connector: ArrayLike<number>;
  readonly instanceStart: ArrayLike<number>;
}

const closureDrags = new WeakMap<ClosureKernel, TrackDrag>();

export function closureDragOf(kernel: ClosureKernel): TrackDrag {
  if (kernel instanceof LayoutKernel) return trackDragOf(kernel);
  let drag = closureDrags.get(kernel);
  if (drag === undefined) {
    drag = new TrackDrag(kernel);
    closureDrags.set(kernel, drag);
  }
  return drag;
}

export function closureEndOf(
  start: { readonly position: ArrayLike<bigint> },
  query: Int32Array,
): KernelEndPose {
  const at = (k: number): bigint =>
    (start.position[k] ?? 0n) + BigInt(query[SUPPORT_QUERY_COEFFICIENTS + k] ?? 0);
  return {
    position: [at(0), at(1), at(2), at(3), at(4), at(5), at(6), at(7)],
    heading: (((query[SUPPORT_QUERY_HEADING] ?? 0) % KIT_HEADINGS) + KIT_HEADINGS) % KIT_HEADINGS,
  };
}

export function closureClearingOf(query: Int32Array, clearing: Float64Array): Float64Array {
  clearing[0] = query[CLEAR_QUERY_BLOCKER] ?? -1;
  clearing[1] = clearQueryStuds(query, CLEAR_QUERY_X_STUDS);
  clearing[2] = clearQueryStuds(query, CLEAR_QUERY_Z_STUDS);
  clearing[3] = query[CLEAR_QUERY_PLACED_HEADING] ?? 0;
  return clearing;
}
