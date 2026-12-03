import type { LduRect, TableTop } from "@brr/domain";
import { lduFromMm } from "@brr/math";
import { cmText, studsText } from "../edit/size-labels.ts";
import type { PlanSheet, SheetPlacement } from "../plan/plan-sheet.ts";
import type { DrawItem, Paint, Point, TextStyle } from "./draw-list.ts";
import { drawableRings } from "./plan-drawing.ts";
import { homeTable, placementsBox, tableLabel } from "./sheet-areas.ts";
import { plural, text, type Block } from "./sheet-blocks.ts";
import { PAINTS, SMALL_MM, TEXT_MM } from "./sheet-paints.ts";
import { SheetType } from "./sheet-type.ts";
import type { ISheetTypeface } from "./sheet-typeface.ts";
import type { TableHeights } from "./table-heights.ts";

export interface KeyTable {
  readonly widthMm: number;
  readonly rowHeightMm: number;
  readonly rowCount: number;
  breaksBefore(row: number): boolean;
  column(from: number, to: number, continuing: boolean): Block;
}

export const KEY_ROW_MM = 5;
const RULE_LIFT_MM = 3.5;
const BASELINE_LIFT_MM = 1;
const COLUMN_GAP_CHARACTERS = 2;
const NARROWEST_NAME_CHARACTERS = 16;
const SWATCH_WIDTH_MM = 6;
const SWATCH_HEIGHT_MM = 3;
const PLACEMENT_TITLE = "Key: numbers on the plan, by table";
const TABLE_TITLE = "Tables: numbers on the plan";
const OFF_TABLES = "Not on a table";
const OFF_TABLES_FROM_WALLS = "Not on a table (from the room walls)";
const CONTINUED = " (continued)";
const NOT_DRAWN = "not drawn";
const HEADERS = {
  number: "No.",
  parts: "Parts",
  placement: "Placement",
  where: "From left, back edge",
} as const;

class KeyType {
  readonly rowMm: number;
  readonly textBold: TextStyle;
  readonly small: TextStyle;
  readonly smallBold: TextStyle;
  readonly smallEnd: TextStyle;
  readonly smallBoldEnd: TextStyle;

  constructor(readonly type: SheetType) {
    this.rowMm = type.mm(KEY_ROW_MM);
    this.textBold = type.style(TEXT_MM, { bold: true });
    this.small = type.style(SMALL_MM);
    this.smallBold = type.style(SMALL_MM, { bold: true });
    this.smallEnd = type.style(SMALL_MM, { anchor: "end" });
    this.smallBoldEnd = type.style(SMALL_MM, { anchor: "end", bold: true });
  }

  baseline(row: number): number {
    return (row + 1) * this.rowMm - this.type.mm(BASELINE_LIFT_MM);
  }

  ruleAt(y: number, widthMm: number, paint: Paint = PAINTS.rule): DrawItem {
    const lifted = y - this.type.mm(RULE_LIFT_MM);
    return rule([0, lifted], [widthMm, lifted], paint);
  }
}

function rule(from: Point, to: Point, paint: Paint = PAINTS.rule): DrawItem {
  return { kind: "line", role: "rule", paint, from, to };
}

const NAME_BREAKS = /(?<=[-_./])/u;

function namePieces(word: string): ReadonlyArray<string> {
  return word.split(NAME_BREAKS).filter((piece) => piece !== "");
}

function longestPiece(line: string): number {
  return Math.max(
    0,
    ...line.split(" ").flatMap((word) => namePieces(word).map((piece) => [...piece].length)),
  );
}

interface KeyEntry {
  readonly number: number;
  readonly placements: ReadonlyArray<SheetPlacement>;
}

function keyEntries(placements: ReadonlyArray<SheetPlacement>): ReadonlyArray<KeyEntry> {
  const byNumber = new Map<number, SheetPlacement[]>();
  for (const placement of placements) {
    const listed = byNumber.get(placement.number);
    if (listed) listed.push(placement);
    else byNumber.set(placement.number, [placement]);
  }
  return [...byNumber].map(([number, listed]) => ({ number, placements: listed }));
}

function placementLine(placement: SheetPlacement): string {
  const notes = [placement.name];
  if (placement.flagged) notes.push("plan issue");
  if (!drawableRings(placement.rings)) notes.push("not drawn: no finite footprint");
  return notes.join(" · ");
}

