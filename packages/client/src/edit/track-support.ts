import {
  AXIS_NEG_Y,
  AXIS_POS_Y,
  ConnectorTable,
  GENDER_FEMALE,
  GENDER_MALE,
  TrackClearance,
  WORLD_TRACK_FRAME,
  type LatticePose,
  type PlacementFrame,
  type SnapShapes,
} from "@brr/domain";
import {
  PLATE_SIXTEENTHS,
  QUARTER_TURN_16,
  SIXTEENTHS_PER_LDU,
  STUD_LDU,
  STUD_SIXTEENTHS,
  isLatticePose16,
  isRot90,
  rot90Cos,
  rot90Sin,
  normalizeHeading16,
  zeta16Direction,
  zeta16ToStuds,
  type Pose16,
} from "@brr/math";
import type { TrackPartFrame } from "@brr/schema/bundle";
import { cellKey, type StudSeats } from "./track-obstacles.ts";

const STUD_CENTRE_SIXTEENTHS = STUD_SIXTEENTHS / 2;
const HALF_STEPS_PER_QUARTER_TURN = 8;
const QUARTER_TURNS = 4;
const QUARTER_COS = [1, 0, -1, 0] as const;
const QUARTER_SIN = [0, 1, 0, -1] as const;
const HALF_STEP_RADIANS = Math.PI / HALF_STEPS_PER_QUARTER_TURN / 2;
const ORIGIN_FLOATS = 3;
const ROW_SIXTEENTHS = STUD_SIXTEENTHS / 2;

export const STUD_SECTION_FLOATS = 4;
export const STUD_SECTION_CODE = 0;
export const STUD_SECTION_SIZE = 1;
export const STUD_SECTION_FROM = 2;
export const STUD_SECTION_TO = 3;

export interface TrackStuds {
  readonly origins: Float64Array;
  readonly shape: Int32Array;
  readonly sectionStart: Int32Array;
  readonly sections: Float64Array;
  readonly source: Uint8Array;
  readonly status: Uint8Array;
  readonly piece: Uint16Array;
  readonly axisFree: Float64Array;
  readonly originFree: Float64Array;
}

export function surfaceStudsOf(
  table: ConnectorTable,
  surfaceLdu: number,
  shapes: SnapShapes,
): TrackStuds {
  const surface = surfaceLdu * SIXTEENTHS_PER_LDU;
  const origins: number[] = [];
  const shape: number[] = [];
  const sectionStart: number[] = [0];
  const sections: number[] = [];
  const source: number[] = [];
  const status: number[] = [];
  const piece: number[] = [];
  const axisFree: number[] = [];
  const originFree: number[] = [];
  for (let c = 0; c < table.count; c++) {
    if (table.gender[c] !== GENDER_MALE || table.axis[c] !== AXIS_POS_Y) continue;
    const at = c * ORIGIN_FLOATS;
    if (table.origin[at + 1] !== surface) continue;
    const snap = table.shape[c] ?? 0;
    origins.push(table.origin[at] ?? 0, table.origin[at + 2] ?? 0);
    shape.push(snap);
    source.push(table.source[c] ?? 0);
    status.push(table.status[c] ?? 0);
    piece.push(table.piece[c] ?? 0);
    for (let k = 0; k < ORIGIN_FLOATS; k++) {
      axisFree.push(table.axisFree[at + k] ?? 0);
      originFree.push(table.originFree[at + k] ?? 0);
    }
    const first = shapes.firstSection(snap);
    let along = 0;
    for (let k = first; k < first + shapes.sectionCount(snap); k++) {
      const span = shapes.span(k);
      sections.push(shapes.internedCode(k), shapes.internedSize(k), along, along + span);
      along += span;
    }
    sectionStart.push(sections.length / STUD_SECTION_FLOATS);
  }
  return {
    origins: Float64Array.from(origins),
    shape: Int32Array.from(shape),
    sectionStart: Int32Array.from(sectionStart),
    sections: Float64Array.from(sections),
    source: Uint8Array.from(source),
    status: Uint8Array.from(status),
    piece: Uint16Array.from(piece),
    axisFree: Float64Array.from(axisFree),
    originFree: Float64Array.from(originFree),
  };
}

export interface TrackUnderside {
  readonly seats: ConnectorTable;
  readonly undersideSixteenths: number;
  readonly origins: Int32Array;
}

export interface SeatAt {
  readonly table: ConnectorTable;
  readonly pose: LatticePose;
}

const NO_UNREADABLE: ReadonlyArray<string> = [];
const IDENTITY_POSE: LatticePose = { x: 0, z: 0, yPlates: 0, rot: 0 };
const ROTATIONS = [0, 1, 2, 3] as const;

