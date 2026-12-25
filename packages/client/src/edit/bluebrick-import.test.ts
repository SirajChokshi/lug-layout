import type { BlueBrickNoteIssue } from "@brr/import";
import { expect, it } from "vitest";
import { blueBrickReport } from "./bluebrick-import.ts";

function reportOf(issues: ReadonlyArray<BlueBrickNoteIssue>): string | null {
  return blueBrickReport(
    {
      mapping: [],
      trackIssues: [],
      notes: { layers: [], layerIds: [], notes: [], event: null, issues },
    },
    [],
    [],
    0,
  );
}

it("the report counts the layers of a type the reader doesn't know with what else wasn't kept", () => {
  expect(reportOf([])).toBeNull();
  expect(
    reportOf([
      { kind: "skippedLayer", position: 4, layerType: "sketch" },
      { kind: "gridLayer", layer: 0 },
    ]),
  ).toBe("Not kept: 1 layer of a type we can't read, 1 grid layer.");
  expect(
    reportOf([
      { kind: "skippedLayer", position: 1, layerType: "sketch" },
      { kind: "skippedLayer", position: 2, layerType: "" },
    ]),
  ).toBe("Not kept: 2 layers of a type we can't read.");
});