function sideBySideLine(placements: ReadonlyArray<SheetPlacement>): string {
  const [first] = placements;
  const notes = [
    `${placements.length.toLocaleString("en-US")} × ${first?.name ?? ""} · side by side`,
  ];
  if (placements.some((placement) => placement.flagged)) notes.push("plan issue");
  return notes.join(" · ");
}

function runLine(pieces: ReadonlyArray<SheetPlacement>): string {
  const counts = new Map<string, number>();
  for (const piece of pieces) counts.set(piece.name, (counts.get(piece.name) ?? 0) + 1);
  const listed = [...counts]
    .toSorted(([a, aCount], [b, bCount]) => bCount - aCount || a.localeCompare(b))
    .map(([name, count]) => `${count.toLocaleString("en-US")} × ${name}`)
    .join(", ");
  const notes = [`Track run, ${plural(pieces.length, "piece", "pieces")}: ${listed}`];
  if (pieces.some((piece) => piece.flagged)) notes.push("plan issue");
  const undrawn = pieces.filter((piece) => !drawableRings(piece.rings)).length;
  if (undrawn > 0)
    notes.push(`${plural(undrawn, "piece", "pieces")} not drawn: no finite footprint`);
  return notes.join(" · ");
}

function entryLine({ placements }: KeyEntry): string {
  const [only] = placements;
  if (placements.length === 1 && only !== undefined) return placementLine(only);
  return only?.segment === "track" ? runLine(placements) : sideBySideLine(placements);
}

function entryParts({ placements }: KeyEntry): number {
  return placements.reduce((sum, placement) => sum + placement.parts, 0);
}

interface PlacedEntry {
  readonly entry: KeyEntry;
  readonly line: string;
  readonly where: string;
}

interface EntryGroup {
  readonly title: string | null;
  readonly entries: ReadonlyArray<PlacedEntry>;
}

function finiteRect(rect: LduRect): boolean {
  return [rect.minX, rect.minZ, rect.maxX, rect.maxZ].every(Number.isFinite);
}

function measured(box: LduRect | null, from: LduRect | null): string {
  if (box === null || from === null || !finiteRect(from)) return NOT_DRAWN;
  const left = box.minX - from.minX;
  const back = box.minZ - from.minZ;
  return `${studsText(left)}, ${studsText(back)} studs · ${cmText(left)}, ${cmText(back)} cm`;
}

function entryGroups(
  sheet: PlanSheet,
  entries: ReadonlyArray<KeyEntry>,
  positions: boolean,
): EntryGroup[] {
  const byTable = new Map<TableTop | null, PlacedEntry[]>();
  for (const entry of entries) {
    const box = placementsBox(entry.placements);
    const table = box === null ? null : homeTable(box, sheet.tables);
    const from = table === null ? (finiteRect(sheet.room) ? sheet.room : null) : table.surface;
    const placed: PlacedEntry = { entry, line: entryLine(entry), where: measured(box, from) };
    const listed = byTable.get(table);
    if (listed) listed.push(placed);
    else byTable.set(table, [placed]);
  }
  const groups: EntryGroup[] = [];
  for (const table of sheet.tables) {
    const listed = byTable.get(table);
    if (listed) groups.push({ title: tableLabel(table), entries: listed });
  }
  const off = byTable.get(null);
  if (off) {
    const fromWalls = positions && finiteRect(sheet.room);
    const title = sheet.tables.length === 0 ? null : fromWalls ? OFF_TABLES_FROM_WALLS : OFF_TABLES;
    groups.push({ title, entries: off });
  }
  return groups;
}

type PlacementRow =
  | { readonly kind: "title"; readonly text: string }
  | { readonly kind: "header" }
  | { readonly kind: "group"; readonly title: string; readonly continued: boolean }
  | {
      readonly kind: "placement";
      readonly placed: PlacedEntry;
      readonly label: string;
      readonly group: string | null;
    }
  | { readonly kind: "continuation"; readonly text: string; readonly group: string | null }
  | { readonly kind: "total" };

const KEPT_WITH_NEXT: ReadonlySet<PlacementRow["kind"]> = new Set(["title", "header", "group"]);
const KEPT_WITH_PREVIOUS: ReadonlySet<PlacementRow["kind"]> = new Set(["continuation"]);

interface KeyColumns {
  readonly partsRight: number;
  readonly label: number;
  readonly where: number;
  readonly width: number;
}

export class PlacementKey implements KeyTable {
  readonly widthMm: number;
  readonly rowHeightMm: number;
  private readonly keyType: KeyType;
  private readonly columns: KeyColumns;
  private readonly rows: ReadonlyArray<PlacementRow>;
  private readonly placementCount: number;
  private readonly partTotal: number;