function rowsOf(table: ConnectorTable, rows: Int32Array, origin: Int32Array): ConnectorTable {
  return new ConnectorTable(
    Uint16Array.from(rows, (c) => table.shape[c] ?? 0),
    Uint8Array.from(rows, (c) => table.gender[c] ?? 0),
    Uint8Array.from(rows, (c) => table.source[c] ?? 0),
    Uint8Array.from(rows, (c) => table.status[c] ?? 0),
    origin,
    Int8Array.from(rows, (c) => table.axis[c] ?? 0),
    Float64Array.from({ length: rows.length * ORIGIN_FLOATS }, (_, k) => {
      const c = rows[Math.floor(k / ORIGIN_FLOATS)] ?? 0;
      return table.axisFree[c * ORIGIN_FLOATS + (k % ORIGIN_FLOATS)] ?? 0;
    }),
    Uint16Array.from(rows, (c) => table.piece[c] ?? 0),
    Float64Array.from({ length: rows.length * ORIGIN_FLOATS }, (_, k) => {
      const c = rows[Math.floor(k / ORIGIN_FLOATS)] ?? 0;
      return table.originFree[c * ORIGIN_FLOATS + (k % ORIGIN_FLOATS)] ?? 0;
    }),
    NO_UNREADABLE,
  );
}

export function undersideOf(table: ConnectorTable, undersideLdu: number): TrackUnderside {
  const underside = undersideLdu * SIXTEENTHS_PER_LDU;
  const found: number[] = [];
  for (let c = 0; c < table.count; c++) {
    if (table.gender[c] !== GENDER_FEMALE || table.axis[c] !== AXIS_NEG_Y) continue;
    if (table.origin[c * ORIGIN_FLOATS + 1] === underside) found.push(c);
  }
  const rows = Int32Array.from(found);
  const origin = Int32Array.from(
    found.flatMap((c) => [
      table.origin[c * ORIGIN_FLOATS] ?? 0,
      underside,
      table.origin[c * ORIGIN_FLOATS + 2] ?? 0,
    ]),
  );
  const origins = Int32Array.from(
    found.flatMap((c) => [
      table.origin[c * ORIGIN_FLOATS] ?? 0,
      table.origin[c * ORIGIN_FLOATS + 2] ?? 0,
    ]),
  );
  return { seats: rowsOf(table, rows, origin), undersideSixteenths: underside, origins };
}

function latticeTurn(part: PartPose): number | null {
  return ROTATIONS.find((rot) => rot90Cos(rot) === part.cos && rot90Sin(rot) === -part.sin) ?? null;
}

interface PartPose {
  readonly x: number;
  readonly z: number;
  readonly cos: number;
  readonly sin: number;
  readonly exact: boolean;
}

function quarter(turns: number): number {
  return ((turns % QUARTER_TURNS) + QUARTER_TURNS) % QUARTER_TURNS;
}

function exactPartPose(frame: TrackPartFrame, placement: Pose16): PartPose | null {
  if (!isLatticePose16(placement)) return null;
  if (frame.headingHalfSteps % HALF_STEPS_PER_QUARTER_TURN !== 0) return null;
  const frameX = frame.xLdu * SIXTEENTHS_PER_LDU;
  const frameZ = frame.zLdu * SIXTEENTHS_PER_LDU;
  if (!Number.isInteger(frameX) || !Number.isInteger(frameZ)) return null;
  const pieceQuarter = quarter(normalizeHeading16(placement.heading) / QUARTER_TURN_16);
  const partQuarter = quarter(pieceQuarter + frame.headingHalfSteps / HALF_STEPS_PER_QUARTER_TURN);
  const pieceCos = QUARTER_COS[pieceQuarter] ?? 1;
  const pieceSin = QUARTER_SIN[pieceQuarter] ?? 0;
  const at = zeta16ToStuds(placement.position);
  return {
    x: at.x * STUD_SIXTEENTHS + pieceCos * frameX - pieceSin * frameZ,
    z: at.z * STUD_SIXTEENTHS + pieceSin * frameX + pieceCos * frameZ,
    cos: QUARTER_COS[partQuarter] ?? 1,
    sin: QUARTER_SIN[partQuarter] ?? 0,
    exact: true,
  };
}

function framedPartPose(
  frame: TrackPartFrame,
  placement: Pose16,
  runFrame: PlacementFrame,
): PartPose {
  const part = placedPartPose(frame, placement);
  const offsetX = runFrame.xLdu * SIXTEENTHS_PER_LDU;
  const offsetZ = runFrame.zLdu * SIXTEENTHS_PER_LDU;
  const exact = part.exact && Number.isInteger(offsetX) && Number.isInteger(offsetZ);
  return { ...part, x: part.x + offsetX, z: part.z + offsetZ, exact };
}

