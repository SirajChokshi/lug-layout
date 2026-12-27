import { isCustomPartId, type ElementExistence } from "@brr/schema/bundle";
import type { BomLine } from "./bom-counter.ts";
import {
  catalogColor,
  isPieceOfPart,
  resolveLines,
  type Crosswalk,
  type ResolvedLine,
} from "./catalog-ids.ts";

export type UnverifiableReason =
  | "custom"
  | "third-party"
  | "part"
  | "color"
  | "part-and-color"
  | "unlisted";

export interface MappedElement extends ResolvedLine {
  readonly rebrickablePart: string;
  readonly rebrickableColor: number;
}

export interface UnverifiableElement extends ResolvedLine {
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

function unmappedReason(part: string | null, color: number | null): UnverifiableReason {
  if (color === null) return part === null ? "part-and-color" : "color";
  return "part";
}

function byPartThenColorOf(a: ResolvedLine, b: ResolvedLine): number {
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
  const pending = [...resolveLines(lines, crosswalk)];
  for (let line = pending.pop(); line !== undefined; line = pending.pop()) {
    if (isCustomPartId(line.part)) {
      unverifiable.push({ ...line, reason: "custom" });
      continue;
    }
    if (crosswalk.thirdParty?.has(line.part)) {
      unverifiable.push({ ...line, reason: "third-party" });
      continue;
    }
    if (isPieceOfPart(line.part, crosswalk)) continue;
    const entry = crosswalk.parts.get(line.part);
    const rebrickablePart = entry?.rebrickable ?? null;
    const rebrickableColor = catalogColor(crosswalk, entry, line.ldrawColor, "rebrickable");
    if (rebrickablePart === null || rebrickableColor === null) {
      unverifiable.push({ ...line, reason: unmappedReason(rebrickablePart, rebrickableColor) });
      continue;
    }
    const status = existence.status(rebrickablePart, rebrickableColor);
    if (line.assembledFrom !== undefined && (status === "never" || status === "unlisted")) {
      pending.push(...line.assembledFrom);
      continue;
    }
    switch (status) {
      case "produced":
        checked++;
        break;
      case "relative":
        checked++;
        relative.push({ ...line, rebrickablePart, rebrickableColor });
        break;
      case "never":
        neverProduced.push({ ...line, rebrickablePart, rebrickableColor });
        break;
      case "unlisted":
        unverifiable.push({ ...line, reason: "unlisted" });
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
