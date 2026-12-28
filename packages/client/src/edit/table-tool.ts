import {
  mmRectInWorld,
  tableTypeRect,
  type LduRect,
  type PlanArea,
  type PlanRegion,
  type TableTop,
  type TableTurn,
} from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { GUIDE_GRID_STUDS, type GuideSegment } from "@brr/render";
import {
  followedPlanId,
  HeldPlan,
  type IPlanService,
  type PlanRenames,
  type TablePlacement,
} from "../plan/plan-service.ts";
import { rulerGuides, type Ruler } from "./measure-tool.ts";
import { lengthText, type LabelView } from "./size-labels.ts";

export const GUIDE_GRID_LDU = GUIDE_GRID_STUDS * STUD_LDU;
const NEIGHBOUR_EDGE_REACH_LDU = GUIDE_GRID_LDU / 2;
const DIMENSION_OFFSET_LDU = 3 * STUD_LDU;
const DRAFT_TABLE_ID = "draft-table";
const STAMP_TABLE_ID = "stamp-table";

export interface ArmedTable {
  readonly typeId: number;
  readonly turn: TableTurn;
}

interface TableEdges {
  readonly minX: boolean;
  readonly maxX: boolean;
  readonly minZ: boolean;
  readonly maxZ: boolean;
}

interface TableHandle {
  readonly planId: string;
  readonly id: string;
  readonly number: number | null;
  readonly rect: LduRect;
  readonly edges: TableEdges;
  readonly typed: boolean;
  readonly aisle: boolean;
  readonly corner: SharedCorner | null;
}

interface SeamTable {
  readonly id: string;
  readonly number: number;
  readonly rect: LduRect;
  readonly typed: boolean;
  readonly onX: TableSide | null;
  readonly onZ: TableSide | null;
}

interface SharedCorner {
  readonly x: number;
  readonly z: number;
  readonly tables: ReadonlyArray<SeamTable>;
}

interface SeamTables {
  readonly tables: ReadonlyArray<SeamTable>;
  readonly at: number | null;
}

interface TableDrag {
  handle: TableHandle | null;
  readonly startX: number;
  readonly startZ: number;
  rect: LduRect | null;
  shared: ReadonlyArray<SeamTable>;
  stoppedAt: number | null;
}

type GrowingSide = "min" | "max" | null;

interface Growth {
  readonly x: GrowingSide;
  readonly z: GrowingSide;
}

interface Blocker {
  readonly number: number;
  readonly rect: LduRect;
}

interface Stopped {
  readonly rect: LduRect | null;
  readonly at: number | null;
}

const MOVE: TableEdges = { minX: true, maxX: true, minZ: true, maxZ: true };

export type TableMove = (
  plan: HeldPlan,
  tableId: string,
  to: LduRect,
  takesLayout: boolean,
  settled: () => void,
) => void;

export type TablePress = "draw" | "move" | "resize-x" | "resize-z" | "resize-xz" | "resize-zx";

export type TableCursor =
  | "crosshair"
  | "move"
  | "ew-resize"
  | "ns-resize"
  | "nwse-resize"
  | "nesw-resize";

const HANDLE_SHARE_OF_SIDE = 4;
const SETTLE_PASSES = 8;
const STRAIGHT_ANGLE_DEGREES = 180;
const RESIZE_CURSORS: ReadonlyArray<TableCursor> = [
  "ew-resize",
  "nwse-resize",
  "ns-resize",
  "nesw-resize",
];
const CURSOR_STEP_DEGREES = STRAIGHT_ANGLE_DEGREES / RESIZE_CURSORS.length;

function dragAxis(press: TablePress): readonly [number, number] {
  switch (press) {
    case "resize-x":
      return [1, 0];
    case "resize-z":
      return [0, 1];
    case "resize-xz":
      return [1, 1];
    case "resize-zx":
      return [1, -1];
    case "draw":
    case "move":
      return [0, 0];
    default: {
      const unhandled: never = press;
      throw new Error(`unhandled table press ${String(unhandled)}`);
    }
  }
}

export function tableCursor(
  press: TablePress,
  camera: {
    groundDirection(rightPx: number, downPx: number): { readonly x: number; readonly z: number };
  },
): TableCursor {
  if (press === "draw") return "crosshair";
  if (press === "move") return "move";
  const [gx, gz] = dragAxis(press);
  const right = camera.groundDirection(1, 0);
  const down = camera.groundDirection(0, 1);
  const det = right.x * down.z - right.z * down.x;
  const rightPx = (gx * down.z - gz * down.x) / det;
  const downPx = (right.x * gz - right.z * gx) / det;
  const degrees = (Math.atan2(downPx, rightPx) * STRAIGHT_ANGLE_DEGREES) / Math.PI;
  const folded =
    ((degrees % STRAIGHT_ANGLE_DEGREES) + STRAIGHT_ANGLE_DEGREES) % STRAIGHT_ANGLE_DEGREES;
  const step = Math.round(folded / CURSOR_STEP_DEGREES) % RESIZE_CURSORS.length;
  return RESIZE_CURSORS[step] ?? "move";
}

function snapToGuideGrid(ldu: number): number {
  return Math.round(ldu / GUIDE_GRID_LDU) * GUIDE_GRID_LDU + 0;
}

type Axis = "x" | "z";

function spanOn(rect: LduRect, axis: Axis): readonly [number, number] {
  return axis === "x" ? [rect.minX, rect.maxX] : [rect.minZ, rect.maxZ];
}

function neighbourEdges(rect: LduRect, axis: Axis, others: ReadonlyArray<LduRect>): number[] {
  const across: Axis = axis === "x" ? "z" : "x";
  const [from, to] = spanOn(rect, across);
  const edges: number[] = [];
  for (const other of others) {
    const [otherFrom, otherTo] = spanOn(other, across);
    if (otherFrom > to + NEIGHBOUR_EDGE_REACH_LDU || otherTo < from - NEIGHBOUR_EDGE_REACH_LDU) {
      continue;
    }
    edges.push(...spanOn(other, axis));
  }
  return edges;
}

function nearestEdge(at: number, edges: ReadonlyArray<number>): number | null {
  let nearest: number | null = null;
  for (const edge of edges) {
    const distance = Math.abs(edge - at);
    if (distance > NEIGHBOUR_EDGE_REACH_LDU) continue;
    if (nearest === null || distance < Math.abs(nearest - at)) nearest = edge;
  }
  return nearest;
}

function snappedEdge(at: number, edges: ReadonlyArray<number>): number {
  return nearestEdge(at, edges) ?? snapToGuideGrid(at);
}