function placedPartPose(frame: TrackPartFrame, placement: Pose16): PartPose {
  const exact = exactPartPose(frame, placement);
  if (exact) return exact;
  const at = zeta16ToStuds(placement.position);
  const { x: cos, z: sin } = zeta16Direction(placement.heading);
  const angle = Math.atan2(sin, cos) + frame.headingHalfSteps * HALF_STEP_RADIANS;
  return {
    x: (at.x * STUD_LDU + cos * frame.xLdu - sin * frame.zLdu) * SIXTEENTHS_PER_LDU,
    z: (at.z * STUD_LDU + sin * frame.xLdu + cos * frame.zLdu) * SIXTEENTHS_PER_LDU,
    cos: Math.cos(angle),
    sin: Math.sin(angle),
    exact: false,
  };
}

const NO_CELLS = new Int32Array(0);
const NO_POINTS = new Float64Array(0);
const NO_FLAT_TOPS = new TrackClearance();
export const PLACED_STUD_FLOATS = 3;

export function placedStudsInto(
  frame: TrackPartFrame,
  placement: Pose16,
  runFrame: PlacementFrame,
  origins: Float64Array,
  out: Float64Array,
): Readonly<PartPose> {
  const part = framedPartPose(frame, placement, runFrame);
  for (let i = 0, o = 0; i < origins.length; i += 2, o += PLACED_STUD_FLOATS) {
    const ox = origins[i] ?? 0;
    const oz = origins[i + 1] ?? 0;
    const x = part.x + part.cos * ox - part.sin * oz;
    const z = part.z + part.sin * ox + part.cos * oz;
    out[o] = x;
    out[o + 1] = z;
    out[o + 2] = part.exact && Number.isInteger(x) && Number.isInteger(z) ? 1 : 0;
  }
  return part;
}

export interface TrackEndAt {
  readonly xLdu: number;
  readonly zLdu: number;
  readonly heading: number;
}

function alongEnd(part: PartPose, ox: number, oz: number, end: TrackEndAt): number {
  const { x: dirX, z: dirZ } = zeta16Direction(end.heading);
  const x = part.x + part.cos * ox - part.sin * oz - end.xLdu * SIXTEENTHS_PER_LDU;
  const z = part.z + part.sin * ox + part.cos * oz - end.zLdu * SIXTEENTHS_PER_LDU;
  return Math.abs(x * dirX + z * dirZ);
}

function onLattice(part: PartPose, ox: number, oz: number): boolean {
  return (
    part.exact &&
    Number.isInteger(studCell(part.x + part.cos * ox - part.sin * oz)) &&
    Number.isInteger(studCell(part.z + part.sin * ox + part.cos * oz))
  );
}

function nearestAlong(origins: Int32Array, part: PartPose, end: TrackEndAt): number {
  let nearest = Number.POSITIVE_INFINITY;
  for (let i = 0; i < origins.length; i += 2) {
    const ox = origins[i] ?? 0;
    const oz = origins[i + 1] ?? 0;
    if (part.exact && !onLattice(part, ox, oz)) continue;
    nearest = Math.min(nearest, alongEnd(part, ox, oz, end));
  }
  return nearest;
}

function worldSeats(seats: ConnectorTable, part: PartPose, y16: number): ConnectorTable {
  const origin = new Int32Array(seats.count * ORIGIN_FLOATS);
  for (let c = 0; c < seats.count; c++) {
    const ox = seats.origin[c * ORIGIN_FLOATS] ?? 0;
    const oz = seats.origin[c * ORIGIN_FLOATS + 2] ?? 0;
    origin[c * ORIGIN_FLOATS] = part.x + part.cos * ox - part.sin * oz;
    origin[c * ORIGIN_FLOATS + 1] = y16;
    origin[c * ORIGIN_FLOATS + 2] = part.z + part.sin * ox + part.cos * oz;
  }
  return rowsOf(
    seats,
    Int32Array.from({ length: seats.count }, (_, c) => c),
    origin,
  );
}

export class TrackSupport {
  constructor(
    private readonly undersides: ReadonlyMap<number, TrackUnderside>,
    private readonly studs: ReadonlyMap<number, TrackStuds> = new Map(),
  ) {}

  undersideOrigins(catalogIndex: number): Int32Array {
    return this.undersides.get(catalogIndex)?.origins ?? NO_CELLS;
  }