  constructor(
    private readonly typeface: ISheetTypeface,
    sheet: PlanSheet,
    maxWidthMm: number,
    type: SheetType = SheetType.ACTUAL,
    private readonly positions = false,
  ) {
    this.keyType = new KeyType(type);
    this.rowHeightMm = this.keyType.rowMm;
    const entries = keyEntries(sheet.placements);
    const groups = entryGroups(sheet, entries, positions);
    this.placementCount = sheet.placements.length;
    this.partTotal = sheet.placements.reduce((sum, placement) => sum + placement.parts, 0);
    this.columns = this.columnsFor(groups, maxWidthMm);
    this.widthMm = this.columns.width;
    this.rows = this.rowsFor(groups);
  }

  get rowCount(): number {
    return this.rows.length;
  }

  breaksBefore(row: number): boolean {
    const at = this.rows[row];
    const before = this.rows[row - 1];
    return (
      at !== undefined &&
      !KEPT_WITH_PREVIOUS.has(at.kind) &&
      (before === undefined || !KEPT_WITH_NEXT.has(before.kind))
    );
  }

  column(from: number, to: number, continuing: boolean): Block {
    const shown = this.rows.slice(from, to);
    const [first] = shown;
    const midGroup =
      first !== undefined && (first.kind === "placement" || first.kind === "continuation")
        ? first.group
        : null;
    const placementsContinue = shown.some(
      (row) => row.kind === "placement" || row.kind === "continuation",
    );
    const rows: PlacementRow[] = [
      ...(continuing && placementsContinue ? [{ kind: "header" } satisfies PlacementRow] : []),
      ...(continuing && midGroup !== null
        ? [{ kind: "group", title: midGroup, continued: true } satisfies PlacementRow]
        : []),
      ...shown,
    ];
    const { keyType } = this;
    return {
      width: this.widthMm,
      height: rows.length * keyType.rowMm,
      items: rows.flatMap((row, i) => this.row(row, keyType.baseline(i))),
    };
  }

  private widthOf(content: string, sizeMm: number): number {
    return this.typeface.widthMm(content, sizeMm);
  }

  private wrappedName(name: string, sizeMm: number, widthMm: number): ReadonlyArray<string> {
    const fits = (line: string): boolean => this.widthOf(line, sizeMm) <= widthMm;
    const lines: string[] = [];
    let line = "";
    for (const word of name.split(" ")) {
      const spaced = line === "" ? word : `${line} ${word}`;
      if (fits(spaced)) {
        line = spaced;
        continue;
      }
      if (line !== "") lines.push(line);
      line = "";
      for (const piece of namePieces(word)) {
        if (fits(`${line}${piece}`)) {
          line = `${line}${piece}`;
          continue;
        }
        if (line !== "") lines.push(line);
        const broken = this.typeface.wrapped(piece, sizeMm, widthMm);
        lines.push(...broken.slice(0, -1));
        line = broken.at(-1) ?? "";
      }
    }
    if (line !== "" || lines.length === 0) lines.push(line);
    return lines;
  }

  private columnsFor(groups: ReadonlyArray<EntryGroup>, maxWidthMm: number): KeyColumns {
    const { type } = this.keyType;
    const size = type.smallMm;
    const gap = this.widthOf("x".repeat(COLUMN_GAP_CHARACTERS), size);
    const placed = groups.flatMap((group) => group.entries);
    const widest = (values: ReadonlyArray<string>): number =>
      Math.max(...values.map((value) => this.widthOf(value, size)));
    const numberWidth = widest([
      HEADERS.number,
      ...placed.map(({ entry }) => String(entry.number)),
    ]);
    const partsWidth = this.positions
      ? 0
      : widest([
          HEADERS.parts,
          this.partTotal.toLocaleString("en-US"),
          ...placed.map(({ entry }) => entryParts(entry).toLocaleString("en-US")),
        ]);
    const whereWidth = this.positions
      ? gap + widest([HEADERS.where, ...placed.map(({ where }) => where)])
      : 0;
    const partsRight = this.positions ? numberWidth : numberWidth + gap + partsWidth;
    const label = partsRight + gap;
    const fixed = label + whereWidth;
    const natural = Math.max(
      this.widthOf(HEADERS.placement, size),
      ...placed.map(({ line }) => this.widthOf(line, size)),
      ...groups.map((group) =>
        group.title === null ? 0 : this.widthOf(`${group.title}${CONTINUED}`, size) - label,
      ),
    );
    const longest = Math.max(
      NARROWEST_NAME_CHARACTERS,
      ...placed.map(({ line }) => longestPiece(line)),
    );
    const narrowest = this.widthOf("x".repeat(longest), size);
    const titleWidth = this.widthOf(PLACEMENT_TITLE, type.textMm);
    const width = Math.max(
      Math.min(fixed + natural, Math.max(maxWidthMm, fixed + narrowest)),
      Math.min(titleWidth, maxWidthMm),
    );
    const labelWidth = Math.max(width - fixed, narrowest);
    return { partsRight, label, where: label + labelWidth + gap, width };
  }

