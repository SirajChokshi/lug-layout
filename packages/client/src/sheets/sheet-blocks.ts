import { STUD_LDU } from "@brr/math";
import { lengthText } from "../edit/size-labels.ts";
import type { PlanSheet, SheetVerdict } from "../plan/plan-sheet.ts";
import { buildableText, issueTallyText } from "../plan/plan-verdict.ts";
import {
  group,
  translation,
  type Box,
  type DrawItem,
  type GroupItem,
  type Paint,
  type Point,
  type TextStyle,
} from "./draw-list.ts";
import { scaleText, studGridText } from "./drawing-scale.ts";
import type { PageSize } from "./paper.ts";
import type { LeftOffNote, LeftOffReason } from "./plan-drawing.ts";
import { PAINTS, SMALL_MM, TEXT_MM, TITLE_MM } from "./sheet-paints.ts";
import { SheetType } from "./sheet-type.ts";
import type { ISheetTypeface } from "./sheet-typeface.ts";

export interface Block {
  readonly width: number;
  readonly height: number;
  readonly items: ReadonlyArray<DrawItem>;
}

export function placed(role: string, block: Block | ReadonlyArray<DrawItem>, at: Point): GroupItem {
  const items = "items" in block ? block.items : block;
  return group(role, items, translation(at[0], at[1]));
}

export const CHECK_BAR_MM = 64;
const CHECK_BAR_STUDS = 8;
const TICK_MM = 2;
const LINE_SPACING = 1.3;
const TITLE_SPACING = 1.25;
const CHECK_LABEL_GAP_MM = 4;
const LEGEND_SWATCH_MM = 8;
const LEGEND_SWATCH_HEIGHT_MM = 4;
const LEGEND_LABEL_GAP_MM = 3;
const LEGEND_ROW_MM = 6;
const LEGEND_COLUMN_GAP_MM = 6;
const BLOCK_PADDING_MM = 4;

export function text(at: Point, content: string, style: TextStyle, role = "label"): DrawItem {
  return { kind: "text", role, style, at, text: content, turn: "none" };
}

function rule(from: Point, to: Point, paint: Paint = PAINTS.rule, role = "rule"): DrawItem {
  return { kind: "line", role, paint, from, to };
}

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export interface TitleLine {
  readonly text: string;
  readonly bold: boolean;
  readonly small?: boolean;
  readonly flows?: boolean;
}

interface TextFlow {
  readonly lines: ReadonlyArray<string>;
  readonly rest: string;
}

export interface NotesPart {
  readonly block: Block;
  readonly rest: string;
}

export interface TitleContent {
  readonly name: string;
  readonly summary: string;
  readonly lines: ReadonlyArray<TitleLine>;
  readonly denominator: number;
  readonly pixelsPerMm?: number;
  readonly studGrid?: boolean;
}

