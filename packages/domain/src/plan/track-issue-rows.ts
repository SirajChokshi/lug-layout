import { mmFromLdu, ZETA16_ORDER } from "@brr/math";
import { isCustomPartId } from "@brr/schema/bundle";
import { PART_SUBJECT, type Reason, type Subject } from "@brr/schema/outcome";
import { comparePieceBoxes } from "@brr/schema/world";
import type { TrackEndPoint } from "./marked-ends.ts";
import {
  regionOriginX,
  regionOriginZ,
  type PieceBox,
  type PlanRegion,
  type PlanTable,
} from "./plan-region.ts";
import { locatedLabel, locationText, type LocationArea } from "./location-text.ts";
import { LABEL_AT, NO_ROW, placementLabel, type PlanRows } from "./plan-rows.ts";
import { BOX_STRIDE, type PlacementKey, type PlanIssue } from "./plan-rules.ts";
import { WORLD_ORIGIN_REGION } from "./sandbox-region.ts";
import { roomFloat64, roomInt32, roomUint8 } from "./typed-array-room.ts";

export const TRACK_OPEN_END = 0;
export const TRACK_UNJOINED_ENDS = 1;
export const TRACK_UNVERIFIED = 2;
export const TRACK_UNIDENTIFIED = 3;
export const TRACK_LAID_UNVERIFIED = 4;
export const TRACK_REVERSING = 5;
export const TRACK_SIDING_END = 6;
export const TRACK_MIXED_POWER = 7;

export const PLAN_TRACK_REASON = {
  reversingLoop: "lug:reversing-loop",
  posesUnverified: "lug:poses-unverified",
} as const;

export const PLAN_TRACK_REMEDY = {
  markIsolated: "lug:mark-isolated",
} as const;

const TABLE_SUBJECT = "lug:table";
const PLACEMENT_SUBJECT = "core:placement";
const NO_HEADING_OFFSET = -1;
const INITIAL_ISSUES = 8;
const INITIAL_OWNERS = 8;
const DEGREES_PER_STEP = 360 / ZETA16_ORDER;
const TWO_ENDS = 2;

export class TrackIssueRows {
  count = 0;
  kind = new Uint8Array(INITIAL_ISSUES);
  x = new Float64Array(INITIAL_ISSUES);
  z = new Float64Array(INITIAL_ISSUES);
  quantity = new Int32Array(INITIAL_ISSUES);
  headingOffset = new Int32Array(INITIAL_ISSUES);
  ownerStart = new Int32Array(INITIAL_ISSUES + 1);
  ownerCount = 0;
  ownerBox = new Float64Array(INITIAL_OWNERS * BOX_STRIDE);
  ownerChunkKey = new Float64Array(INITIAL_OWNERS);
  ownerSlot = new Int32Array(INITIAL_OWNERS);
  ownerLayer = new Int32Array(INITIAL_OWNERS);
  ownerLabelKind = new Uint8Array(INITIAL_OWNERS);
  ownerLabelA = new Float64Array(INITIAL_OWNERS);
  ownerLabelB = new Float64Array(INITIAL_OWNERS);
  readonly ownerLabelBase: string[] = [];
  readonly part: string[] = [];
  readonly title: string[] = [];

  clear(): void {
    this.count = 0;
    this.ownerCount = 0;
    this.ownerStart[0] = 0;
  }

  add(kind: number, part: string, title: string): number {
    const at = this.count++;
    this.reserveIssues(this.count);
    this.kind[at] = kind;
    this.x[at] = 0;
    this.z[at] = 0;
    this.quantity[at] = 1;
    this.headingOffset[at] = NO_HEADING_OFFSET;
    this.part[at] = part;
    this.title[at] = title;
    this.ownerStart[at + 1] = this.ownerCount;
    return at;
  }

