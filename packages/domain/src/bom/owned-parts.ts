import { isCustomPartId } from "@brr/schema/bundle";
import {
  ONE_SHEET,
  catalogColor,
  type Crosswalk,
  type MissingMapping,
  type ResolvedLine,
} from "./catalog-ids.ts";
import type { AssemblyComponent } from "./set-match.ts";
import { ONE_OF_EACH_SHEET, sheetsWanted, type SheetCopies } from "./sheet-copies.ts";

interface OwnedPart {
  readonly part: string;
  readonly color: number;
  readonly quantity: number;
}

interface RejectedRow {
  readonly line: number;
  readonly text: string;
}

export interface OwnedParts {
  readonly name: string;
  readonly parts: ReadonlyArray<OwnedPart>;
  readonly total: number;
  readonly rejected: ReadonlyArray<RejectedRow>;
}

export type OwnedPartsRead =
  | { readonly ok: true; readonly owned: OwnedParts }
  | { readonly ok: false; readonly problem: string };

export interface OwnedEquivalents {
  mouldOf(rebrickablePart: string): string;
  compositionOf(rebrickablePart: string): ReadonlyArray<AssemblyComponent> | undefined;
}

export const EXACT_PARTS_ONLY: OwnedEquivalents = {
  mouldOf: (part) => part,
  compositionOf: () => undefined,
};

interface OtherMould {
  readonly part: string;
  readonly quantity: number;
}

export interface OwnBuyLine extends ResolvedLine {
  readonly rebrickable: { readonly part: string; readonly color: number } | null;
  readonly own: number;
  readonly buy: number;
  readonly inOtherMoulds: ReadonlyArray<OtherMould>;
}

export interface UnknownOwnedPart extends OwnedPart {
  readonly missing: MissingMapping;
}

export interface OwnVsBuy {
  readonly lines: ReadonlyArray<OwnBuyLine>;
  readonly own: number;
  readonly buy: number;
  readonly unmatched: number;
  readonly custom: number;
  readonly unknown: ReadonlyArray<UnknownOwnedPart>;
  readonly shortfall: ReadonlyArray<ResolvedLine>;
  readonly sheetsShort: SheetCopies;
}

interface CsvRow {
  readonly line: number;
  readonly text: string;
  readonly cells: ReadonlyArray<string>;
}

const BYTE_ORDER_MARK = "\uFEFF";
const COLUMNS = ["part", "color", "quantity"] as const;
const DELIMITERS = [",", ";", "\t"] as const;
const COLOR_ID = /^-?\d+$/u;
const WHOLE_NUMBER = /^\d+$/u;

interface CsvTable {
  readonly rows: ReadonlyArray<CsvRow>;
  readonly unclosedQuote: number | null;
}

function csvTable(text: string, delimiter: string): CsvTable {
  const source = text.startsWith(BYTE_ORDER_MARK) ? text.slice(BYTE_ORDER_MARK.length) : text;
  const rows: CsvRow[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  let quoteLine = 1;
  let line = 1;
  let rowLine = 1;
  let rowStart = 0;
  const endRow = (end: number): void => {
    cells.push(cell);
    const raw = source.slice(rowStart, end);
    if (raw.trim() !== "")
      rows.push({ line: rowLine, text: raw, cells: cells.map((c) => c.trim()) });
    cells = [];
    cell = "";
  };
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"' && source[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        if (ch === "\n" || (ch === "\r" && source[i + 1] !== "\n")) line++;
        cell += ch;
      }
    } else if (ch === '"' && cell.trim() === "") {
      quoted = true;
      quoteLine = line;
      cell = "";
    } else if (ch === delimiter) {
      cells.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      endRow(i);
      if (ch === "\r" && source[i + 1] === "\n") i++;
      line++;
      rowLine = line;
      rowStart = i + 1;
    } else {
      cell += ch;
    }
  }
  endRow(source.length);
  return { rows, unclosedQuote: quoted ? quoteLine : null };
}

function ownedColumns(header: CsvRow | undefined): ReadonlyArray<number> | null {
  const names = header?.cells.map((cell) => cell.toLowerCase()) ?? [];
  const columns = COLUMNS.map((column) => names.indexOf(column));
  return columns.includes(-1) ? null : columns;
}

function ownedKey(part: string, color: number): string {
  return `${part}\u0000${color}`;
}