export function verdictText({ verdict }: PlanSheet): string {
  if (verdict.unchecked !== null) return `Plan rules couldn't be checked: ${verdict.unchecked}`;
  if (verdict.buildable) return buildableText(verdict.issues);
  const reasons: string[] = [];
  if (verdict.issues.errors + verdict.issues.warnings > 0) {
    reasons.push(issueTallyText(verdict.issues));
  }
  if (verdict.unmeasured > 0) {
    reasons.push(`${plural(verdict.unmeasured, "placement", "placements")} not measured yet`);
  }
  if (verdict.waitingChecks > 0) {
    reasons.push(`${plural(verdict.waitingChecks, "check", "checks")} not made yet`);
  }
  return reasons.length > 0 ? reasons.join(" · ") : "Not buildable as planned yet";
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;
const ISO_DATE = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/u;

interface CalendarDay {
  readonly year: string;
  readonly month: string;
  readonly day: string;
}

function calendarDay(iso: string): CalendarDay {
  const groups = ISO_DATE.exec(iso)?.groups;
  const month = MONTHS[Number(groups?.["month"]) - 1];
  if (!groups || month === undefined) throw new Error(`${iso} is not an ISO date`);
  return { year: groups["year"] ?? "", month, day: String(Number(groups["day"])) };
}

function datesText(startDate: string, endDate: string | null): string {
  const start = calendarDay(startDate);
  const end = endDate === null || endDate === startDate ? null : calendarDay(endDate);
  if (end === null) return `${start.day} ${start.month} ${start.year}`;
  if (start.year !== end.year) {
    return `${start.day} ${start.month} ${start.year} – ${end.day} ${end.month} ${end.year}`;
  }
  if (start.month !== end.month) {
    return `${start.day} ${start.month} – ${end.day} ${end.month} ${end.year}`;
  }
  return `${start.day}–${end.day} ${end.month} ${end.year}`;
}

function present(parts: ReadonlyArray<string | null>): string | null {
  const shown = parts.filter((part): part is string => part !== null && part.trim() !== "");
  return shown.length === 0 ? null : shown.join(" · ");
}

export function eventText({ event }: PlanSheet): string | null {
  if (event === null) return null;
  const dates = event.startDate === null ? null : datesText(event.startDate, event.endDate);
  return present([event.title, dates]);
}

function commentText({ event }: PlanSheet): string | null {
  const comment = event?.comment ?? null;
  return comment === null || comment.trim() === "" ? null : `Notes: ${comment}`;
}

export function eventLines(sheet: PlanSheet): ReadonlyArray<TitleLine> {
  const { event } = sheet;
  if (event === null) return [];
  const where = present([event.club, event.event, event.venue]);
  const author = event.author === null || event.author.trim() === "" ? null : event.author;
  const comment = commentText(sheet);
  return [
    ...(where === null ? [] : [{ text: where, bold: false, small: true }]),
    ...(author === null ? [] : [{ text: `Plan by ${author}`, bold: false, small: true }]),
    ...(comment === null ? [] : [{ text: comment, bold: false, small: true, flows: true }]),
  ];
}

export function partsListText({ partsList }: PlanSheet): string {
  if (partsList === null) return "Parts list: not counted while the plan rules can't be checked";
  const uncounted =
    partsList.uncounted > 0
      ? `, and ${plural(partsList.uncounted, "item", "items")} it can't count`
      : "";
  const vehicles = partsList.vehicles > 0 ? ` and ${railVehiclesText(partsList.vehicles)}` : "";
  return `Parts list: ${partsList.parts.toLocaleString("en-US")} ${partsList.parts === 1 ? "part" : "parts"} in ${plural(partsList.lines, "part and colour line", "part and colour lines")}, from ${plural(partsList.placements, "placement", "placements")}${vehicles}${uncounted}`;
}

export function railVehiclesText(vehicles: number): string {
  return plural(vehicles, "rail vehicle", "rail vehicles");
}

export interface LegendEntry {
  readonly label: string;
  readonly swatch: (box: Box) => ReadonlyArray<DrawItem>;
}

export const PAPER_COMMENT_LINES = 4;
const COMMENT_TITLE = "Notes, continued";
const COMMENT_POINTER = `(more under "${COMMENT_TITLE}")`;
const COMMENT_ON_FIRST_POINTER = "(the rest is with the first sheet)";
const SHOWN_PROBLEMS = 8;
const NOTE_INDENT = "  ";
const LEFT_OFF_TITLE = "Left off this sheet";
const LEFT_OFF_WORDS: Readonly<Record<LeftOffNote["kind"], string>> = {
  zone: "Zone name",
  text: "Label",
  ruler: "Ruler length",
  legend: "Legend",
};
const LEFT_OFF_WHY: Readonly<Record<LeftOffNote["kind"], Readonly<Record<LeftOffReason, string>>>> =
  {
    zone: {
      "too-big": "too big to print at this sheet's scale",
      "no-clear-spot": "no clear spot on its zone",
    },
    text: {
      "too-big": "too big to print at this sheet's scale",
      "no-clear-spot": "no clear spot where it's placed",
    },
    ruler: {
      "too-big": "too big to print at this sheet's scale",
      "no-clear-spot": "no clear spot by its ruler",
    },
    legend: {
      "too-big": "too big to print at this sheet's scale",
      "no-clear-spot": "no clear spot where it's placed",
    },
  };

export interface Legend extends Block {
  readonly continued: Legend | null;
}

const UNBOUNDED: PageSize = {
  widthMm: Number.POSITIVE_INFINITY,
  heightMm: Number.POSITIVE_INFINITY,
};

export class SheetBlocks {
  private readonly titleStyle: TextStyle;
  private readonly textStyle: TextStyle;
  private readonly textBold: TextStyle;
  private readonly small: TextStyle;
  private readonly smallBold: TextStyle;

  constructor(
    private readonly typeface: ISheetTypeface,
    private readonly type: SheetType = SheetType.ACTUAL,
    private readonly continuesComment = true,
  ) {
    this.titleStyle = type.style(TITLE_MM, { bold: true });
    this.textStyle = type.style(TEXT_MM);
    this.textBold = type.style(TEXT_MM, { bold: true });
    this.small = type.style(SMALL_MM);
    this.smallBold = type.style(SMALL_MM, { bold: true });
  }

  get footerStyle(): TextStyle {
    return this.small;
  }

  private flowed(content: string, sizeMm: number, widthMm: number, most: number): TextFlow {
    const composed = content.normalize("NFC").replaceAll("\t", " ");
    const lines = this.typeface.wrapped(composed, sizeMm, widthMm);
    if (lines.length <= most) return { lines, rest: "" };
    const shown = lines.slice(0, most);
    const end = shown.reduce((from, line) => composed.indexOf(line, from) + line.length, 0);
    return { lines: shown, rest: composed.slice(end).trim() };
  }

  private titleLines(line: TitleLine, widthMm: number, most: number): ReadonlyArray<string> {
    const sizeMm = line.small === true ? this.type.smallMm : this.type.textMm;
    const { lines, rest } = this.flowed(
      line.text,
      sizeMm,
      widthMm,
      line.flows === true ? most : Number.POSITIVE_INFINITY,
    );
    return rest === ""
      ? lines
      : [...lines, this.continuesComment ? COMMENT_POINTER : COMMENT_ON_FIRST_POINTER];
  }

  commentRest(sheet: PlanSheet, titleWidthMm: number): string {
    const comment = commentText(sheet);
    return comment === null || !this.continuesComment
      ? ""
      : this.flowed(comment, this.type.smallMm, titleWidthMm, PAPER_COMMENT_LINES).rest;
  }

  commentLeastWidth(rest: string): number {
    return this.leastNotesWidth([COMMENT_TITLE], [rest]);
  }

  commentNotes(rest: string, widthMm: number, heightMm: number): NotesPart {
    const { type } = this;
    const pitch = type.smallMm * LINE_SPACING;
    const top = type.textMm * LINE_SPACING;
    const most = Math.floor((heightMm - top - type.mm(BLOCK_PADDING_MM)) / pitch);
    const flow = this.flowed(rest, type.smallMm, widthMm, Math.max(1, most));
    return {
      block: {
        width: widthMm,
        height: top + flow.lines.length * pitch + type.mm(BLOCK_PADDING_MM),
        items: [
          text([0, type.textMm], COMMENT_TITLE, this.textBold, "notes"),
          ...flow.lines.map((line, i) =>
            text([0, top + (i + 1) * pitch], line, this.small, "notes"),
          ),
        ],
      },
      rest: flow.rest,
    };
  }

  title(
    content: TitleContent,
    widthMm: number,
    mostCommentLines = Number.POSITIVE_INFINITY,
  ): Block {
    const { type } = this;
    const items: DrawItem[] = [];
    let y = 0;
    for (const line of this.typeface.wrapped(content.name, type.titleMm, widthMm)) {
      items.push(text([0, y + type.titleMm], line, this.titleStyle, "title"));
      y += type.titleMm * TITLE_SPACING;
    }
    for (const line of content.lines) {
      const sizeMm = line.small === true ? type.smallMm : type.textMm;
      const style =
        line.small === true
          ? line.bold
            ? this.smallBold
            : this.small
          : line.bold
            ? this.textBold
            : this.textStyle;
      for (const wrapped of this.titleLines(line, widthMm, mostCommentLines)) {
        items.push(text([0, y + sizeMm], wrapped, style));
        y += sizeMm * LINE_SPACING;
      }
    }
    y += type.mm(BLOCK_PADDING_MM);
    const bar = this.checkBar(
      content.denominator,
      widthMm,
      content.pixelsPerMm,
      content.studGrid === true,
    );
    items.push(placed("check", bar, [0, y]));
    y += bar.height + type.mm(BLOCK_PADDING_MM);
    items.push(rule([0, y], [widthMm, y]));
    return { width: widthMm, height: y + type.mm(BLOCK_PADDING_MM), items };
  }

  checkBar(denominator: number, widthMm: number, pixelsPerMm?: number, studGrid = false): Block {
    const { type } = this;
    const tick = type.mm(TICK_MM);
    const barY = tick;
    const length = lengthText(CHECK_BAR_STUDS * denominator * STUD_LDU);
    const scale = denominator === 1 ? "" : ` at ${scaleText(denominator)}`;
    const gridText = studGrid ? studGridText(denominator) : null;
    const grid = gridText === null ? "" : `; ${gridText}`;
    const gap = type.mm(CHECK_LABEL_GAP_MM);
    const lines = this.typeface.wrapped(
      pixelsPerMm === undefined
        ? `this bar measures ${CHECK_BAR_MM} mm at 100%: ${length}${scale}${grid}`
        : `this bar is ${CHECK_BAR_MM * pixelsPerMm} px at ${pixelsPerMm} px per mm: ${length}${grid}`,
      type.smallMm,
      widthMm - CHECK_BAR_MM - gap,
    );
    const firstBaseline = barY + type.smallMm / 3;
    const lineStep = type.smallMm * LINE_SPACING;
    const lastBaseline = firstBaseline + (lines.length - 1) * lineStep;
    return {
      width: widthMm,
      height: Math.max(2 * tick, lastBaseline + this.typeface.descentMm(type.smallMm)),
      items: [
        group("check-bar", [
          rule([0, barY], [CHECK_BAR_MM, barY], PAINTS.dimension, "check-bar"),
          rule([0, barY - tick], [0, barY + tick], PAINTS.dimension, "check-bar"),
          rule(
            [CHECK_BAR_MM, barY - tick],
            [CHECK_BAR_MM, barY + tick],
            PAINTS.dimension,
            "check-bar",
          ),
        ]),
        ...lines.map((line, i) =>
          text([CHECK_BAR_MM + gap, firstBaseline + i * lineStep], line, this.small),
        ),
      ],
    };
  }

  legend(
    entries: ReadonlyArray<LegendEntry>,
    most: PageSize = UNBOUNDED,
    title = "Legend",
  ): Legend {
    const { type } = this;
    const swatchWidth = type.mm(LEGEND_SWATCH_MM);
    const swatchHeight = type.mm(LEGEND_SWATCH_HEIGHT_MM);
    const row = type.mm(LEGEND_ROW_MM);
    const titleHeight = type.textMm * LINE_SPACING;
    const padding = type.mm(BLOCK_PADDING_MM);
    const rows = Math.min(
      entries.length,
      Math.max(1, Math.floor((most.heightMm - titleHeight - padding) / row)),
    );
    const items: DrawItem[] = [text([0, type.textMm], title, this.textBold)];
    let width = this.typeface.widthMm(title, type.textMm);
    let from = 0;
    while (from < entries.length) {
      const column = entries.slice(from, from + rows);
      const left = from === 0 ? 0 : width + type.mm(LEGEND_COLUMN_GAP_MM);
      const labelX = left + swatchWidth + type.mm(LEGEND_LABEL_GAP_MM);
      const right =
        labelX + Math.max(...column.map(({ label }) => this.typeface.widthMm(label, type.smallMm)));
      if (from > 0 && right > most.widthMm) break;
      column.forEach((entry, i) => {
        const top = titleHeight + i * row + type.mm(1);
        items.push(
          group(
            "legend-swatch",
            entry.swatch({ x: left, y: top, width: swatchWidth, height: swatchHeight }),
          ),
          text([labelX, top + swatchHeight - type.mm(0.5)], entry.label, this.small, "legend"),
        );
      });
      width = Math.max(width, right);
      from += column.length;
    }
    const rest = entries.slice(from);
    return {
      width,
      height: titleHeight + rows * row + padding,
      items,
      continued: rest.length === 0 ? null : this.legend(rest, most, "Legend, continued"),
    };
  }

  notes(title: string, notes: ReadonlyArray<string>, widthMm: number): Block | null {
    return this.titledNotes([title], notes, widthMm);
  }

  private titledNotes(
    title: ReadonlyArray<string>,
    notes: ReadonlyArray<string>,
    widthMm: number,
  ): Block | null {
    if (notes.length === 0) return null;
    const { type } = this;
    const pitch = type.smallMm * LINE_SPACING;
    const titlePitch = type.textMm * LINE_SPACING;
    const indentMm = this.typeface.widthMm(NOTE_INDENT, type.smallMm);
    const items: DrawItem[] = title.map((line, at) =>
      text([0, type.textMm + at * titlePitch], line, this.textBold, "notes"),
    );
    let y = titlePitch * title.length;
    for (const note of notes) {
      const [first = "", ...more] = this.typeface.wrapped(
        `· ${note}`,
        type.smallMm,
        widthMm - indentMm,
      );
      for (const line of [first, ...more.map((wrapped) => `${NOTE_INDENT}${wrapped}`)]) {
        y += pitch;
        items.push(text([0, y], line, this.small, "notes"));
      }
    }
    return { width: widthMm, height: y + type.mm(BLOCK_PADDING_MM), items };
  }

  leastNotesWidth(titleWords: ReadonlyArray<string>, notes: ReadonlyArray<string>): number {
    const { type } = this;
    const indentMm = this.typeface.widthMm(`· `, type.smallMm);
    const widest = (words: ReadonlyArray<string>, sizeMm: number) =>
      Math.max(0, ...words.map((word) => this.typeface.widthMm(word, sizeMm)));
    return Math.max(
      widest(titleWords, type.textMm),
      widest(
        notes.flatMap((note) => note.split(/\s/u)),
        type.smallMm,
      ) + indentMm,
    );
  }

  private problemLines(verdict: SheetVerdict): string[] {
    const ordered = [
      ...verdict.problems.filter((problem) => problem.severity === "error"),
      ...verdict.problems.filter((problem) => problem.severity === "warning"),
    ];
    const shown = ordered
      .slice(0, SHOWN_PROBLEMS)
      .map(
        (problem) => `${problem.severity === "error" ? "Error" : "Warning"}: ${problem.message}`,
      );
    const hidden = ordered.length - shown.length;
    return hidden > 0
      ? [...shown, `and ${plural(hidden, "more issue", "more issues")}: see Plan rules in the app`]
      : shown;
  }

  problemNotes(verdict: SheetVerdict, widthMm: number, title: string): Block | null {
    return this.notes(title, this.problemLines(verdict), widthMm);
  }

  problemNotesLeastWidth(verdict: SheetVerdict, title: string): number {
    return this.leastNotesWidth([title], this.problemLines(verdict));
  }

  uncheckedNotes(verdict: SheetVerdict, widthMm: number): Block | null {
    return this.notes("Not checked yet", verdict.notChecked, widthMm);
  }

  uncheckedNotesLeastWidth(verdict: SheetVerdict): number {
    return this.leastNotesWidth(["Not checked yet"], verdict.notChecked);
  }

  private leftOffLines(leftOff: ReadonlyArray<LeftOffNote>): string[] {
    return leftOff.map(
      (note) =>
        `${LEFT_OFF_WORDS[note.kind]} "${note.text}", ${LEFT_OFF_WHY[note.kind][note.reason]}`,
    );
  }

  leftOffNotes(leftOff: ReadonlyArray<LeftOffNote>, widthMm: number): Block | null {
    return this.titledNotes(
      this.typeface.wrapped(LEFT_OFF_TITLE, this.type.textMm, widthMm),
      this.leftOffLines(leftOff),
      widthMm,
    );
  }

  leftOffNotesLeastWidth(leftOff: ReadonlyArray<LeftOffNote>): number {
    return this.leastNotesWidth(LEFT_OFF_TITLE.split(" "), this.leftOffLines(leftOff));
  }

  footerLines(lines: ReadonlyArray<string>, widthMm: number, style: TextStyle = this.small): Block {
    const wrapped = lines.flatMap((line) => this.typeface.wrapped(line, style.sizeMm, widthMm));
    const items = wrapped.map((line, i) =>
      text([0, (i + 1) * style.sizeMm * LINE_SPACING], line, style, "footer"),
    );
    return { width: widthMm, height: wrapped.length * style.sizeMm * LINE_SPACING, items };
  }
}
