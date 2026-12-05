import { isMarker, type LduRect, type OutlineRing, type TableTop } from "@brr/domain";
import { lduFromMm, mmFromLdu } from "@brr/math";
import { inject, injectable } from "inversify";
import { cmText, lengthText } from "../edit/size-labels.ts";
import type { PlanSheet, SheetNote, SheetPlacement } from "../plan/plan-sheet.ts";
import { SHEET_TYPEFACE } from "../tokens.ts";
import { DrawBounds } from "./draw-bounds.ts";
import {
  boxIntersection,
  boxesOverlap,
  group,
  insetBox,
  rgb,
  type Box,
  type DrawItem,
  type Paint,
  type Point,
  type Similarity,
  type TextStyle,
} from "./draw-list.ts";
import {
  AISLE_PAINTS,
  OBSTACLE_PAINTS,
  PAINTS,
  PAPER,
  SMALL_MM,
  TEXT_MM,
  textStyle,
} from "./sheet-paints.ts";
import { LabelPlacer, TextFrame, type LabelSpot } from "./sheet-labels.ts";
import type { ISheetTypeface } from "./sheet-typeface.ts";
import type { TableHeights } from "./table-heights.ts";

export const SHEET_LAYER_IDS = [
  "room",
  "aisles",
  "tables",
  "obstacles",
  "roadway",
  "models",
  "track",
  "ramps",
  "notes",
  "dimensions",
  "numbers",
  "table-numbers",
] as const;

export type SheetLayerId = (typeof SHEET_LAYER_IDS)[number];

export const GEOMETRY_LAYERS: ReadonlySet<SheetLayerId> = new Set([
  "room",
  "aisles",
  "tables",
  "obstacles",
  "roadway",
  "models",
  "track",
  "ramps",
]);

export const PLAN_LAYERS: ReadonlySet<SheetLayerId> = new Set(
  SHEET_LAYER_IDS.filter((id) => id !== "table-numbers"),
);

export interface SheetLayer {
  readonly id: SheetLayerId;
  readonly items: ReadonlyArray<DrawItem>;
}

export interface SheetDrawing {
  readonly denominator: number;
  readonly extent: Box;
  readonly layers: ReadonlyArray<SheetLayer>;
}

export type TileLabeller = (window: Box) => ReadonlyArray<DrawItem>;

export interface IPlanDrawing {
  draw(
    sheet: PlanSheet,
    denominator: number,
    layers: ReadonlySet<SheetLayerId>,
    heights?: TableHeights | null,
  ): SheetDrawing;
  extents(sheet: PlanSheet, layers: ReadonlySet<SheetLayerId>): (denominator: number) => Box;
  labeller(sheet: PlanSheet, denominator: number, layers: ReadonlySet<SheetLayerId>): TileLabeller;
  layersOf(sheet: PlanSheet): ReadonlyArray<SheetLayerId>;
}

const DIMENSION_BAND_MM = 18;
const PLAIN_BAND_MM = 4;
const TICK_MM = 2;
const LABEL_LIFT_MM = 1;
const TABLE_TEXT_INSET_MM = 2;
const VENUE_TEXT_INSET_MM = 1;
const NUMBER_RADIUS_MM = 3.5;
const HATCH_SPACING_MM = 4;

const SMALL_HALO = textStyle(SMALL_MM, { halo: true });

type BlockEnd = "top" | "bottom";
type EdgeSide = "before" | "after";
const TOP_FIRST: ReadonlyArray<BlockEnd> = ["top", "bottom"];
const BOTTOM_FIRST: ReadonlyArray<BlockEnd> = ["bottom", "top"];
const BEFORE_FIRST: ReadonlyArray<EdgeSide> = ["before", "after"];
const AFTER_FIRST: ReadonlyArray<EdgeSide> = ["after", "before"];
const SMALL_MIDDLE_HALO = textStyle(SMALL_MM, { anchor: "middle", halo: true });
const NUMBER_TEXT = textStyle(SMALL_MM, { anchor: "middle", bold: true });
const NUMBER_FLAGGED_TEXT: TextStyle = { ...NUMBER_TEXT, color: PAPER };
const TABLE_NUMBER_RADIUS_MM = 5;
const ZONE_FILL_OPACITY = 0.18;
const ZONE_STROKE_MM = 0.4;
const RULER_STROKE_MM = 0.35;
const QUARTER_TURNS_UPRIGHT = 2;

