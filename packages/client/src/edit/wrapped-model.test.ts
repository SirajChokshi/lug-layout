import { describe, expect, it } from "vitest";
import { wrappedModel } from "./wrapped-model.ts";

const BRICK = "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat";
const SUB = "1 16 0 -24 0 1 0 0 0 1 0 0 0 1 sub.ldr";
const NO_FILES = { customFiles: [] };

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
});
