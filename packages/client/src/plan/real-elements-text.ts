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

function gapText(
  element: MappedElement,
  colorName: ColorName,
  realSet: RealSetMatch | null,
): string {
  if (realSet === null) return "";
  const counterparts = realSet.surplus.filter(
    (line) =>
      line.ldraw === null &&
      line.color === element.rebrickableColor &&
      line.quantity === element.quantity,
  );
  const [only] = counterparts;
  if (counterparts.length !== 1 || !only) return "";
  return ` (set ${realSet.set} lists ${only.part} in ${colorText(element.ldrawColor, colorName)} ×${only.quantity}, which LDraw has no part for)`;
}

export function describeRealElements(
  result: RealElements,
  colorName: ColorName,
  realSet: RealSetMatch | null,
): RealElementsDescription {
  return {
    neverProduced: result.neverProduced.map(
      (element) => `${pairText(element, colorName)}${gapText(element, colorName, realSet)}`,
    ),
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
