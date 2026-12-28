import {
  ALONG_X,
  EDGE_AXIS,
  EDGE_FLOATS,
  EDGE_FROM,
  EDGE_LINE,
  EDGE_TO,
  freeTableEdges,
  isMarker,
  type LduRect,
  type OutlineRing,
} from "@brr/domain";
import { lduFromMm, mmFromLdu, STUD_LDU } from "@brr/math";
import { studGridSteps } from "./drawing-scale.ts";
import { inject, injectable } from "inversify";
import { cmText, latticeStudsText, lengthText } from "../edit/size-labels.ts";
import {
  LEGEND_GAP_EM,
  LEGEND_PAD_EM,
  LEGEND_ROW_EM,
  LEGEND_TITLE,
  LEGEND_SWATCH_HEIGHT_EM,
  LEGEND_SWATCH_WIDTH_EM,
  legendHeightEm,
  LEGEND_HEIGHT_LDU,
  legendWidthEm,
} from "../notes/legend-frame.ts";
import { TEXT_LINE_HEIGHT_EM } from "../notes/text-frame.ts";
import { mergedIssue, type PlacementIssue } from "../plan/issue-labels.ts";
import type { PlanSheet, SheetNote, SheetPlacement, SheetTable } from "../plan/plan-sheet.ts";
import { SHEET_TYPEFACE } from "../tokens.ts";
import { DrawBounds } from "./draw-bounds.ts";
import {
  IDENTITY,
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
  type TextItem,
} from "./draw-list.ts";
import {
  AISLE_PAINTS,
  FINE_MM,
  modelColourPaint,
  OBSTACLE_PAINTS,
  PAINTS,
  PAPER,
  SMALL_MM,
  textStyle,
} from "./sheet-paints.ts";
import { contains, LabelPlacer, TextFrame, type LabelSpot } from "./sheet-labels.ts";
import { wrappedName } from "./sheet-names.ts";
import { SheetType } from "./sheet-type.ts";
import { textLines, type ISheetTypeface } from "./sheet-typeface.ts";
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

interface SheetLayer {
  readonly id: SheetLayerId;
  readonly items: ReadonlyArray<DrawItem>;
}

export type LeftOffReason = "too-big" | "no-clear-spot";

export interface LeftOffNote {
  readonly kind: SheetNote["kind"];
  readonly text: string;
  readonly reason: LeftOffReason;
}

export interface SheetDrawing {
  readonly denominator: number;
  readonly extent: Box;
  readonly layers: ReadonlyArray<SheetLayer>;
  readonly leftOff: ReadonlyArray<LeftOffNote>;
}

interface SheetLabels {
  readonly notes: ReadonlyArray<TextItem>;
  readonly leftOff: ReadonlyArray<LeftOffNote>;
  readonly dimensions: ReadonlyArray<DrawItem>;
  readonly legends: ReadonlyArray<Box>;
}

interface WrittenNote {
  readonly note: SheetNote;
  readonly wording: string;
  readonly lines: ReadonlyArray<TextItem> | null;
  readonly reason: LeftOffReason;
}

interface NoteReach {
  readonly across: (dx: number) => boolean;
  readonly down: (dy: number) => boolean;
}

export interface DrawingOptions {
  readonly type: SheetType;
  readonly heights: TableHeights | null;
  readonly crop: LduRect | null;
}

const ACTUAL_DRAWING: DrawingOptions = {
  type: SheetType.ACTUAL,
  heights: null,
  crop: null,
};

export type TileLabeller = (window: Box) => ReadonlyArray<DrawItem>;

export interface IPlanDrawing {
  draw(
    sheet: PlanSheet,
    denominator: number,
    layers: ReadonlySet<SheetLayerId>,
    options?: DrawingOptions,
  ): SheetDrawing;
  extents(
    sheet: PlanSheet,
    layers: ReadonlySet<SheetLayerId>,
    options?: DrawingOptions,
  ): (denominator: number) => Box;
  labeller(
    sheet: PlanSheet,
    denominator: number,
    layers: ReadonlySet<SheetLayerId>,
    options?: DrawingOptions,
  ): TileLabeller;
  layersOf(sheet: PlanSheet, crop?: LduRect | null): ReadonlyArray<SheetLayerId>;
}

const DIMENSION_BAND_MM = 18;
const PLAIN_BAND_MM = 4;
const TICK_MM = 2;
const LABEL_LIFT_MM = 1;
const TABLE_TEXT_INSET_MM = 2;
const VENUE_TEXT_INSET_MM = 1;
const NUMBER_RADIUS_MM = 3.5;
const NUMBER_TEXT_MM = SMALL_MM;
const HATCH_SPACING_MM = 4;
const NAME_LINES = 3;
const NAME_SIZES_MM: ReadonlyArray<number> = [SMALL_MM, FINE_MM];
const NAME_INSET_MM = 1;
const TABLE_LABEL_SCAN_STEPS = 32;
const TABLE_LABEL_SPOTS = 3;

type BlockEnd = "top" | "bottom";
type EdgeSide = "before" | "after";
const TOP_FIRST: ReadonlyArray<BlockEnd> = ["top", "bottom"];
const BOTTOM_FIRST: ReadonlyArray<BlockEnd> = ["bottom", "top"];
const BEFORE_FIRST: ReadonlyArray<EdgeSide> = ["before", "after"];
const AFTER_FIRST: ReadonlyArray<EdgeSide> = ["after", "before"];
const TABLE_NUMBER_RADIUS_MM = 6;
const TABLE_NUMBER_TEXT_MM = 5;
const SMALLEST_TABLE_NUMBER = 0.3;
const ZONE_FILL_OPACITY = 0.18;
const ZONE_STROKE_MM = 0.4;
const HALF_CAP = 0.3;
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

function swatchPaint(color: string): Paint {
  return { ...notePaint(color, true), fillOpacity: 1 };
}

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

function outerWalls(rooms: ReadonlyArray<LduRect>, cornerLdu: number): ReadonlyArray<OutlineRing> {
  const edges = freeTableEdges(rooms, []);
  return Array.from({ length: edges.length / EDGE_FLOATS }, (_, edge): OutlineRing => {
    const at = edge * EDGE_FLOATS;
    const line = edges[at + EDGE_LINE] ?? Number.NaN;
    const from = (edges[at + EDGE_FROM] ?? Number.NaN) - cornerLdu;
    const to = (edges[at + EDGE_TO] ?? Number.NaN) + cornerLdu;
    return edges[at + EDGE_AXIS] === ALONG_X
      ? [
          [from, line],
          [to, line],
        ]
      : [
          [line, from],
          [line, to],
        ];
  });
}

function drawnRooms(sheet: PlanSheet): ReadonlyArray<LduRect> {
  const rooms = sheet.rooms.filter(isFiniteRect);
  return (rooms.length > 0 ? rooms : [sheet.room]).filter(isFiniteRect);
}

function roomShown(sheet: PlanSheet, crop: LduRect | null): boolean {
  const rooms = drawnRooms(sheet);
  if (crop === null || !isFiniteRect(crop)) return rooms.length > 0;
  return outerWalls(rooms, 0).some((wall) => rectsTouch(ringsBounds([wall]), crop));
}