function snappedStart(
  at: number,
  length: number,
  edges: ReadonlyArray<number>,
  onGrid: number,
): number {
  const starts = edges.flatMap((edge) => [edge, edge - length]);
  return nearestEdge(at, starts) ?? nearestEdge(onGrid, starts) ?? onGrid;
}

function shifted(rect: LduRect, dx: number, dz: number): LduRect {
  return { minX: rect.minX + dx, maxX: rect.maxX + dx, minZ: rect.minZ + dz, maxZ: rect.maxZ + dz };
}

function snappedRect(
  rect: LduRect,
  dx: number,
  dz: number,
  others: ReadonlyArray<LduRect>,
): LduRect {
  const width = rect.maxX - rect.minX;
  const depth = rect.maxZ - rect.minZ;
  const raw = shifted(rect, dx, dz);
  const onGrid = shifted(rect, snapToGuideGrid(dx), snapToGuideGrid(dz));
  const edges = (axis: Axis): number[] => [
    ...neighbourEdges(raw, axis, others),
    ...neighbourEdges(onGrid, axis, others),
  ];
  const minX = snappedStart(raw.minX, width, edges("x"), onGrid.minX);
  const minZ = snappedStart(raw.minZ, depth, edges("z"), onGrid.minZ);
  return { minX, minZ, maxX: minX + width, maxZ: minZ + depth };
}

function isMove(edges: TableEdges): boolean {
  return edges.minX && edges.maxX && edges.minZ && edges.maxZ;
}

function movedAsFar(rect: LduRect, from: LduRect, to: LduRect): LduRect {
  return {
    minX: rect.minX + to.minX - from.minX,
    minZ: rect.minZ + to.minZ - from.minZ,
    maxX: rect.maxX + to.maxX - from.maxX,
    maxZ: rect.maxZ + to.maxZ - from.maxZ,
  };
}

function sameRect(a: LduRect, b: LduRect): boolean {
  return a.minX === b.minX && a.maxX === b.maxX && a.minZ === b.minZ && a.maxZ === b.maxZ;
}

function sameStamp(a: LduRect | null, b: LduRect | null): boolean {
  return a === null || b === null ? a === b : sameRect(a, b);
}

function sameHandle(a: TableHandle | null, b: TableHandle | null): boolean {
  if (a === null || b === null) return a === b;
  const { edges } = a;
  return (
    a.planId === b.planId &&
    a.id === b.id &&
    edges.minX === b.edges.minX &&
    edges.maxX === b.edges.maxX &&
    edges.minZ === b.edges.minZ &&
    edges.maxZ === b.edges.maxZ &&
    a.corner?.x === b.corner?.x &&
    a.corner?.z === b.corner?.z
  );
}

function nearEdges(
  at: number,
  min: number,
  max: number,
  tolerance: number,
): readonly [boolean, boolean] {
  const toMin = Math.abs(at - min);
  const toMax = Math.abs(at - max);
  return [toMin <= tolerance && toMin <= toMax, toMax <= tolerance && toMax < toMin];
}

function drawnRect(
  ax: number,
  az: number,
  bx: number,
  bz: number,
  others: ReadonlyArray<LduRect>,
): LduRect | null {
  const raw = {
    minX: Math.min(ax, bx),
    minZ: Math.min(az, bz),
    maxX: Math.max(ax, bx),
    maxZ: Math.max(az, bz),
  };
  const edgesX = neighbourEdges(raw, "x", others);
  const edgesZ = neighbourEdges(raw, "z", others);
  const minX = snappedEdge(raw.minX, edgesX);
  const maxX = snappedEdge(raw.maxX, edgesX);
  const minZ = snappedEdge(raw.minZ, edgesZ);
  const maxZ = snappedEdge(raw.maxZ, edgesZ);
  return maxX > minX && maxZ > minZ ? { minX, minZ, maxX, maxZ } : null;
}

function draggedSpan(
  min: number,
  max: number,
  dragMin: boolean,
  dragMax: boolean,
  delta: number,
  edges: ReadonlyArray<number>,
): readonly [number, number] {
  if (dragMin) {
    const dragged = snappedEdge(min + delta, edges);
    return dragged <= max
      ? [Math.min(dragged, max - GUIDE_GRID_LDU), max]
      : [max, Math.max(dragged, max + GUIDE_GRID_LDU)];
  }
  if (dragMax) {
    const dragged = snappedEdge(max + delta, edges);
    return dragged >= min
      ? [min, Math.max(dragged, min + GUIDE_GRID_LDU)]
      : [Math.min(dragged, min - GUIDE_GRID_LDU), min];
  }
  return [min, max];
}

function movedRect(
  rect: LduRect,
  edges: TableEdges,
  dx: number,
  dz: number,
  others: ReadonlyArray<LduRect>,
): LduRect {
  if (isMove(edges)) return snappedRect(rect, dx, dz, others);
  const edgesX = neighbourEdges(rect, "x", others);
  const edgesZ = neighbourEdges(rect, "z", others);
  const [minX, maxX] = draggedSpan(rect.minX, rect.maxX, edges.minX, edges.maxX, dx, edgesX);
  const [minZ, maxZ] = draggedSpan(rect.minZ, rect.maxZ, edges.minZ, edges.maxZ, dz, edgesZ);
  return { minX, minZ, maxX, maxZ };
}

function overlaps(a: LduRect, b: LduRect): boolean {
  return a.minX < b.maxX && b.minX < a.maxX && a.minZ < b.maxZ && b.minZ < a.maxZ;
}

function flushMoves(rect: LduRect, blocker: LduRect): LduRect[] {
  return [
    shifted(rect, blocker.minX - rect.maxX, 0),
    shifted(rect, blocker.maxX - rect.minX, 0),
    shifted(rect, 0, blocker.minZ - rect.maxZ),
    shifted(rect, 0, blocker.maxZ - rect.minZ),
  ];
}

function travel(from: LduRect, to: LduRect): number {
  return Math.abs(to.minX - from.minX) + Math.abs(to.minZ - from.minZ);
}

function clearOf(rect: LduRect, others: ReadonlyArray<LduRect>): LduRect {
  let at = rect;
  for (let pass = 0; pass < SETTLE_PASSES; pass += 1) {
    const blocker = others.find((other) => overlaps(at, other));
    if (!blocker) return at;
    const moves = flushMoves(at, blocker).toSorted((a, b) => travel(rect, a) - travel(rect, b));
    const free = moves.find((move) => !others.some((other) => overlaps(move, other)));
    const next = free ?? moves[0];
    if (!next) return rect;
    at = next;
  }
  return rect;
}

function area(rect: LduRect): number {
  return (rect.maxX - rect.minX) * (rect.maxZ - rect.minZ);
}

