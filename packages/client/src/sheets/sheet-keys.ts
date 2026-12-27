import type { LduRect, TableTop } from "@brr/domain";
import { lduFromMm } from "@brr/math";
import { cmText, studsText } from "../edit/size-labels.ts";
import { issueNote, mergedIssue, type PlacementIssue } from "../plan/issue-labels.ts";
import type { PlanSheet, SheetPlacement, SheetTable } from "../plan/plan-sheet.ts";
import type { DrawItem, Paint, Point, TextStyle } from "./draw-list.ts";
import { drawableRings, ringsBounds } from "./plan-drawing.ts";
import { homeTable, placementsBox, tableLabel } from "./sheet-areas.ts";
import { longestNamePiece, wrappedName } from "./sheet-names.ts";
import { plural, railVehiclesText, text, type Block } from "./sheet-blocks.ts";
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

const KEY_ROW_MM = 5;
const RULE_LIFT_MM = 3.5;
const BASELINE_LIFT_MM = 1;
const COLUMN_GAP_CHARACTERS = 2;
const NARROWEST_NAME_CHARACTERS = 16;
const SWATCH_WIDTH_MM = 6;
const SWATCH_HEIGHT_MM = 3;
const PLACEMENT_TITLE = "Key: numbers on the plan, by table";
const TABLE_TITLE = "Tables: numbers on the plan";
const SEVERAL_TABLES = "Tables";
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

export interface SetupSheetEntry {
  readonly number: number;
  readonly placements: ReadonlyArray<SheetPlacement>;
  readonly label: string;
  readonly where: string;
}

export function setupSheetEntries(
  placements: ReadonlyArray<SheetPlacement>,
  from: LduRect | null,
): ReadonlyArray<SetupSheetEntry> {
  return keyEntries(placements)
    .toSorted((a, b) => a.number - b.number)
    .map((entry) => {
      return {
        number: entry.number,
        placements: entry.placements,
        label: entryLine(entry),
        where: measured(placementsBox(entry.placements), from),
      };
    });
}

function groupIssue(placements: ReadonlyArray<SheetPlacement>): PlacementIssue | null {
  return placements.reduce<PlacementIssue | null>(
    (all, placement) => mergedIssue(all, placement.issue),
    null,
  );
}

function placementLine(placement: SheetPlacement): string {
  const notes = [placement.name];
  if (placement.issue) notes.push(issueNote(placement.issue));
  if (!drawableRings(placement.rings)) notes.push("not drawn: no finite footprint");
  return notes.join(" · ");
}