  addOwner(issue: number, labelKind: number, labelBase: string, slot: number, layer = 0): number {
    const at = this.ownerCount++;
    this.reserveOwners(this.ownerCount);
    this.ownerSlot[at] = slot;
    this.ownerLayer[at] = layer;
    this.ownerLabelKind[at] = labelKind;
    this.ownerLabelBase[at] = labelBase;
    this.ownerStart[issue + 1] = this.ownerCount;
    return at;
  }

  setOwnerBox(owner: number, from: Float64Array, offset: number): void {
    const to = owner * BOX_STRIDE;
    for (let k = 0; k < BOX_STRIDE; k++) this.ownerBox[to + k] = from[offset + k] ?? Number.NaN;
  }

  sameIssue(issue: number, other: TrackIssueRows, otherIssue: number): boolean {
    const first = this.ownerStart[issue] ?? 0;
    const owners = (this.ownerStart[issue + 1] ?? 0) - first;
    const otherFirst = other.ownerStart[otherIssue] ?? 0;
    if (owners !== (other.ownerStart[otherIssue + 1] ?? 0) - otherFirst) return false;
    if (
      this.kind[issue] !== other.kind[otherIssue] ||
      !Object.is(this.x[issue], other.x[otherIssue]) ||
      !Object.is(this.z[issue], other.z[otherIssue]) ||
      this.quantity[issue] !== other.quantity[otherIssue] ||
      this.headingOffset[issue] !== other.headingOffset[otherIssue] ||
      this.part[issue] !== other.part[otherIssue] ||
      this.title[issue] !== other.title[otherIssue]
    ) {
      return false;
    }
    for (let k = 0; k < owners; k++) {
      const a = first + k;
      const b = otherFirst + k;
      for (let e = 0; e < BOX_STRIDE; e++) {
        const edge = this.ownerBox[a * BOX_STRIDE + e];
        if (!Object.is(edge, other.ownerBox[b * BOX_STRIDE + e])) return false;
      }
      if (
        !Object.is(this.ownerChunkKey[a], other.ownerChunkKey[b]) ||
        this.ownerSlot[a] !== other.ownerSlot[b] ||
        this.ownerLayer[a] !== other.ownerLayer[b] ||
        this.ownerLabelKind[a] !== other.ownerLabelKind[b] ||
        this.ownerLabelBase[a] !== other.ownerLabelBase[b] ||
        !Object.is(this.ownerLabelA[a], other.ownerLabelA[b]) ||
        !Object.is(this.ownerLabelB[a], other.ownerLabelB[b])
      ) {
        return false;
      }
    }
    return true;
  }

  sameAs(other: TrackIssueRows): boolean {
    if (this.count !== other.count) return false;
    for (let issue = 0; issue < this.count; issue++) {
      if (!this.sameIssue(issue, other, issue)) return false;
    }
    return true;
  }

  copyFrom(other: TrackIssueRows): void {
    const issues = other.count;
    const owners = other.ownerCount;
    this.reserveIssues(issues);
    this.reserveOwners(owners);
    this.count = issues;
    this.ownerCount = owners;
    for (let i = 0; i < issues; i++) {
      this.kind[i] = other.kind[i] ?? 0;
      this.x[i] = other.x[i] ?? Number.NaN;
      this.z[i] = other.z[i] ?? Number.NaN;
      this.quantity[i] = other.quantity[i] ?? 0;
      this.headingOffset[i] = other.headingOffset[i] ?? NO_HEADING_OFFSET;
      this.ownerStart[i + 1] = other.ownerStart[i + 1] ?? 0;
      this.part[i] = other.part[i] ?? "";
      this.title[i] = other.title[i] ?? "";
    }
    this.ownerStart[0] = 0;
    for (let k = 0; k < owners * BOX_STRIDE; k++) {
      this.ownerBox[k] = other.ownerBox[k] ?? Number.NaN;
    }
    for (let o = 0; o < owners; o++) {
      this.ownerChunkKey[o] = other.ownerChunkKey[o] ?? 0;
      this.ownerSlot[o] = other.ownerSlot[o] ?? 0;
      this.ownerLayer[o] = other.ownerLayer[o] ?? 0;
      this.ownerLabelKind[o] = other.ownerLabelKind[o] ?? 0;
      this.ownerLabelA[o] = other.ownerLabelA[o] ?? 0;
      this.ownerLabelB[o] = other.ownerLabelB[o] ?? 0;
      this.ownerLabelBase[o] = other.ownerLabelBase[o] ?? "";
    }
  }

