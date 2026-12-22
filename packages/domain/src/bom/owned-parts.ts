import { isCustomPartId } from "@brr/schema/bundle";
import {
  ONE_SHEET,
  catalogColor,
  type Crosswalk,
  type MissingMapping,
  type ResolvedLine,
} from "./catalog-ids.ts";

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

export interface OwnBuyLine extends ResolvedLine {
  readonly rebrickable: { readonly part: string; readonly color: number } | null;
  readonly own: number;
  readonly buy: number;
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
}

interface CsvRow {
  readonly line: number;
  readonly text: string;
  readonly cells: ReadonlyArray<string>;
}

const BYTE_ORDER_MARK = "\uFEFF";
const COLUMNS = ["part", "color", "quantity"] as const;
const COLOR_ID = /^-?\d+$/u;
const WHOLE_NUMBER = /^\d+$/u;

function csvRows(text: string): CsvRow[] {
  const source = text.startsWith(BYTE_ORDER_MARK) ? text.slice(BYTE_ORDER_MARK.length) : text;
  const rows: CsvRow[] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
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
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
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
  return rows;
}

function ownedKey(part: string, color: number): string {
  return `${part}\u0000${color}`;
}

export function readOwnedPartsCsv(name: string, text: string): OwnedPartsRead {
  const [header, ...body] = csvRows(text);
  const columns = header?.cells.map((cell) => cell.toLowerCase()) ?? [];
  const [partAt, colorAt, quantityAt] = COLUMNS.map((column) => columns.indexOf(column));
  if (
    partAt === undefined ||
    colorAt === undefined ||
    quantityAt === undefined ||
    partAt < 0 ||
    colorAt < 0 ||
    quantityAt < 0
  ) {
    return {
      ok: false,
      problem: `${name}: the first row must name the columns Part, Color and Quantity`,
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

function unknownParts(crosswalk: Crosswalk, owned: OwnedParts): UnknownOwnedPart[] {
  const knownParts = new Set<string>();
  const knownColors = new Set<number>();
  for (const entry of crosswalk.parts.values()) {
    if (entry.rebrickable !== null) knownParts.add(entry.rebrickable);
  }
  for (const entry of [...crosswalk.colors.values(), crosswalk.stickerSheetColor]) {
    if (entry?.rebrickable != null) knownColors.add(entry.rebrickable);
  }
  return owned.parts.flatMap((owning): UnknownOwnedPart[] => {
    const partKnown = knownParts.has(owning.part);
    const colorKnown = knownColors.has(owning.color);
    if (partKnown && colorKnown) return [];
    const missing: MissingMapping = partKnown ? "color" : colorKnown ? "part" : "part-and-color";
    return [{ ...owning, missing }];
  });
}

function takeOwned(key: string, wanted: number, available: Map<string, number>): number {
  const left = available.get(key) ?? 0;
  const taken = Math.min(left, wanted);
  available.set(key, left - taken);
  return taken;
}

function takeSheet(
  key: string,
  stickers: number,
  available: Map<string, number>,
  sheets: Map<string, boolean>,
): number {
  const owned = sheets.get(key) ?? takeOwned(key, ONE_SHEET, available) === ONE_SHEET;
  sheets.set(key, owned);
  return owned ? stickers : 0;
}

interface Stock {
  readonly available: Map<string, number>;
  readonly sheets: Map<string, boolean>;
}

function ownedStock(owned: OwnedParts): Stock {
  const available = new Map<string, number>();
  for (const owning of owned.parts) {
    const key = ownedKey(owning.part, owning.color);
    available.set(key, (available.get(key) ?? 0) + owning.quantity);
  }
  return { available, sheets: new Map<string, boolean>() };
}

interface BudgetKey {
  readonly key: string;
  readonly part: string;
  readonly color: number;
  readonly stickerSheet: boolean;
}

function budgetKeyOf(line: ResolvedLine, crosswalk: Crosswalk): BudgetKey | null {
  const entry = crosswalk.parts.get(line.part);
  const part = entry?.rebrickable ?? null;
  const color = catalogColor(crosswalk, entry, line.ldrawColor, "rebrickable");
  if (part === null || color === null) return null;
  return { key: ownedKey(part, color), part, color, stickerSheet: entry?.stickerSheet === true };
}

function take(stock: Stock, budget: BudgetKey, wanted: number): number {
  return budget.stickerSheet
    ? takeSheet(budget.key, wanted, stock.available, stock.sheets)
    : takeOwned(budget.key, wanted, stock.available);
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
  readonly budget: BudgetKey;
  quantity: number;
}

export function partsLedger(crosswalk: Crosswalk, owned: OwnedParts): PartsLedger {
  const owning = ownedStock(owned).available;
  const usage = new Map<string, Usage>();
  const remaining = (): Stock => {
    const stock: Stock = { available: new Map(owning), sheets: new Map() };
    for (const { budget, quantity } of usage.values()) take(stock, budget, quantity);
    return stock;
  };
  return {
    use(lines, times) {
      for (const line of lines) {
        if (isCustomPartId(line.part)) continue;
        const budget = budgetKeyOf(line, crosswalk);
        if (!budget) continue;
        const known = usage.get(budget.key);
        const quantity = Math.max(0, (known?.quantity ?? 0) + line.quantity * times);
        if (quantity === 0) usage.delete(budget.key);
        else usage.set(budget.key, { budget, quantity });
      }
    },
    budget() {
      const left = remaining();
      return {
        costOf(candidate, unresolved, singlePart) {
          const stock: Stock = { available: new Map(left.available), sheets: new Map(left.sheets) };
          let parts = 0;
          let toBuy = 0;
          let unbuyable = unresolved;
          const sheetsToBuy = new Set<string>();
          for (const line of candidate) {
            if (isCustomPartId(line.part)) {
              unbuyable += line.quantity;
              continue;
            }
            parts += line.quantity;
            const budget = budgetKeyOf(line, crosswalk);
            if (!budget) {
              toBuy += line.quantity;
              continue;
            }
            const missing = line.quantity - take(stock, budget, line.quantity);
            if (!budget.stickerSheet) toBuy += missing;
            else if (missing > 0 && !left.sheets.has(budget.key) && !sheetsToBuy.has(budget.key)) {
              sheetsToBuy.add(budget.key);
              toBuy += ONE_SHEET;
            }
          }
          if (parts === 0 && unbuyable === 0) return null;
          const [single] = candidate;
          const singleKey =
            singlePart && unbuyable === 0 && single !== undefined
              ? budgetKeyOf(single, crosswalk)
              : null;
          const available =
            singleKey === null || left.sheets.get(singleKey.key) === true
              ? null
              : (left.available.get(singleKey.key) ?? 0);
          return { parts, toBuy, unbuyable, left: available };
        },
      };
    },
  };
}

export function ownVsBuy(
  resolved: ReadonlyArray<ResolvedLine>,
  crosswalk: Crosswalk,
  owned: OwnedParts,
): OwnVsBuy {
  const stock = ownedStock(owned);
  let own = 0;
  let unmatched = 0;
  let custom = 0;
  const lines: OwnBuyLine[] = [];
  for (const line of resolved) {
    if (isCustomPartId(line.part)) {
      custom += line.quantity;
      continue;
    }
    const budget = budgetKeyOf(line, crosswalk);
    if (budget === null) {
      unmatched += line.quantity;
      lines.push({ ...line, rebrickable: null, own: 0, buy: line.quantity });
      continue;
    }
    const { part, color } = budget;
    const taken = take(stock, budget, line.quantity);
    own += taken;
    lines.push({ ...line, rebrickable: { part, color }, own: taken, buy: line.quantity - taken });
  }
  const need = lines.reduce((sum, line) => sum + line.quantity, 0);
  return {
    lines,
    own,
    buy: need - own,
    unmatched,
    custom,
    unknown: unknownParts(crosswalk, owned),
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
  };
}
