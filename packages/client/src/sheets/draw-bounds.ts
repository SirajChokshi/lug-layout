import {
  boxesOverlap,
  composed,
  IDENTITY,
  type Box,
  type DrawItem,
  type GroupItem,
  type Paint,
  type Point,
  type Similarity,
  type TextItem,
  type TextStyle,
} from "./draw-list.ts";
import { HALO_MM } from "./sheet-paints.ts";
import type { ISheetTypeface } from "./sheet-typeface.ts";

export interface TextExtent {
  readonly above: number;
  readonly below: number;
  readonly margin: number;
}

function pointsBox(points: ReadonlyArray<Point>, marginMm: number): Box | null {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  if (!(minX <= maxX && minY <= maxY)) return null;
  return {
    x: minX - marginMm,
    y: minY - marginMm,
    width: maxX - minX + 2 * marginMm,
    height: maxY - minY + 2 * marginMm,
  };
}

function circleLocalBox(cx: number, cy: number, radius: number, marginMm: number): Box | null {
  const minX = Math.min(cx - radius, cx + radius);
  const minY = Math.min(cy - radius, cy + radius);
  const maxX = Math.max(cx - radius, cx + radius);
  const maxY = Math.max(cy - radius, cy + radius);
  if (!(minX <= maxX && minY <= maxY)) return null;
  return {
    x: minX - marginMm,
    y: minY - marginMm,
    width: maxX - minX + 2 * marginMm,
    height: maxY - minY + 2 * marginMm,
  };
}

function mapped(box: Box, transform: Similarity): Box {
  return {
    x: box.x * transform.scale + transform.dx,
    y: box.y * transform.scale + transform.dy,
    width: box.width * transform.scale,
    height: box.height * transform.scale,
  };
}

export interface Lattice {
  readonly covered: Box;
  readonly columns: number;
  readonly rows: number;
}

interface Nest {
  readonly group: GroupItem;
}

interface Leaf {
  readonly order: number;
  readonly item: Exclude<DrawItem, { kind: "group" }>;
  readonly box: Box;
  readonly nests: ReadonlyArray<Nest>;
}

function wholeCount(count: number): number {
  return count >= 1 ? Math.floor(count) : 1;
}

function cellAlong(at: number, from: number, size: number, count: number): number {
  const cell = Math.floor((at - from) / size);
  return cell >= 1 ? Math.min(cell, count - 1) : 0;
}

export class DrawBounds {
  constructor(private readonly typeface: ISheetTypeface) {}

  index(items: ReadonlyArray<DrawItem>, lattice: Lattice): CullIndex {
    return new CullIndex(this, items, lattice);
  }

  boxOf(item: DrawItem, transform: Similarity = IDENTITY): Box | null {
    if (item.kind === "group") {
      const inner = composed(transform, item.transform);
      let box: Box | null = null;
      for (const child of item.items) box = union(box, this.boxOf(child, inner));
      if (box && item.clip) {
        const clip = mapped(item.clip, inner);
        return boxesOverlap(box, clip) ? intersection(box, clip) : null;
      }
      return box;
    }
    const local = this.localBox(item, transform.scale);
    return local ? mapped(local, transform) : null;
  }

  circleBox(center: Point, radius: number, paint: Paint): Box | null {
    const local = circleLocalBox(center[0], center[1], radius, paint.strokeMm / 2);
    return local ? mapped(local, IDENTITY) : null;
  }

  culled(items: ReadonlyArray<DrawItem>, transform: Similarity, window: Box): DrawItem[] {
    const kept: DrawItem[] = [];
    for (const item of items) {
      if (item.kind === "group") {
        const inner = composed(transform, item.transform);
        const children = this.culled(item.items, inner, window);
        if (children.length > 0) kept.push({ ...item, items: children });
        continue;
      }
      const box = this.boxOf(item, transform);
      if (box && boxesOverlap(box, window)) kept.push(item);
    }
    return kept;
  }

  private localBox(item: Exclude<DrawItem, { kind: "group" }>, scale: number): Box | null {
    switch (item.kind) {
      case "rect":
        return pointsBox(
          [
            [item.box.x, item.box.y],
            [item.box.x + item.box.width, item.box.y + item.box.height],
          ],
          item.paint.strokeMm / scale / 2,
        );
      case "path":
        return pointsBox(item.rings.flat(), item.paint.strokeMm / scale / 2);
      case "line":
        return pointsBox([item.from, item.to], item.paint.strokeMm / scale / 2);
      case "circle":
        return circleLocalBox(
          item.center[0],
          item.center[1],
          item.radius,
          item.paint.strokeMm / scale / 2,
        );
      case "text":
        return this.textBox(item, scale);
      default: {
        const unhandled: never = item;
        throw new Error(`unhandled draw item ${String(unhandled)}`);
      }
    }
  }

