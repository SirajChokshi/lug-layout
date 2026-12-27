import { isCustomPartId } from "@brr/schema/bundle";
import type { BomLine } from "./bom-counter.ts";

export type CatalogSystem = "rebrickable" | "bricklink";

interface PartComponent {
  readonly part: string;
  readonly color: number;
}

export interface PartCrosswalkEntry {
  readonly rebrickable: string | null;
  readonly bricklink: string | null;
  readonly bricklinkFromKeywordOnly?: boolean;
  readonly components?: ReadonlyArray<PartComponent>;
  readonly stickerSheet?: boolean;
  readonly notSoldAlone?: boolean;
}

export const INHERITED_COLOR = 16;
export const ONE_SHEET = 1;
const MAX_COMPONENT_DEPTH = 8;

export interface ColorCrosswalkEntry {
  readonly rebrickable: number | null;
  readonly bricklink: number | null;
}

export interface Crosswalk {
  readonly parts: ReadonlyMap<string, PartCrosswalkEntry>;
  readonly colors: ReadonlyMap<number, ColorCrosswalkEntry>;
  readonly thirdParty?: ReadonlyMap<string, string>;
  readonly stickerSheetColor?: ColorCrosswalkEntry;
}

export function catalogColor(
  crosswalk: Crosswalk,
  part: PartCrosswalkEntry | undefined,
  ldrawColor: number,
  system: CatalogSystem,
): number | null {
  if (part?.stickerSheet === true && part[system] !== null) {
    return crosswalk.stickerSheetColor?.[system] ?? null;
  }
  return crosswalk.colors.get(ldrawColor)?.[system] ?? null;
}

export interface CatalogLine {
  readonly part: string;
  readonly color: number;
  readonly quantity: number;
  readonly fromKeywordOnly: boolean;
  readonly stickerSheet: boolean;
}

export type MissingMapping = "part" | "color" | "part-and-color";

export interface ResolvedLine extends BomLine {
  readonly expandedFrom: string | null;
}

export interface UnmappedLine extends ResolvedLine {
  readonly missing: MissingMapping;
  readonly notSoldAlone?: boolean;
}

interface ThirdPartyLine extends ResolvedLine {
  readonly vendor: string;
}

export interface StickerFold {
  readonly stickers: number;
  readonly sheets: number;
}

export interface CatalogBom {
  readonly system: CatalogSystem;
  readonly lines: ReadonlyArray<CatalogLine>;
  readonly unmapped: ReadonlyArray<UnmappedLine>;
  readonly custom: ReadonlyArray<ResolvedLine>;
  readonly thirdParty: ReadonlyArray<ThirdPartyLine>;
  readonly folded: StickerFold;
}

function foldOf(merged: ReadonlyMap<string, CatalogLine>, merging: ReadonlyMap<string, number>) {
  let stickers = 0;
  let sheets = 0;
  for (const [key, line] of merged) {
    if (!line.stickerSheet) continue;
    stickers += merging.get(key) ?? 0;
    sheets += line.quantity;
  }
  return { stickers, sheets };
}

function missingMapping(part: string | null): MissingMapping {
  return part === null ? "part-and-color" : "color";
}

function expand(
  line: BomLine,
  expandedFrom: string | null,
  crosswalk: Crosswalk,
  system: CatalogSystem,
  depth: number,
  out: ResolvedLine[],
): void {
  const entry = crosswalk.parts.get(line.part);
  const components = entry?.[system] == null ? entry?.components : undefined;
  if (!components || components.length === 0 || depth >= MAX_COMPONENT_DEPTH) {
    out.push({ ...line, expandedFrom });
    return;
  }
  for (const component of components) {
    const ldrawColor = component.color === INHERITED_COLOR ? line.ldrawColor : component.color;
    expand(
      { part: component.part, ldrawColor, quantity: line.quantity },
      expandedFrom ?? line.part,
      crosswalk,
      system,
      depth + 1,
      out,
    );
  }
}

function resolvedKey({ part, ldrawColor, expandedFrom }: ResolvedLine): string {
  return `${part}\u0000${ldrawColor}\u0000${expandedFrom ?? ""}`;
}

export function resolveLines(
  lines: ReadonlyArray<BomLine>,
  crosswalk: Crosswalk,
  system: CatalogSystem = "rebrickable",
): ReadonlyArray<ResolvedLine> {
  const expanded: ResolvedLine[] = [];
  for (const line of lines) expand(line, null, crosswalk, system, 0, expanded);
  const merged = new Map<string, ResolvedLine>();
  for (const line of expanded) {
    const key = resolvedKey(line);
    const existing = merged.get(key);
    merged.set(key, existing ? { ...existing, quantity: existing.quantity + line.quantity } : line);
  }
  return [...merged.values()];
}

export function toCatalog(
  lines: ReadonlyArray<BomLine>,
  crosswalk: Crosswalk,
  system: CatalogSystem,
): CatalogBom {
  return catalogOf(resolveLines(lines, crosswalk, system), crosswalk, system);
}

export function catalogOf(
  resolved: ReadonlyArray<ResolvedLine>,
  crosswalk: Crosswalk,
  system: CatalogSystem,
): CatalogBom {
  const merged = new Map<string, CatalogLine>();
  const merging = new Map<string, number>();
  const unmapped: UnmappedLine[] = [];
  const custom: ResolvedLine[] = [];
  const thirdParty: ThirdPartyLine[] = [];
  for (const line of resolved) {
    if (isCustomPartId(line.part)) {
      custom.push(line);
      continue;
    }
    const vendor = crosswalk.thirdParty?.get(line.part);
    if (vendor !== undefined) {
      thirdParty.push({ ...line, vendor });
      continue;
    }
    const entry = crosswalk.parts.get(line.part);
    const part = entry?.[system] ?? null;
    const color = catalogColor(crosswalk, entry, line.ldrawColor, system);
    const unsold = entry?.notSoldAlone === true ? { notSoldAlone: true } : {};
    if (color === null) {
      unmapped.push({ ...line, missing: missingMapping(part), ...unsold });
      continue;
    }
    if (part === null) {
      unmapped.push({ ...line, missing: "part", ...unsold });
      continue;
    }
    const key = `${part}\u0000${color}`;
    merging.set(key, (merging.get(key) ?? 0) + line.quantity);
    const existing = merged.get(key);
    const fromKeywordOnly = system === "bricklink" && entry?.bricklinkFromKeywordOnly === true;
    const stickerSheet = (existing?.stickerSheet ?? false) || entry?.stickerSheet === true;
    merged.set(key, {
      part,
      color,
      quantity: stickerSheet ? ONE_SHEET : (existing?.quantity ?? 0) + line.quantity,
      fromKeywordOnly: (existing?.fromKeywordOnly ?? false) || fromKeywordOnly,
      stickerSheet,
    });
  }
  const sorted = [...merged.values()].toSorted((a, b) =>
    a.part === b.part ? a.color - b.color : a.part < b.part ? -1 : 1,
  );
  return { system, lines: sorted, unmapped, custom, thirdParty, folded: foldOf(merged, merging) };
}