function retracted(rect: LduRect, axis: Axis, side: GrowingSide, blocker: LduRect): LduRect | null {
  if (side === null) return null;
  if (axis === "x") {
    const pulled =
      side === "max" ? { ...rect, maxX: blocker.minX } : { ...rect, minX: blocker.maxX };
    return pulled.maxX > pulled.minX ? pulled : null;
  }
  const pulled = side === "max" ? { ...rect, maxZ: blocker.minZ } : { ...rect, minZ: blocker.maxZ };
  return pulled.maxZ > pulled.minZ ? pulled : null;
}

function overlapOn(a: LduRect, b: LduRect, axis: Axis): number {
  const [aFrom, aTo] = spanOn(a, axis);
  const [bFrom, bTo] = spanOn(b, axis);
  return Math.max(0, Math.min(aTo, bTo) - Math.max(aFrom, bFrom));
}

function heldBack(
  rect: LduRect,
  axis: Axis,
  side: GrowingSide,
  blocker: LduRect,
  depth: number,
): LduRect | null {
  if (side === null || overlapOn(rect, blocker, axis) <= depth) return null;
  if (axis === "x") {
    const held =
      side === "max"
        ? { ...rect, maxX: Math.max(rect.minX, blocker.minX) + depth }
        : { ...rect, minX: Math.min(rect.maxX, blocker.maxX) - depth };
    return held.maxX > held.minX ? held : null;
  }
  const held =
    side === "max"
      ? { ...rect, maxZ: Math.max(rect.minZ, blocker.minZ) + depth }
      : { ...rect, minZ: Math.min(rect.maxZ, blocker.maxZ) - depth };
  return held.maxZ > held.minZ ? held : null;
}

function deepens(rect: LduRect, from: LduRect, blocker: LduRect, axis: Axis): boolean {
  return overlapOn(rect, blocker, axis) > overlapOn(from, blocker, axis);
}

function worsens(rect: LduRect, from: LduRect, blocker: LduRect): boolean {
  if (!overlaps(rect, blocker)) return false;
  if (!overlaps(from, blocker)) return true;
  return deepens(rect, from, blocker, "x") || deepens(rect, from, blocker, "z");
}

function escapes(rect: LduRect, from: LduRect, growth: Growth, blocker: LduRect): LduRect[] {
  if (!overlaps(from, blocker)) {
    return [
      retracted(rect, "x", growth.x, blocker),
      retracted(rect, "z", growth.z, blocker),
    ].filter((option): option is LduRect => option !== null);
  }
  const depthX = overlapOn(from, blocker, "x");
  const depthZ = overlapOn(from, blocker, "z");
  const heldX = heldBack(rect, "x", growth.x, blocker, depthX);
  const heldZ = heldBack(rect, "z", growth.z, blocker, depthZ);
  const heldBoth = heldBack(heldX ?? rect, "z", growth.z, blocker, depthZ) ?? heldX;
  return [heldX, heldZ, heldBoth].filter(
    (option): option is LduRect => option !== null && !worsens(option, from, blocker),
  );
}

function stoppedFlush(
  from: LduRect,
  to: LduRect,
  growth: Growth,
  blockers: ReadonlyArray<Blocker>,
): Stopped {
  let rect = to;
  let at: number | null = null;
  for (;;) {
    const blocker = blockers.find((candidate) => worsens(rect, from, candidate.rect));
    if (!blocker) return { rect, at };
    const kept = escapes(rect, from, growth, blocker.rect).reduce<LduRect | null>(
      (best, option) => (best === null || area(option) > area(best) ? option : best),
      null,
    );
    if (kept === null) return { rect: null, at: blocker.number };
    rect = kept;
    at = blocker.number;
  }
}

function growingSide(
  dragMin: boolean,
  dragMax: boolean,
  keptMin: boolean,
  keptMax: boolean,
): GrowingSide {
  if (dragMax) return keptMin ? "max" : "min";
  if (dragMin) return keptMax ? "min" : "max";
  return null;
}

function resizeGrowth(rect: LduRect, edges: TableEdges, to: LduRect): Growth {
  return {
    x: growingSide(edges.minX, edges.maxX, to.minX === rect.minX, to.maxX === rect.maxX),
    z: growingSide(edges.minZ, edges.maxZ, to.minZ === rect.minZ, to.maxZ === rect.maxZ),
  };
}

function drawGrowth(ax: number, az: number, bx: number, bz: number): Growth {
  return { x: bx >= ax ? "max" : "min", z: bz >= az ? "max" : "min" };
}

function touchesBoundary(x: number, z: number, rect: LduRect): boolean {
  if (x < rect.minX || x > rect.maxX || z < rect.minZ || z > rect.maxZ) return false;
  return x === rect.minX || x === rect.maxX || z === rect.minZ || z === rect.maxZ;
}

function sideOn(rect: LduRect, axis: Axis, at: number): TableSide | null {
  if (axis === "x") return rect.minX === at ? "minX" : rect.maxX === at ? "maxX" : null;
  return rect.minZ === at ? "minZ" : rect.maxZ === at ? "maxZ" : null;
}

function seamSide(
  table: TableHandle,
  axis: Axis,
  x: number,
  z: number,
  tables: ReadonlyArray<TableHandle>,
): TableSide | null {
  const at = axis === "x" ? x : z;
  const along = axis === "x" ? z : x;
  const across: Axis = axis === "x" ? "z" : "x";
  const side = sideOn(table.rect, axis, at);
  if (side === null) return null;
  const onLine = tables.flatMap((other) =>
    sideOn(other.rect, axis, at) === null ? [] : [spanOn(other.rect, across)],
  );
  let [low, high] = [along, along];
  for (let grew = true; grew;) {
    grew = false;
    for (const [start, end] of onLine) {
      if (start > high || end < low || (start >= low && end <= high)) continue;
      low = Math.min(low, start);
      high = Math.max(high, end);
      grew = true;
    }
  }
  const [start, end] = spanOn(table.rect, across);
  return start <= high && low <= end ? side : null;
}

