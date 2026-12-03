import type { DrawBounds } from "./draw-bounds.ts";
import {
  boxesOverlap,
  type Box,
  type DrawItem,
  type Paint,
  type Point,
  type TextItem,
  type TextStyle,
  type TextTurn,
} from "./draw-list.ts";

export interface LabelSpot {
  readonly items: ReadonlyArray<DrawItem>;
  readonly inside: Box | null;
}

function contains(outer: Box, inner: Box): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

interface Claim {
  readonly box: Box;
  readonly solid: boolean;
}

function isSolid(item: DrawItem): boolean {
  return item.kind === "text" || item.kind === "circle";
}

const INDEX_CELL_MM = 10;
const INDEX_ROW_SPAN = 1 << 20;
const INDEX_ROW_MIDDLE = INDEX_ROW_SPAN / 2;

function cellKey(x: number, y: number): number {
  return x * INDEX_ROW_SPAN + y + INDEX_ROW_MIDDLE;
}

class ClaimIndex {
  private readonly cells = new Map<number, Claim[]>();

  constructor(claims: ReadonlyArray<Claim> = []) {
    for (const claim of claims) this.add(claim);
  }

  add(claim: Claim): void {
    const { box } = claim;
    const toX = Math.floor((box.x + box.width) / INDEX_CELL_MM);
    const toY = Math.floor((box.y + box.height) / INDEX_CELL_MM);
    for (let x = Math.floor(box.x / INDEX_CELL_MM); x <= toX; x++) {
      for (let y = Math.floor(box.y / INDEX_CELL_MM); y <= toY; y++) {
        const key = cellKey(x, y);
        const cell = this.cells.get(key);
        if (cell) cell.push(claim);
        else this.cells.set(key, [claim]);
      }
    }
  }

  overlaps(box: Box, solidOnly: boolean): boolean {
    const toX = Math.floor((box.x + box.width) / INDEX_CELL_MM);
    const toY = Math.floor((box.y + box.height) / INDEX_CELL_MM);
    for (let x = Math.floor(box.x / INDEX_CELL_MM); x <= toX; x++) {
      for (let y = Math.floor(box.y / INDEX_CELL_MM); y <= toY; y++) {
        const cell = this.cells.get(cellKey(x, y));
        if (cell === undefined) continue;
        for (const claim of cell) {
          if ((!solidOnly || claim.solid) && boxesOverlap(box, claim.box)) return true;
        }
      }
    }
    return false;
  }
}

export class LabelPlacer {
  private readonly taken = new ClaimIndex();
  private readonly keepClear: ClaimIndex;

  constructor(
    private readonly bounds: DrawBounds,
    private readonly area: Box,
    keepClear: ReadonlyArray<Box>,
  ) {
    this.keepClear = new ClaimIndex(keepClear.map((box) => ({ box, solid: true })));
  }

  free(box: Box | null, solid: boolean): boolean {
    return box === null || this.clear(box, solid);
  }

  place(spots: Iterable<LabelSpot>): ReadonlyArray<DrawItem> {
    for (const spot of spots) {
      const claims = this.claims(spot);
      if (claims === null) continue;
      for (const claim of claims) this.taken.add(claim);
      return spot.items;
    }
    return [];
  }

  placeOrForce(spots: Iterable<LabelSpot>, fallback: LabelSpot): ReadonlyArray<DrawItem> {
    for (const spot of spots) {
      const claims = this.claims(spot);
      if (claims === null) continue;
      for (const claim of claims) this.taken.add(claim);
      return spot.items;
    }
    for (const item of fallback.items) {
      const box = this.bounds.boxOf(item);
      if (box !== null) this.taken.add({ box, solid: isSolid(item) });
    }
    return fallback.items;
  }

  private clear(box: Box, solid: boolean): boolean {
    return (
      contains(this.area, box) &&
      !this.keepClear.overlaps(box, false) &&
      !this.taken.overlaps(box, !solid)
    );
  }

  private claims({ items, inside }: LabelSpot): Claim[] | null {
    const claims: Claim[] = [];
    for (const item of items) {
      const box = this.bounds.boxOf(item);
      if (box === null) continue;
      const solid = isSolid(item);
      if (inside !== null && item.kind === "text" && !contains(inside, box)) return null;
      if (!this.clear(box, solid)) return null;
      claims.push({ box, solid });
    }
    return claims;
  }
}

export class TextFrame {
  private constructor(
    readonly box: Box,
    readonly turn: TextTurn,
  ) {}

  static flat(box: Box): TextFrame {
    return new TextFrame(box, "none");
  }

  static turned(box: Box): TextFrame {
    return new TextFrame(box, "counterclockwise");
  }

  static alongLongSide(box: Box): TextFrame {
    return box.height > box.width ? TextFrame.turned(box) : TextFrame.flat(box);
  }

  get length(): number {
    return this.turn === "none" ? this.box.width : this.box.height;
  }

  get depth(): number {
    return this.turn === "none" ? this.box.height : this.box.width;
  }

  visibleAlong(window: Box): readonly [number, number] | null {
    const { x, y, width, height } = this.box;
    const [from, to] =
      this.turn === "none"
        ? [Math.max(0, window.x - x), Math.min(width, window.x + window.width - x)]
        : [
            Math.max(0, y + height - (window.y + window.height)),
            Math.min(height, y + height - window.y),
          ];
    return to > from ? [from, to] : null;
  }

  point(along: number, across: number): Point {
    const { x, y, height } = this.box;
    switch (this.turn) {
      case "none":
        return [x + along, y + across];
      case "counterclockwise":
        return [x + across, y + height - along];
      default: {
        const unhandled: never = this.turn;
        throw new Error(`unhandled text turn ${String(unhandled)}`);
      }
    }
  }

  text(along: number, across: number, content: string, style: TextStyle): TextItem {
    return {
      kind: "text",
      role: "label",
      style,
      at: this.point(along, across),
      text: content,
      turn: this.turn,
    };
  }

  line(role: string, paint: Paint, from: Point, to: Point): DrawItem {
    return {
      kind: "line",
      role,
      paint,
      from: this.point(from[0], from[1]),
      to: this.point(to[0], to[1]),
    };
  }
}