function notePaint(color: string, filled: boolean): Paint {
  const ink = rgb(color);
  return {
    fill: filled ? ink : null,
    fillOpacity: filled ? ZONE_FILL_OPACITY : 1,
    stroke: ink,
    strokeMm: filled ? ZONE_STROKE_MM : RULER_STROKE_MM,
    dashMm: [],
  };
}

export const NOTE_PAINT: Paint = notePaint("#d9822b", true);

function outlineMiddle(
  outline: ReadonlyArray<readonly [number, number]>,
): readonly [number, number] {
  const xs = outline.map(([x]) => x);
  const zs = outline.map(([, z]) => z);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...zs) + Math.max(...zs)) / 2];
}
const TABLE_NUMBER_TEXT = textStyle(TEXT_MM, { anchor: "middle", bold: true });

function isFiniteRect(rect: LduRect): boolean {
  return (
    Number.isFinite(rect.minX) &&
    Number.isFinite(rect.minZ) &&
    Number.isFinite(rect.maxX) &&
    Number.isFinite(rect.maxZ)
  );
}

export function ringsBounds(rings: ReadonlyArray<OutlineRing>): LduRect {
  let minX = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const ring of rings) {
    for (const [x, z] of ring) {
      minX = Math.min(minX, x);
      minZ = Math.min(minZ, z);
      maxX = Math.max(maxX, x);
      maxZ = Math.max(maxZ, z);
    }
  }
  return { minX, minZ, maxX, maxZ };
}

export function drawableRings(rings: ReadonlyArray<OutlineRing>): boolean {
  return rings.length > 0 && isFiniteRect(ringsBounds(rings));
}

function unionOf(rects: ReadonlyArray<LduRect>): LduRect {
  let minX = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const rect of rects) {
    if (!isFiniteRect(rect)) continue;
    minX = Math.min(minX, rect.minX);
    minZ = Math.min(minZ, rect.minZ);
    maxX = Math.max(maxX, rect.maxX);
    maxZ = Math.max(maxZ, rect.maxZ);
  }
  return isFiniteRect({ minX, minZ, maxX, maxZ }) ? { minX, minZ, maxX, maxZ } : EMPTY_RECT;
}

const EMPTY_RECT: LduRect = { minX: 0, minZ: 0, maxX: 0, maxZ: 0 };

function rowRuns(cells: ReadonlyArray<LduRect>): LduRect[] {
  const sorted = cells.toSorted(
    (a, b) => a.minZ - b.minZ || a.maxZ - b.maxZ || a.minX - b.minX || a.maxX - b.maxX,
  );
  const runs: LduRect[] = [];
  for (const cell of sorted) {
    const last = runs.at(-1);
    if (last && last.minZ === cell.minZ && last.maxZ === cell.maxZ && cell.minX <= last.maxX) {
      runs[runs.length - 1] = { ...last, maxX: Math.max(last.maxX, cell.maxX) };
    } else {
      runs.push(cell);
    }
  }
  return runs;
}

function mergedCells(cells: ReadonlyArray<LduRect>): LduRect[] {
  const columns = rowRuns(cells).toSorted(
    (a, b) => a.minX - b.minX || a.maxX - b.maxX || a.minZ - b.minZ,
  );
  const merged: LduRect[] = [];
  for (const run of columns) {
    const last = merged.at(-1);
    if (last && last.minX === run.minX && last.maxX === run.maxX && run.minZ <= last.maxZ) {
      merged[merged.length - 1] = { ...last, maxZ: Math.max(last.maxZ, run.maxZ) };
    } else {
      merged.push(run);
    }
  }
  return merged;
}

export function sheetBounds(sheet: PlanSheet): LduRect {
  return unionOf([
    sheet.room,
    ...sheet.tables.map((table) => table.surface),
    ...sheet.obstacles.map((obstacle) => obstacle.rect),
    ...sheet.aisles.map((aisle) => aisle.rect),
    ...sheet.roadway,
    ...sheet.ramps.map(ringsBounds),
    ...sheet.placements.map((placement) => ringsBounds(placement.rings)),
  ]);
}

function bandFor(layers: ReadonlySet<SheetLayerId>): number {
  return layers.has("dimensions") ? DIMENSION_BAND_MM : PLAIN_BAND_MM;
}