  private rowsFor(groups: ReadonlyArray<EntryGroup>): ReadonlyArray<PlacementRow> {
    const size = this.keyType.type.smallMm;
    const labelWidth = this.columns.where - this.columns.label;
    const rows: PlacementRow[] = [
      ...this.typeface
        .wrapped(PLACEMENT_TITLE, this.keyType.type.textMm, this.columns.width)
        .map((line): PlacementRow => ({ kind: "title", text: line })),
      { kind: "header" },
    ];
    for (const group of groups) {
      if (group.title !== null) rows.push({ kind: "group", title: group.title, continued: false });
      for (const placed of group.entries) {
        const [label = "", ...more] = this.wrappedName(placed.line, size, labelWidth);
        rows.push(
          { kind: "placement", placed, label, group: group.title },
          ...more.map((line): PlacementRow => ({
            kind: "continuation",
            text: line,
            group: group.title,
          })),
        );
      }
    }
    rows.push({ kind: "total" });
    return rows;
  }

  private row(row: PlacementRow, y: number): DrawItem[] {
    const { keyType, columns } = this;
    switch (row.kind) {
      case "title":
        return [text([0, y], row.text, keyType.textBold)];
      case "header":
        return [
          text([0, y], HEADERS.number, keyType.smallBold),
          ...(this.positions
            ? []
            : [text([columns.partsRight, y], HEADERS.parts, keyType.smallBoldEnd)]),
          text([columns.label, y], HEADERS.placement, keyType.smallBold),
          ...(this.positions ? [text([columns.where, y], HEADERS.where, keyType.smallBold)] : []),
        ];
      case "group":
        return [
          text(
            [0, y],
            row.continued ? `${row.title}${CONTINUED}` : row.title,
            keyType.smallBold,
            "key-group",
          ),
        ];
      case "placement": {
        const { entry, where } = row.placed;
        return [
          text([0, y], String(entry.number), keyType.smallBold),
          ...(this.positions
            ? []
            : [
                text(
                  [columns.partsRight, y],
                  entryParts(entry).toLocaleString("en-US"),
                  keyType.smallEnd,
                ),
              ]),
          text([columns.label, y], row.label, keyType.small),
          ...(this.positions ? [text([columns.where, y], where, keyType.small)] : []),
        ];
      }
      case "continuation":
        return [text([columns.label, y], row.text, keyType.small)];
      case "total":
        return [
          keyType.ruleAt(y, this.widthMm),
          ...(this.positions
            ? []
            : [
                text(
                  [columns.partsRight, y],
                  this.partTotal.toLocaleString("en-US"),
                  keyType.smallBoldEnd,
                ),
              ]),
          text(
            [columns.label, y],
            `Total: ${plural(this.placementCount, "placement", "placements")}`,
            keyType.smallBold,
          ),
        ];
      default: {
        const unhandled: never = row;
        throw new Error(`unhandled key row ${String(unhandled)}`);
      }
    }
  }
}

interface ScheduleColumn {
  readonly header: string;
  readonly values: ReadonlyArray<string>;
}

type ScheduleRow =
  | { readonly kind: "title" }
  | { readonly kind: "header" }
  | { readonly kind: "table"; readonly index: number }
  | { readonly kind: "total" };

export class TableSchedule implements KeyTable {
  readonly widthMm: number;
  readonly rowHeightMm: number;
  private readonly keyType: KeyType;
  private readonly columns: ReadonlyArray<ScheduleColumn>;
  private readonly lefts: ReadonlyArray<number>;
  private readonly rows: ReadonlyArray<ScheduleRow>;