  surfaceStuds(catalogIndex: number): TrackStuds | null {
    return this.studs.get(catalogIndex) ?? null;
  }

  seatAt(
    catalogIndex: number,
    frame: TrackPartFrame,
    placement: Pose16,
    undersideLdu: number,
  ): SeatAt | null {
    const underside = this.undersides.get(catalogIndex);
    const part = exactPartPose(frame, placement);
    const y16 = undersideLdu * SIXTEENTHS_PER_LDU;
    if (!underside || !part || !Number.isInteger(y16) || underside.seats.count === 0) return null;
    const rot = latticeTurn(part);
    const pose = {
      x: part.x / SIXTEENTHS_PER_LDU,
      z: part.z / SIXTEENTHS_PER_LDU,
      yPlates: (y16 - underside.undersideSixteenths) / PLATE_SIXTEENTHS,
    };
    if (
      rot !== null &&
      isRot90(rot) &&
      Number.isInteger(pose.x) &&
      Number.isInteger(pose.z) &&
      Number.isInteger(pose.yPlates)
    ) {
      return { table: underside.seats, pose: { ...pose, rot } };
    }
    return { table: worldSeats(underside.seats, part, y16), pose: IDENTITY_POSE };
  }

  antiStudCells(catalogIndex: number, frame: TrackPartFrame, placement: Pose16): Int32Array {
    const origins = this.undersides.get(catalogIndex)?.origins;
    const part = exactPartPose(frame, placement);
    if (!origins || !part) return NO_CELLS;
    const cells: number[] = [];
    for (let i = 0; i < origins.length; i += 2) {
      const ox = origins[i] ?? 0;
      const oz = origins[i + 1] ?? 0;
      const cellX = studCell(part.x + part.cos * ox - part.sin * oz);
      const cellZ = studCell(part.z + part.sin * ox + part.cos * oz);
      if (Number.isInteger(cellX) && Number.isInteger(cellZ)) cells.push(cellX, cellZ);
    }
    return Int32Array.from(cells);
  }

  antiStudPoints(
    catalogIndex: number,
    frame: TrackPartFrame,
    placement: Pose16,
    runFrame: PlacementFrame,
  ): Float64Array {
    const origins = this.undersides.get(catalogIndex)?.origins;
    if (!origins) return NO_POINTS;
    const part = framedPartPose(frame, placement, runFrame);
    const points = new Float64Array(origins.length);
    for (let i = 0; i < origins.length; i += 2) {
      const ox = origins[i] ?? 0;
      const oz = origins[i + 1] ?? 0;
      points[i] = (part.x + part.cos * ox - part.sin * oz) / SIXTEENTHS_PER_LDU;
      points[i + 1] = (part.z + part.sin * ox + part.cos * oz) / SIXTEENTHS_PER_LDU;
    }
    return points;
  }

  endRowCells(
    catalogIndex: number,
    frame: TrackPartFrame,
    placement: Pose16,
    end: TrackEndAt,
  ): Int32Array {
    const origins = this.undersides.get(catalogIndex)?.origins;
    const part = exactPartPose(frame, placement);
    if (!origins || !part) return NO_CELLS;
    const nearest = nearestAlong(origins, part, end);
    const cells: number[] = [];
    for (let i = 0; i < origins.length; i += 2) {
      const ox = origins[i] ?? 0;
      const oz = origins[i + 1] ?? 0;
      if (!onLattice(part, ox, oz) || alongEnd(part, ox, oz, end) >= nearest + ROW_SIXTEENTHS) {
        continue;
      }
      const cellX = studCell(part.x + part.cos * ox - part.sin * oz);
      const cellZ = studCell(part.z + part.sin * ox + part.cos * oz);
      if (Number.isInteger(cellX) && Number.isInteger(cellZ)) cells.push(cellX, cellZ);
    }
    return Int32Array.from(cells);
  }

  endRowPoints(
    catalogIndex: number,
    frame: TrackPartFrame,
    placement: Pose16,
    end: TrackEndAt,
  ): Float64Array {
    const origins = this.undersides.get(catalogIndex)?.origins;
    if (!origins) return NO_POINTS;
    const part = placedPartPose(frame, placement);
    const nearest = nearestAlong(origins, part, end);
    const points: number[] = [];
    for (let i = 0; i < origins.length; i += 2) {
      const ox = origins[i] ?? 0;
      const oz = origins[i + 1] ?? 0;
      if (part.exact && !onLattice(part, ox, oz)) continue;
      if (alongEnd(part, ox, oz, end) >= nearest + ROW_SIXTEENTHS) continue;
      points.push(
        (part.x + part.cos * ox - part.sin * oz) / SIXTEENTHS_PER_LDU,
        (part.z + part.sin * ox + part.cos * oz) / SIXTEENTHS_PER_LDU,
      );
    }
    return Float64Array.from(points);
  }