class DrawingFrame {
  readonly mmPerLdu: number;

  constructor(
    private readonly sheet: PlanSheet,
    readonly bounds: LduRect,
    denominator: number,
    private readonly bandMm: number,
  ) {
    this.mmPerLdu = mmFromLdu(1) / denominator;
  }

  get extent(): Box {
    return {
      x: -this.bandMm,
      y: -this.bandMm,
      width: (this.bounds.maxX - this.bounds.minX) * this.mmPerLdu + 2 * this.bandMm,
      height: (this.bounds.maxZ - this.bounds.minZ) * this.mmPerLdu + 2 * this.bandMm,
    };
  }

  get lduTransform(): Similarity {
    return {
      scale: this.mmPerLdu,
      dx: -(this.bounds.minX - this.sheet.originX) * this.mmPerLdu,
      dy: -(this.bounds.minZ - this.sheet.originZ) * this.mmPerLdu,
    };
  }

  x(ldu: number): number {
    return (ldu - this.bounds.minX) * this.mmPerLdu;
  }

  z(ldu: number): number {
    return (ldu - this.bounds.minZ) * this.mmPerLdu;
  }

  box(rect: LduRect): Box {
    return {
      x: this.x(rect.minX),
      y: this.z(rect.minZ),
      width: this.x(rect.maxX) - this.x(rect.minX),
      height: this.z(rect.maxZ) - this.z(rect.minZ),
    };
  }

  localBox(rect: LduRect): Box {
    return {
      x: rect.minX - this.sheet.originX,
      y: rect.minZ - this.sheet.originZ,
      width: rect.maxX - rect.minX,
      height: rect.maxZ - rect.minZ,
    };
  }

  localRings(rings: ReadonlyArray<OutlineRing>): ReadonlyArray<ReadonlyArray<Point>> {
    return rings.map((ring) =>
      ring.map(([x, z]): Point => [x - this.sheet.originX, z - this.sheet.originZ]),
    );
  }

  hatch(rect: LduRect): ReadonlyArray<ReadonlyArray<Point>> {
    const spacing = HATCH_SPACING_MM / this.mmPerLdu;
    const box = this.localBox(rect);
    const left = box.x;
    const right = box.x + box.width;
    const top = box.y;
    const bottom = box.y + box.height;
    const segments: Point[][] = [];
    for (let k = Math.ceil((left - bottom) / spacing); k * spacing <= right - top; k++) {
      const offset = k * spacing;
      const from = Math.max(left, top + offset);
      const to = Math.min(right, bottom + offset);
      if (from < to) {
        segments.push([
          [from, from - offset],
          [to, to - offset],
        ]);
      }
    }
    return segments;
  }
}

function rectItem(role: string, paint: Paint, box: Box): DrawItem {
  return { kind: "rect", role, paint, box };
}

function path(role: string, paint: Paint, rings: ReadonlyArray<ReadonlyArray<Point>>): DrawItem {
  return { kind: "path", role, paint, rings, closed: true };
}

function placementPaint(placement: SheetPlacement): Paint {
  switch (placement.segment) {
    case "model":
      return placement.flagged ? PAINTS.modelFlagged : PAINTS.model;
    case "track":
      return placement.flagged ? PAINTS.trackFlagged : PAINTS.track;
    default: {
      const unhandled: never = placement.segment;
      throw new Error(`unhandled plan segment ${String(unhandled)}`);
    }
  }
}

export function segmentLayer(segment: SheetPlacement["segment"]): SheetLayerId {
  switch (segment) {
    case "model":
      return "models";
    case "track":
      return "track";
    default: {
      const unhandled: never = segment;
      throw new Error(`unhandled plan segment ${String(unhandled)}`);
    }
  }
}

interface NumberedPlacement {
  readonly placement: SheetPlacement;
  readonly box: Box;
  readonly centre: Point;
}

function drawnFootprints(
  sheet: PlanSheet,
  frame: DrawingFrame,
  layers: ReadonlySet<SheetLayerId>,
): ReadonlyArray<NumberedPlacement> {
  return sheet.placements
    .filter(
      (placement) => layers.has(segmentLayer(placement.segment)) && drawableRings(placement.rings),
    )
    .map((placement) => {
      const box = frame.box(ringsBounds(placement.rings));
      return { placement, box, centre: [box.x + box.width / 2, box.y + box.height / 2] };
    });
}