function sharedCornerAt(
  table: TableHandle,
  x: number,
  z: number,
  reachX: number,
  reachZ: number,
  tables: ReadonlyArray<TableHandle>,
): SharedCorner | null {
  let best: {
    readonly x: number;
    readonly z: number;
    readonly distance: number;
    readonly shared: boolean;
  } | null = null;
  for (const owner of tables) {
    for (const cx of [owner.rect.minX, owner.rect.maxX]) {
      for (const cz of [owner.rect.minZ, owner.rect.maxZ]) {
        const dx = Math.abs(cx - x);
        const dz = Math.abs(cz - z);
        if (dx > reachX || dz > reachZ || !touchesBoundary(cx, cz, table.rect)) continue;
        const shared = tables.some(
          (other) => other.id !== owner.id && touchesBoundary(cx, cz, other.rect),
        );
        if (!shared && owner.id !== table.id) continue;
        const distance = Math.max(dx, dz);
        if (
          best !== null &&
          (distance > best.distance || (distance === best.distance && best.shared))
        ) {
          continue;
        }
        best = { x: cx, z: cz, distance, shared };
      }
    }
  }
  if (best === null || !best.shared) return null;
  const { x: cx, z: cz } = best;
  const seams = tables.flatMap((other): SeamTable[] => {
    const onX = seamSide(other, "x", cx, cz, tables);
    const onZ = seamSide(other, "z", cx, cz, tables);
    if (onX === null && onZ === null) return [];
    return [
      { id: other.id, number: other.number ?? 0, rect: other.rect, typed: other.typed, onX, onZ },
    ];
  });
  return { x: cx, z: cz, tables: seams };
}

function cornerEdges(table: TableHandle, corner: SharedCorner): TableEdges {
  const own = corner.tables.find((seam) => seam.id === table.id);
  const x = own?.onX ?? corner.tables.find((seam) => seam.onX !== null)?.onX ?? null;
  const z = own?.onZ ?? corner.tables.find((seam) => seam.onZ !== null)?.onZ ?? null;
  return {
    minX: x === "minX",
    maxX: x === "maxX",
    minZ: z === "minZ",
    maxZ: z === "maxZ",
  };
}

function boundsOf(rects: ReadonlyArray<LduRect>): LduRect {
  return {
    minX: Math.min(...rects.map((rect) => rect.minX)),
    minZ: Math.min(...rects.map((rect) => rect.minZ)),
    maxX: Math.max(...rects.map((rect) => rect.maxX)),
    maxZ: Math.max(...rects.map((rect) => rect.maxZ)),
  };
}

function seamOf(table: SeamTable, axis: Axis): TableSide | null {
  return axis === "x" ? table.onX : table.onZ;
}

function withSeam(table: SeamTable, axis: Axis, to: number): SeamTable {
  const side = seamOf(table, axis);
  return side === null ? table : { ...table, rect: { ...table.rect, [side]: to } };
}

interface SeamMove {
  readonly to: number;
  readonly at: number | null;
}

function seamRoom(
  tables: ReadonlyArray<SeamTable>,
  axis: Axis,
  from: number,
  to: number,
): SeamMove {
  let moved = to;
  let at: number | null = null;
  for (const table of tables) {
    const side = seamOf(table, axis);
    if (side === null) continue;
    if (table.typed) return { to: from, at: to === from ? null : table.number };
    const opposite = table.rect[FACING[side]];
    const limit =
      side === "minX" || side === "minZ"
        ? Math.max(from, opposite - GUIDE_GRID_LDU)
        : Math.min(from, opposite + GUIDE_GRID_LDU);
    const tooFar = side === "minX" || side === "minZ" ? moved > limit : moved < limit;
    if (tooFar) {
      moved = limit;
      at = table.number;
    }
  }
  return { to: moved, at };
}

function blockersOf(
  tables: ReadonlyArray<SeamTable>,
  outsiders: ReadonlyArray<Blocker>,
  axis: Axis,
): ReadonlyArray<Blocker> {
  const offSeam = tables.flatMap((other) =>
    seamOf(other, axis) === null ? [{ number: other.number, rect: other.rect }] : [],
  );
  return [...outsiders, ...offSeam];
}

function seamBlock(
  tables: ReadonlyArray<SeamTable>,
  outsiders: ReadonlyArray<Blocker>,
  axis: Axis,
  from: number,
  to: number,
): SeamMove {
  const across: Axis = axis === "x" ? "z" : "x";
  let moved = to;
  let at: number | null = null;
  const blockers = blockersOf(tables, outsiders, axis);
  for (const table of tables) {
    const side = seamOf(table, axis);
    if (side === null) continue;
    const growing = side === "maxX" || side === "maxZ" ? moved > from : moved < from;
    if (!growing) continue;
    const overlapped = tables.find(
      (other) =>
        other.id !== table.id && seamOf(other, axis) !== null && overlaps(table.rect, other.rect),
    );
    if (overlapped) {
      moved = from;
      at = overlapped.number;
      continue;
    }
    for (const outsider of blockers) {
      if (overlapOn(table.rect, outsider.rect, across) <= 0) continue;
      const [oFrom, oTo] = spanOn(outsider.rect, axis);
      if (side === "maxX" || side === "maxZ") {
        if (oTo <= from || oFrom >= moved) continue;
        moved = Math.max(from, oFrom);
      } else {
        if (oFrom >= from || oTo <= moved) continue;
        moved = Math.min(from, oTo);
      }
      at = outsider.number;
    }
  }
  return { to: moved, at };
}

function anchorOf(rect: LduRect, growth: Growth): LduRect {
  const x = growth.x === "min" ? rect.maxX : rect.minX;
  const z = growth.z === "min" ? rect.maxZ : rect.minZ;
  return { minX: x, maxX: x, minZ: z, maxZ: z };
}

function depthInside(x: number, z: number, rect: LduRect): number {
  return Math.min(x - rect.minX, rect.maxX - x, z - rect.minZ, rect.maxZ - z);
}

function pressOf(handle: TableHandle | null): TablePress {
  if (handle === null) return "draw";
  const { edges } = handle;
  if (isMove(edges)) return "move";
  const acrossX = edges.minX || edges.maxX;
  const acrossZ = edges.minZ || edges.maxZ;
  if (acrossX && acrossZ) return edges.minX === edges.minZ ? "resize-xz" : "resize-zx";
  return acrossX ? "resize-x" : "resize-z";
}

function outline(rect: LduRect, y: number, out: GuideSegment[]): void {
  const { minX, minZ, maxX, maxZ } = rect;
  out.push(
    { kind: "draft", ax: minX, ay: y, az: minZ, bx: maxX, by: y, bz: minZ },
    { kind: "draft", ax: maxX, ay: y, az: minZ, bx: maxX, by: y, bz: maxZ },
    { kind: "draft", ax: maxX, ay: y, az: maxZ, bx: minX, by: y, bz: maxZ },
    { kind: "draft", ax: minX, ay: y, az: maxZ, bx: minX, by: y, bz: minZ },
  );
}

function edgeGuides(handle: TableHandle, y: number, out: GuideSegment[]): void {
  const { rect, edges } = handle;
  const { minX, minZ, maxX, maxZ } = rect;
  if (edges.minZ) out.push({ kind: "draft", ax: minX, ay: y, az: minZ, bx: maxX, by: y, bz: minZ });
  if (edges.maxX) out.push({ kind: "draft", ax: maxX, ay: y, az: minZ, bx: maxX, by: y, bz: maxZ });
  if (edges.maxZ) out.push({ kind: "draft", ax: minX, ay: y, az: maxZ, bx: maxX, by: y, bz: maxZ });
  if (edges.minX) out.push({ kind: "draft", ax: minX, ay: y, az: minZ, bx: minX, by: y, bz: maxZ });
}

