import type { TextNoteV2 } from "@brr/schema/world";
import { afterEach, expect, it, vi } from "vitest";

const WIDE_GLYPH_EM = 0.9;

class WideFontCanvas {
  getContext() {
    return {
      font: "",
      measureText(text: string) {
        const size = Number.parseFloat(this.font.split(" ")[1] ?? "");
        return { width: text.length * WIDE_GLYPH_EM * size };
      },
    };
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it("a label is grabbed on every letter it draws, and not past them, when its letters are wide", async () => {
  vi.stubGlobal("OffscreenCanvas", WideFontCanvas);
  const { textContains } = await import("./text-frame.ts");
  const label: TextNoteV2 = {
    kind: "text",
    index: 0,
    layer: 1,
    text: "WWWWWWWWWW\nW",
    x: 0,
    z: 0,
    rot: 0,
    heightStuds: 5,
    color: "#16222c",
  };
  const drawnHalfWidth = 450;
  expect(textContains(label, drawnHalfWidth - 1, 0, 0)).toBe(true);
  expect(textContains(label, -drawnHalfWidth + 1, 0, 0)).toBe(true);
  expect(textContains(label, drawnHalfWidth + 1, 0, 0)).toBe(false);
});