function markedFootprint(run: ReadonlyArray<NumberedPlacement>): NumberedPlacement | null {
  const [first] = run;
  if (first === undefined || run.length === 1) return first ?? null;
  const middleX = run.reduce((sum, { centre }) => sum + centre[0], 0) / run.length;
  const middleY = run.reduce((sum, { centre }) => sum + centre[1], 0) / run.length;
  let marked = first;
  let nearest = Number.POSITIVE_INFINITY;
  for (const footprint of run) {
    const distance = (footprint.centre[0] - middleX) ** 2 + (footprint.centre[1] - middleY) ** 2;
    if (distance < nearest) {
      marked = footprint;
      nearest = distance;
    }
  }
  const flagged = run.some(({ placement }) => placement.flagged);
  return flagged === marked.placement.flagged
    ? marked
    : { ...marked, placement: { ...marked.placement, flagged } };
}

function markedOnce(
  footprints: ReadonlyArray<NumberedPlacement>,
): ReadonlyArray<NumberedPlacement> {
  const runs = new Map<number, NumberedPlacement[]>();
  for (const footprint of footprints) {
    const run = runs.get(footprint.placement.number);
    if (run) run.push(footprint);
    else runs.set(footprint.placement.number, [footprint]);
  }
  return [...runs.values()].flatMap((run) => markedFootprint(run) ?? []);
}

const MARKER_SIDES: ReadonlyArray<Point> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, -1],
  [-1, -1],
  [1, 1],
  [-1, 1],
];
const MARKER_RINGS = 6;
const APART_MARKER_RINGS = 24;
const MARKER_DIRECTIONS = MARKER_SIDES.map((side) => {
  const length = Math.hypot(side[0], side[1]);
  return { side, ux: side[0] / length, uy: side[1] / length };
});

function boxHolds(outer: Box, inner: Box): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

function edgeAlong(start: number, size: number, direction: number): number {
  if (direction === 0) return start + size / 2;
  return direction > 0 ? start + size : start;
}

function sideAnchor(box: Box, [dx, dy]: Point): Point {
  return [edgeAlong(box.x, box.width, dx), edgeAlong(box.y, box.height, dy)];
}

function placementRole(placement: SheetPlacement): string {
  return placement.flagged ? `${placement.segment} flagged` : placement.segment;
}

@injectable()
export class PlanDrawing implements IPlanDrawing {
  private readonly bounds: DrawBounds;

  constructor(@inject(SHEET_TYPEFACE) private readonly typeface: ISheetTypeface) {
    this.bounds = new DrawBounds(typeface);
  }

  extents(sheet: PlanSheet, layers: ReadonlySet<SheetLayerId>): (denominator: number) => Box {
    const bounds = sheetBounds(sheet);
    const band = bandFor(layers);
    return (denominator) => new DrawingFrame(sheet, bounds, denominator, band).extent;
  }

  layersOf(sheet: PlanSheet): ReadonlyArray<SheetLayerId> {
    const placed = sheet.placements.filter((placement) => drawableRings(placement.rings));
    const aisles = sheet.aisles.some((aisle) => isFiniteRect(aisle.rect));
    const obstacles = sheet.obstacles.some((obstacle) => isFiniteRect(obstacle.rect));
    const present: Readonly<Record<SheetLayerId, boolean>> = {
      room: isFiniteRect(sheet.room),
      aisles,
      tables: sheet.tables.some((table) => isFiniteRect(table.surface)),
      obstacles,
      roadway: sheet.roadway.some(isFiniteRect),
      models: placed.some((placement) => placement.segment === "model"),
      track: placed.some((placement) => placement.segment === "track"),
      ramps: sheet.ramps.some(drawableRings),
      dimensions:
        isFiniteRect(sheet.room) ||
        sheet.tables.some((table) => isFiniteRect(table.surface)) ||
        obstacles ||
        aisles,
      notes: sheet.notes.length > 0,
      numbers: placed.length > 0,
      "table-numbers": sheet.tables.some((table) => isFiniteRect(table.surface)),
    };
    return SHEET_LAYER_IDS.filter((id) => present[id]);
  }