  constructor(
    private readonly typeface: ISheetTypeface,
    private readonly sheet: PlanSheet,
    private readonly heights: TableHeights,
    maxWidthMm: number,
    type: SheetType = SheetType.ACTUAL,
  ) {
    this.keyType = new KeyType(type);
    this.rowHeightMm = this.keyType.rowMm;
    const { tables, room } = sheet;
    this.columns = [
      { header: "No.", values: tables.map((_, i) => String(i + 1)) },
      { header: "Height", values: tables.map((t) => `${cmText(lduFromMm(t.heightMm))} cm`) },
      {
        header: "Size",
        values: tables.map(
          (t) =>
            `${cmText(t.surface.maxX - t.surface.minX)} × ${cmText(t.surface.maxZ - t.surface.minZ)} cm`,
        ),
      },
      {
        header: "Studs on the lattice",
        values: tables.map((t) => `${t.studs.studsWide} × ${t.studs.studsDeep}`),
      },
      {
        header: "From left, back wall",
        values: tables.map(
          (t) => `${cmText(t.surface.minX - room.minX)}, ${cmText(t.surface.minZ - room.minZ)} cm`,
        ),
      },
      { header: "Table", values: tables.map((t) => t.name) },
    ];
    const size = type.smallMm;
    const lefts: number[] = [];
    let at = 0;
    this.columns.forEach((column, i) => {
      lefts.push(at);
      const characters = Math.max(
        [...column.header].length,
        ...column.values.map((value) => [...value].length),
      );
      at += typeface.widthMm("x".repeat(characters + COLUMN_GAP_CHARACTERS), size);
      if (i === 0) at += type.mm(SWATCH_WIDTH_MM) + typeface.widthMm(" ", size);
    });
    this.lefts = lefts;
    this.widthMm = Math.min(Math.max(at, typeface.widthMm(TABLE_TITLE, type.textMm)), maxWidthMm);
    this.rows = [
      { kind: "title" },
      { kind: "header" },
      ...tables.map((_, index): ScheduleRow => ({ kind: "table", index })),
      { kind: "total" },
    ];
  }

  get rowCount(): number {
    return this.rows.length;
  }

  breaksBefore(row: number): boolean {
    return row > 0 && row < this.rows.length;
  }

  column(from: number, to: number, continuing: boolean): Block {
    const rows: ScheduleRow[] = [
      ...(continuing ? [{ kind: "header" } satisfies ScheduleRow] : []),
      ...this.rows.slice(from, to),
    ];
    const { keyType } = this;
    return {
      width: this.widthMm,
      height: rows.length * keyType.rowMm,
      items: rows.flatMap((row, i) => this.row(row, keyType.baseline(i))),
    };
  }

  private cell(column: number, y: number, content: string, bold: boolean): DrawItem {
    const { keyType } = this;
    const left = this.lefts[column] ?? 0;
    const last = column === this.columns.length - 1;
    const shown = last
      ? this.typeface.fitted(content, keyType.type.smallMm, this.widthMm - left)
      : content;
    return text([left, y], shown, bold ? keyType.smallBold : keyType.small);
  }

  private row(row: ScheduleRow, y: number): DrawItem[] {
    const { keyType } = this;
    switch (row.kind) {
      case "title":
        return [text([0, y], TABLE_TITLE, keyType.textBold)];
      case "header":
        return this.columns.map((column, i) => this.cell(i, y, column.header, true));
      case "table": {
        const table = this.sheet.tables[row.index];
        if (!table) return [];
        const { type } = keyType;
        const swatchWidth = type.mm(SWATCH_WIDTH_MM);
        const swatchHeight = type.mm(SWATCH_HEIGHT_MM);
        const swatchLeft =
          (this.lefts[1] ?? 0) - swatchWidth - this.typeface.widthMm(" ", type.smallMm);
        return [
          ...this.columns.map((column, i) =>
            this.cell(i, y, column.values[row.index] ?? "", i === 0),
          ),
          {
            kind: "rect",
            role: "swatch",
            paint: this.heights.paintOf(table.heightMm),
            box: {
              x: swatchLeft,
              y: y - swatchHeight + type.mm(0.5),
              width: swatchWidth,
              height: swatchHeight,
            },
          },
        ];
      }
      case "total":
        return [
          keyType.ruleAt(y, this.widthMm),
          text(
            [0, y],
            `${plural(this.sheet.tables.length, "table", "tables")} at ${plural(this.heights.heightsMm.length, "height", "heights")}`,
            keyType.smallBold,
          ),
        ];
      default: {
        const unhandled: never = row;
        throw new Error(`unhandled schedule row ${String(unhandled)}`);
      }
    }
  }
}
