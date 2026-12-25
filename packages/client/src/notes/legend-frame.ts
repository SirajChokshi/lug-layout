import { STUD_LDU } from "@brr/math";
import type { NoteEntry } from "@brr/domain";
import { LABEL_MAX_LENGTH, type LegendNoteV2 } from "@brr/schema/world";
import { TEXT_ADVANCE_EM } from "./text-frame.ts";

export const LEGEND_HEIGHT_STUDS = 3;
export const LEGEND_PAD_EM = 0.6;
export const LEGEND_ROW_EM = 1.5;
export const LEGEND_SWATCH_WIDTH_EM = 1.4;
export const LEGEND_SWATCH_HEIGHT_EM = 0.9;
export const LEGEND_GAP_EM = 0.5;
export const LEGEND_TITLE = "Legend";

const NAME_SEPARATOR = ", ";
const MEASURE_PX = 100;
const UI_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const BODY_FONT = `400 ${MEASURE_PX}px ${UI_FONT}`;
const TITLE_FONT = `600 ${MEASURE_PX}px ${UI_FONT}`;

let measurer: OffscreenCanvasRenderingContext2D | null | undefined;
const editorWidths = new WeakMap<LegendContent, number>();

function measuringContext(): OffscreenCanvasRenderingContext2D | null {
  if (measurer === undefined) {
    measurer =
      typeof OffscreenCanvas === "undefined" ? null : new OffscreenCanvas(1, 1).getContext("2d");
  }
  return measurer;
}

function textEm(context: OffscreenCanvasRenderingContext2D, text: string, font: string): number {
  context.font = font;
  return context.measureText(text).width / MEASURE_PX;
}

export function editorLegendWidthEm(note: LegendContent): number {
  const known = editorWidths.get(note);
  if (known !== undefined) return known;
  const context = measuringContext();
  if (context === null) return legendWidthEm(note);
  let longest = 0;
  for (let i = 0; i < note.entries.length; i++) {
    longest = Math.max(longest, textEm(context, note.entries[i]?.label ?? "", BODY_FONT));
  }
  const rowsWidth = LEGEND_SWATCH_WIDTH_EM + LEGEND_GAP_EM + longest;
  const titleWidth = note.title === undefined ? 0 : textEm(context, note.title, TITLE_FONT);
  const width = 2 * LEGEND_PAD_EM + Math.max(rowsWidth, titleWidth);
  editorWidths.set(note, width);
  return width;
}

export type LegendEntry = LegendNoteV2["entries"][number];

export interface LegendContent {
  readonly title?: string | undefined;
  readonly entries: ReadonlyArray<{ readonly label: string }>;
}

export interface LegendBox {
  readonly widthEm: number;
  readonly heightEm: number;
  readonly titleRows: number;
}

export const LEGEND_HEIGHT_LDU = LEGEND_HEIGHT_STUDS * STUD_LDU;

export function legendWidthEm(note: LegendContent): number {
  let longest = 0;
  for (let i = 0; i < note.entries.length; i++) {
    longest = Math.max(longest, note.entries[i]?.label.length ?? 0);
  }
  const rowsWidth = LEGEND_SWATCH_WIDTH_EM + LEGEND_GAP_EM + longest * TEXT_ADVANCE_EM;
  const titleWidth = (note.title?.length ?? 0) * TEXT_ADVANCE_EM;
  return 2 * LEGEND_PAD_EM + Math.max(rowsWidth, titleWidth);
}

export function legendHeightEm(note: LegendContent): number {
  const titleRows = note.title === undefined ? 0 : 1;
  return 2 * LEGEND_PAD_EM + (titleRows + note.entries.length) * LEGEND_ROW_EM;
}

export function legendBox(note: LegendContent): LegendBox {
  return {
    widthEm: editorLegendWidthEm(note),
    heightEm: legendHeightEm(note),
    titleRows: note.title === undefined ? 0 : 1,
  };
}

export function legendContains(note: LegendNoteV2, x: number, z: number, margin: number): boolean {
  const height = LEGEND_HEIGHT_LDU;
  return (
    x >= note.x - margin &&
    z >= note.z - margin &&
    x <= note.x + editorLegendWidthEm(note) * height + margin &&
    z <= note.z + legendHeightEm(note) * height + margin
  );
}

export function legendCorners(note: LegendNoteV2, dx = 0, dz = 0): Float64Array {
  const box = legendBox(note);
  const height = LEGEND_HEIGHT_LDU;
  const x = note.x + dx;
  const z = note.z + dz;
  const right = x + box.widthEm * height;
  const bottom = z + box.heightEm * height;
  return Float64Array.of(x, z, right, z, right, bottom, x, bottom);
}

function labelsNaming(names: ReadonlyArray<string>): string[] {
  const labels: string[] = [];
  let label = "";
  for (const name of names) {
    const longer = label === "" ? name : `${label}${NAME_SEPARATOR}${name}`;
    if (longer.length > LABEL_MAX_LENGTH) {
      labels.push(label);
      label = name;
    } else {
      label = longer;
    }
  }
  return [...labels, label];
}

export function zoneLegendEntries(
  entries: ReadonlyArray<NoteEntry>,
  shown: (layer: number) => boolean,
): LegendEntry[] {
  const rows = new Map<string, string[]>();
  for (const { note } of entries) {
    if (note.kind !== "zone" || !shown(note.layer)) continue;
    const names = rows.get(note.color) ?? [];
    if (!names.includes(note.name)) names.push(note.name);
    rows.set(note.color, names);
  }
  return [...rows].flatMap(([color, names]) =>
    labelsNaming(names).map((label) => ({ color, label })),
  );
}