  draw(
    sheet: PlanSheet,
    denominator: number,
    layers: ReadonlySet<SheetLayerId>,
    heights: TableHeights | null = null,
  ): SheetDrawing {
    const frame = new DrawingFrame(sheet, sheetBounds(sheet), denominator, bandFor(layers));
    const markers = layers.has("numbers") ? this.numberItems(sheet, frame, layers) : [];
    const drawn: SheetLayer[] = [];
    for (const id of SHEET_LAYER_IDS) {
      if (!layers.has(id)) continue;
      const items = this.layerItems(id, sheet, frame, heights, layers, markers);
      if (items.length === 0) continue;
      drawn.push({
        id,
        items: [
          group(`layer-${id}`, items, GEOMETRY_LAYERS.has(id) ? frame.lduTransform : undefined),
        ],
      });
    }
    return { denominator, extent: frame.extent, layers: drawn };
  }

  labeller(sheet: PlanSheet, denominator: number, layers: ReadonlySet<SheetLayerId>): TileLabeller {
    if (!layers.has("dimensions")) return () => [];
    const frame = new DrawingFrame(sheet, sheetBounds(sheet), denominator, bandFor(layers));
    const markers = layers.has("numbers") ? this.numberItems(sheet, frame, layers) : [];
    const keptClear = this.keptClear(sheet, frame, layers, markers);
    return (window) => {
      const near = keptClear.filter((box) => boxesOverlap(box, window));
      const items = this.dimensionItems(sheet, frame, near, window);
      return items.length === 0 ? [] : [group("layer-dimensions", items)];
    };
  }

  private layerItems(
    id: SheetLayerId,
    sheet: PlanSheet,
    frame: DrawingFrame,
    heights: TableHeights | null,
    layers: ReadonlySet<SheetLayerId>,
    markers: ReadonlyArray<DrawItem>,
  ): DrawItem[] {
    switch (id) {
      case "room":
        return isFiniteRect(sheet.room)
          ? [rectItem("room", PAINTS.room, frame.localBox(sheet.room))]
          : [];
      case "aisles":
        return sheet.aisles
          .filter((aisle) => isFiniteRect(aisle.rect))
          .map((aisle) =>
            rectItem(`aisle ${aisle.side}`, AISLE_PAINTS[aisle.side], frame.localBox(aisle.rect)),
          );
      case "tables":
        return sheet.tables
          .filter((table) => isFiniteRect(table.surface))
          .map((table) =>
            rectItem(
              "table",
              heights ? heights.paintOf(table.heightMm) : PAINTS.table,
              frame.localBox(table.surface),
            ),
          );
      case "obstacles":
        return sheet.obstacles
          .filter((obstacle) => isFiniteRect(obstacle.rect))
          .flatMap((obstacle): DrawItem[] => {
            const { kind, rect } = obstacle;
            const area = rectItem(`obstacle ${kind}`, OBSTACLE_PAINTS[kind], frame.localBox(rect));
            if (isMarker(obstacle)) return [area];
            const hatch = frame.hatch(rect);
            return [
              area,
              { kind: "path", role: "hatch", paint: PAINTS.hatch, rings: hatch, closed: false },
            ];
          });
      case "roadway":
        return mergedCells(sheet.roadway)
          .filter(isFiniteRect)
          .map((run) => rectItem("roadway", PAINTS.roadway, frame.localBox(run)));
      case "models":
        return this.placementItems(sheet, frame, "model");
      case "track":
        return this.placementItems(sheet, frame, "track");
      case "ramps":
        return sheet.ramps
          .filter(drawableRings)
          .map((ramp) => path("ramp", PAINTS.ramp, frame.localRings(ramp)));
      case "notes":
        return this.noteItems(sheet.notes, frame);
      case "dimensions":
        return this.dimensionItems(sheet, frame, this.keptClear(sheet, frame, layers, markers));
      case "numbers":
        return [...markers];
      case "table-numbers":
        return this.tableNumberItems(sheet, frame);
      default: {
        const unhandled: never = id;
        throw new Error(`unhandled sheet layer ${String(unhandled)}`);
      }
    }
  }

  private placementItems(
    sheet: PlanSheet,
    frame: DrawingFrame,
    segment: SheetPlacement["segment"],
  ): DrawItem[] {
    return sheet.placements
      .filter((placement) => placement.segment === segment && drawableRings(placement.rings))
      .map((placement) =>
        path(
          placementRole(placement),
          placementPaint(placement),
          frame.localRings(placement.rings),
        ),
      );
  }