function sharedGuides(corner: SharedCorner, y: number, out: GuideSegment[]): void {
  for (const { rect, onX, onZ } of corner.tables) {
    if (onX) {
      const x = rect[onX];
      out.push({ kind: "draft", ax: x, ay: y, az: rect.minZ, bx: x, by: y, bz: rect.maxZ });
    }
    if (onZ) {
      const z = rect[onZ];
      out.push({ kind: "draft", ax: rect.minX, ay: y, az: z, bx: rect.maxX, by: y, bz: z });
    }
  }
}

type TableSide = "minX" | "maxX" | "minZ" | "maxZ";

const FACING: Readonly<Record<TableSide, TableSide>> = {
  minX: "maxX",
  maxX: "minX",
  minZ: "maxZ",
  maxZ: "minZ",
};

interface TableDimensions {
  readonly width: Ruler | null;
  readonly depth: Ruler | null;
}

const TABLE_SIDES: ReadonlyArray<TableSide> = ["minX", "maxX", "minZ", "maxZ"];
const NO_TABLES: ReadonlyArray<number> = [];

class ShownTables {
  private readonly sharing: Readonly<Record<TableSide, Map<number, number[]>>> = {
    minX: new Map(),
    maxX: new Map(),
    minZ: new Map(),
    maxZ: new Map(),
  };

  constructor(private readonly rects: ReadonlyArray<LduRect>) {
    rects.forEach((rect, table) => {
      for (const side of TABLE_SIDES) {
        const tables = this.sharing[side].get(rect[side]);
        if (tables) tables.push(table);
        else this.sharing[side].set(rect[side], [table]);
      }
    });
  }

  dimensions(table: number, rect: LduRect): TableDimensions {
    const z = this.widthRulerZ(table, rect);
    const x = this.depthRulerX(table, rect);
    return {
      width: z === null ? null : { ax: rect.minX, az: z, bx: rect.maxX, bz: z },
      depth: x === null ? null : { ax: x, az: rect.minZ, bx: x, bz: rect.maxZ },
    };
  }

  private touchingAt(table: number, rect: LduRect, side: TableSide): ReadonlyArray<LduRect> {
    const acrossX = side === "minZ" || side === "maxZ";
    const touching: LduRect[] = [];
    for (const at of this.sharing[FACING[side]].get(rect[side]) ?? NO_TABLES) {
      const other = this.rects[at];
      if (at === table || !other) continue;
      if (
        acrossX
          ? other.minX < rect.maxX && rect.minX < other.maxX
          : other.minZ < rect.maxZ && rect.minZ < other.maxZ
      ) {
        touching.push(other);
      }
    }
    return touching;
  }

  private widthRulerZ(table: number, rect: LduRect): number | null {
    const behind = this.touchingAt(table, rect, "minZ");
    if (behind.some((other) => other.minX === rect.minX && other.maxX === rect.maxX)) return null;
    if (behind.length === 0) return rect.minZ - DIMENSION_OFFSET_LDU;
    if (this.touchingAt(table, rect, "maxZ").length === 0) return rect.maxZ + DIMENSION_OFFSET_LDU;
    return rect.minZ + DIMENSION_OFFSET_LDU;
  }

  private depthRulerX(table: number, rect: LduRect): number | null {
    const right = this.touchingAt(table, rect, "maxX");
    if (right.some((other) => other.minZ === rect.minZ && other.maxZ === rect.maxZ)) return null;
    if (right.length === 0) return rect.maxX + DIMENSION_OFFSET_LDU;
    if (this.touchingAt(table, rect, "minX").length === 0) return rect.minX - DIMENSION_OFFSET_LDU;
    return rect.maxX - DIMENSION_OFFSET_LDU;
  }
}

function dimensionLabels(
  id: string,
  { width, depth }: TableDimensions,
  y: number,
  out: LabelView[],
): void {
  if (width) {
    out.push({
      id: `${id}-width`,
      kind: "table",
      text: lengthText(width.bx - width.ax),
      x: (width.ax + width.bx) / 2,
      y,
      z: width.az,
    });
  }
  if (depth) {
    out.push({
      id: `${id}-depth`,
      kind: "table",
      text: lengthText(depth.bz - depth.az),
      x: depth.ax,
      y,
      z: (depth.az + depth.bz) / 2,
    });
  }
}

function numberLabel(top: TableTop, rect: LduRect, y: number): LabelView {
  return {
    id: `${top.id}-number`,
    kind: "table",
    text: String(top.number),
    x: (rect.minX + rect.maxX) / 2,
    y,
    z: (rect.minZ + rect.maxZ) / 2,
  };
}

function venueLabels(plan: PlanRegion, y: number, out: LabelView[]): void {
  const label = (item: PlanArea, text: string): void => {
    const rect = mmRectInWorld(plan, item.rect);
    const x = (rect.minX + rect.maxX) / 2;
    const z = (rect.minZ + rect.maxZ) / 2;
    out.push({ id: `${item.id}-name`, kind: "table", text, x, y, z });
  };
  const { rooms, obstacles, aisles } = plan.footprint;
  for (const aisle of aisles) label(aisle, `${aisle.name} · ${aisle.side}`);
  for (const obstacle of obstacles) label(obstacle, `${obstacle.name} · ${obstacle.kind}`);
  for (const room of rooms) label(room, room.name);
}

const NOTHING_DROPPED = (): void => undefined;

export class TableTool {
  private hover: TableHandle | null = null;
  private drag: TableDrag | null = null;
  private planId: string | null = null;
  private region: PlanRegion | null = null;
  private readonly dropped = new Map<string, { readonly planId: string; readonly rect: LduRect }>();
  private readonly drafts = new Set<LduRect>();
  private armed: ArmedTable | null = null;
  private stamp: LduRect | null = null;
  private stamping = false;
  private aisles = false;
  private cursorX = 0;
  private cursorZ = 0;

  constructor(
    private readonly plans: IPlanService,
    private readonly y: number,
    private readonly moveTable: TableMove = (plan, tableId, to, _takesLayout, settled) => {
      const planId = plan.id;
      if (planId !== null) plans.placeTable(planId, plan.item(tableId), to);
      plan.release();
      settled();
    },
    private readonly redraw: () => void = NOTHING_DROPPED,
  ) {
    plans.onRenamed(this.renamed);
  }

