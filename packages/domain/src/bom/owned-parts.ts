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

function csvTable(text: string, delimiter: string, mostRows = Infinity): CsvTable {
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
  for (let i = 0; i < source.length && rows.length < mostRows; i++) {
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
  if (rows.length < mostRows) endRow(source.length);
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
  const delimiter = DELIMITERS.find(
    (candidate) => ownedColumns(csvTable(text, candidate, 1).rows[0]) !== null,
  );
  const { rows, unclosedQuote } =
    delimiter === undefined ? { rows: [], unclosedQuote: null } : csvTable(text, delimiter);
  const [header, ...body] = rows;
  const [partAt, colorAt, quantityAt] = ownedColumns(header) ?? [];
  if (partAt === undefined || colorAt === undefined || quantityAt === undefined) {
    return {
      ok: false,
      problem: `${name}: the first row must name the columns Part, Color and Quantity`,
    };
  }
  if (unclosedQuote !== null) {
    return {
      ok: false,
      problem: `${name}: line ${unclosedQuote} opens a quote that is never closed, so the rows after it can't be read`,
    };
  }
  const totals = new Map<string, OwnedPart>();
  const rejected: RejectedRow[] = [];
  for (const row of body) {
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

export function summedOwnedParts(name: string, lists: ReadonlyArray<OwnedParts>): OwnedParts {
  const totals = new Map<string, OwnedPart>();
  for (const list of lists) {
    for (const owned of list.parts) {
      const key = ownedKey(owned.part, owned.color);
      const quantity = (totals.get(key)?.quantity ?? 0) + owned.quantity;
      totals.set(key, { part: owned.part, color: owned.color, quantity });
    }
  }
  const parts = [...totals.values()];
  return {
    name,
    parts,
    total: parts.reduce((sum, p) => sum + p.quantity, 0),
    rejected: lists.flatMap((list) => list.rejected),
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

const NOTHING_OWNED: OwnedParts = { name: "", parts: [], total: 0, rejected: [] };

class OwnedStock {
  private left: PartCounts = new Map();
  private readonly sheets = new Map<string, number>();
  private moulds: ReadonlyMap<string, ReadonlyArray<string>> | null = null;
  private base: PartCounts | null = null;

  constructor(
    owned: OwnedParts,
    private readonly equivalents: OwnedEquivalents,
    private readonly wantedSheets: ReadonlyMap<string, number>,
  ) {
    for (const { part, color, quantity } of owned.parts) addPart(this.left, part, color, quantity);
  }

  take(part: string, color: number, wanted: number): number {
    const byColor = this.left.has(part) ? undefined : this.base?.get(part);
    if (byColor) this.left.set(part, new Map(byColor));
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

  holdsSheets(part: string, color: number): boolean {
    return (this.sheets.get(ownedKey(part, color)) ?? 0) > 0;
  }

  countOf(part: string, color: number): number {
    return (this.left.get(part) ?? this.base?.get(part))?.get(color) ?? 0;
  }

  leftInMould(part: string, color: number): number {
    const inMould = this.otherMoulds().get(this.equivalents.mouldOf(part)) ?? [];
    return inMould.reduce((left, other) => left + this.countOf(other, color), 0);
  }

  copy(): OwnedStock {
    const copied = new OwnedStock(NOTHING_OWNED, this.equivalents, this.wantedSheets);
    copied.base = this.left;
    for (const [key, held] of this.sheets) copied.sheets.set(key, held);
    copied.moulds = this.otherMoulds();
    return copied;
  }

  private sheetsWanted(part: string): number {
    return this.wantedSheets.get(part) ?? ONE_SHEET;
  }

  otherMoulds(): ReadonlyMap<string, ReadonlyArray<string>> {
    if (this.moulds) return this.moulds;
    const byMould = new Map<string, string[]>();
    for (const part of this.left.keys()) {
      const mould = this.equivalents.mouldOf(part);
      const parts = byMould.get(mould);
      if (parts) parts.push(part);
      else byMould.set(mould, [part]);
    }
    this.moulds = byMould;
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
    this.moulds = null;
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

export interface BudgetCost {
  readonly parts: number;
  readonly toBuy: number;
  readonly unbuyable: number;
  readonly left: number | null;
}

export interface PartsBudget {
  costOf(
    candidate: ReadonlyArray<ResolvedLine>,
    unresolved: number,
    singlePart: boolean,
  ): BudgetCost | null;
}

export interface PartsLedger {
  use(lines: ReadonlyArray<ResolvedLine>, times: number): void;
  budget(): PartsBudget;
}

interface Usage {
  readonly line: ResolvedLine;
  quantity: number;
}

interface StockRun {
  readonly needed: ReadonlyArray<NeededLine>;
  readonly unsplit: OwnedStock;
  readonly stock: OwnedStock;
}

function stockRun(
  lines: ReadonlyArray<ResolvedLine>,
  crosswalk: Crosswalk,
  owned: OwnedParts,
  equivalents: OwnedEquivalents,
): StockRun {
  const needed = lines.map((line) => neededLine(line, crosswalk));
  const wanted = sheetsWanted(ONE_OF_EACH_SHEET, crosswalk, "rebrickable");
  const stock = new OwnedStock(owned, equivalents, wanted);
  takeSameAndOtherMoulds(needed, stock, equivalents);
  const unsplit = stock.copy();
  stock.splitAssemblies();
  takeSameAndOtherMoulds(needed, stock, equivalents);
  return { needed, unsplit, stock };
}

function sheetsToBuy(needed: ReadonlyArray<NeededLine>): Set<string> {
  const keys = new Set<string>();
  for (const { rebrickable, sheet, buy } of needed) {
    if (sheet && rebrickable !== null && buy > 0) {
      keys.add(ownedKey(rebrickable.part, rebrickable.color));
    }
  }
  return keys;
}

function plainToBuy(needed: ReadonlyArray<NeededLine>): number {
  let toBuy = 0;
  for (const { rebrickable, sheet, buy } of needed) {
    if (rebrickable === null || !sheet) toBuy += buy;
  }
  return toBuy;
}

function toBuyOf({ needed }: StockRun): number {
  return plainToBuy(needed) + sheetsToBuy(needed).size * ONE_SHEET;
}

function stillToBuy(
  used: StockRun,
  usedSheets: ReadonlySet<string>,
  needed: ReadonlyArray<NeededLine>,
  equivalents: OwnedEquivalents,
): number {
  takeSameAndOtherMoulds(needed, used.stock.copy(), equivalents);
  let sheets = 0;
  for (const key of sheetsToBuy(needed)) if (!usedSheets.has(key)) sheets += ONE_SHEET;
  return plainToBuy(needed) + sheets;
}

function ownedAssemblies(owned: OwnedParts, equivalents: OwnedEquivalents): Set<string> {
  const assemblies = new Set<string>();
  for (const { part, color } of owned.parts) {
    if (equivalents.compositionOf(part) !== undefined) {
      assemblies.add(ownedKey(equivalents.mouldOf(part), color));
    }
  }
  return assemblies;
}

function leftOf(stock: OwnedStock, { rebrickable, sheet }: NeededLine): number | null {
  if (rebrickable === null) return null;
  const { part, color } = rebrickable;
  if (sheet) return stock.holdsSheets(part, color) ? null : stock.countOf(part, color);
  return stock.leftInMould(part, color);
}

export function partsLedger(
  crosswalk: Crosswalk,
  owned: OwnedParts,
  equivalents: OwnedEquivalents,
): PartsLedger {
  const usage = new Map<string, Usage>();
  const assemblies = ownedAssemblies(owned, equivalents);
  const takesAnOwnedAssembly = ({ rebrickable }: NeededLine): boolean =>
    rebrickable !== null &&
    assemblies.has(ownedKey(equivalents.mouldOf(rebrickable.part), rebrickable.color));
  return {
    use(lines, times) {
      for (const line of lines) {
        if (isCustomPartId(line.part)) continue;
        const key = `${line.part}\u0000${line.ldrawColor}`;
        const quantity = Math.max(0, (usage.get(key)?.quantity ?? 0) + line.quantity * times);
        if (quantity === 0) usage.delete(key);
        else usage.set(key, { line, quantity });
      }
    },
    budget() {
      const lines = [...usage.values()].map(({ line, quantity }) => ({ ...line, quantity }));
      const used = stockRun(lines, crosswalk, owned, equivalents);
      const usedSheets = sheetsToBuy(used.needed);
      let usedToBuy: number | null = null;
      const exactlyToBuy = (buying: ReadonlyArray<ResolvedLine>): number => {
        usedToBuy ??= toBuyOf(used);
        const together = stockRun([...lines, ...buying], crosswalk, owned, equivalents);
        return Math.max(0, toBuyOf(together) - usedToBuy);
      };
      return {
        costOf(candidate, unresolved, singlePart) {
          let parts = 0;
          let unbuyable = unresolved;
          const buying: ResolvedLine[] = [];
          for (const line of candidate) {
            if (isCustomPartId(line.part)) {
              unbuyable += line.quantity;
              continue;
            }
            parts += line.quantity;
            buying.push(line);
          }
          if (parts === 0 && unbuyable === 0) return null;
          const needed = buying.map((line) => neededLine(line, crosswalk));
          const exact = needed.some(takesAnOwnedAssembly);
          const [single] = needed;
          const left =
            singlePart && unbuyable === 0 && single !== undefined
              ? leftOf(exact ? used.unsplit : used.stock, single)
              : null;
          const toBuy = exact
            ? exactlyToBuy(buying)
            : stillToBuy(used, usedSheets, needed, equivalents);
          return { parts, toBuy, unbuyable, left };
        },
      };
    },
  };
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
