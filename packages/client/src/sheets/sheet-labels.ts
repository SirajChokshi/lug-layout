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

class BoxIndex<T extends { readonly box: Box }> {
  private readonly cells = new Map<string, T[]>();

  constructor(entries: ReadonlyArray<T> = []) {
    for (const entry of entries) this.add(entry);
  }

  add(entry: T): void {
    for (const key of this.keys(entry.box)) {
      const cell = this.cells.get(key);
      if (cell) cell.push(entry);
      else this.cells.set(key, [entry]);
    }
  }

  some(box: Box, test: (entry: T) => boolean): boolean {
    for (const key of this.keys(box)) {
      if (this.cells.get(key)?.some(test)) return true;
    }
    return false;
  }

  private *keys(box: Box): Generator<string> {
    const fromX = Math.floor(box.x / INDEX_CELL_MM);
    const toX = Math.floor((box.x + box.width) / INDEX_CELL_MM);
    const fromY = Math.floor(box.y / INDEX_CELL_MM);
    const toY = Math.floor((box.y + box.height) / INDEX_CELL_MM);
    for (let x = fromX; x <= toX; x++) {
      for (let y = fromY; y <= toY; y++) yield `${x},${y}`;
    }
  }
}

export class LabelPlacer {
  private readonly taken = new BoxIndex<Claim>();
  private readonly keepClear: BoxIndex<{ readonly box: Box }>;

  constructor(
    private readonly bounds: DrawBounds,
    private readonly area: Box,
    keepClear: ReadonlyArray<Box>,
  ) {
    this.keepClear = new BoxIndex(keepClear.map((box) => ({ box })));
  }

  place(spots: ReadonlyArray<LabelSpot>): ReadonlyArray<DrawItem> {
    for (const spot of spots) {
      const claims = this.claims(spot);
      if (claims === null) continue;
      for (const claim of claims) this.taken.add(claim);
      return spot.items;
    }
    return [];
  }

  placeOrForce(spots: ReadonlyArray<LabelSpot>): ReadonlyArray<DrawItem> {
    const placed = this.place(spots);
    const [first] = spots;
    if (placed.length > 0 || first === undefined) return placed;
    for (const item of first.items) {
      const box = this.bounds.boxOf(item);
      if (box !== null) this.taken.add({ box, solid: isSolid(item) });
    }
    return first.items;
  }

  private claims({ items, inside }: LabelSpot): Claim[] | null {
    const claims: Claim[] = [];
    for (const item of items) {
      const box = this.bounds.boxOf(item);
      if (box === null) continue;
      const solid = isSolid(item);
      if (!contains(this.area, box)) return null;
      if (inside !== null && item.kind === "text" && !contains(inside, box)) return null;
      if (this.keepClear.some(box, (clear) => boxesOverlap(box, clear.box))) return null;
      if (this.taken.some(box, (taken) => (solid || taken.solid) && boxesOverlap(box, taken.box))) {
        return null;
      }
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