  private readonly renamed = (renames: PlanRenames): void => {
    if (this.dropped.size === 0) return;
    const was = [...this.dropped];
    this.dropped.clear();
    for (const [id, drop] of was) {
      const planId = followedPlanId(drop.planId, renames);
      if (planId !== null)
        this.dropped.set(planId + id.slice(drop.planId.length), { ...drop, planId });
    }
  };

  get dragging(): boolean {
    return this.drag !== null || this.stamping;
  }

  get movingTable(): { readonly planId: string; readonly id: string } | null {
    const handle = this.drag?.handle;
    return handle && !handle.aisle && isMove(handle.edges) ? handle : null;
  }

  get hoveredTable(): string | null {
    const hover = this.hover;
    return hover && !hover.aisle ? hover.id : null;
  }

  get press(): TablePress | null {
    if (this.armed) return null;
    return pressOf(this.drag ? this.drag.handle : this.hover);
  }

  get pressedTable(): number | null {
    if (this.armed) return null;
    return (this.drag ? this.drag.handle : this.hover)?.number ?? null;
  }

  get stoppedAt(): number | null {
    return this.drag?.stoppedAt ?? null;
  }

  get armedTable(): ArmedTable | null {
    return this.armed;
  }

  arm(typeId: number | null, turn: TableTurn = 0): void {
    this.cancel();
    this.armed = typeId === null ? null : { typeId, turn };
    this.stamp = null;
    if (typeId !== null) this.aisles = false;
  }

  armAisles(on: boolean): void {
    this.cancel();
    this.aisles = on;
    if (on) {
      this.armed = null;
      this.stamp = null;
    }
  }

  get drawingAisles(): boolean {
    return this.aisles;
  }

  turn(): boolean {
    const armed = this.armed;
    if (armed) {
      this.armed = { ...armed, turn: armed.turn === 0 ? 1 : 0 };
      if (this.stamp) this.stamp = this.stampAt(this.cursorX, this.cursorZ);
      return true;
    }
    const hover = this.hover;
    if (!hover || hover.aisle || this.drag) return false;
    this.hover = null;
    this.plans.turnTable(hover.planId, hover.id);
    return true;
  }

  planChanged(): boolean {
    this.forgetGone();
    const shown = this.stamp;
    const armed = this.armed;
    if (armed && !this.plans.tableTypes().some((type) => type.id === armed.typeId)) this.arm(null);
    this.stamp = shown && this.stampAt(this.cursorX, this.cursorZ);
    const restamped = armed !== this.armed || !sameStamp(shown, this.stamp);
    const planId = this.plans.activePlanId();
    const region = this.plans.plans().find(({ id }) => id === planId) ?? null;
    if (region === this.region) return restamped;
    this.region = region;
    this.hover = null;
    if (planId !== this.planId || !this.follow()) this.cancel();
    this.planId = planId;
    return true;
  }

  private forgetGone(): void {
    if (this.dropped.size === 0) return;
    const standing = new Set(
      this.plans.plans().flatMap(({ footprint }) => footprint.tables.map(({ id }) => id)),
    );
    for (const id of this.dropped.keys()) if (!standing.has(id)) this.dropped.delete(id);
  }

  forgetDropped(): void {
    this.dropped.clear();
    this.drafts.clear();
  }

  private follow(): boolean {
    const drag = this.drag;
    const handle = drag?.handle;
    if (!drag || !handle) return true;
    const now = (handle.aisle ? this.aisleHandles() : this.tables()).find(
      ({ id }) => id === handle.id,
    );
    if (!now) return false;
    if (sameRect(now.rect, handle.rect)) {
      return handle.corner === null || this.cornerStands(handle.corner);
    }
    if (handle.corner) return false;
    if (drag.rect) drag.rect = movedAsFar(drag.rect, handle.rect, now.rect);
    drag.handle = { ...handle, rect: now.rect };
    return true;
  }

  private cornerStands({ tables }: SharedCorner): boolean {
    const now = new Map(this.tables().map(({ id, rect }) => [id, rect]));
    return tables.every(({ id, rect }) => {
      const at = now.get(id);
      return at !== undefined && sameRect(at, rect);
    });
  }

  hoverAt(x: number, z: number, tolerance: number): boolean {
    this.cursorX = x;
    this.cursorZ = z;
    if (this.armed) {
      const stamp = this.stampAt(x, z);
      if (sameStamp(stamp, this.stamp)) return false;
      this.stamp = stamp;
      return true;
    }
    if (this.drag) return false;
    const hover = this.handleAt(x, z, tolerance);
    if (sameHandle(hover, this.hover)) return false;
    this.hover = hover;
    return true;
  }

  unhover(): boolean {
    if (this.armed) {
      if (this.stamp === null || this.stamping) return false;
      this.stamp = null;
      return true;
    }
    if (this.drag || this.hover === null) return false;
    this.hover = null;
    return true;
  }

  begin(x: number, z: number, tolerance: number): void {
    if (this.armed) {
      this.stamping = true;
      this.hoverAt(x, z, tolerance);
      return;
    }
    this.drag = {
      handle: this.handleAt(x, z, tolerance),
      startX: x,
      startZ: z,
      rect: null,
      shared: [],
      stoppedAt: null,
    };
  }

  move(x: number, z: number): boolean {
    if (this.armed) return this.hoverAt(x, z, 0);
    const drag = this.drag;
    if (!drag) return false;
    const corner = drag.handle?.corner ?? null;
    const joint = corner && this.draggedCorner(drag, corner, x, z);
    const { rect, at } = joint
      ? {
          rect: joint.tables.find((seam) => seam.id === drag.handle?.id)?.rect ?? null,
          at: joint.at,
        }
      : this.dragged(drag, x, z);
    const stopChanged = at !== drag.stoppedAt;
    drag.stoppedAt = at;
    const sharedChanged =
      joint !== null &&
      joint.tables.some((seam, index) => {
        const shown = drag.shared[index];
        return shown === undefined || !sameRect(seam.rect, shown.rect);
      });
    if (joint) drag.shared = joint.tables;
    if (
      !sharedChanged &&
      (rect === drag.rect || (rect && drag.rect && sameRect(rect, drag.rect)))
    ) {
      return stopChanged;
    }
    drag.rect = rect;
    return true;
  }

