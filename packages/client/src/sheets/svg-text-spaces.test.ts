import { expect, it } from "vitest";
import type { DrawItem } from "./draw-list.ts";
import { SheetBlocks } from "./sheet-blocks.ts";
import { textStyle } from "./sheet-paints.ts";
import { CourierTypeface } from "./sheet-typeface.ts";
import { SvgSheetWriter } from "./svg-sheet-writer.ts";

const typeface = new CourierTypeface();
const writer = new SvgSheetWriter(typeface);

function textElements(items: ReadonlyArray<DrawItem>): ReadonlyArray<string> {
  const svg = writer.pageSvg(
    { name: "A1", size: { widthMm: 210, heightMm: 297 }, items },
    { title: "Show" },
  );
  return svg.match(/<text [^>]*>[^<]*<\/text>/gu) ?? [];
}

function label(text: string): DrawItem {
  return { kind: "text", role: "label", style: textStyle(3), at: [10, 10], text, turn: "none" };
}

it("keeps the indent of a note's wrapped lines on an SVG sheet, where a text otherwise loses its leading spaces", () => {
  const notes = new SheetBlocks(typeface).notes(
    "Notes",
    ["The yard's east end overhangs its table by two studs"],
    60,
  );
  expect(textElements(notes?.items ?? [])).toEqual([
    expect.stringMatching(/"notes"[^>]*(?<! xml:space="preserve")>Notes<\/text>$/u),
    expect.stringMatching(/(?<! xml:space="preserve")>· The yard's east end overhangs<\/text>$/u),
    expect.stringMatching(/ xml:space="preserve"> {2}its table by two studs<\/text>$/u),
  ]);
});

it("keeps doubled and trailing spaces a builder typed in a label, which the label's place was measured with", () => {
  expect(textElements([label("Yard  East"), label("Depot "), label("Main line")])).toEqual([
    expect.stringMatching(/ xml:space="preserve">Yard {2}East<\/text>$/u),
    expect.stringMatching(/ xml:space="preserve">Depot <\/text>$/u),
    expect.not.stringContaining("xml:space"),
  ]);
});