  textExtent(style: TextStyle, scale = 1): TextExtent {
    const size = style.sizeMm / scale;
    const margin = (style.halo ? HALO_MM / 2 : 0) / scale;
    return {
      above: this.typeface.ascentMm(size) + margin,
      below: this.typeface.descentMm(size) + margin,
      margin,
    };
  }

  private textBox(item: TextItem, scale: number): Box | null {
    const size = item.style.sizeMm / scale;
    const width = this.typeface.widthMm(item.text, size);
    const start =
      item.style.anchor === "start" ? 0 : item.style.anchor === "middle" ? -width / 2 : -width;
    const { above, below, margin } = this.textExtent(item.style, scale);
    const [x, y] = item.at;
    const corners: Point[] =
      item.turn === "none"
        ? [
            [x + start - margin, y - above],
            [x + start + width + margin, y + below],
          ]
        : [
            [x - above, y - start - width - margin],
            [x + below, y - start + margin],
          ];
    return pointsBox(corners, 0);
  }
}

export class CullIndex {
  private readonly leaves: Leaf[] = [];
  private readonly cells: Leaf[][];
  private readonly searched: Uint32Array;
  private readonly left: number;
  private readonly top: number;
  private readonly cellWidth: number;
  private readonly cellHeight: number;
  private readonly columns: number;
  private readonly rows: number;
  private searches = 0;

  constructor(bounds: DrawBounds, items: ReadonlyArray<DrawItem>, lattice: Lattice) {
    const { covered } = lattice;
    this.columns = wholeCount(lattice.columns);
    this.rows = wholeCount(lattice.rows);
    this.left = covered.x;
    this.top = covered.y;
    this.cellWidth = covered.width / this.columns;
    this.cellHeight = covered.height / this.rows;
    this.cells = Array.from({ length: this.columns * this.rows }, () => []);
    this.add(bounds, items, IDENTITY, []);
    this.searched = new Uint32Array(this.leaves.length);
    for (const leaf of this.leaves) {
      for (const cell of this.cellsOver(leaf.box)) cell.push(leaf);
    }
  }

  culled(window: Box): DrawItem[] {
    this.searches++;
    const hits: Leaf[] = [];
    for (const cell of this.cellsOver(window)) {
      for (const leaf of cell) {
        if (this.searched[leaf.order] === this.searches) continue;
        this.searched[leaf.order] = this.searches;
        if (boxesOverlap(leaf.box, window)) hits.push(leaf);
      }
    }
    hits.sort((a, b) => a.order - b.order);
    const kept: DrawItem[] = [];
    gathered(hits, 0, 0, undefined, kept);
    return kept;
  }

  private cellsOver(box: Box): Leaf[][] {
    const columnA = cellAlong(box.x, this.left, this.cellWidth, this.columns);
    const columnB = cellAlong(box.x + box.width, this.left, this.cellWidth, this.columns);
    const rowA = cellAlong(box.y, this.top, this.cellHeight, this.rows);
    const rowB = cellAlong(box.y + box.height, this.top, this.cellHeight, this.rows);
    const over: Leaf[][] = [];
    for (let row = Math.min(rowA, rowB); row <= Math.max(rowA, rowB); row++) {
      for (
        let column = Math.min(columnA, columnB);
        column <= Math.max(columnA, columnB);
        column++
      ) {
        const cell = this.cells[row * this.columns + column];
        if (cell !== undefined) over.push(cell);
      }
    }
    return over;
  }

  private add(
    bounds: DrawBounds,
    items: ReadonlyArray<DrawItem>,
    transform: Similarity,
    nests: ReadonlyArray<Nest>,
  ): void {
    for (const item of items) {
      if (item.kind === "group") {
        const inner = composed(transform, item.transform);
        this.add(bounds, item.items, inner, [...nests, { group: item }]);
        continue;
      }
      const box = bounds.boxOf(item, transform);
      if (box) this.leaves.push({ order: this.leaves.length, item, box, nests });
    }
  }
}

function gathered(
  leaves: ReadonlyArray<Leaf>,
  from: number,
  depth: number,
  outer: Nest | undefined,
  into: DrawItem[],
): number {
  let at = from;
  for (;;) {
    const leaf = leaves[at];
    if (leaf === undefined || (depth > 0 && leaf.nests[depth - 1] !== outer)) return at;
    const nest = leaf.nests[depth];
    if (nest === undefined) {
      into.push(leaf.item);
      at++;
    } else {
      const items: DrawItem[] = [];
      into.push({ ...nest.group, items });
      at = gathered(leaves, at, depth + 1, nest, items);
    }
  }
}

function union(a: Box | null, b: Box | null): Box | null {
  if (a === null) return b;
  if (b === null) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

function intersection(a: Box, b: Box): Box {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return {
    x,
    y,
    width: Math.min(a.x + a.width, b.x + b.width) - x,
    height: Math.min(a.y + a.height, b.y + b.height) - y,
  };
}