  private reserveIssues(issues: number): void {
    this.kind = roomUint8(this.kind, issues);
    this.x = roomFloat64(this.x, issues);
    this.z = roomFloat64(this.z, issues);
    this.quantity = roomInt32(this.quantity, issues);
    this.headingOffset = roomInt32(this.headingOffset, issues);
    this.ownerStart = roomInt32(this.ownerStart, issues + 1);
  }

  private reserveOwners(owners: number): void {
    this.ownerBox = roomFloat64(this.ownerBox, owners * BOX_STRIDE);
    this.ownerChunkKey = roomFloat64(this.ownerChunkKey, owners);
    this.ownerSlot = roomInt32(this.ownerSlot, owners);
    this.ownerLayer = roomInt32(this.ownerLayer, owners);
    this.ownerLabelKind = roomUint8(this.ownerLabelKind, owners);
    this.ownerLabelA = roomFloat64(this.ownerLabelA, owners);
    this.ownerLabelB = roomFloat64(this.ownerLabelB, owners);
  }
}

function ownerLabel(
  rows: TrackIssueRows,
  owner: number,
  regions: ReadonlyArray<PlanRegion>,
  planRows: PlanRows | null,
  pointOnly: boolean,
): string {
  const kind = rows.ownerLabelKind[owner] ?? 0;
  const base = rows.ownerLabelBase[owner] ?? "";
  if (kind !== LABEL_AT) {
    return placementLabel(kind, base, rows.ownerLabelA[owner] ?? 0);
  }
  if (pointOnly) return base;
  const area = ownerArea(rows, owner);
  const visible = Number.isFinite(area.minX) && Number.isFinite(area.minZ);
  const x = visible ? area.minX : (rows.ownerLabelA[owner] ?? 0);
  const z = visible ? area.minZ : (rows.ownerLabelB[owner] ?? 0);
  const bottom = rows.ownerBox[owner * BOX_STRIDE + 1] ?? Number.NaN;
  return locatedLabel(
    base,
    locationText(x, z, regions, (px, pz) =>
      planRows === null
        ? null
        : planRows.moduleAt(
            px,
            pz,
            NO_ROW,
            Number.isFinite(bottom) ? bottom : Number.NEGATIVE_INFINITY,
          ),
    ),
  );
}

function ownerArea(rows: TrackIssueRows, owner: number): LocationArea {
  const at = owner * BOX_STRIDE;
  return {
    name: rows.ownerLabelBase[owner] ?? "",
    minX: rows.ownerBox[at] ?? Number.NaN,
    minZ: rows.ownerBox[at + 2] ?? Number.NaN,
    maxX: rows.ownerBox[at + 3] ?? Number.NaN,
    maxZ: rows.ownerBox[at + 5] ?? Number.NaN,
  };
}

function listed(names: ReadonlyArray<string>): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

function ownerBox(rows: TrackIssueRows, owner: number): PieceBox {
  const at = owner * BOX_STRIDE;
  const box = rows.ownerBox;
  return [
    box[at] ?? Number.NaN,
    box[at + 1] ?? Number.NaN,
    box[at + 2] ?? Number.NaN,
    box[at + 3] ?? Number.NaN,
    box[at + 4] ?? Number.NaN,
    box[at + 5] ?? Number.NaN,
  ];
}

export function loopPieces(rows: TrackIssueRows, issue: number): ReadonlyArray<PieceBox> {
  const pieces: PieceBox[] = [];
  const last = rows.ownerStart[issue + 1] ?? 0;
  for (let owner = rows.ownerStart[issue] ?? 0; owner < last; owner++) {
    pieces.push(ownerBox(rows, owner));
  }
  return pieces
    .toSorted(comparePieceBoxes)
    .filter((box, i, sorted) => i === 0 || comparePieceBoxes(box, sorted[i - 1] ?? []) !== 0);
}

