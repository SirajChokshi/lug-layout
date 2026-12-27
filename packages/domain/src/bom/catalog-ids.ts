import { isCustomPartId } from "@brr/schema/bundle";
import type { BomLine } from "./bom-counter.ts";

export type CatalogSystem = "rebrickable" | "bricklink";

interface PartComponent {
  readonly part: string;
  readonly color: number;
}

interface AssemblyPiece extends PartComponent {
  readonly quantity: number;
}

export interface PartAssembly {
  readonly assembly: string;
  readonly with: ReadonlyArray<AssemblyPiece>;
}

export interface PartCrosswalkEntry {
  readonly rebrickable: string | null;
  readonly bricklink: string | null;
  readonly bricklinkFromKeywordOnly?: boolean;
  readonly components?: ReadonlyArray<PartComponent>;
  readonly stickerSheet?: boolean;
  readonly notSoldAlone?: boolean;
  readonly pieceOfPart?: boolean;
  readonly assembledAs?: ReadonlyArray<PartAssembly>;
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
  readonly assembledFrom?: ReadonlyArray<ResolvedLine>;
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
  readonly pieces: ReadonlyArray<ResolvedLine>;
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

export function isPieceOfPart(part: string, crosswalk: Crosswalk): boolean {
  return crosswalk.parts.get(part)?.pieceOfPart === true;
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

function drawnKey(part: string, ldrawColor: number): string {
  return `${part}\u0000${ldrawColor}`;
}

class DrawnPieces {
  private readonly lines: ReadonlyArray<ResolvedLine>;
  private readonly left: number[];
  private readonly at = new Map<string, number[]>();

  constructor(lines: ReadonlyArray<ResolvedLine>) {
    this.lines = lines;
    this.left = lines.map((line) => line.quantity);
    lines.forEach((line, index) => {
      const key = drawnKey(line.part, line.ldrawColor);
      this.at.set(key, [...(this.at.get(key) ?? []), index]);
    });
  }

  private leftAt(index: number): number {
    return this.left[index] ?? 0;
  }

  leftOf(key: string): number {
    return (this.at.get(key) ?? []).reduce((sum, index) => sum + this.leftAt(index), 0);
  }

  take(key: string, wanted: number): ResolvedLine[] {
    const taken: ResolvedLine[] = [];
    let missing = wanted;
    for (const index of this.at.get(key) ?? []) {
      const line = this.lines[index];
      const quantity = Math.min(this.leftAt(index), missing);
      if (line === undefined || quantity === 0) continue;
      this.left[index] = this.leftAt(index) - quantity;
      missing -= quantity;
      taken.push({ ...line, quantity });
    }
    return taken;
  }

  remaining(): ResolvedLine[] {
    return this.lines.flatMap((line, index) =>
      this.leftAt(index) > 0 ? [{ ...line, quantity: this.leftAt(index) }] : [],
    );
  }
}

function piecesOf(line: ResolvedLine, assembly: PartAssembly): ReadonlyMap<string, number> {
  const pieces = new Map([[drawnKey(line.part, line.ldrawColor), 1]]);
  for (const piece of assembly.with) {
    const color = piece.color === INHERITED_COLOR ? line.ldrawColor : piece.color;
    const key = drawnKey(piece.part, color);
    pieces.set(key, (pieces.get(key) ?? 0) + piece.quantity);
  }
  return pieces;
}

function assembled(
  lines: ReadonlyArray<ResolvedLine>,
  crosswalk: Crosswalk,
  system: CatalogSystem,
): ReadonlyArray<ResolvedLine> {
  const drawn = new DrawnPieces(lines);
  const wholes = new Map<string, ResolvedLine>();
  for (const line of lines) {
    for (const assembly of crosswalk.parts.get(line.part)?.assembledAs ?? []) {
      if ((crosswalk.parts.get(assembly.assembly)?.[system] ?? null) === null) continue;
      const pieces = [...piecesOf(line, assembly)];
      const complete = Math.min(
        ...pieces.map(([key, each]) => Math.floor(drawn.leftOf(key) / each)),
      );
      if (complete === 0) continue;
      const key = drawnKey(assembly.assembly, line.ldrawColor);
      const whole = wholes.get(key);
      wholes.set(key, {
        part: assembly.assembly,
        ldrawColor: line.ldrawColor,
        quantity: (whole?.quantity ?? 0) + complete,
        expandedFrom: null,
        assembledFrom: [
          ...(whole?.assembledFrom ?? []),
          ...pieces.flatMap(([piece, each]) => drawn.take(piece, each * complete)),
        ],
      });
    }
  }
  return wholes.size === 0 ? lines : [...drawn.remaining(), ...wholes.values()];
}

export interface SoldAssembled {
  readonly pieces: number;
  readonly parts: number;
}

export function soldAssembled(lines: ReadonlyArray<ResolvedLine>): SoldAssembled {
  let pieces = 0;
  let parts = 0;
  for (const { assembledFrom, quantity } of lines) {
    if (assembledFrom === undefined) continue;
    pieces += assembledFrom.reduce((sum, piece) => sum + piece.quantity, 0);
    parts += quantity;
  }
  return { pieces, parts };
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
  return assembled([...merged.values()], crosswalk, system);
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
  const pieces: ResolvedLine[] = [];
  for (const line of resolved) {
    if (isCustomPartId(line.part)) {
      custom.push(line);
      continue;
    }
    if (isPieceOfPart(line.part, crosswalk)) {
      pieces.push(line);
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
  return {
    system,
    lines: sorted,
    unmapped,
    pieces,
    custom,
    thirdParty,
    folded: foldOf(merged, merging),
  };
}