function rectsTouch(a: LduRect, b: LduRect): boolean {
  return a.minX <= b.maxX && b.minX <= a.maxX && a.minZ <= b.maxZ && b.minZ <= a.maxZ;
}

function sheetBounds(sheet: PlanSheet): LduRect {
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

function rectInside(outer: LduRect, inner: LduRect): boolean {
  return (
    inner.minX >= outer.minX &&
    inner.minZ >= outer.minZ &&
    inner.maxX <= outer.maxX &&
    inner.maxZ <= outer.maxZ
  );
}

function within(value: number, from: number, span: number): boolean {
  return value >= from && value <= from + span;
}

function shiftInto(start: number, size: number, from: number, span: number): number | null {
  if (size > span) return null;
  if (start < from) return from - start;
  return Math.min(0, from + span - (start + size));
}

function noteShapes(note: SheetNote, frame: DrawingFrame): DrawItem[] {
  switch (note.kind) {
    case "zone":
      return [path("note zone", notePaint(note.color, true), frame.localRings([note.outline]))];
    case "text":
    case "legend":
      return [];
    case "ruler": {
      const [from, to] = frame.localRings([[note.from, note.to]])[0] ?? [];
      return from && to
        ? [{ kind: "line", role: "note ruler", paint: notePaint(note.color, false), from, to }]
        : [];
    }
    default: {
      const unhandled: never = note;
      throw new Error(`unhandled sheet note ${String(unhandled)}`);
    }
  }
}

function shifted(lines: ReadonlyArray<TextItem>, dx: number, dy: number): TextItem[] {
  return lines.map((line) => ({ ...line, at: [line.at[0] + dx, line.at[1] + dy] }));
}

function noteLines(note: SheetNote, frame: DrawingFrame, bounds: DrawBounds): TextItem[] {
  switch (note.kind) {
    case "zone": {
      if (note.textElsewhere) return [];
      const shown = frame.shownPart(ringsBounds([note.outline]));
      return [
        {
          kind: "text",
          role: "note zone-name",
          style: frame.type.style(SMALL_MM, { anchor: "middle", halo: true }),
          at: [frame.x((shown.minX + shown.maxX) / 2), frame.z((shown.minZ + shown.maxZ) / 2)],
          text: note.owner === null ? note.name : `${note.name} · ${note.owner}`,
          turn: "none",
        },
      ];
    }
    case "text": {
      const sizeMm = Math.max(frame.type.smallMm, note.heightLdu * frame.mmPerLdu);
      const style = {
        ...textStyle(sizeMm, { anchor: "middle", halo: true }),
        color: rgb(note.color),
      };
      const { above, below } = bounds.textExtent(style);
      const lines = textLines(note.text);
      const pitch = TEXT_LINE_HEIGHT_EM * sizeMm;
      const first = (above - below - (lines.length - 1) * pitch) / 2;
      const x = frame.x(note.x);
      const y = frame.z(note.z);
      const upright = note.rot % QUARTER_TURNS_UPRIGHT === 0;
      return lines.map((line, i) => {
        const baseline = first + i * pitch;
        return {
          kind: "text",
          role: "note label",
          style,
          at: upright ? [x, y + baseline] : [x + baseline, y],
          text: line,
          turn: upright ? "none" : "counterclockwise",
        };
      });
    }
    case "legend":
      return [];
    case "ruler":
      if (note.textElsewhere) return [];
      return [
        {
          kind: "text",
          role: "note ruler-length",
          style: frame.type.style(SMALL_MM, { anchor: "middle", halo: true }),
          at: [
            frame.x((note.from[0] + note.to[0]) / 2),
            frame.z((note.from[1] + note.to[1]) / 2) - frame.type.mm(LABEL_LIFT_MM),
          ],
          text: note.length,
          turn: "none",
        },
      ];
    default: {
      const unhandled: never = note;
      throw new Error(`unhandled sheet note ${String(unhandled)}`);
    }
  }
}

export function legendOutline(note: Extract<SheetNote, { readonly kind: "legend" }>): OutlineRing {
  const height = LEGEND_HEIGHT_LDU;
  const right = note.x + legendWidthEm(note) * height;
  const bottom = note.z + legendHeightEm(note) * height;
  return [
    [note.x, note.z],
    [right, note.z],
    [right, bottom],
    [note.x, bottom],
  ];
}

export function noteBounds(note: SheetNote): LduRect {
  switch (note.kind) {
    case "zone":
      return ringsBounds([note.outline]);
    case "text":
      return ringsBounds([[[note.x, note.z]]]);
    case "legend":
      return ringsBounds([legendOutline(note)]);
    case "ruler":
      return ringsBounds([[note.from, note.to]]);
    default: {
      const unhandled: never = note;
      throw new Error(`unhandled sheet note ${String(unhandled)}`);
    }
  }
}

interface Framing {
  readonly bounds: LduRect;
  readonly crop: LduRect | null;
  readonly bandMm: number;
  readonly type: SheetType;
  readonly legends: boolean;
}

function framingOf(
  sheet: PlanSheet,
  layers: ReadonlySet<SheetLayerId>,
  options: DrawingOptions,
): Framing {
  const crop = options.crop !== null && isFiniteRect(options.crop) ? options.crop : null;
  return {
    bounds: crop ?? sheetBounds(sheet),
    crop,
    bandMm: bandFor(layers),
    type: options.type,
    legends: layers.has("notes"),
  };
}

function legendSize(type: SheetType, mmPerLdu: number): number {
  return Math.max(type.smallMm, LEGEND_HEIGHT_LDU * mmPerLdu);
}

class DrawingFrame {
  readonly mmPerLdu: number;
  readonly bounds: LduRect;
  readonly type: SheetType;
  readonly extent: Box;
  private readonly crop: LduRect | null;

  constructor(
    private readonly sheet: PlanSheet,
    framing: Framing,
    readonly denominator: number,
  ) {
    this.mmPerLdu = mmFromLdu(1) / denominator;
    this.type = framing.type;
    this.crop = framing.crop;
    this.bounds = framing.bounds;
    const band = framing.bandMm;
    let left = -band;
    let top = -band;
    let right = (this.bounds.maxX - this.bounds.minX) * this.mmPerLdu + band;
    let bottom = (this.bounds.maxZ - this.bounds.minZ) * this.mmPerLdu + band;
    if (framing.legends && framing.crop === null) {
      const size = legendSize(framing.type, this.mmPerLdu);
      for (const note of sheet.notes) {
        if (note.kind !== "legend" || note.textElsewhere) continue;
        const x = (note.x - this.bounds.minX) * this.mmPerLdu;
        const y = (note.z - this.bounds.minZ) * this.mmPerLdu;
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x + legendWidthEm(note) * size);
        bottom = Math.max(bottom, y + legendHeightEm(note) * size);
      }
    }
    this.extent = { x: left, y: top, width: right - left, height: bottom - top };
  }

  shows(rect: LduRect): boolean {
    return isFiniteRect(rect) && (this.crop === null || rectInside(this.crop, rect));
  }

  get localClip(): Box | null {
    return this.crop === null ? null : this.localBox(this.crop);
  }

  get noteShapeClip(): Box {
    return this.localBox(this.noteArea);
  }

  shownPart(rect: LduRect): LduRect {
    const area = this.noteArea;
    const part = {
      minX: Math.max(rect.minX, area.minX),
      minZ: Math.max(rect.minZ, area.minZ),
      maxX: Math.min(rect.maxX, area.maxX),
      maxZ: Math.min(rect.maxZ, area.maxZ),
    };
    return part.minX < part.maxX && part.minZ < part.maxZ ? part : rect;
  }

  private get noteArea(): LduRect {
    const { room } = this.sheet;
    return this.crop ?? (isFiniteRect(room) ? room : this.bounds);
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

function legendCard(
  note: Extract<SheetNote, { readonly kind: "legend" }>,
  frame: DrawingFrame,
): Box | null {
  if (note.textElsewhere) return null;
  const size = legendSize(frame.type, frame.mmPerLdu);
  const width = legendWidthEm(note) * size;
  const height = legendHeightEm(note) * size;
  const x = frame.x(note.x);
  const y = frame.z(note.z);
  const clip = frame.extent;
  const dx = shiftInto(x, width, clip.x, clip.width);
  const dy = shiftInto(y, height, clip.y, clip.height);
  return dx === null || dy === null ? null : { x: x + dx, y: y + dy, width, height };
}

function rectItem(role: string, paint: Paint, box: Box): DrawItem {
  return { kind: "rect", role, paint, box };
}

function path(role: string, paint: Paint, rings: ReadonlyArray<ReadonlyArray<Point>>): DrawItem {
  return { kind: "path", role, paint, rings, closed: true };
}

function byIssue<T>(placement: SheetPlacement, plain: T, error: T, warning: T): T {
  if (placement.issue === null) return plain;
  return placement.issue.severity === "error" ? error : warning;
}

function placementPaint(placement: SheetPlacement): Paint {
  switch (placement.segment) {
    case "model":
      return byIssue(placement, PAINTS.model, PAINTS.modelFlagged, PAINTS.modelWarned);
    case "track":
      return byIssue(placement, PAINTS.track, PAINTS.trackFlagged, PAINTS.trackWarned);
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

function trackBoxes(footprints: ReadonlyArray<NumberedPlacement>): Box[] {
  return footprints.flatMap(({ placement, box }) => (placement.segment === "track" ? [box] : []));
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
  const issue = run.reduce<PlacementIssue | null>(
    (all, { placement }) => mergedIssue(all, placement.issue),
    null,
  );
  return issue === marked.placement.issue
    ? marked
    : { ...marked, placement: { ...marked.placement, issue } };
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

function issueRole(placement: SheetPlacement): string {
  return byIssue(placement, "", " flagged", " warned");
}

function placementRole(placement: SheetPlacement): string {
  return `${placement.segment}${issueRole(placement)}`;
}

type Span = readonly [number, number];

function studGridAreas(
  sheet: PlanSheet,
  layers: ReadonlySet<SheetLayerId>,
): ReadonlyArray<LduRect> {
  const tables = layers.has("tables")
    ? sheet.tables.map((table) => table.surface).filter(isFiniteRect)
    : [];
  const models = layers.has("models")
    ? sheet.placements
        .filter((placement) => placement.segment === "model" && drawableRings(placement.rings))
        .map((placement) => ringsBounds(placement.rings))
    : [];
  return [...tables, ...models];
}

export function drawsStudGrid(sheet: PlanSheet, layers: ReadonlySet<SheetLayerId>): boolean {
  return studGridAreas(sheet, layers).length > 0;
}

const GRID_CARRIERS: ReadonlyArray<SheetLayerId> = ["models", "roadway", "tables"];
const xSpan = (area: LduRect): Span => [area.minX, area.maxX];
const zSpan = (area: LduRect): Span => [area.minZ, area.maxZ];

function gridSpans(
  areas: ReadonlyArray<LduRect>,
  stepLdu: number,
  along: (area: LduRect) => Span,
  across: (area: LduRect) => Span,
): Map<number, Span[]> {
  const lines = new Map<number, Span[]>();
  for (const area of areas) {
    const [low, high] = across(area);
    const span = along(area);
    if (!(span[0] < span[1])) continue;
    for (let k = Math.floor(low / stepLdu) + 1; k * stepLdu < high; k++) {
      const spans = lines.get(k);
      if (spans) spans.push(span);
      else lines.set(k, [span]);
    }
  }
  for (const [k, spans] of lines) {
    const sorted = spans.toSorted((a, b) => a[0] - b[0]);
    const merged: Span[] = [];
    for (const span of sorted) {
      const last = merged.at(-1);
      if (last && span[0] <= last[1])
        merged[merged.length - 1] = [last[0], Math.max(last[1], span[1])];
      else merged.push(span);
    }
    lines.set(k, merged);
  }
  return lines;
}

function studGridItems(
  sheet: PlanSheet,
  frame: DrawingFrame,
  layers: ReadonlySet<SheetLayerId>,
): DrawItem[] {
  const areas = studGridAreas(sheet, layers);
  const steps = studGridSteps(frame.denominator);
  if (areas.length === 0 || steps === null) return [];
  const { minor, major } = steps;
  const step = minor * STUD_LDU;
  const majorEvery = major / minor;
  const { originX, originZ } = sheet;
  const axes = [
    {
      lines: gridSpans(areas, step, zSpan, xSpan),
      ends: (at: number, from: number, to: number): readonly [Point, Point] => [
        [at - originX, from - originZ],
        [at - originX, to - originZ],
      ],
    },
    {
      lines: gridSpans(areas, step, xSpan, zSpan),
      ends: (at: number, from: number, to: number): readonly [Point, Point] => [
        [from - originX, at - originZ],
        [to - originX, at - originZ],
      ],
    },
  ];
  return axes.flatMap(({ lines, ends }) =>
    [...lines].flatMap(([k, spans]) =>
      spans.map(([from, to]): DrawItem => {
        const [start, end] = ends(k * step, from, to);
        return {
          kind: "line",
          role: "stud grid",
          paint: k % majorEvery === 0 ? PAINTS.studGridMajor : PAINTS.studGrid,
          from: start,
          to: end,
        };
      }),
    ),
  );
}

function broughtTableLines(
  name: string,
  builder: string,
  size: string,
  walls: string,
): ReadonlyArray<ReadonlyArray<string>> {
  const brought = `brought by ${builder}`;
  return [
    [`${name} · ${brought} · ${size}`, walls],
    [`${name} · ${size}`, brought],
    [name, brought],
  ];
}

@injectable()
export class PlanDrawing implements IPlanDrawing {
  private readonly bounds: DrawBounds;

  constructor(@inject(SHEET_TYPEFACE) private readonly typeface: ISheetTypeface) {
    this.bounds = new DrawBounds(typeface);
  }

  extents(
    sheet: PlanSheet,
    layers: ReadonlySet<SheetLayerId>,
    options: DrawingOptions = ACTUAL_DRAWING,
  ): (denominator: number) => Box {
    const framing = framingOf(sheet, layers, options);
    return (denominator) => new DrawingFrame(sheet, framing, denominator).extent;
  }

  layersOf(sheet: PlanSheet, crop: LduRect | null = null): ReadonlyArray<SheetLayerId> {
    const placed = sheet.placements.filter((placement) => drawableRings(placement.rings));
    const aisles = sheet.aisles.some((aisle) => isFiniteRect(aisle.rect));
    const obstacles = sheet.obstacles.some((obstacle) => isFiniteRect(obstacle.rect));
    const present: Readonly<Record<SheetLayerId, boolean>> = {
      room: roomShown(sheet, crop),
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
    options: DrawingOptions = ACTUAL_DRAWING,
  ): SheetDrawing {
    const frame = new DrawingFrame(sheet, framingOf(sheet, layers, options), denominator);
    const markers = layers.has("numbers") ? this.numberItems(sheet, frame, layers) : [];
    const labels = this.sheetLabels(sheet, frame, layers, markers);
    const drawn: SheetLayer[] = [];
    const gridLayer = GRID_CARRIERS.find((id) => layers.has(id));
    for (const id of SHEET_LAYER_IDS) {
      if (!layers.has(id)) continue;
      const layered = this.layerItems(id, sheet, frame, options.heights, markers, labels);
      const items =
        id === gridLayer ? [...layered, ...studGridItems(sheet, frame, layers)] : layered;
      if (items.length === 0) continue;
      drawn.push({
        id,
        items: [
          GEOMETRY_LAYERS.has(id)
            ? group(`layer-${id}`, items, frame.lduTransform, frame.localClip)
            : group(`layer-${id}`, items),
        ],
      });
    }
    return { denominator, extent: frame.extent, layers: drawn, leftOff: labels.leftOff };
  }

  labeller(
    sheet: PlanSheet,
    denominator: number,
    layers: ReadonlySet<SheetLayerId>,
    options: DrawingOptions = ACTUAL_DRAWING,
  ): TileLabeller {
    if (!layers.has("dimensions")) return () => [];
    const frame = new DrawingFrame(sheet, framingOf(sheet, layers, options), denominator);
    const markers = layers.has("numbers") ? this.numberItems(sheet, frame, layers) : [];
    const keptClear = [
      ...this.badgeBoxes(sheet, frame, layers, markers),
      ...this.legendBoxes(sheet, frame, layers),
      ...this.boxesOf(this.sheetLabels(sheet, frame, layers, markers).notes),
    ];
    return (window) => {
      const near = keptClear.filter((box) => boxesOverlap(box, window));
      const items = this.dimensionItems(sheet, frame, layers, near, window);
      return items.length === 0 ? [] : [group("layer-dimensions", items)];
    };
  }

  private layerItems(
    id: SheetLayerId,
    sheet: PlanSheet,
    frame: DrawingFrame,
    heights: TableHeights | null,
    markers: ReadonlyArray<DrawItem>,
    labels: SheetLabels,
  ): DrawItem[] {
    switch (id) {
      case "room":
        return this.roomItems(sheet, frame);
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
        return this.modelItems(sheet, frame);
      case "track":
        return this.placementItems(sheet, frame, "track");
      case "ramps":
        return sheet.ramps
          .filter(drawableRings)
          .map((ramp) => path("ramp", PAINTS.ramp, frame.localRings(ramp)));
      case "notes":
        return this.noteItems(sheet.notes, frame, labels.notes);
      case "dimensions":
        return [...labels.dimensions];
      case "numbers":
        return [...markers];
      case "table-numbers":
        return this.tableNumberItems(sheet, frame, labels.legends);
      default: {
        const unhandled: never = id;
        throw new Error(`unhandled sheet layer ${String(unhandled)}`);
      }
    }
  }

  private roomItems(sheet: PlanSheet, frame: DrawingFrame): DrawItem[] {
    const [first, ...more] = drawnRooms(sheet);
    if (first === undefined) return [];
    if (more.length === 0) return [rectItem("room", PAINTS.room, frame.localBox(first))];
    const walls = outerWalls([first, ...more], PAINTS.room.strokeMm / 2 / frame.mmPerLdu);
    return [
      {
        kind: "path",
        role: "room",
        paint: PAINTS.room,
        rings: frame.localRings(walls),
        closed: false,
      },
    ];
  }

  private modelItems(sheet: PlanSheet, frame: DrawingFrame): DrawItem[] {
    return sheet.placements
      .filter((placement) => placement.segment === "model" && drawableRings(placement.rings))
      .flatMap((placement) => [
        ...placement.colours.map((patch) => ({
          top: patch.top,
          item: path("colour", modelColourPaint(patch), frame.localRings(patch.rings)),
        })),
        {
          top: placement.colours.reduce((top, patch) => Math.max(top, patch.top), placement.top),
          item: path(
            placementRole(placement),
            placementPaint(placement),
            frame.localRings(placement.rings),
          ),
        },
      ])
      .toSorted((a, b) => a.top - b.top)
      .map(({ item }) => item);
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

  private legendItems(
    note: Extract<SheetNote, { readonly kind: "legend" }>,
    frame: DrawingFrame,
  ): DrawItem[] {
    const card = legendCard(note, frame);
    if (card === null) return [];
    const size = legendSize(frame.type, frame.mmPerLdu);
    const left = card.x;
    const top = card.y;
    const pad = LEGEND_PAD_EM * size;
    const row = LEGEND_ROW_EM * size;
    const titleRows = note.title === undefined ? 0 : 1;
    const body = textStyle(size);
    const items: DrawItem[] = [
      rectItem("note legend", PAINTS.number, {
        x: left,
        y: top,
        width: legendWidthEm(note) * size,
        height: legendHeightEm(note) * size,
      }),
    ];
    const line = (x: number, middle: number, text: string, bold: boolean): TextItem => ({
      kind: "text",
      role: "note legend",
      style: bold ? textStyle(size, { bold: true }) : body,
      at: [x, middle + size * HALF_CAP],
      text,
      turn: "none",
    });
    if (note.title !== undefined)
      items.push(line(left + pad, top + pad + row / 2, note.title, true));
    note.entries.forEach((entry, i) => {
      const middle = top + pad + (titleRows + i + 0.5) * row;
      const swatchHeight = LEGEND_SWATCH_HEIGHT_EM * size;
      items.push(
        rectItem("note legend-swatch", swatchPaint(entry.color), {
          x: left + pad,
          y: middle - swatchHeight / 2,
          width: LEGEND_SWATCH_WIDTH_EM * size,
          height: swatchHeight,
        }),
        line(
          left + pad + (LEGEND_SWATCH_WIDTH_EM + LEGEND_GAP_EM) * size,
          middle,
          entry.label,
          false,
        ),
      );
    });
    return items;
  }

  private legendBoxes(
    sheet: PlanSheet,
    frame: DrawingFrame,
    layers: ReadonlySet<SheetLayerId>,
  ): Box[] {
    if (!layers.has("notes")) return [];
    return sheet.notes.flatMap((note) =>
      note.kind === "legend" ? this.boxesOf(this.legendItems(note, frame).slice(0, 1)) : [],
    );
  }

  private noteItems(
    notes: ReadonlyArray<SheetNote>,
    frame: DrawingFrame,
    texts: ReadonlyArray<TextItem>,
  ): DrawItem[] {
    const shapes = notes.flatMap((note) => noteShapes(note, frame));
    const legends = notes.flatMap((note) =>
      note.kind === "legend" ? this.legendItems(note, frame) : [],
    );
    return [
      ...(shapes.length > 0
        ? [group("note-shapes", shapes, frame.lduTransform, frame.noteShapeClip)]
        : []),
      ...(legends.length > 0 ? [group("note-legends", legends, IDENTITY, frame.extent)] : []),
      ...(texts.length > 0 ? [group("note-texts", texts, IDENTITY, frame.extent)] : []),
    ];
  }

  private fittedNotes(notes: ReadonlyArray<SheetNote>, frame: DrawingFrame): WrittenNote[] {
    return notes.flatMap((note) => {
      const lines = noteLines(note, frame, this.bounds);
      const wording = lines.map((line) => line.text).join(" ");
      return lines.length === 0
        ? []
        : [{ note, wording, lines: this.fittedText(lines, frame), reason: "too-big" }];
    });
  }

  private sheetLabels(
    sheet: PlanSheet,
    frame: DrawingFrame,
    layers: ReadonlySet<SheetLayerId>,
    markers: ReadonlyArray<DrawItem>,
  ): SheetLabels {
    const fitted = layers.has("notes") ? this.fittedNotes(sheet.notes, frame) : [];
    const legends = this.legendBoxes(sheet, frame, layers);
    const badges = this.badgeBoxes(
      sheet,
      frame,
      layers,
      markers.filter((item) => item.kind !== "line"),
    );
    const dimensions = layers.has("dimensions")
      ? this.dimensionItems(
          sheet,
          frame,
          layers,
          [...this.badgeBoxes(sheet, frame, layers, markers), ...legends],
          null,
          this.boxesOf(fitted.flatMap((note) => note.lines ?? [])),
        )
      : [];
    const taken = [...this.boxesOf(dimensions), ...legends];
    const clearedOf = (
      note: WrittenNote,
      claims: ReadonlyArray<Box>,
      moves: "any" | "straight",
    ): ReadonlyArray<TextItem> | null =>
      note.lines === null
        ? null
        : this.clearedText(
            note.lines,
            claims,
            frame,
            this.staysBy(note.note, note.lines, frame),
            moves,
          );
    const clearedLabel = (note: WrittenNote): ReadonlyArray<TextItem> | null =>
      clearedOf(note, [...taken, ...badges], "straight") ?? clearedOf(note, taken, "any");
    const labels = this.boxesOf(
      fitted.flatMap((note) => (note.note.kind === "text" ? (clearedLabel(note) ?? []) : [])),
    );
    const written = fitted.map((note): WrittenNote => {
      if (note.lines === null) return note;
      const cleared =
        note.note.kind === "text"
          ? clearedLabel(note)
          : (clearedOf(note, [...taken, ...labels, ...badges], "straight") ??
            clearedOf(note, [...taken, ...labels], "straight") ??
            clearedOf(note, taken, "any"));
      return cleared === null
        ? { ...note, lines: null, reason: "no-clear-spot" }
        : { ...note, lines: cleared };
    });
    const legendsLeftOff = (layers.has("notes") ? sheet.notes : []).flatMap((note): LeftOffNote[] =>
      note.kind === "legend" && !note.textElsewhere && legendCard(note, frame) === null
        ? [{ kind: "legend", text: note.title ?? LEGEND_TITLE, reason: "too-big" }]
        : [],
    );
    return {
      notes: written.flatMap((note) => note.lines ?? []),
      leftOff: [
        ...written.flatMap(({ note, wording, lines, reason }) =>
          lines === null ? [{ kind: note.kind, text: wording, reason }] : [],
        ),
        ...legendsLeftOff,
      ],
      dimensions,
      legends,
    };
  }

  private staysBy(
    note: SheetNote,
    unmoved: ReadonlyArray<TextItem>,
    frame: DrawingFrame,
  ): NoteReach {
    if (note.kind === "zone") {
      const zone = frame.box(noteBounds(note));
      return {
        across: (dx) => unmoved.every(({ at: [x] }) => within(x + dx, zone.x, zone.width)),
        down: (dy) => unmoved.every(({ at: [, y] }) => within(y + dy, zone.y, zone.height)),
      };
    }
    const where = this.boxOfLines(unmoved);
    return {
      across: (dx) => where === null || Math.abs(dx) < where.width,
      down: (dy) => where === null || Math.abs(dy) < where.height,
    };
  }

  private boxOfLines(lines: ReadonlyArray<TextItem>): Box | null {
    return this.bounds.boxOf(group("lines", lines));
  }

  private clearedText(
    lines: ReadonlyArray<TextItem>,
    taken: ReadonlyArray<Box>,
    frame: DrawingFrame,
    reach: NoteReach,
    straightness: "any" | "straight",
  ): ReadonlyArray<TextItem> | null {
    const box = this.boxOfLines(lines);
    if (box === null || !taken.some((claim) => boxesOverlap(claim, box))) return lines;
    const clip = frame.extent;
    const across = [
      0,
      ...taken.flatMap((claim) => [claim.x - (box.x + box.width), claim.x + claim.width - box.x]),
    ];
    const down = [
      0,
      ...taken.flatMap((claim) => [claim.y - (box.y + box.height), claim.y + claim.height - box.y]),
    ];
    const nearbyDown = down.filter(reach.down);
    const nearbyAcross = across.filter(reach.across);
    const candidates =
      straightness === "straight"
        ? [...nearbyDown.map((dy): Point => [0, dy]), ...nearbyAcross.map((dx): Point => [dx, 0])]
        : nearbyAcross.flatMap((dx) => nearbyDown.map((dy): Point => [dx, dy]));
    const moves = candidates.toSorted(
      ([ax, ay], [bx, by]) => Math.abs(ax) + Math.abs(ay) - (Math.abs(bx) + Math.abs(by)),
    );
    for (const [dx, dy] of moves) {
      const moved = { ...box, x: box.x + dx, y: box.y + dy };
      if (!contains(clip, moved)) continue;
      if (taken.some((claim) => boxesOverlap(claim, moved))) continue;
      return shifted(lines, dx, dy);
    }
    return null;
  }

  private fittedText(
    lines: ReadonlyArray<TextItem>,
    frame: DrawingFrame,
  ): ReadonlyArray<TextItem> | null {
    const clip = frame.extent;
    const box = this.boxOfLines(lines);
    if (box === null) return lines;
    const dx = shiftInto(box.x, box.width, clip.x, clip.width);
    const dy = shiftInto(box.y, box.height, clip.y, clip.height);
    if (dx === null || dy === null) return null;
    return shifted(lines, dx, dy);
  }

  private dimensionItems(
    sheet: PlanSheet,
    frame: DrawingFrame,
    layers: ReadonlySet<SheetLayerId>,
    keptClear: ReadonlyArray<Box>,
    window: Box | null = null,
    yielding: ReadonlyArray<Box> = [],
  ): DrawItem[] {
    const placer = new LabelPlacer(this.bounds, window ?? frame.extent, keptClear, yielding);
    const items: DrawItem[] = [];
    const add = (spots: ReadonlyArray<LabelSpot>): void => {
      items.push(...placer.place(spots));
    };
    const addOverYielding = (spots: ReadonlyArray<LabelSpot>): void => {
      items.push(...placer.placeOverYielding(spots));
    };
    const shown = (box: Box): Box | null => (window === null ? box : boxIntersection(box, window));
    const venueInset = frame.type.mm(VENUE_TEXT_INSET_MM);
    const tables = sheet.tables.filter((table) => frame.shows(table.surface));
    const tableBoxes = tables.map(({ surface }) => frame.box(surface));
    const track = trackBoxes(drawnFootprints(sheet, frame, layers));
    const offOtherTables = (own: number): ((spot: LabelSpot) => boolean) => {
      const others = tableBoxes
        .filter((_, other) => other !== own)
        .map((other) => insetBox(other, PAINTS.dimension.strokeMm));
      return (spot) => this.offEvery(spot, others);
    };
    for (const [at, table] of tables.entries()) {
      const box = shown(frame.box(table.surface));
      if (box === null) continue;
      const spots = this.tableSpots(sheet, table, box, frame, track);
      add(spots.filter((spot) => spot.inside !== null || offOtherTables(at)(spot)));
    }
    for (const { rect, name, side } of sheet.aisles) {
      const box = frame.shows(rect) ? shown(frame.box(rect)) : null;
      if (box === null) continue;
      add(this.insideSpots(frame, box, [`${name} · ${side}`], venueInset, TOP_FIRST));
    }
    for (const { rect, name } of sheet.obstacles) {
      const box = frame.shows(rect) ? shown(frame.box(rect)) : null;
      if (box === null) continue;
      add([
        ...this.insideSpots(frame, box, [name], venueInset, TOP_FIRST),
        ...this.outsideSpots(frame, box, name),
      ]);
    }
    const { room } = sheet;
    if (frame.shows(room)) {
      const box = frame.box(room);
      const across = `room ${lengthText(room.maxX - room.minX)}`;
      const down = `room ${lengthText(room.maxZ - room.minZ)}`;
      add(this.dimensionSpots(frame, TextFrame.flat(box), across, AFTER_FIRST, window));
      add(this.dimensionSpots(frame, TextFrame.turned(box), down, AFTER_FIRST, window));
    }
    for (const [at, { surface }] of tables.entries()) {
      const box = tableBoxes[at] ?? frame.box(surface);
      const edges = [
        [TextFrame.flat(box), surface.maxX - surface.minX],
        [TextFrame.turned(box), surface.maxZ - surface.minZ],
      ] as const;
      for (const [edge, ldu] of edges) {
        const [full = [], short = []] = [lengthText(ldu), `${cmText(ldu)} cm`].map((label) =>
          this.offTrackFirst(
            this.dimensionSpots(frame, edge, label, BEFORE_FIRST, window).filter(
              offOtherTables(at),
            ),
            track,
          ),
        );
        const fullFits = full.some((spot) => this.labelWithin(spot, edge.length));
        addOverYielding(fullFits ? [...full, ...short] : [...short, ...full]);
      }
    }
    return items;
  }

  private offTrackFirst(
    spots: ReadonlyArray<LabelSpot>,
    track: ReadonlyArray<Box>,
  ): ReadonlyArray<LabelSpot> {
    const clear = spots.filter((spot) =>
      this.offEvery({ ...spot, items: spot.items.filter((item) => item.kind === "text") }, track),
    );
    return [...clear, ...spots.filter((spot) => !clear.includes(spot))];
  }

  private offEvery(spot: LabelSpot, taken: ReadonlyArray<Box>): boolean {
    return this.boxesOf(spot.items).every(
      (drawn) => !taken.some((other) => boxesOverlap(drawn, other)),
    );
  }

  private labelWithin(spot: LabelSpot, length: number): boolean {
    return this.boxesOf(spot.items.filter((item) => item.kind === "text")).every(
      (label) => Math.max(label.width, label.height) <= length,
    );
  }

  private badgeBoxes(
    sheet: PlanSheet,
    frame: DrawingFrame,
    layers: ReadonlySet<SheetLayerId>,
    markers: ReadonlyArray<DrawItem>,
  ): ReadonlyArray<Box> {
    return this.boxesOf([
      ...markers,
      ...(layers.has("table-numbers")
        ? this.tableNumberItems(sheet, frame, this.legendBoxes(sheet, frame, layers))
        : []),
    ]);
  }

  private boxesOf(items: ReadonlyArray<DrawItem>): Box[] {
    return items.flatMap((item) => this.bounds.boxOf(item) ?? []);
  }

  private tableSpots(
    sheet: PlanSheet,
    table: SheetTable,
    box: Box,
    frame: DrawingFrame,
    track: ReadonlyArray<Box>,
  ): LabelSpot[] {
    const { surface, studs, name, broughtBy } = table;
    const inset = frame.type.mm(TABLE_TEXT_INSET_MM);
    const size = `${cmText(lduFromMm(table.heightMm))} cm high · ${latticeStudsText(studs)}`;
    const details = `${name} · ${size}`;
    const walls = `from the left wall ${lengthText(surface.minX - sheet.room.minX)}, from the back wall ${lengthText(surface.minZ - sheet.room.minZ)}`;
    const laid = track.filter((piece) => boxesOverlap(piece, box));
    return [
      ...[
        ...(broughtBy === undefined ? [] : broughtTableLines(name, broughtBy, size, walls)),
        [details, walls],
        [details],
        [name],
      ].flatMap((lines) => {
        const ends = this.insideSpots(frame, box, lines, inset, BOTTOM_FIRST);
        const clear = ends.filter((end) => this.offEvery(end, laid));
        if (clear[0] === ends[0]) return ends;
        const moved = this.clearSpots(frame, box, lines, inset, laid);
        return [...clear, ...moved, ...ends.filter((end) => !clear.includes(end))];
      }),
      ...this.outsideSpots(frame, box, name),
    ];
  }

  private insideSpots(
    frame: DrawingFrame,
    box: Box,
    lines: ReadonlyArray<string>,
    inset: number,
    ends: ReadonlyArray<BlockEnd>,
  ): LabelSpot[] {
    const block = this.insideBlock(frame, box, lines, inset);
    return ends.map((end) => block.at(end === "top" ? block.top : block.bottom));
  }

  private clearSpots(
    frame: DrawingFrame,
    box: Box,
    lines: ReadonlyArray<string>,
    inset: number,
    laid: ReadonlyArray<Box>,
  ): LabelSpot[] {
    const block = this.insideBlock(frame, box, lines, inset);
    const usual = this.boxesOf(block.at(block.bottom).items);
    const [fromX, fromY] = block.along.point(0, 0);
    const stride = (span: number): number => Math.max(block.pitch, span / TABLE_LABEL_SCAN_STEPS);
    const up = stride(block.bottom - block.top);
    const across = stride(block.along.length);
    const found: { readonly rise: number; readonly shift: number }[] = [];
    for (let rise = 0; block.bottom - rise >= block.top; rise += up) {
      for (let shift = 0; shift < block.along.length; shift += across) {
        const [x, y] = block.along.point(shift, -rise);
        const drawn = usual.map((line) => ({
          ...line,
          x: line.x + x - fromX,
          y: line.y + y - fromY,
        }));
        if (!drawn.every((line) => contains(box, line))) break;
        if (drawn.every((line) => !laid.some((piece) => boxesOverlap(line, piece)))) {
          found.push({ rise, shift });
          break;
        }
      }
    }
    return found
      .toSorted((a, b) => Math.hypot(a.rise, a.shift) - Math.hypot(b.rise, b.shift))
      .slice(0, TABLE_LABEL_SPOTS)
      .map(({ rise, shift }) => block.at(block.bottom - rise, shift));
  }

  private insideBlock(
    frame: DrawingFrame,
    box: Box,
    lines: ReadonlyArray<string>,
    inset: number,
  ): {
    readonly top: number;
    readonly bottom: number;
    readonly pitch: number;
    readonly along: TextFrame;
    readonly at: (first: number, shift?: number) => LabelSpot;
  } {
    const style = frame.type.style(SMALL_MM, { halo: true });
    const along = TextFrame.alongLongSide(box);
    const { above, below } = this.bounds.textExtent(style);
    const pitch = above + below;
    return {
      top: inset + above,
      bottom: along.depth - inset - below - (lines.length - 1) * pitch,
      pitch,
      along,
      at: (first, shift = 0) => ({
        inside: box,
        items: lines.map((line, i) => along.text(inset + shift, first + i * pitch, line, style)),
      }),
    };
  }

  private outsideSpots(frame: DrawingFrame, box: Box, name: string): LabelSpot[] {
    const style = frame.type.style(SMALL_MM, { halo: true });
    const along = TextFrame.alongLongSide(box);
    const { above, below } = this.bounds.textExtent(style);
    return BEFORE_FIRST.map((side) => ({
      inside: null,
      items: [along.text(0, side === "before" ? -below : along.depth + above, name, style)],
    }));
  }

  private dimensionSpots(
    frame: DrawingFrame,
    edge: TextFrame,
    label: string,
    sides: ReadonlyArray<EdgeSide>,
    window: Box | null,
  ): LabelSpot[] {
    const style = frame.type.style(SMALL_MM, { anchor: "middle", halo: true });
    const tick = frame.type.mm(TICK_MM);
    const lift = frame.type.mm(LABEL_LIFT_MM);
    const { above } = this.bounds.textExtent(style);
    const end = edge.length;
    const visible =
      window === null ? [0, end] : edge.visibleAlong(insetBox(window, PAINTS.dimension.strokeMm));
    if (visible === null) return [];
    const [from, to] = visible;
    const ends = [0, end].filter((along) => along >= from && along <= to);
    return sides.map((side) => {
      const line = side === "before" ? -tick : edge.depth + tick;
      const baseline = side === "before" ? line - lift : line + lift + above;
      return {
        inside: null,
        items: [
          edge.line("dimension", PAINTS.dimension, [from, line], [to, line]),
          ...ends.map((along) =>
            edge.line("dimension", PAINTS.dimension, [along, line - tick], [along, line + tick]),
          ),
          edge.text((from + to) / 2, baseline, label, style),
        ],
      };
    });
  }

  private tableNumberItems(
    sheet: PlanSheet,
    frame: DrawingFrame,
    legends: ReadonlyArray<Box>,
  ): DrawItem[] {
    const largestMm = frame.type.mm(TABLE_NUMBER_RADIUS_MM);
    const smallestMm = largestMm * SMALLEST_TABLE_NUMBER;
    const numbered = sheet.tables
      .filter(({ surface }) => frame.shows(surface))
      .map(({ number, surface }) => {
        const box = frame.box(surface);
        return {
          number,
          box,
          centre: [
            frame.x((surface.minX + surface.maxX) / 2),
            frame.z((surface.minZ + surface.maxZ) / 2),
          ] as const,
          insideMm: Math.min(box.width, box.height) / 2 - PAINTS.tableNumber.strokeMm,
        };
      });
    const taken = [...legends, ...numbered.map(({ box }) => box)];
    const items: DrawItem[] = [];
    for (const { number, box, centre, insideMm } of numbered) {
      const nearest = numbered.reduce((least, other) => {
        const apart = Math.hypot(other.centre[0] - centre[0], other.centre[1] - centre[1]);
        return apart > 0 ? Math.min(least, apart) : least;
      }, Number.POSITIVE_INFINITY);
      const shareMm = (nearest - PAINTS.tableNumber.strokeMm) / 2;
      const roomMm = Math.min(shareMm, insideMm);
      const fit = Math.max(SMALLEST_TABLE_NUMBER, Math.min(1, roomMm / largestMm));
      const beside = insideMm < smallestMm ? this.besideTable(frame, box, smallestMm, taken) : null;
      const drawn = [
        ...(beside === null ? [] : [beside.leader]),
        ...this.tableNumberAt(frame, number, beside?.at ?? centre, fit),
      ];
      if (this.boxesOf(drawn).some((part) => legends.some((legend) => boxesOverlap(part, legend))))
        continue;
      if (beside !== null) taken.push(beside.ring);
      items.push(...drawn);
    }
    return items;
  }

  private besideTable(
    frame: DrawingFrame,
    box: Box,
    radius: number,
    taken: ReadonlyArray<Box>,
  ): { readonly at: Point; readonly ring: Box; readonly leader: DrawItem } | null {
    for (const { side, ux, uy } of MARKER_DIRECTIONS) {
      const [ax, ay] = sideAnchor(box, side);
      const at: Point = [ax + ux * 2 * radius, ay + uy * 2 * radius];
      const ring = this.bounds.circleBox(at, radius, PAINTS.tableNumber);
      if (ring === null || !contains(frame.extent, ring)) continue;
      if (taken.some((other) => boxesOverlap(ring, other))) continue;
      return {
        at,
        ring,
        leader: {
          kind: "line",
          role: "table-number",
          paint: PAINTS.tableNumberLeader,
          from: [ax, ay],
          to: [at[0] - ux * radius, at[1] - uy * radius],
        },
      };
    }
    return null;
  }

  private tableNumberAt(
    frame: DrawingFrame,
    number: number,
    [x, y]: Point,
    fit: number,
  ): DrawItem[] {
    const sizeMm = TABLE_NUMBER_TEXT_MM * fit;
    return [
      {
        kind: "circle",
        role: "table-number",
        paint: PAINTS.tableNumber,
        center: [x, y],
        radius: frame.type.mm(TABLE_NUMBER_RADIUS_MM) * fit,
      },
      {
        kind: "text",
        role: "table-number",
        style: frame.type.style(sizeMm, { anchor: "middle", bold: true }),
        at: [x, y + this.typeface.capHeightMm(frame.type.mm(sizeMm)) / 2],
        text: String(number),
        turn: "none",
      },
    ];
  }

  private numberItems(
    sheet: PlanSheet,
    frame: DrawingFrame,
    layers: ReadonlySet<SheetLayerId>,
  ): DrawItem[] {
    const footprints = drawnFootprints(sheet, frame, layers);
    const counts = new Map<number, number>();
    for (const { placement } of footprints) {
      counts.set(placement.number, (counts.get(placement.number) ?? 0) + 1);
    }
    const markers = markedOnce(footprints).map((entry) => ({
      ...entry,
      fits: this.markerFits(frame, entry),
      named: entry.placement.segment === "model" && counts.get(entry.placement.number) === 1,
    }));
    const small = footprints
      .filter((footprint) => !this.markerFits(frame, footprint))
      .map(({ box }) => box);
    const legends = this.legendBoxes(sheet, frame, layers);
    const reserved = this.reservedTableNames(sheet, frame, trackBoxes(footprints), [
      ...small,
      ...legends,
    ]);
    const placer = new LabelPlacer(this.bounds, frame.extent, small);
    placer.reserve(legends);
    const besides = new LabelPlacer(this.bounds, frame.extent, [...small, ...reserved]);
    besides.reserve(legends);
    const named = new Set<number>();
    const names = markers
      .filter((marker) => marker.named)
      .toSorted((a, b) => a.box.width * a.box.height - b.box.width * b.box.height)
      .flatMap((marker) => {
        const spots = this.nameSpots(frame, marker).filter((spot) => this.spotFree(besides, spot));
        const label = spots.length > 0 ? placer.place(spots) : [];
        if (label.length > 0) named.add(marker.placement.number);
        return label;
      });
    const unnamed = markers.filter((marker) => !named.has(marker.placement.number));
    const placed = [
      ...unnamed.filter((marker) => marker.fits),
      ...unnamed.filter((marker) => !marker.fits),
    ].flatMap((marker) => {
      const centred = {
        inside: null,
        items: this.markerAt(frame, marker.placement, marker.centre),
      };
      const apart = () =>
        this.besideSpots(frame, marker, APART_MARKER_RINGS, (circle) => placer.apart(circle));
      return placer.placeOrForce(
        this.markerSpots(frame, marker, marker.fits, placer, besides),
        [
          { spots: apart(), leaders: "clear" },
          { spots: [centred], leaders: "clear" },
          { spots: apart(), leaders: "may pass under" },
        ],
        centred,
      );
    });
    return [
      ...names,
      ...placed.filter((item) => item.role === "leader"),
      ...placed.filter((item) => item.role !== "leader"),
    ];
  }

  private spotFree(placer: LabelPlacer, spot: LabelSpot): boolean {
    return spot.items.every((item) => placer.free(this.bounds.boxOf(item), true));
  }

  private reservedTableNames(
    sheet: PlanSheet,
    frame: DrawingFrame,
    track: ReadonlyArray<Box>,
    small: ReadonlyArray<Box>,
  ): ReadonlyArray<Box> {
    const placer = new LabelPlacer(this.bounds, frame.extent, small);
    return sheet.tables
      .filter((table) => frame.shows(table.surface))
      .flatMap((table) =>
        placer
          .place(this.tableSpots(sheet, table, frame.box(table.surface), frame, track))
          .flatMap((item) => this.bounds.boxOf(item) ?? []),
      );
  }

  private nameSpots(frame: DrawingFrame, marker: NumberedPlacement): ReadonlyArray<LabelSpot> {
    return NAME_SIZES_MM.flatMap((sizeMm) => this.nameSpot(frame, marker, sizeMm));
  }

  private nameSpot(
    frame: DrawingFrame,
    { placement, box }: NumberedPlacement,
    sizeMm: number,
  ): ReadonlyArray<LabelSpot> {
    const style = frame.type.style(sizeMm, { anchor: "middle", bold: true, halo: true });
    const inset = frame.type.mm(NAME_INSET_MM);
    const along = TextFrame.alongLongSide(box);
    const { above, below } = this.bounds.textExtent(style);
    const pitch = above + below;
    const wrapped = wrappedName(
      this.typeface,
      `${placement.number} · ${placement.name}`,
      style.sizeMm,
      along.length - 2 * inset,
    );
    const { lines } = wrapped;
    if (lines.length > NAME_LINES || wrapped.broken) return [];
    const first = (along.depth - (lines.length - 1) * pitch) / 2 + (above - below) / 2;
    return [
      {
        inside: box,
        items: lines.map((line, i) => ({
          ...along.text(along.length / 2, first + i * pitch, line, style),
          role: `name${issueRole(placement)}`,
        })),
      },
    ];
  }

  private markerAt(frame: DrawingFrame, placement: SheetPlacement, centre: Point): DrawItem[] {
    const sizeMm = frame.type.mm(NUMBER_TEXT_MM);
    const numeral = frame.type.style(NUMBER_TEXT_MM, { anchor: "middle", bold: true });
    return [
      {
        kind: "circle",
        role: `number${issueRole(placement)}`,
        paint: byIssue(placement, PAINTS.number, PAINTS.numberFlagged, PAINTS.numberWarned),
        center: centre,
        radius: frame.type.mm(NUMBER_RADIUS_MM),
      },
      {
        kind: "text",
        role: "number",
        style: placement.issue?.severity === "error" ? { ...numeral, color: PAPER } : numeral,
        at: [centre[0], centre[1] + this.typeface.capHeightMm(sizeMm) / 2],
        text: String(placement.number),
        turn: "none",
      },
    ];
  }

  private markerFits(frame: DrawingFrame, { placement, box, centre }: NumberedPlacement): boolean {
    const [circle] = this.markerAt(frame, placement, centre);
    const marker = circle === undefined ? null : this.bounds.boxOf(circle);
    return marker !== null && boxHolds(box, marker);
  }

  private *markerSpots(
    frame: DrawingFrame,
    numbered: NumberedPlacement,
    fits: boolean,
    placer: LabelPlacer,
    besides: LabelPlacer,
  ): Generator<LabelSpot> {
    if (fits) {
      yield { inside: null, items: this.markerAt(frame, numbered.placement, numbered.centre) };
    }
    yield* this.besideSpots(
      frame,
      numbered,
      MARKER_RINGS,
      (circle) => placer.free(circle, true) && besides.free(circle, true),
    );
  }

  private *besideSpots(
    frame: DrawingFrame,
    { placement, box, centre }: NumberedPlacement,
    rings: number,
    open: (circle: Box | null) => boolean,
  ): Generator<LabelSpot> {
    const [circle] = this.markerAt(frame, placement, centre);
    const marker = circle === undefined ? null : this.bounds.boxOf(circle);
    const markerRadius = frame.type.mm(NUMBER_RADIUS_MM);
    const radius = marker === null ? markerRadius : marker.width / 2;
    const paint = byIssue(placement, PAINTS.leader, PAINTS.leaderFlagged, PAINTS.leaderWarned);
    const badge = byIssue(placement, PAINTS.number, PAINTS.numberFlagged, PAINTS.numberWarned);
    for (let ring = 1; ring <= rings; ring++) {
      const reach = (ring + 1) * radius;
      for (const { side, ux, uy } of MARKER_DIRECTIONS) {
        const [ax, ay] = sideAnchor(box, side);
        const at: Point = [ax + ux * reach, ay + uy * reach];
        if (!open(this.bounds.circleBox(at, markerRadius, badge))) continue;
        const beside = this.markerAt(frame, placement, at);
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
