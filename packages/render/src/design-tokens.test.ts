import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { ACCENT_SRGB, CUE_HOVER_SRGB } from "./design-tokens.ts";

const TOKENS_CSS = new URL("../../ui/src/tokens.css", import.meta.url);
const HEX_RADIX = 16;
const DECLARATION = /^\s*(--[\w-]+):\s*([^;]+);/gmu;
const REFERENCE = /^var\((--[\w-]+)\)$/u;
const HEX_COLOR = /^#([0-9a-f]{6})$/iu;

function resolved(declarations: ReadonlyMap<string, string>, token: string): number {
  const value = declarations.get(token);
  if (value === undefined) throw new Error(`tokens.css has no ${token}`);
  const reference = REFERENCE.exec(value)?.[1];
  if (reference !== undefined) return resolved(declarations, reference);
  const hex = HEX_COLOR.exec(value)?.[1];
  if (hex === undefined) throw new Error(`${token} is ${value}, not a hex colour`);
  return Number.parseInt(hex, HEX_RADIX);
}

describe("the render side's design tokens", () => {
  it("draws the accent and the hover outline in the colours tokens.css gives --accent and --cue-hover", async () => {
    const css = await readFile(TOKENS_CSS, "utf8");
    const declarations = new Map(
      [...css.matchAll(DECLARATION)].map(([, name = "", value = ""]) => [name, value.trim()]),
    );
    expect([ACCENT_SRGB, CUE_HOVER_SRGB]).toEqual([
      resolved(declarations, "--accent"),
      resolved(declarations, "--cue-hover"),
    ]);
  });
});