  endRests(
    catalogIndex: number,
    frame: TrackPartFrame,
    placement: Pose16,
    runFrame: PlacementFrame,
    end: TrackEndAt,
    seats: StudSeats,
    studlessTops: TrackClearance,
    onTable: boolean,
    flatTops: TrackClearance = NO_FLAT_TOPS,
  ): boolean {
    const origins = this.undersides.get(catalogIndex)?.origins;
    if (!origins) return false;
    const part = framedPartPose(frame, placement, runFrame);
    const nearest = nearestAlong(origins, part, end);
    for (let i = 0; i < origins.length; i += 2) {
      const ox = origins[i] ?? 0;
      const oz = origins[i + 1] ?? 0;
      if (part.exact && !onLattice(part, ox, oz)) continue;
      if (alongEnd(part, ox, oz, end) >= nearest + ROW_SIXTEENTHS) continue;
      const x = part.x + part.cos * ox - part.sin * oz;
      const z = part.z + part.sin * ox + part.cos * oz;
      if (part.exact && onStud(x, z, seats)) return true;
      if (restsAt(x, z, part.exact, seats, studlessTops, flatTops, onTable)) return true;
    }
    return false;
  }

  supported(
    catalogIndex: number,
    frame: TrackPartFrame,
    placement: Pose16,
    seats: StudSeats,
    studlessTops: TrackClearance,
    runFrame: PlacementFrame = WORLD_TRACK_FRAME,
    onTable = true,
    flatTops: TrackClearance = NO_FLAT_TOPS,
  ): boolean {
    const origins = this.undersides.get(catalogIndex)?.origins;
    if (!origins) return false;
    const part = framedPartPose(frame, placement, runFrame);
    for (let i = 0; i < origins.length; i += 2) {
      const ox = origins[i] ?? 0;
      const oz = origins[i + 1] ?? 0;
      const x = part.x + part.cos * ox - part.sin * oz;
      const z = part.z + part.sin * ox + part.cos * oz;
      if (part.exact && onStud(x, z, seats)) return true;
      if (restsAt(x, z, part.exact, seats, studlessTops, flatTops, onTable)) return true;
    }
    return false;
  }

  antiStudsOverBareGround(
    catalogIndex: number,
    frame: TrackPartFrame,
    placement: Pose16,
    seats: StudSeats,
    studlessTops: TrackClearance,
    askEach: (count: number, ask: (index: number) => void) => void,
  ): number {
    const origins = this.undersides.get(catalogIndex)?.origins;
    if (!origins) return 0;
    const part = framedPartPose(frame, placement, WORLD_TRACK_FRAME);
    let bare = 0;
    askEach(origins.length / 2, (k) => {
      const ox = origins[2 * k] ?? 0;
      const oz = origins[2 * k + 1] ?? 0;
      const x = (part.x + part.cos * ox - part.sin * oz) / SIXTEENTHS_PER_LDU;
      const z = (part.z + part.sin * ox + part.cos * oz) / SIXTEENTHS_PER_LDU;
      if (overBareGround(x, z, seats, studlessTops)) bare++;
    });
    return bare;
  }
}

function restsAt(
  x: number,
  z: number,
  onLatticePose: boolean,
  seats: StudSeats,
  studlessTops: TrackClearance,
  flatTops: TrackClearance,
  onTable: boolean,
): boolean {
  const xLdu = x / SIXTEENTHS_PER_LDU;
  const zLdu = z / SIXTEENTHS_PER_LDU;
  if (onTable) return overBareGround(xLdu, zLdu, seats, studlessTops);
  return !onLatticePose && flatTops.covers(xLdu, zLdu);
}

function studCell(sixteenths: number): number {
  return (sixteenths - STUD_CENTRE_SIXTEENTHS) / STUD_SIXTEENTHS;
}

function onStud(x: number, z: number, seats: StudSeats): boolean {
  const cellX = studCell(x);
  const cellZ = studCell(z);
  return Number.isInteger(cellX) && Number.isInteger(cellZ) && seats.has(cellKey(cellX, cellZ));
}

function overBareGround(
  xLdu: number,
  zLdu: number,
  seats: StudSeats,
  studlessTops: TrackClearance,
): boolean {
  if (studlessTops.covers(xLdu, zLdu)) return false;
  return !seats.has(cellKey(Math.floor(xLdu / STUD_LDU), Math.floor(zLdu / STUD_LDU)));
}