  private noteItems(notes: ReadonlyArray<SheetNote>, frame: DrawingFrame): DrawItem[] {
    const shapes: DrawItem[] = [];
    const texts: DrawItem[] = [];
    for (const note of notes) {
      switch (note.kind) {
        case "zone": {
          shapes.push(
            path("note zone", notePaint(note.color, true), frame.localRings([note.outline])),
          );
          const [x, z] = outlineMiddle(note.outline);
          const name = note.owner === null ? note.name : `${note.name} · ${note.owner}`;
          texts.push({
            kind: "text",
            role: "note zone-name",
            style: SMALL_MIDDLE_HALO,
            at: [frame.x(x), frame.z(z)],
            text: name,
            turn: "none",
          });
          break;
        }
        case "text": {
          const sizeMm = Math.max(SMALL_MM, note.heightLdu * frame.mmPerLdu);
          texts.push({
            kind: "text",
            role: "note label",
            style: { ...textStyle(sizeMm, { halo: true }), color: rgb(note.color) },
            at: [frame.x(note.x), frame.z(note.z) + sizeMm],
            text: note.text,
            turn: note.rot % QUARTER_TURNS_UPRIGHT === 1 ? "counterclockwise" : "none",
          });
          break;
        }
        case "ruler": {
          const [from, to] = frame.localRings([[note.from, note.to]])[0] ?? [];
          if (!from || !to) break;
          shapes.push({
            kind: "line",
            role: "note ruler",
            paint: notePaint(note.color, false),
            from,
            to,
          });
          texts.push({
            kind: "text",
            role: "note ruler-length",
            style: SMALL_MIDDLE_HALO,
            at: [
              frame.x((note.from[0] + note.to[0]) / 2),
              frame.z((note.from[1] + note.to[1]) / 2) - LABEL_LIFT_MM,
            ],
            text: note.length,
            turn: "none",
          });
          break;
        }
        default: {
          const unhandled: never = note;
          throw new Error(`unhandled sheet note ${String(unhandled)}`);
        }
      }
    }
    return [group("note-shapes", shapes, frame.lduTransform), ...texts];
  }

  private dimensionItems(
    sheet: PlanSheet,
    frame: DrawingFrame,
    keptClear: ReadonlyArray<Box>,
    window: Box | null = null,
  ): DrawItem[] {
    const placer = new LabelPlacer(this.bounds, window ?? frame.extent, keptClear);
    const items: DrawItem[] = [];
    const add = (spots: ReadonlyArray<LabelSpot>): void => {
      items.push(...placer.place(spots));
    };
    const shown = (box: Box): Box | null => (window === null ? box : boxIntersection(box, window));
    const tables = sheet.tables.filter((table) => isFiniteRect(table.surface));
    for (const table of tables) {
      const box = shown(frame.box(table.surface));
      if (box !== null) add(this.tableSpots(sheet, table, box));
    }
    for (const { rect, name, side } of sheet.aisles) {
      const box = isFiniteRect(rect) ? shown(frame.box(rect)) : null;
      if (box === null) continue;
      add(this.insideSpots(box, [`${name} · ${side}`], VENUE_TEXT_INSET_MM, TOP_FIRST));
    }
    for (const { rect, name } of sheet.obstacles) {
      const box = isFiniteRect(rect) ? shown(frame.box(rect)) : null;
      if (box === null) continue;
      add([
        ...this.insideSpots(box, [name], VENUE_TEXT_INSET_MM, TOP_FIRST),
        ...this.outsideSpots(box, name),
      ]);
    }
    const { room } = sheet;
    if (isFiniteRect(room)) {
      const box = frame.box(room);
      const across = `room ${lengthText(room.maxX - room.minX)}`;
      const down = `room ${lengthText(room.maxZ - room.minZ)}`;
      add(this.dimensionSpots(TextFrame.flat(box), across, AFTER_FIRST, window));
      add(this.dimensionSpots(TextFrame.turned(box), down, AFTER_FIRST, window));
    }
    for (const { surface } of tables) {
      const box = frame.box(surface);
      const across = lengthText(surface.maxX - surface.minX);
      const down = lengthText(surface.maxZ - surface.minZ);
      add(this.dimensionSpots(TextFrame.flat(box), across, BEFORE_FIRST, window));
      add(this.dimensionSpots(TextFrame.turned(box), down, BEFORE_FIRST, window));
    }
    return items;
  }