  release(takesLayout = this.plans.tablesTakeLayout()): () => void {
    const { armed, stamp, stamping, drag, aisles, plans } = this;
    this.stamping = false;
    this.drag = null;
    if (armed && stamping) {
      if (!stamp) return NOTHING_DROPPED;
      return this.drawing((planId) => plans.drawTable(stamp, armed.typeId, planId));
    }
    const rect = drag?.rect;
    if (!drag || !rect) return NOTHING_DROPPED;
    this.hover = null;
    const { handle } = drag;
    if (handle === null) {
      this.drafts.add(rect);
      const draw = this.drawing((planId) =>
        aisles ? plans.drawAisle(rect, planId) : plans.drawTable(rect, undefined, planId),
      );
      return () => {
        this.drafts.delete(rect);
        draw();
      };
    }
    const { planId, id, corner } = handle;
    if (corner) {
      const placements = drag.shared.flatMap((seam, index): TablePlacement[] => {
        const was = corner.tables[index];
        return was && !sameRect(seam.rect, was.rect) ? [{ id: seam.id, rect: seam.rect }] : [];
      });
      return this.resizing(planId, placements, () => placements);
    }
    if (sameRect(rect, handle.rect)) return NOTHING_DROPPED;
    if (handle.aisle) {
      const plan = new HeldPlan(plans, planId);
      return () => {
        const now = plan.id;
        plan.release();
        if (now !== null) plans.placeAisle(now, plan.item(id), rect);
      };
    }
    if (isMove(handle.edges)) {
      const settled = this.dropping(planId, id, rect);
      const plan = new HeldPlan(plans, planId);
      return () => this.moveTable(plan, id, rect, takesLayout, settled);
    }
    return this.resizing(planId, [{ id, rect }], (plan, now) => {
      const at = plans.regionView(now).tables.find((top) => top.id === plan.item(id));
      return [{ id, rect: movedAsFar(rect, handle.rect, at?.surface ?? handle.rect) }];
    });
  }

  private drawing(draw: (planId: string | undefined) => unknown): () => void {
    const active = this.plans.activePlanId();
    if (active === null) return () => void draw(undefined);
    const plan = new HeldPlan(this.plans, active);
    return () => {
      const now = plan.id;
      plan.release();
      if (now !== null) draw(now);
    };
  }

  private resizing(
    planId: string,
    dropped: ReadonlyArray<TablePlacement>,
    placements: (plan: HeldPlan, now: string) => ReadonlyArray<TablePlacement>,
  ): () => void {
    if (dropped.length === 0) return NOTHING_DROPPED;
    const settled = dropped.map(({ id, rect }) => this.dropping(planId, id, rect));
    const plan = new HeldPlan(this.plans, planId);
    const settleAll = (): void => {
      for (const settle of settled) settle();
    };
    return () => {
      const now = plan.id;
      plan.release();
      if (now === null) return settleAll();
      const placed = placements(plan, now).map(({ id, rect }) => ({ id: plan.item(id), rect }));
      this.plans.placeTables(now, placed, undefined, (notify) => {
        notify();
        settleAll();
      });
    };
  }

  private dropping(planId: string, id: string, rect: LduRect): () => void {
    this.dropped.set(id, { planId, rect });
    return () => {
      for (const [now, drop] of this.dropped) {
        if (drop.rect !== rect) continue;
        this.dropped.delete(now);
        this.redraw();
        return;
      }
    };
  }

  cancel(): void {
    this.drag = null;
    this.hover = null;
    this.stamping = false;
  }

  removeHovered(): void {
    const hover = this.hover;
    if (!hover || hover.aisle) return;
    this.hover = null;
    this.plans.removeTable(hover.planId, hover.id);
  }

  guides(): ReadonlyArray<GuideSegment> {
    const out: GuideSegment[] = [];
    if (!this.plans.tablesShown()) return out;
    for (const { rect } of this.dropped.values()) outline(rect, this.y, out);
    for (const rect of this.drafts) outline(rect, this.y, out);
    for (const { dimensions } of this.dimensioned()) {
      if (dimensions.width) rulerGuides(dimensions.width, this.y, "ruler", out);
      if (dimensions.depth) rulerGuides(dimensions.depth, this.y, "ruler", out);
    }
    const draft = this.drag?.rect ?? this.stamp;
    const shared = this.drag?.shared ?? [];
    if (shared.length > 0) for (const seam of shared) outline(seam.rect, this.y, out);
    else if (draft) outline(draft, this.y, out);
    else if (this.hover?.corner) sharedGuides(this.hover.corner, this.y, out);
    else if (this.hover) edgeGuides(this.hover, this.y, out);
    return out;
  }

  labels(): ReadonlyArray<LabelView> {
    const out: LabelView[] = [];
    if (!this.plans.tablesShown()) return out;
    const drag = this.drag;
    for (const top of this.tops()) {
      const shared = drag?.shared.find((seam) => seam.id === top.id)?.rect;
      const dragged =
        shared ?? (drag?.rect && drag.handle?.id === top.id ? drag.rect : this.standing(top));
      out.push(numberLabel(top, dragged, this.y));
    }
    const plan = this.plans.plans().find((p) => p.id === this.plans.activePlanId());
    if (plan) venueLabels(plan, this.y, out);
    for (const { id, dimensions } of this.dimensioned()) {
      dimensionLabels(id, dimensions, this.y, out);
    }
    return out;
  }

  private stampAt(x: number, z: number): LduRect | null {
    const armed = this.armed;
    const type = this.plans.tableTypes().find((t) => t.id === armed?.typeId);
    if (!armed || !type) return null;
    const sized = tableTypeRect(type, armed.turn, 0, 0);
    const others = this.otherSurfaces(null);
    return clearOf(snappedRect(sized, x - sized.maxX / 2, z - sized.maxZ / 2, others), others);
  }

  private dragged(drag: TableDrag, x: number, z: number): Stopped {
    const { handle } = drag;
    const others = this.snapSurfaces(handle?.id ?? null);
    const blockers = this.blockers(handle?.id ?? null);
    if (handle === null) {
      const drawn = drawnRect(drag.startX, drag.startZ, x, z, others);
      if (drawn === null) return { rect: null, at: null };
      const growth = drawGrowth(drag.startX, drag.startZ, x, z);
      return stoppedFlush(anchorOf(drawn, growth), drawn, growth, blockers);
    }
    const dx = x - drag.startX;
    const dz = z - drag.startZ;
    const moved = movedRect(handle.rect, handle.edges, dx, dz, others);
    if (isMove(handle.edges)) return { rect: moved, at: null };
    const growth = resizeGrowth(handle.rect, handle.edges, moved);
    const stopped = stoppedFlush(handle.rect, moved, growth, blockers);
    return stopped.rect === null ? { rect: handle.rect, at: stopped.at } : stopped;
  }

