import { ldrawColorText } from "@brr/catalog";
import type {
  MappedElement,
  RealElements,
  RealElementsDescription,
  RealElementStandIns,
  UnverifiableElement,
  UnverifiableReason,
} from "@brr/domain";
import type { RealElementStandIn, RealSetMatch } from "@brr/schema/bundle";

const LDRAW_PREFIX = "ldraw:";

type UncheckedReason = Exclude<UnverifiableReason, "custom">;
type UncheckedElement = UnverifiableElement & { readonly reason: UncheckedReason };

const UNVERIFIABLE_REASON_TEXT: Readonly<Record<UncheckedReason, string>> = {
  "third-party": "a third-party part",
  part: "no Rebrickable part",
  color: "no single Rebrickable colour",
  "part-and-color": "no Rebrickable part or colour",
  unlisted: "not in the element-existence table",
};

export type ColorName = (ldrawColor: number) => string | null;

function partText(part: string): string {
  return part.startsWith(LDRAW_PREFIX) ? part.slice(LDRAW_PREFIX.length) : part;
}

function colorText(ldrawColor: number, colorName: ColorName): string {
  return colorName(ldrawColor) ?? `colour ${ldrawColorText(ldrawColor)}`;
}

function pairText(element: MappedElement | UnverifiableElement, colorName: ColorName): string {
  return `${partText(element.part)} in ${colorText(element.ldrawColor, colorName)} ×${element.quantity}`;
}

interface SetGap {
  readonly element: MappedElement;
  readonly standIns: ReadonlyArray<RealElementStandIn>;
}

interface NeverProducedSplit {
  readonly unexplained: ReadonlyArray<MappedElement>;
  readonly explained: ReadonlyArray<SetGap>;
}

export interface ElementCounts {
  readonly neverProduced: number;
  readonly setDrawn: number;
  readonly explained: number;
  readonly unverifiable: number;
}

function splitNeverProduced(
  result: RealElements,
  standIns: RealElementStandIns,
): NeverProducedSplit {
  const unexplained: MappedElement[] = [];
  const explained: SetGap[] = [];
  for (const element of result.neverProduced) {
    const evidence = standIns.of(element);
    if (evidence.length === 0) unexplained.push(element);
    else explained.push({ element, standIns: evidence });
  }
  return { unexplained, explained };
}

function uncheckedElements(result: RealElements): ReadonlyArray<UncheckedElement> {
  return result.unverifiable.filter(
    (element): element is UncheckedElement => element.reason !== "custom",
  );
}

export function elementCounts(
  result: RealElements,
  standIns: RealElementStandIns,
  officialSet: string | null,
): ElementCounts {
  const { unexplained, explained } = splitNeverProduced(result, standIns);
  return {
    neverProduced: officialSet === null ? unexplained.length : 0,
    setDrawn: officialSet === null ? 0 : unexplained.length,
    explained: explained.length,
    unverifiable: uncheckedElements(result).length,
  };
}

interface ListedLine {
  readonly part: string;
  readonly quantity: number;
  readonly sets: string[];
}

function setsListText(sets: ReadonlyArray<string>): string {
  const last = sets.at(-1) ?? "";
  if (sets.length === 1) return `set ${last} lists`;
  return `sets ${sets.slice(0, -1).join(", ")} and ${last} list`;
}

function gapText({ element, standIns }: SetGap, colorName: ColorName): string {
  const lines = new Map<string, ListedLine>();
  for (const { set, line } of standIns) {
    const key = `${line.part}\u0000${line.quantity}`;
    const listed = lines.get(key) ?? { part: line.part, quantity: line.quantity, sets: [] };
    listed.sets.push(set);
    lines.set(key, listed);
  }
  const color = colorText(element.ldrawColor, colorName);
  const listed = [...lines.values()].map(
    ({ part, quantity, sets }) => `${setsListText(sets)} ${part} in ${color} ×${quantity}`,
  );
  return `${pairText(element, colorName)} (${listed.join(" and ")}, which LDraw has no part for)`;
}

export class PlaceableElementCounts {
  private readonly counted = new WeakMap<object, ElementCounts>();

  known(placeable: object): ElementCounts | undefined {
    return this.counted.get(placeable);
  }

  remember(
    placeable: object,
    result: RealElements,
    standIns: RealElementStandIns,
    officialSet: string | null,
  ): ElementCounts {
    const counts = elementCounts(result, standIns, officialSet);
    this.counted.set(placeable, counts);
    return counts;
  }
}

export function describeRealElements(
  result: RealElements,
  colorName: ColorName,
  standIns: RealElementStandIns,
  officialSet: string | null,
): RealElementsDescription {
  const { unexplained, explained } = splitNeverProduced(result, standIns);
  return {
    neverProduced: unexplained.map((element) => pairText(element, colorName)),
    explained: explained.map((gap) => gapText(gap, colorName)),
    unverifiable: uncheckedElements(result).map(
      (element) => `${pairText(element, colorName)} (${UNVERIFIABLE_REASON_TEXT[element.reason]})`,
    ),
    officialSet,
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