export function readOwnedPartsCsv(name: string, text: string): OwnedPartsRead {
  const read = DELIMITERS.map((delimiter) => {
    const { rows, unclosedQuote } = csvTable(text, delimiter);
    const [header, ...body] = rows;
    return { columns: ownedColumns(header), body, unclosedQuote };
  }).find(({ columns }) => columns !== null);
  const [partAt, colorAt, quantityAt] = read?.columns ?? [];
  if (
    read === undefined ||
    partAt === undefined ||
    colorAt === undefined ||
    quantityAt === undefined
  ) {
    return {
      ok: false,
      problem: `${name}: the first row must name the columns Part, Color and Quantity`,
    };
  }
  if (read.unclosedQuote !== null) {
    return {
      ok: false,
      problem: `${name}: line ${read.unclosedQuote} opens a quote that is never closed, so the rows after it can't be read`,
    };
  }
  const totals = new Map<string, OwnedPart>();
  const rejected: RejectedRow[] = [];
  for (const row of read.body) {
    const part = row.cells[partAt] ?? "";
    const colorText = row.cells[colorAt] ?? "";
    const quantityText = row.cells[quantityAt] ?? "";
    const color = Number(colorText);
    const key = ownedKey(part, color);
    const quantity = (totals.get(key)?.quantity ?? 0) + Number(quantityText);
    if (
      part === "" ||
      !COLOR_ID.test(colorText) ||
      !Number.isSafeInteger(color) ||
      !WHOLE_NUMBER.test(quantityText) ||
      Number(quantityText) === 0 ||
      !Number.isSafeInteger(quantity)
    ) {
      rejected.push({ line: row.line, text: row.text });
      continue;
    }
    totals.set(key, { part, color, quantity });
  }
  const parts = [...totals.values()];
  return {
    ok: true,
    owned: { name, parts, total: parts.reduce((sum, p) => sum + p.quantity, 0), rejected },
  };
}

function unknownParts(
  crosswalk: Crosswalk,
  owned: OwnedParts,
  equivalents: OwnedEquivalents,
): UnknownOwnedPart[] {
  const knownParts = new Set<string>();
  const knownColors = new Set<number>();
  for (const entry of crosswalk.parts.values()) {
    if (entry.rebrickable !== null) knownParts.add(entry.rebrickable);
  }
  for (const entry of [...crosswalk.colors.values(), crosswalk.stickerSheetColor]) {
    if (entry?.rebrickable != null) knownColors.add(entry.rebrickable);
  }
  const knownMoulds = new Set([...knownParts].map((part) => equivalents.mouldOf(part)));
  return owned.parts.flatMap((owning): UnknownOwnedPart[] => {
    const partKnown =
      knownParts.has(owning.part) ||
      knownMoulds.has(equivalents.mouldOf(owning.part)) ||
      equivalents.compositionOf(owning.part) !== undefined;
    const colorKnown = knownColors.has(owning.color);
    if (partKnown && colorKnown) return [];
    const missing: MissingMapping = partKnown ? "color" : colorKnown ? "part" : "part-and-color";
    return [{ ...owning, missing }];
  });
}

type PartCounts = Map<string, Map<number, number>>;

function addPart(counts: PartCounts, part: string, color: number, quantity: number): void {
  const byColor = counts.get(part) ?? new Map<number, number>();
  byColor.set(color, (byColor.get(color) ?? 0) + quantity);
  counts.set(part, byColor);
}

function takePart(counts: PartCounts, part: string, color: number, wanted: number): number {
  const byColor = counts.get(part);
  const left = byColor?.get(color) ?? 0;
  const taken = Math.min(left, wanted);
  if (taken > 0) byColor?.set(color, left - taken);
  return taken;
}

class OwnedStock {
  private left: PartCounts = new Map();
  private readonly sheets = new Map<string, number>();

  constructor(
    owned: OwnedParts,
    private readonly equivalents: OwnedEquivalents,
    private readonly wantedSheets: ReadonlyMap<string, number>,
  ) {
    for (const { part, color, quantity } of owned.parts) addPart(this.left, part, color, quantity);
  }

  take(part: string, color: number, wanted: number): number {
    return takePart(this.left, part, color, wanted);
  }

  takeSheets(part: string, color: number, stickers: number): number {
    const key = ownedKey(part, color);
    const wanted = this.sheetsWanted(part);
    const held = this.sheets.get(key) ?? 0;
    const owned = held + this.take(part, color, wanted - held);
    this.sheets.set(key, owned);
    return Math.floor((stickers * owned) / wanted);
  }

  sheetsShort(part: string, color: number): number {
    return this.sheetsWanted(part) - (this.sheets.get(ownedKey(part, color)) ?? 0);
  }

  private sheetsWanted(part: string): number {
    return this.wantedSheets.get(part) ?? ONE_SHEET;
  }

  otherMoulds(): ReadonlyMap<string, ReadonlyArray<string>> {
    const byMould = new Map<string, string[]>();
    for (const part of this.left.keys()) {
      const mould = this.equivalents.mouldOf(part);
      const parts = byMould.get(mould);
      if (parts) parts.push(part);
      else byMould.set(mould, [part]);
    }
    return byMould;
  }

