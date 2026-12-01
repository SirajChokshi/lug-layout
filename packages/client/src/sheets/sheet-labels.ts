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
  readonly text: boolean;
}

export class LabelPlacer {
  private readonly taken: Claim[] = [];

  constructor(
    private readonly bounds: DrawBounds,
    private readonly area: Box,
    private readonly keepClear: ReadonlyArray<Box>,
  ) {}

  place(spots: ReadonlyArray<LabelSpot>): ReadonlyArray<DrawItem> {
    for (const spot of spots) {
      const claims = this.claims(spot);
      if (claims === null) continue;
      this.taken.push(...claims);
      return spot.items;
    }
    return [];
  }

  private claims({ items, inside }: LabelSpot): Claim[] | null {
    const claims: Claim[] = [];
    for (const item of items) {
      const box = this.bounds.boxOf(item);
      if (box === null) continue;
      const text = item.kind === "text";
      if (!contains(this.area, box)) return null;
      if (inside !== null && text && !contains(inside, box)) return null;
      if (this.keepClear.some((clear) => boxesOverlap(box, clear))) return null;
      if (this.taken.some((taken) => (text || taken.text) && boxesOverlap(box, taken.box))) {
        return null;
      }
      claims.push({ box, text });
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
