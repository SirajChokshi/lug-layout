import type { RealElementStandIn, RealSetMatch } from "@brr/schema/bundle";
import type { MappedElement, RealElements } from "./real-elements.ts";

type SetLine = RealSetMatch["surplus"][number];

const NO_STAND_INS: ReadonlyArray<RealElementStandIn> = [];

function categoryOf(element: MappedElement, realSet: RealSetMatch): number | null {
  const own = realSet.missing.find(
    (line) => line.part === element.rebrickablePart && line.color === element.rebrickableColor,
  );
  return own?.category ?? null;
}

function setLineStandingIn(element: MappedElement, realSet: RealSetMatch): SetLine | null {
  const category = categoryOf(element, realSet);
  if (category === null) return null;
  const counterparts = realSet.surplus.filter(
    (line) =>
      line.ldraw === null &&
      line.category === category &&
      line.color === element.rebrickableColor &&
      line.quantity === element.quantity,
  );
  const [only] = counterparts;
  return counterparts.length === 1 && only ? only : null;
}

export function standInsOf(
  result: RealElements,
  realSet: RealSetMatch,
): ReadonlyArray<RealElementStandIn> {
  return result.neverProduced.flatMap((element) => {
    const line = setLineStandingIn(element, realSet);
    if (line === null) return [];
    return [
      {
        part: element.rebrickablePart,
        color: element.rebrickableColor,
        set: realSet.set,
        line: {
          part: line.part,
          color: line.color,
          quantity: line.quantity,
          category: line.category,
        },
      },
    ];
  });
}

export class RealElementStandIns {
  private readonly byPart = new Map<string, Map<number, RealElementStandIn[]>>();

  constructor(standIns: ReadonlyArray<RealElementStandIn>) {
    for (const standIn of standIns) {
      const byColor = this.byPart.get(standIn.part) ?? new Map<number, RealElementStandIn[]>();
      byColor.set(standIn.color, [...(byColor.get(standIn.color) ?? []), standIn]);
      this.byPart.set(standIn.part, byColor);
    }
  }

  of(element: MappedElement): ReadonlyArray<RealElementStandIn> {
    return this.byPart.get(element.rebrickablePart)?.get(element.rebrickableColor) ?? NO_STAND_INS;
  }
}