  splitAssemblies(): void {
    const split: PartCounts = new Map();
    for (const [part, byColor] of this.left) {
      const components = this.equivalents.compositionOf(part);
      for (const [color, quantity] of byColor) {
        if (components === undefined) addPart(split, part, color, quantity);
        for (const component of components ?? []) {
          addPart(split, component.part, component.color ?? color, component.quantity * quantity);
        }
      }
    }
    this.left = split;
  }
}

interface NeededLine {
  readonly line: ResolvedLine;
  readonly rebrickable: { readonly part: string; readonly color: number } | null;
  readonly sheet: boolean;
  buy: number;
  readonly inOtherMoulds: Map<string, number>;
}

function takeSameAndOtherMoulds(
  needed: ReadonlyArray<NeededLine>,
  stock: OwnedStock,
  equivalents: OwnedEquivalents,
): void {
  for (const need of needed) {
    if (need.rebrickable === null || need.buy === 0) continue;
    const { part, color } = need.rebrickable;
    if (need.sheet) {
      need.buy = need.line.quantity - stock.takeSheets(part, color, need.line.quantity);
    } else {
      need.buy -= stock.take(part, color, need.buy);
    }
  }
  const byMould = stock.otherMoulds();
  for (const need of needed) {
    if (need.rebrickable === null || need.sheet) continue;
    const { part, color } = need.rebrickable;
    for (const other of byMould.get(equivalents.mouldOf(part)) ?? []) {
      const taken = stock.take(other, color, need.buy);
      if (taken === 0) continue;
      need.buy -= taken;
      need.inOtherMoulds.set(other, (need.inOtherMoulds.get(other) ?? 0) + taken);
    }
  }
}

function neededLine(line: ResolvedLine, crosswalk: Crosswalk): NeededLine {
  const entry = crosswalk.parts.get(line.part);
  const part = entry?.rebrickable ?? null;
  const color = catalogColor(crosswalk, entry, line.ldrawColor, "rebrickable");
  return {
    line,
    rebrickable: part === null || color === null ? null : { part, color },
    sheet: entry?.stickerSheet === true,
    buy: line.quantity,
    inOtherMoulds: new Map(),
  };
}

function ownBuyLine({ line, rebrickable, buy, inOtherMoulds }: NeededLine): OwnBuyLine {
  return {
    ...line,
    rebrickable,
    own: line.quantity - buy,
    buy,
    inOtherMoulds: [...inOtherMoulds].map(([part, quantity]) => ({ part, quantity })),
  };
}

function quantityOf(lines: ReadonlyArray<ResolvedLine>): number {
  return lines.reduce((sum, line) => sum + line.quantity, 0);
}

export function ownVsBuy(
  resolved: ReadonlyArray<ResolvedLine>,
  crosswalk: Crosswalk,
  owned: OwnedParts,
  equivalents: OwnedEquivalents,
  copies: SheetCopies = ONE_OF_EACH_SHEET,
): OwnVsBuy {
  const custom = resolved.filter((line) => isCustomPartId(line.part));
  const needed = resolved
    .filter((line) => !isCustomPartId(line.part))
    .map((line) => neededLine(line, crosswalk));
  const stock = new OwnedStock(owned, equivalents, sheetsWanted(copies, crosswalk, "rebrickable"));
  takeSameAndOtherMoulds(needed, stock, equivalents);
  stock.splitAssemblies();
  takeSameAndOtherMoulds(needed, stock, equivalents);
  const lines = needed.map(ownBuyLine);
  return {
    lines,
    own: lines.reduce((sum, line) => sum + line.own, 0),
    buy: lines.reduce((sum, line) => sum + line.buy, 0),
    unmatched: quantityOf(lines.filter((line) => line.rebrickable === null)),
    custom: quantityOf(custom),
    unknown: unknownParts(crosswalk, owned, equivalents),
    shortfall: lines.flatMap((line): ResolvedLine[] =>
      line.buy > 0
        ? [
            {
              part: line.part,
              ldrawColor: line.ldrawColor,
              quantity: line.buy,
              expandedFrom: line.expandedFrom,
            },
          ]
        : [],
    ),
    sheetsShort: new Map(
      needed.flatMap(({ line, rebrickable, sheet }) => {
        const wanted = copies.get(line.part);
        if (!sheet || wanted === undefined) return [];
        const short =
          rebrickable === null ? wanted : stock.sheetsShort(rebrickable.part, rebrickable.color);
        return short > 0 ? [[line.part, short] as const] : [];
      }),
    ),
  };
}