function endPoint(rows: TrackIssueRows, issue: number): TrackEndPoint {
  return { x: rows.x[issue] ?? Number.NaN, z: rows.z[issue] ?? Number.NaN };
}

function tableAt(region: PlanRegion, rows: TrackIssueRows, issue: number): PlanTable | null {
  const x = mmFromLdu((rows.x[issue] ?? 0) - regionOriginX(region));
  const z = mmFromLdu((rows.z[issue] ?? 0) - regionOriginZ(region));
  return (
    region.footprint.tables.find(
      ({ rect }) =>
        x >= rect.x && x <= rect.x + rect.width && z >= rect.z && z <= rect.z + rect.depth,
    ) ?? null
  );
}

function ownerSubject(placement: PlacementKey, name: string): Subject {
  return { kind: PLACEMENT_SUBJECT, id: `${placement.chunkKey}:${placement.slot}`, name };
}

function reversingReason(
  region: PlanRegion,
  rows: TrackIssueRows,
  issue: number,
  owners: ReadonlyArray<Subject>,
  isolated: boolean,
): Reason {
  const table = tableAt(region, rows, issue);
  const [first] = owners;
  const subjects: Subject[] = table
    ? [{ kind: TABLE_SUBJECT, id: table.id, name: table.name }]
    : first
      ? [first]
      : [];
  return {
    code: PLAN_TRACK_REASON.reversingLoop,
    subjects,
    count: rows.quantity[issue] ?? owners.length,
    ...(isolated || region === WORLD_ORIGIN_REGION
      ? {}
      : { remedies: [{ code: PLAN_TRACK_REMEDY.markIsolated, subjects: [] }] }),
  };
}

function unverifiedReason(
  owners: ReadonlyArray<Subject>,
  rows: TrackIssueRows,
  issue: number,
  held: boolean,
): Reason {
  const part: Subject = {
    kind: PART_SUBJECT,
    id: rows.part[issue] ?? "",
    name: rows.title[issue] ?? "",
  };
  return {
    code: PLAN_TRACK_REASON.posesUnverified,
    subjects: held ? [...owners, part] : [...owners],
    count: rows.quantity[issue] ?? 0,
  };
}

function partNumber(part: string): string {
  const colon = part.indexOf(":");
  return colon < 0 ? part : part.slice(colon + 1);
}

function heldParts(names: ReadonlyArray<string>, rows: TrackIssueRows, issue: number): string {
  return `${listed(names)} holds ${rows.quantity[issue] ?? 0} × ${partNumber(rows.part[issue] ?? "")} ${rows.title[issue] ?? ""}`;
}

const UNCHECKED_ENDS = "off exact track poses";
const UNVERIFIED_POSES = "poses unverified";

function unjoinedMessage(
  names: ReadonlyArray<string>,
  at: string,
  ends: number,
  offset: number,
): string {
  if (ends === TWO_ENDS && offset !== NO_HEADING_OFFSET) {
    const who = names.length === 1 ? `Two ends of ${names[0] ?? ""}` : listed(names);
    return `${who} meet ${offset * DEGREES_PER_STEP}° off ${at}`;
  }
  return `${ends} ends of ${listed(names)} meet ${at}`;
}

