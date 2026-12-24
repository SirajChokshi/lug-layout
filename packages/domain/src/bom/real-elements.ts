import { isCustomPartId, type ElementExistence } from "@brr/schema/bundle";
import type { BomLine } from "./bom-counter.ts";
import { catalogColor, resolveLines, type Crosswalk, type ResolvedLine } from "./catalog-ids.ts";

export type UnverifiableReason =
  | "custom"
  | "third-party"
  | "part"
  | "color"
  | "part-and-color"
  | "unlisted";

interface CheckedElement {
  readonly part: string;
  readonly ldrawColor: number;
  readonly quantity: number;
  readonly expandedFrom: string | null;
}

export interface MappedElement extends CheckedElement {
  readonly rebrickablePart: string;
  readonly rebrickableColor: number;
}

export interface UnverifiableElement extends CheckedElement {
  readonly reason: UnverifiableReason;
}

type RealElementsLevel = "real" | "unverifiable" | "never-produced";

export interface RealElements {
  readonly level: RealElementsLevel;
  readonly checked: number;
  readonly relative: ReadonlyArray<MappedElement>;
  readonly neverProduced: ReadonlyArray<MappedElement>;
  readonly unverifiable: ReadonlyArray<UnverifiableElement>;
}

function checkedElement({
  part,
  ldrawColor,
  quantity,
  expandedFrom,
}: ResolvedLine): CheckedElement {
  return { part, ldrawColor, quantity, expandedFrom };
}

function unmappedReason(part: string | null, color: number | null): UnverifiableReason {
  if (color === null) return part === null ? "part-and-color" : "color";
  return "part";
}

function byPartThenColorOf(a: CheckedElement, b: CheckedElement): number {
  if (a.part !== b.part) return a.part < b.part ? -1 : 1;
  return a.ldrawColor - b.ldrawColor;
}

function levelOf(never: number, unverifiable: number): RealElementsLevel {
  if (never > 0) return "never-produced";
  return unverifiable > 0 ? "unverifiable" : "real";
}

export function realElementsOf(
  lines: ReadonlyArray<BomLine>,
  crosswalk: Crosswalk,
  existence: ElementExistence,
): RealElements {
  const relative: MappedElement[] = [];
  const neverProduced: MappedElement[] = [];
  const unverifiable: UnverifiableElement[] = [];
  let checked = 0;
  for (const line of resolveLines(lines, crosswalk)) {
    const element = checkedElement(line);
    if (isCustomPartId(line.part)) {
      unverifiable.push({ ...element, reason: "custom" });
      continue;
    }
    if (crosswalk.thirdParty?.has(line.part)) {
      unverifiable.push({ ...element, reason: "third-party" });
      continue;
    }
    const entry = crosswalk.parts.get(line.part);
    const rebrickablePart = entry?.rebrickable ?? null;
    const rebrickableColor = catalogColor(crosswalk, entry, line.ldrawColor, "rebrickable");
    if (rebrickablePart === null || rebrickableColor === null) {
      unverifiable.push({ ...element, reason: unmappedReason(rebrickablePart, rebrickableColor) });
      continue;
    }
    const status = existence.status(rebrickablePart, rebrickableColor);
    switch (status) {
      case "produced":
        checked++;
        break;
      case "relative":
        checked++;
        relative.push({ ...element, rebrickablePart, rebrickableColor });
        break;
      case "never":
        neverProduced.push({ ...element, rebrickablePart, rebrickableColor });
        break;
      case "unlisted":
        unverifiable.push({ ...element, reason: "unlisted" });
        break;
      default: {
        const unhandled: never = status;
        throw new Error(`unhandled element status ${String(unhandled)}`);
      }
    }
  }
  relative.sort(byPartThenColorOf);
  neverProduced.sort(byPartThenColorOf);
  unverifiable.sort(byPartThenColorOf);
  return {
    level: levelOf(neverProduced.length, unverifiable.length),
    checked,
    relative,
    neverProduced,
    unverifiable,
  };
}