  private keptClear(
    sheet: PlanSheet,
    frame: DrawingFrame,
    layers: ReadonlySet<SheetLayerId>,
    markers: ReadonlyArray<DrawItem>,
  ): ReadonlyArray<Box> {
    const badges = [
      ...markers,
      ...(layers.has("table-numbers") ? this.tableNumberItems(sheet, frame) : []),
    ];
    return badges.flatMap((item) => this.bounds.boxOf(item) ?? []);
  }

  private tableSpots(sheet: PlanSheet, table: TableTop, box: Box): LabelSpot[] {
    const { surface, studs, name } = table;
    const details = `${name} · ${cmText(lduFromMm(table.heightMm))} cm high · ${studs.studsWide} × ${studs.studsDeep} studs on the lattice`;
    const walls = `from the left wall ${lengthText(surface.minX - sheet.room.minX)}, from the back wall ${lengthText(surface.minZ - sheet.room.minZ)}`;
    return [
      ...[[details, walls], [details], [name]].flatMap((lines) =>
        this.insideSpots(box, lines, TABLE_TEXT_INSET_MM, BOTTOM_FIRST),
      ),
      ...this.outsideSpots(box, name),
    ];
  }

  private insideSpots(
    box: Box,
    lines: ReadonlyArray<string>,
    inset: number,
    ends: ReadonlyArray<BlockEnd>,
  ): LabelSpot[] {
    const along = TextFrame.alongLongSide(box);
    const { above, below } = this.bounds.textExtent(SMALL_HALO);
    const pitch = above + below;
    const block = (lines.length - 1) * pitch;
    return ends.map((end) => {
      const first = end === "top" ? inset + above : along.depth - inset - below - block;
      return {
        inside: box,
        items: lines.map((line, i) => along.text(inset, first + i * pitch, line, SMALL_HALO)),
      };
    });
  }

  private outsideSpots(box: Box, name: string): LabelSpot[] {
    const along = TextFrame.alongLongSide(box);
    const { above, below } = this.bounds.textExtent(SMALL_HALO);
    return BEFORE_FIRST.map((side) => ({
      inside: null,
      items: [along.text(0, side === "before" ? -below : along.depth + above, name, SMALL_HALO)],
    }));
  }

  private dimensionSpots(
    edge: TextFrame,
    label: string,
    sides: ReadonlyArray<EdgeSide>,
    window: Box | null,
  ): LabelSpot[] {
    const { above } = this.bounds.textExtent(SMALL_MIDDLE_HALO);
    const end = edge.length;
    const visible =
      window === null ? [0, end] : edge.visibleAlong(insetBox(window, PAINTS.dimension.strokeMm));
    if (visible === null) return [];
    const [from, to] = visible;
    const ends = [0, end].filter((along) => along >= from && along <= to);
    return sides.map((side) => {
      const line = side === "before" ? -TICK_MM : edge.depth + TICK_MM;
      const baseline = side === "before" ? line - LABEL_LIFT_MM : line + LABEL_LIFT_MM + above;
      return {
        inside: null,
        items: [
          edge.line("dimension", PAINTS.dimension, [from, line], [to, line]),
          ...ends.map((along) =>
            edge.line(
              "dimension",
              PAINTS.dimension,
              [along, line - TICK_MM],
              [along, line + TICK_MM],
            ),
          ),
          edge.text((from + to) / 2, baseline, label, SMALL_MIDDLE_HALO),
        ],
      };
    });
  }

  private tableNumberItems(sheet: PlanSheet, frame: DrawingFrame): DrawItem[] {
    return sheet.tables.flatMap((table, i): DrawItem[] => {
      if (!isFiniteRect(table.surface)) return [];
      const cx = frame.x((table.surface.minX + table.surface.maxX) / 2);
      const cz = frame.z((table.surface.minZ + table.surface.maxZ) / 2);
      return [
        {
          kind: "circle",
          role: "table-number",
          paint: PAINTS.tableNumber,
          center: [cx, cz],
          radius: TABLE_NUMBER_RADIUS_MM,
        },
        {
          kind: "text",
          role: "table-number",
          style: TABLE_NUMBER_TEXT,
          at: [cx, cz + this.typeface.capHeightMm(TEXT_MM) / 2],
          text: String(i + 1),
          turn: "none",
        },
      ];
    });
  }

