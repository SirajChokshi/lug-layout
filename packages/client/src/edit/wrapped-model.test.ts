import { describe, expect, it } from "vitest";
import { wrappedModel } from "./wrapped-model.ts";

const BRICK = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat";
const SUB = "1 16 0 -24 0 1 0 0 0 1 0 0 0 1 sub.ldr";
const PRINT = "4 0 -8 -0.1 -8 8 -0.1 -8 8 -0.1 8 -8 -0.1 8";
const AS_MODEL = "0 !LDRAW_ORG Model";
const NO_FILES = { customFiles: [] };

function wrapped(...lines: ReadonlyArray<string>): string {
  return wrappedModel({ text: lines.join("\r\n"), ...NO_FILES }, "whole.ldr").lines.join("\n");
}

describe("wrapping a builder's file in another model", () => {
  it("names the parts drawn before the first 0 FILE as their own section, so they turn with the model", () => {
    const text = [SUB, BRICK, "0 FILE sub.ldr", BRICK, ""].join("\n");

    expect(wrappedModel({ text, ...NO_FILES }, "whole.ldr")).toEqual({
      name: "whole.ldr",
      lines: ["0 FILE whole.ldr", [SUB, BRICK, "0 FILE sub.ldr", BRICK].join("\n")],
    });
  });

  it("keeps the first section as the model after a title or a blank line, whatever the case of FILE", () => {
    const text = ["0 My station", "", "0 file Station.ldr", BRICK].join("\r\n");

    expect(wrappedModel({ text, ...NO_FILES }, "whole.ldr")).toEqual({
      name: "Station.ldr",
      lines: [text],
    });
  });

  it("wraps a plain file as one section and puts each custom part after it", () => {
    const customFiles = [{ name: "my-tile.dat", text: "3 16 0 0 0 1 0 0 0 0 1\n" }];

    expect(wrappedModel({ text: `${BRICK}\n`, customFiles }, "whole.ldr")).toEqual({
      name: "whole.ldr",
      lines: ["0 FILE whole.ldr", BRICK, "0 FILE my-tile.dat", "3 16 0 0 0 1 0 0 0 0 1"],
    });
  });

  it("declares the model's own section a model when its shapes, its .dat name or its header would have it read as one part, and changes no other file", () => {
    const declared = ["0 FILE tile.dat", "0 !LDRAW_ORG Unofficial_Model", BRICK, PRINT];
    const drawnInASub = ["0 FILE tile.ldr", SUB, "0 NOFILE", "0 FILE sub.ldr", BRICK, PRINT];

    expect([
      wrapped("0 My tile", BRICK, PRINT),
      wrapped("0 FILE tile.ldr", "0 My tile", BRICK, PRINT),
      wrapped("0 FILE tile.dat", BRICK),
      wrapped("0 FILE tile.ldr", "0 !LDRAW_ORG Unofficial_Part", BRICK, PRINT),
      wrapped(...declared),
      wrapped(...drawnInASub),
    ]).toEqual([
      `0 FILE whole.ldr\n${AS_MODEL}\n0 My tile\r\n${BRICK}\r\n${PRINT}`,
      `0 FILE tile.ldr\r\n${AS_MODEL}\n0 My tile\r\n${BRICK}\r\n${PRINT}`,
      `0 FILE tile.dat\r\n${AS_MODEL}\n${BRICK}`,
      `0 FILE tile.ldr\r\n${AS_MODEL}\r\n${BRICK}\r\n${PRINT}`,
      declared.join("\r\n"),
      drawnInASub.join("\r\n"),
    ]);
  });
});