  private draggedCorner(drag: TableDrag, corner: SharedCorner, x: number, z: number): SeamTables {
    const moving = new Set(corner.tables.map((table) => table.id));
    const outsiders = this.tops()
      .filter((top) => !moving.has(top.id))
      .map((top) => ({ number: top.number, rect: this.standing(top) }));
    const others = outsiders.map((outsider) => outsider.rect);
    const seamEdges = (axis: Axis): number[] => {
      const onSeam = corner.tables.flatMap((table) =>
        seamOf(table, axis) === null ? [] : [table],
      );
      const along = boundsOf(onSeam.map((table) => table.rect));
      const beside = [
        ...others,
        ...corner.tables.flatMap((table) => (seamOf(table, axis) === null ? [table.rect] : [])),
      ];
      return neighbourEdges(along, axis, beside);
    };
    const wantedX = snappedEdge(corner.x + x - drag.startX, seamEdges("x"));
    const wantedZ = snappedEdge(corner.z + z - drag.startZ, seamEdges("z"));
    const roomX = seamRoom(corner.tables, "x", corner.x, wantedX);
    const roomZ = seamRoom(corner.tables, "z", corner.z, wantedZ);
    let toX = roomX.to;
    let toZ = roomZ.to;
    let at = roomX.at ?? roomZ.at;
    const placed = (tx: number, tz: number): SeamTable[] =>
      corner.tables.map((table) => withSeam(withSeam(table, "x", tx), "z", tz));
    for (let pass = 0; pass < SETTLE_PASSES; pass++) {
      const blockX = seamBlock(placed(corner.x, toZ), outsiders, "x", corner.x, roomX.to);
      const blockZ = seamBlock(placed(blockX.to, corner.z), outsiders, "z", corner.z, roomZ.to);
      const settled = blockX.to === toX && blockZ.to === toZ;
      toX = blockX.to;
      toZ = blockZ.to;
      at = blockX.at ?? blockZ.at ?? roomX.at ?? roomZ.at;
      if (settled) return { tables: placed(toX, toZ), at };
    }
    const heldX = seamBlock(placed(corner.x, toZ), outsiders, "x", corner.x, toX);
    const heldZ = seamBlock(placed(heldX.to, corner.z), outsiders, "z", corner.z, toZ);
    return { tables: placed(heldX.to, heldZ.to), at: heldX.at ?? heldZ.at ?? at };
  }

  private blockers(draggedId: string | null): ReadonlyArray<Blocker> {
    if (this.aisles) return [];
    return this.tops()
      .filter((top) => top.id !== draggedId)
      .map((top) => ({ number: top.number, rect: this.standing(top) }));
  }

  private otherSurfaces(tableId: string | null): ReadonlyArray<LduRect> {
    return this.tables()
      .filter((table) => table.id !== tableId)
      .map((table) => table.rect);
  }

  private snapSurfaces(draggedId: string | null): ReadonlyArray<LduRect> {
    if (!this.aisles) return this.otherSurfaces(draggedId);
    const aisles = this.aisleHandles().filter((aisle) => aisle.id !== draggedId);
    return [...this.otherSurfaces(null), ...aisles.map((aisle) => aisle.rect)];
  }

  private standing({ id, surface }: TableTop): LduRect {
    return this.dropped.get(id)?.rect ?? surface;
  }

  private shown(): ReadonlyArray<{ readonly id: string; readonly rect: LduRect }> {
    const drag = this.drag;
    const draggedId = drag?.handle?.id ?? null;
    const shown = this.tables().map(({ id, rect }) => ({
      id,
      rect:
        drag?.shared.find((seam) => seam.id === id)?.rect ??
        (drag?.rect && id === draggedId ? drag.rect : rect),
    }));
    if (drag?.rect && draggedId === null) shown.push({ id: DRAFT_TABLE_ID, rect: drag.rect });
    if (this.stamp) shown.push({ id: STAMP_TABLE_ID, rect: this.stamp });
    return shown;
  }

  private dimensioned(): ReadonlyArray<{
    readonly id: string;
    readonly dimensions: TableDimensions;
  }> {
    const shown = this.shown();
    const tables = new ShownTables(shown.map(({ rect }) => rect));
    return shown.map(({ id, rect }, table) => ({ id, dimensions: tables.dimensions(table, rect) }));
  }

  private tops(): ReadonlyArray<TableTop> {
    const planId = this.plans.activePlanId();
    return planId === null ? [] : this.plans.regionView(planId).tables;
  }

  private tables(): ReadonlyArray<TableHandle> {
    const planId = this.plans.activePlanId();
    if (planId === null) return [];
    return this.tops().map((top) => ({
      planId,
      id: top.id,
      number: top.number,
      rect: this.standing(top),
      edges: MOVE,
      typed: top.typeId !== undefined,
      aisle: false,
      corner: null,
    }));
  }

  private aisleHandles(): ReadonlyArray<TableHandle> {
    const planId = this.plans.activePlanId();
    const plan = this.plans.plans().find((region) => region.id === planId);
    if (planId === null || !plan) return [];
    return plan.footprint.aisles.map((aisle) => ({
      planId,
      id: aisle.id,
      number: null,
      rect: mmRectInWorld(plan, aisle.rect),
      edges: MOVE,
      typed: false,
      aisle: true,
      corner: null,
    }));
  }

  private handleAt(x: number, z: number, tolerance: number): TableHandle | null {
    const table = this.handleUnder(x, z);
    if (!table || table.typed) return table;
    const { rect } = table;
    const reachX = Math.min(tolerance, (rect.maxX - rect.minX) / HANDLE_SHARE_OF_SIDE);
    const reachZ = Math.min(tolerance, (rect.maxZ - rect.minZ) / HANDLE_SHARE_OF_SIDE);
    const [minX, maxX] = nearEdges(x, rect.minX, rect.maxX, reachX);
    const [minZ, maxZ] = nearEdges(z, rect.minZ, rect.maxZ, reachZ);
    const onEdge = minX || maxX || minZ || maxZ;
    if (!onEdge) return { ...table, edges: MOVE };
    const corner = table.aisle ? null : sharedCornerAt(table, x, z, reachX, reachZ, this.tables());
    if (corner) return { ...table, edges: cornerEdges(table, corner), corner };
    return { ...table, edges: { minX, maxX, minZ, maxZ } };
  }

  private handleUnder(x: number, z: number): TableHandle | null {
    let under: TableHandle | null = null;
    let deepest = 0;
    for (const table of this.aisles ? this.aisleHandles() : this.tables()) {
      const depth = depthInside(x, z, table.rect);
      if (depth < 0 || (under !== null && depth <= deepest)) continue;
      under = table;
      deepest = depth;
    }
    return under ?? this.stillDrawnUnder(x, z);
  }

  private stillDrawnUnder(x: number, z: number): TableHandle | null {
    if (this.aisles || this.dropped.size === 0) return null;
    const drawn = this.tops().find(
      ({ id, surface }) => this.dropped.has(id) && depthInside(x, z, surface) >= 0,
    );
    return this.tables().find(({ id }) => id === drawn?.id) ?? null;
  }
}