  private numberItems(
    sheet: PlanSheet,
    frame: DrawingFrame,
    layers: ReadonlySet<SheetLayerId>,
  ): DrawItem[] {
    const footprints = drawnFootprints(sheet, frame, layers);
    const markers = markedOnce(footprints).map((entry) => ({
      ...entry,
      fits: this.markerFits(entry),
    }));
    const placer = new LabelPlacer(
      this.bounds,
      frame.extent,
      footprints.filter((footprint) => !this.markerFits(footprint)).map(({ box }) => box),
    );
    const placed = [
      ...markers.filter((marker) => marker.fits),
      ...markers.filter((marker) => !marker.fits),
    ].flatMap((marker) => {
      const centred = { inside: null, items: this.markerAt(marker.placement, marker.centre) };
      const apart = () =>
        this.besideSpots(marker, APART_MARKER_RINGS, (circle) => placer.apart(circle));
      return placer.placeOrForce(
        this.markerSpots(marker, marker.fits, placer),
        [
          { spots: apart(), leaders: "clear" },
          { spots: [centred], leaders: "clear" },
          { spots: apart(), leaders: "may pass under" },
        ],
        centred,
      );
    });
    return [
      ...placed.filter((item) => item.role === "leader"),
      ...placed.filter((item) => item.role !== "leader"),
    ];
  }

  private markerAt(placement: SheetPlacement, centre: Point): DrawItem[] {
    return [
      {
        kind: "circle",
        role: placement.flagged ? "number flagged" : "number",
        paint: placement.flagged ? PAINTS.numberFlagged : PAINTS.number,
        center: centre,
        radius: NUMBER_RADIUS_MM,
      },
      {
        kind: "text",
        role: "number",
        style: placement.flagged ? NUMBER_FLAGGED_TEXT : NUMBER_TEXT,
        at: [centre[0], centre[1] + this.typeface.capHeightMm(SMALL_MM) / 2],
        text: String(placement.number),
        turn: "none",
      },
    ];
  }

  private markerFits({ placement, box, centre }: NumberedPlacement): boolean {
    const [circle] = this.markerAt(placement, centre);
    const marker = circle === undefined ? null : this.bounds.boxOf(circle);
    return marker !== null && boxHolds(box, marker);
  }

  private *markerSpots(
    numbered: NumberedPlacement,
    fits: boolean,
    placer: LabelPlacer,
  ): Generator<LabelSpot> {
    if (fits) yield { inside: null, items: this.markerAt(numbered.placement, numbered.centre) };
    yield* this.besideSpots(numbered, MARKER_RINGS, (circle) => placer.free(circle, true));
  }

  private *besideSpots(
    { placement, box, centre }: NumberedPlacement,
    rings: number,
    open: (circle: Box | null) => boolean,
  ): Generator<LabelSpot> {
    const [circle] = this.markerAt(placement, centre);
    const marker = circle === undefined ? null : this.bounds.boxOf(circle);
    const radius = marker === null ? NUMBER_RADIUS_MM : marker.width / 2;
    const paint = placement.flagged ? PAINTS.leaderFlagged : PAINTS.leader;
    const badge = placement.flagged ? PAINTS.numberFlagged : PAINTS.number;
    for (let ring = 1; ring <= rings; ring++) {
      const reach = (ring + 1) * radius;
      for (const { side, ux, uy } of MARKER_DIRECTIONS) {
        const [ax, ay] = sideAnchor(box, side);
        const at: Point = [ax + ux * reach, ay + uy * reach];
        if (!open(this.bounds.circleBox(at, NUMBER_RADIUS_MM, badge))) continue;
        const beside = this.markerAt(placement, at);
        yield {
          inside: null,
          items: [
            {
              kind: "line",
              role: "leader",
              paint,
              from: [ax + ux * paint.strokeMm, ay + uy * paint.strokeMm],
              to: [at[0] - ux * radius, at[1] - uy * radius],
            },
            ...beside,
          ],
        };
      }
    }
  }
}