function sideBySideLine(placements: ReadonlyArray<SheetPlacement>): string {
  const [first] = placements;
  const notes = [
    `${placements.length.toLocaleString("en-US")} × ${first?.name ?? ""} · side by side`,
  ];
  const issue = groupIssue(placements);
  if (issue) notes.push(issueNote(issue));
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
  const issue = groupIssue(pieces);
  if (issue) notes.push(issueNote(issue));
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

function notDrawnText(railVehicles: number): string | null {
  return railVehicles > 0
    ? `Not drawn on the plan: ${railVehiclesText(railVehicles)}, counted in the parts list`
    : null;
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

function tablesUnder(
  { placements }: KeyEntry,
  tables: ReadonlyArray<TableTop>,
): ReadonlyArray<TableTop> {
  const under = new Set<string>();
  for (const placement of placements) {
    if (!drawableRings(placement.rings)) continue;
    const across = placements.length > 1 ? placement.acrossTables : undefined;
    const home = across ? null : homeTable(ringsBounds(placement.rings), tables);
    for (const id of across ?? (home ? [home.id] : [])) under.add(id);
  }
  return tables.filter((table) => under.has(table.id));
}

function severalTablesTitle(tables: ReadonlyArray<TableTop>): string {
  const spans: Array<[number, number]> = [];
  for (const number of tables.map((table) => table.number).toSorted((a, b) => a - b)) {
    const last = spans.at(-1);
    if (last && number === last[1] + 1) last[1] = number;
    else spans.push([number, number]);
  }
  const named = spans.flatMap(([first, last]) =>
    last - first > 1
      ? [`${first} to ${last}`]
      : last > first
        ? [`${first}`, `${last}`]
        : [`${first}`],
  );
  const leading = named.slice(0, -1).join(", ");
  return `${SEVERAL_TABLES} ${leading === "" ? "" : `${leading} and `}${named.at(-1) ?? ""}`;
}

function listedUnder<Group>(groups: Map<Group, PlacedEntry[]>, group: Group): PlacedEntry[] {
  const listed = groups.get(group);
  if (listed) return listed;
  const started: PlacedEntry[] = [];
  groups.set(group, started);
  return started;
}

function entryGroups(
  sheet: PlanSheet,
  entries: ReadonlyArray<KeyEntry>,
  positions: boolean,
): EntryGroup[] {
  const byTable = new Map<TableTop | null, PlacedEntry[]>();
  const acrossTables = new Map<string, PlacedEntry[]>();
  for (const entry of entries) {
    const box = placementsBox(entry.placements);
    const under = positions ? null : tablesUnder(entry, sheet.tables);
    const table =
      under === null ? (box === null ? null : homeTable(box, sheet.tables)) : (under[0] ?? null);
    const from = table === null ? (finiteRect(sheet.room) ? sheet.room : null) : table.surface;
    const placed: PlacedEntry = { entry, line: entryLine(entry), where: measured(box, from) };
    if (under !== null && under.length > 1) {
      listedUnder(acrossTables, severalTablesTitle(under)).push(placed);
    } else listedUnder(byTable, table).push(placed);
  }
  const groups: EntryGroup[] = [];
  for (const table of sheet.tables) {
    const listed = byTable.get(table);
    if (listed) groups.push({ title: tableLabel(table), entries: listed });
  }
  for (const [title, listed] of acrossTables) groups.push({ title, entries: listed });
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
  | { readonly kind: "group"; readonly text: string }
  | { readonly kind: "group-continuation"; readonly text: string }
  | {
      readonly kind: "placement";
      readonly placed: PlacedEntry;
      readonly label: string;
      readonly group: string | null;
    }
  | { readonly kind: "continuation"; readonly text: string; readonly group: string | null }
  | { readonly kind: "total" }
  | { readonly kind: "not-drawn"; readonly text: string };

const KEPT_WITH_NEXT: ReadonlySet<PlacementRow["kind"]> = new Set([
  "title",
  "header",
  "group",
  "group-continuation",
]);
const KEPT_WITH_PREVIOUS: ReadonlySet<PlacementRow["kind"]> = new Set([
  "group-continuation",
  "continuation",
  "not-drawn",
]);

interface KeyColumns {
  readonly partsRight: number;
  readonly label: number;
  readonly labelWidth: number;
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
  private readonly notDrawn: string | null;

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
    this.notDrawn = positions ? null : notDrawnText(sheet.partsList?.vehicles ?? 0);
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
        ? [{ kind: "group", text: this.continuedTitle(midGroup) } satisfies PlacementRow]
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
      this.notDrawn === null ? 0 : this.widthOf(this.notDrawn, size),
      ...placed.map(({ line }) => this.widthOf(line, size)),
      ...groups.map((group) =>
        group.title === null ? 0 : this.widthOf(`${group.title}${CONTINUED}`, size) - label,
      ),
    );
    const longest = Math.max(
      NARROWEST_NAME_CHARACTERS,
      ...placed.map(({ line }) => longestNamePiece(line)),
    );
    const narrowest = this.widthOf("x".repeat(longest), size);
    const titleWidth = this.widthOf(PLACEMENT_TITLE, type.textMm);
    const width = Math.max(
      Math.min(fixed + natural, Math.max(maxWidthMm, fixed + narrowest)),
      Math.min(titleWidth, maxWidthMm),
      label + this.widthOf(this.totalLine, size),
    );
    const labelWidth = Math.max(
      width - fixed,
      Math.min(natural, Math.max(maxWidthMm - fixed, narrowest)),
    );
    return { partsRight, label, labelWidth, where: label + labelWidth + gap, width };
  }

  private groupRows(title: string): ReadonlyArray<PlacementRow> {
    const { lines } = wrappedName(
      this.typeface,
      title,
      this.keyType.type.smallMm,
      this.columns.width,
    );
    return lines.map((line, i): PlacementRow => ({
      kind: i === 0 ? "group" : "group-continuation",
      text: line,
    }));
  }

  private continuedTitle(title: string): string {
    const { smallMm } = this.keyType.type;
    const room = this.columns.width - this.widthOf(CONTINUED, smallMm);
    return `${this.typeface.fitted(title, smallMm, room)}${CONTINUED}`;
  }

  private get totalLine(): string {
    return `Total: ${plural(this.placementCount, "placement", "placements")}`;
  }

  private rowsFor(groups: ReadonlyArray<EntryGroup>): ReadonlyArray<PlacementRow> {
    const size = this.keyType.type.smallMm;
    const { labelWidth } = this.columns;
    const rows: PlacementRow[] = [
      ...this.typeface
        .wrapped(PLACEMENT_TITLE, this.keyType.type.textMm, this.columns.width)
        .map((line): PlacementRow => ({ kind: "title", text: line })),
      { kind: "header" },
    ];
    for (const group of groups) {
      if (group.title !== null) rows.push(...this.groupRows(group.title));
      for (const placed of group.entries) {
        const [label = "", ...more] = wrappedName(
          this.typeface,
          placed.line,
          size,
          labelWidth,
        ).lines;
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
    if (this.notDrawn !== null) {
      for (const line of wrappedName(this.typeface, this.notDrawn, size, labelWidth).lines) {
        rows.push({ kind: "not-drawn", text: line });
      }
    }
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
      case "group-continuation":
        return [text([0, y], row.text, keyType.smallBold, "key-group")];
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
      case "not-drawn":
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
          text([columns.label, y], this.totalLine, keyType.smallBold),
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
  | { readonly kind: "table"; readonly index: number; readonly name: string }
  | {
      readonly kind: "line";
      readonly text: string;
      readonly leftMm: number;
      readonly bold: boolean;
      readonly continues: boolean;
    };

function scheduledNames(tables: ReadonlyArray<SheetTable>): ReadonlyArray<string> {
  if (tables.every((table) => table.broughtBy === undefined)) {
    return tables.map((table) => table.name);
  }
  return tables.map(({ name, broughtBy }) =>
    broughtBy === undefined
      ? `${name} · nobody brings it yet`
      : `${name} · brought by ${broughtBy}`,
  );
}

export class TableSchedule implements KeyTable {
  readonly widthMm: number;
  readonly rowHeightMm: number;
  private readonly keyType: KeyType;
  private readonly title: string;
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
    const names = scheduledNames(tables);
    this.columns = [
      { header: "No.", values: tables.map((table) => String(table.number)) },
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
      { header: "Table", values: names },
    ];
    const size = type.smallMm;
    const lefts: number[] = [];
    let at = 0;
    this.columns.forEach((column, i) => {
      lefts.push(at);
      const widest = Math.max(
        ...[column.header, ...column.values].map((value) => typeface.widthMm(value, size)),
      );
      at += widest + typeface.widthMm("x".repeat(COLUMN_GAP_CHARACTERS), size);
      if (i === 0) at += type.mm(SWATCH_WIDTH_MM) + typeface.widthMm(" ", size);
    });
    this.lefts = lefts;
    const nameLeftMm = lefts.at(-1) ?? 0;
    this.title = `${TABLE_TITLE} · ${plural(tables.length, "table", "tables")} at ${plural(heights.heightsMm.length, "height", "heights")}`;
    this.widthMm = Math.min(Math.max(at, typeface.widthMm(this.title, type.textMm)), maxWidthMm);
    this.rows = [
      { kind: "title" },
      { kind: "header" },
      ...names.flatMap((scheduled, index): ScheduleRow[] => {
        const [name = "", ...more] = wrappedName(
          typeface,
          scheduled,
          size,
          this.widthMm - nameLeftMm,
        ).lines;
        return [
          { kind: "table", index, name },
          ...more.map((line): ScheduleRow => ({
            kind: "line",
            text: line,
            leftMm: nameLeftMm,
            bold: false,
            continues: true,
          })),
        ];
      }),
      ...sheet.tableShortfalls.flatMap((shortfall) =>
        typeface
          .wrapped(`Tables owned: ${shortfall}`, size, this.widthMm)
          .map((line, i): ScheduleRow => ({
            kind: "line",
            text: line,
            leftMm: 0,
            bold: true,
            continues: i > 0,
          })),
      ),
    ];
  }

  get rowCount(): number {
    return this.rows.length;
  }

  breaksBefore(row: number): boolean {
    const at = this.rows[row];
    return row > 0 && at !== undefined && !(at.kind === "line" && at.continues);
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
    return text([this.lefts[column] ?? 0, y], content, bold ? keyType.smallBold : keyType.small);
  }

  private row(row: ScheduleRow, y: number): DrawItem[] {
    const { keyType } = this;
    switch (row.kind) {
      case "title":
        return [
          text(
            [0, y],
            this.typeface.fitted(this.title, keyType.type.textMm, this.widthMm),
            keyType.textBold,
          ),
        ];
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
            this.cell(
              i,
              y,
              i === this.columns.length - 1 ? row.name : (column.values[row.index] ?? ""),
              i === 0,
            ),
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
      case "line":
        return [text([row.leftMm, y], row.text, row.bold ? keyType.smallBold : keyType.small)];
      default: {
        const unhandled: never = row;
        throw new Error(`unhandled schedule row ${String(unhandled)}`);
      }
    }
  }
}
