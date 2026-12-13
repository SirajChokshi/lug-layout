import type {
  MappedElement,
  RealElements,
  RealElementsDescription,
  UnverifiableElement,
  UnverifiableReason,
} from "@brr/domain";
import { isCustomPartId, type RealSetMatch } from "@brr/schema/bundle";

const LDRAW_PREFIX = "ldraw:";
const CUSTOM_PART_NAME_SEPARATOR = "/";

const UNVERIFIABLE_REASON_TEXT: Readonly<Record<UnverifiableReason, string>> = {
  custom: "a custom part",
  "third-party": "a third-party part",
  part: "no Rebrickable part",
  color: "no single Rebrickable colour",
  "part-and-color": "no Rebrickable part or colour",
  unlisted: "not in the element-existence table",
};

export type ColorName = (ldrawColor: number) => string | null;

function partText(part: string): string {
  if (isCustomPartId(part)) return part.slice(part.lastIndexOf(CUSTOM_PART_NAME_SEPARATOR) + 1);
  return part.startsWith(LDRAW_PREFIX) ? part.slice(LDRAW_PREFIX.length) : part;
}

function colorText(ldrawColor: number, colorName: ColorName): string {
  return colorName(ldrawColor)?.replaceAll("_", " ") ?? `colour ${ldrawColor}`;
}

function pairText(element: MappedElement | UnverifiableElement, colorName: ColorName): string {
  return `${partText(element.part)} in ${colorText(element.ldrawColor, colorName)} ×${element.quantity}`;
}

type SetLine = RealSetMatch["surplus"][number];

interface SetGap {
  readonly element: MappedElement;
  readonly set: string;
  readonly line: SetLine;
}

interface NeverProducedSplit {
  readonly unexplained: ReadonlyArray<MappedElement>;
  readonly explained: ReadonlyArray<SetGap>;
}

export interface ElementCounts {
  readonly neverProduced: number;
  readonly explained: number;
  readonly unverifiable: number;
}

function categoryOf(element: MappedElement, realSet: RealSetMatch): number | null {
  const own = realSet.missing.find(
    (line) => line.part === element.rebrickablePart && line.color === element.rebrickableColor,
  );
  return own?.category ?? null;
}

function setLineExplaining(element: MappedElement, realSet: RealSetMatch): SetLine | null {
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

function splitNeverProduced(
  result: RealElements,
  realSet: RealSetMatch | null,
): NeverProducedSplit {
  const unexplained: MappedElement[] = [];
  const explained: SetGap[] = [];
  for (const element of result.neverProduced) {
    const line = realSet === null ? null : setLineExplaining(element, realSet);
    if (realSet === null || line === null) unexplained.push(element);
    else explained.push({ element, set: realSet.set, line });
  }
  return { unexplained, explained };
}

export function elementCounts(result: RealElements, realSet: RealSetMatch | null): ElementCounts {
  const { unexplained, explained } = splitNeverProduced(result, realSet);
  return {
    neverProduced: unexplained.length,
    explained: explained.length,
    unverifiable: result.unverifiable.length,
  };
}

function gapText({ element, set, line }: SetGap, colorName: ColorName): string {
  return `${pairText(element, colorName)} (set ${set} lists ${line.part} in ${colorText(element.ldrawColor, colorName)} ×${line.quantity}, which LDraw has no part for)`;
}

export class PlaceableElementCounts {
  private readonly counted = new WeakMap<object, ElementCounts>();

  known(placeable: object): ElementCounts | undefined {
    return this.counted.get(placeable);
  }

  remember(placeable: object, result: RealElements, realSet: RealSetMatch | null): ElementCounts {
    const counts = elementCounts(result, realSet);
    this.counted.set(placeable, counts);
    return counts;
  }
}

export function describeRealElements(
  result: RealElements,
  colorName: ColorName,
  realSet: RealSetMatch | null,
): RealElementsDescription {
  const { unexplained, explained } = splitNeverProduced(result, realSet);
  return {
    neverProduced: unexplained.map((element) => pairText(element, colorName)),
    explained: explained.map((gap) => gapText(gap, colorName)),
    unverifiable: result.unverifiable.map(
      (element) => `${pairText(element, colorName)} (${UNVERIFIABLE_REASON_TEXT[element.reason]})`,
    ),
  };
}

export const REAL_SET_TITLE = "Real set";

function piecesText(count: number): string {
  return count === 1 ? "1 piece isn't" : `${count} pieces aren't`;
}

export function realSetItemText(label: string, realSet: RealSetMatch): string {
  switch (realSet.verdict) {
    case "exact":
      return `${label}: matches set ${realSet.set} exactly`;
    case "buildable":
      return `${label}: buildable from set ${realSet.set}`;
    case "fails": {
      const missing = realSet.missing.reduce((total, line) => total + line.quantity, 0);
      return `${label}: ${piecesText(missing)} in set ${realSet.set}`;
    }
    case "no-inventory":
      return `${label}: set ${realSet.set} has no Rebrickable inventory`;
    default: {
      const unhandled: never = realSet.verdict;
      throw new Error(`unhandled real-set verdict ${String(unhandled)}`);
    }
  }
}

export function realSetsText(
  sets: ReadonlyArray<{ readonly label: string; readonly realSet: RealSetMatch }>,
): string | null {
  if (sets.length === 0) return null;
  return sets.map(({ label, realSet }) => realSetItemText(label, realSet)).join("; ");
}