export function trackIssue(
  region: PlanRegion,
  rows: TrackIssueRows,
  issue: number,
  isolated = false,
  planRows: PlanRows | null = null,
  locationRegions: ReadonlyArray<PlanRegion> = [region],
): PlanIssue {
  const first = rows.ownerStart[issue] ?? 0;
  const last = rows.ownerStart[issue + 1] ?? 0;
  const placements: PlacementKey[] = [];
  const names: string[] = [];
  const owners: Subject[] = [];
  const kind = rows.kind[issue];
  const pointOnly =
    kind !== TRACK_UNVERIFIED && kind !== TRACK_LAID_UNVERIFIED && kind !== TRACK_UNIDENTIFIED;
  for (let owner = first; owner < last; owner++) {
    const placement = {
      chunkKey: rows.ownerChunkKey[owner] ?? 0,
      slot: rows.ownerSlot[owner] ?? 0,
    };
    const name = ownerLabel(rows, owner, locationRegions, planRows, pointOnly);
    placements.push(placement);
    names.push(name);
    owners.push(ownerSubject(placement, name));
  }
  const x = rows.x[issue] ?? 0;
  const z = rows.z[issue] ?? 0;
  const bottom = first < last ? (rows.ownerBox[first * BOX_STRIDE + 1] ?? Number.NaN) : Number.NaN;
  const at = pointOnly
    ? locationText(
        x,
        z,
        locationRegions,
        (px, pz) =>
          planRows?.moduleAt(
            px,
            pz,
            NO_ROW,
            Number.isFinite(bottom) ? bottom : Number.NEGATIVE_INFINITY,
          ) ?? null,
      )
    : "";
  const fit = {
    overhangMm: 0,
    overhangShownMm: 0,
    nearestTableMm: 0,
    entirelyOffTables: false,
    offTableMm2: 0,
  };
  switch (kind) {
    case TRACK_OPEN_END:
      return {
        rule: "trackOpenEnd",
        severity: "error",
        placements,
        message: `Open end of ${listed(names)}${/^[\d]/u.test(at) ? "," : ""} ${at}`,
        ...fit,
        end: endPoint(rows, issue),
      };
    case TRACK_SIDING_END:
      return {
        rule: "trackOpenEnd",
        severity: "warning",
        placements,
        message: `Dead-end siding of ${listed(names)}${/^[\d]/u.test(at) ? "," : ""} ${at}`,
        ...fit,
        end: endPoint(rows, issue),
      };
    case TRACK_UNJOINED_ENDS:
      return {
        rule: "trackJoin",
        severity: "error",
        placements,
        message: unjoinedMessage(
          names,
          at,
          rows.quantity[issue] ?? 0,
          rows.headingOffset[issue] ?? NO_HEADING_OFFSET,
        ),
        ...fit,
        end: endPoint(rows, issue),
      };
    case TRACK_UNVERIFIED:
      return {
        rule: "trackUnverified",
        severity: isCustomPartId(rows.part[issue] ?? "") ? "warning" : "error",
        placements,
        message: `${heldParts(names, rows, issue)}, ${UNVERIFIED_POSES}`,
        reason: unverifiedReason(owners, rows, issue, true),
        ...fit,
      };
    case TRACK_LAID_UNVERIFIED:
      return {
        rule: "trackUnverified",
        severity: "error",
        placements,
        message: `${rows.quantity[issue] ?? 0} × ${partNumber(rows.part[issue] ?? "")} ${rows.title[issue] ?? ""} laid as ${listed(names)}, ${UNVERIFIED_POSES}`,
        reason: unverifiedReason(owners, rows, issue, false),
        ...fit,
      };
    case TRACK_UNIDENTIFIED:
      return {
        rule: "trackUnidentified",
        severity: "error",
        placements,
        message: `${heldParts(names, rows, issue)}, ${UNCHECKED_ENDS}`,
        ...fit,
      };
    case TRACK_REVERSING:
      return {
        rule: "trackReversing",
        severity: isolated ? "warning" : "error",
        placements,
        message: `Reversing loop through ${listed(names)}, ${at}`,
        reason: reversingReason(region, rows, issue, owners, isolated),
        ...fit,
        loop: { pieces: loopPieces(rows, issue), isolated },
      };
    case TRACK_MIXED_POWER:
      return {
        rule: "trackMixedPower",
        severity: "warning",
        placements,
        message: `Powered and unpowered rails in one loop through ${listed(names)}, ${at}`,
        ...fit,
      };
    default:
      throw new Error(`track issue ${issue} has an unknown kind ${String(kind)}`);
  }
}
