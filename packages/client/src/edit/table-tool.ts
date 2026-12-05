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
import type { IPlanService, PlanView } from "../plan/plan-service.ts";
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
}

interface TableDrag {
  readonly handle: TableHandle | null;
  readonly startX: number;
  readonly startZ: number;
  rect: LduRect | null;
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

export type TablePress = "draw" | "move" | "resize-x" | "resize-z" | "resize-xz" | "resize-zx";

export type TableCursor =
  | "crosshair"
  | "move"
  | "ew-resize"
  | "ns-resize"
  | "nwse-resize"
  | "nesw-resize";

const HANDLE_SHARE_OF_SIDE = 4;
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

export function guideGridAround(rect: LduRect): LduRect {
  return {
    minX: Math.floor(rect.minX / GUIDE_GRID_LDU) * GUIDE_GRID_LDU + 0,
    minZ: Math.floor(rect.minZ / GUIDE_GRID_LDU) * GUIDE_GRID_LDU + 0,
    maxX: Math.ceil(rect.maxX / GUIDE_GRID_LDU) * GUIDE_GRID_LDU + 0,
    maxZ: Math.ceil(rect.maxZ / GUIDE_GRID_LDU) * GUIDE_GRID_LDU + 0,
  };
}

function isMove(edges: TableEdges): boolean {
  return edges.minX && edges.maxX && edges.minZ && edges.maxZ;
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
    edges.maxZ === b.edges.maxZ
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
  if (isMove(edges)) {
    outline(rect, y, out);
    return;
  }
  const { minX, minZ, maxX, maxZ } = rect;
  if (edges.minZ) out.push({ kind: "draft", ax: minX, ay: y, az: minZ, bx: maxX, by: y, bz: minZ });
  if (edges.maxX) out.push({ kind: "draft", ax: maxX, ay: y, az: minZ, bx: maxX, by: y, bz: maxZ });
  if (edges.maxZ) out.push({ kind: "draft", ax: minX, ay: y, az: maxZ, bx: maxX, by: y, bz: maxZ });
  if (edges.minX) out.push({ kind: "draft", ax: minX, ay: y, az: minZ, bx: minX, by: y, bz: maxZ });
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

function touchingAt(
  rect: LduRect,
  side: TableSide,
  others: ReadonlyArray<LduRect>,
): ReadonlyArray<LduRect> {
  const acrossX = side === "minZ" || side === "maxZ";
  return others.filter(
    (other) =>
      other[FACING[side]] === rect[side] &&
      (acrossX
        ? other.minX < rect.maxX && rect.minX < other.maxX
        : other.minZ < rect.maxZ && rect.minZ < other.maxZ),
  );
}

function widthRulerZ(rect: LduRect, others: ReadonlyArray<LduRect>): number | null {
  const behind = touchingAt(rect, "minZ", others);
  if (behind.some((other) => other.minX === rect.minX && other.maxX === rect.maxX)) return null;
  if (behind.length === 0) return rect.minZ - DIMENSION_OFFSET_LDU;
  if (touchingAt(rect, "maxZ", others).length === 0) return rect.maxZ + DIMENSION_OFFSET_LDU;
  return rect.minZ + DIMENSION_OFFSET_LDU;
}

function depthRulerX(rect: LduRect, others: ReadonlyArray<LduRect>): number | null {
  const right = touchingAt(rect, "maxX", others);
  if (right.some((other) => other.minZ === rect.minZ && other.maxZ === rect.maxZ)) return null;
  if (right.length === 0) return rect.maxX + DIMENSION_OFFSET_LDU;
  if (touchingAt(rect, "minX", others).length === 0) return rect.minX - DIMENSION_OFFSET_LDU;
  return rect.maxX - DIMENSION_OFFSET_LDU;
}

function tableDimensions(rect: LduRect, others: ReadonlyArray<LduRect>): TableDimensions {
  const z = widthRulerZ(rect, others);
  const x = depthRulerX(rect, others);
  return {
    width: z === null ? null : { ax: rect.minX, az: z, bx: rect.maxX, bz: z },
    depth: x === null ? null : { ax: x, az: rect.minZ, bx: x, bz: rect.maxZ },
  };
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

export class TableTool {
  private hover: TableHandle | null = null;
  private drag: TableDrag | null = null;
  private planId: string | null = null;
  private view: PlanView | null = null;
  private armed: ArmedTable | null = null;
  private stamp: LduRect | null = null;
  private stamping = false;
  private aisles = false;
  private cursorX = 0;
  private cursorZ = 0;

  constructor(
    private readonly plans: IPlanService,
    private readonly y: number,
  ) {}

  get dragging(): boolean {
    return this.drag !== null || this.stamping;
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

  arm(typeId: number | null): void {
    this.cancel();
    this.armed = typeId === null ? null : { typeId, turn: 0 };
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
    const shown = this.stamp;
    const armed = this.armed;
    if (armed && !this.plans.tableTypes().some((type) => type.id === armed.typeId)) this.arm(null);
    this.stamp = shown && this.stampAt(this.cursorX, this.cursorZ);
    const restamped = armed !== this.armed || !sameStamp(shown, this.stamp);
    const planId = this.plans.activePlanId();
    const view = planId === null ? null : this.plans.regionView(planId);
    if (planId === this.planId && view === this.view) return restamped;
    this.planId = planId;
    this.view = view;
    this.cancel();
    return true;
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
      stoppedAt: null,
    };
  }

  move(x: number, z: number): boolean {
    if (this.armed) return this.hoverAt(x, z, 0);
    const drag = this.drag;
    if (!drag) return false;
    const { rect, at } = this.dragged(drag, x, z);
    const stopChanged = at !== drag.stoppedAt;
    drag.stoppedAt = at;
    if (rect === drag.rect || (rect && drag.rect && sameRect(rect, drag.rect))) return stopChanged;
    drag.rect = rect;
    return true;
  }

  end(): void {
    const armed = this.armed;
    if (armed && this.stamping) {
      this.stamping = false;
      const stamp = this.stamp;
      if (stamp) this.plans.drawTable(stamp, armed.typeId);
      return;
    }
    const drag = this.drag;
    this.drag = null;
    const rect = drag?.rect;
    if (!drag || !rect) return;
    this.hover = null;
    const { handle } = drag;
    if (handle === null && this.aisles) this.plans.drawAisle(rect);
    else if (handle === null) this.plans.drawTable(rect);
    else if (!sameRect(rect, handle.rect)) this.placed(handle, rect);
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
    for (const { dimensions } of this.dimensioned()) {
      if (dimensions.width) rulerGuides(dimensions.width, this.y, "ruler", out);
      if (dimensions.depth) rulerGuides(dimensions.depth, this.y, "ruler", out);
    }
    const draft = this.drag?.rect ?? this.stamp;
    if (draft) outline(draft, this.y, out);
    else if (this.hover) edgeGuides(this.hover, this.y, out);
    return out;
  }

  labels(): ReadonlyArray<LabelView> {
    const out: LabelView[] = [];
    const drag = this.drag;
    for (const top of this.tops()) {
      const dragged = drag?.rect && drag.handle?.id === top.id ? drag.rect : top.surface;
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
    return snappedRect(sized, x - sized.maxX / 2, z - sized.maxZ / 2, this.otherSurfaces(null));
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

  private blockers(draggedId: string | null): ReadonlyArray<Blocker> {
    if (this.aisles) return [];
    return this.tops()
      .filter((top) => top.id !== draggedId)
      .map((top) => ({ number: top.number, rect: top.surface }));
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

  private placed(handle: TableHandle, rect: LduRect): void {
    if (handle.aisle) this.plans.placeAisle(handle.planId, handle.id, rect);
    else this.plans.placeTable(handle.planId, handle.id, rect);
  }

  private shown(): ReadonlyArray<{ readonly id: string; readonly rect: LduRect }> {
    const drag = this.drag;
    const draggedId = drag?.handle?.id ?? null;
    const shown = this.tables().map(({ id, rect }) => ({
      id,
      rect: drag?.rect && id === draggedId ? drag.rect : rect,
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
    return shown.map(({ id, rect }, index) => ({
      id,
      dimensions: tableDimensions(
        rect,
        shown.flatMap((other, at) => (at === index ? [] : [other.rect])),
      ),
    }));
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
      rect: top.surface,
      edges: MOVE,
      typed: top.typeId !== undefined,
      aisle: false,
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
    return { ...table, edges: onEdge ? { minX, maxX, minZ, maxZ } : MOVE };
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
    return under;
  }
}
