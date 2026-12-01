import type { LduRect } from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { PLAN_SERVICE } from "../tokens.ts";
import { lengthText } from "./size-labels.ts";
import { TableTool } from "./table-tool.ts";

const WIDE = 48 * STUD_LDU;
const DEEP = 32 * STUD_LDU;
const CLEAR = 3 * STUD_LDU;

function table(left: number, top: number): LduRect {
  return { minX: left, minZ: top, maxX: left + WIDE, maxZ: top + DEEP };
}

function labelled(rects: ReadonlyArray<LduRect>) {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  const plans = container.get(PLAN_SERVICE);
  for (const rect of rects) plans.drawTable(rect);
  const labels = new TableTool(plans, 0).labels();
  const dimensions = labels.filter((label) => !label.id.endsWith("-number"));
  return {
    numbers: labels.filter((label) => label.id.endsWith("-number")).map((label) => label.text),
    dimensions: dimensions.map(({ text, x, z }) => [text, x, z]).toSorted(),
    insideATable: dimensions.filter(({ x, z }) =>
      rects.some((rect) => x > rect.minX && x < rect.maxX && z > rect.minZ && z < rect.maxZ),
    ),
  };
}

it("labels each width two touching tables share once above their column and each depth they share once right of their row, outside every table, and keeps every table's number", () => {
  const backRow = [table(0, 0), table(WIDE, 0), table(2 * WIDE, 0)];
  const aligned = labelled([...backRow, table(0, DEEP), table(WIDE, DEEP), table(2 * WIDE, DEEP)]);
  const staggered = labelled([...backRow, table(WIDE / 2, DEEP), table(1.5 * WIDE, DEEP)]);
  const width = lengthText(WIDE);
  const depth = lengthText(DEEP);

  expect({ aligned, staggered }).toEqual({
    aligned: {
      numbers: ["1", "2", "3", "4", "5", "6"],
      dimensions: [
        [width, WIDE / 2, -CLEAR],
        [width, 1.5 * WIDE, -CLEAR],
        [width, 2.5 * WIDE, -CLEAR],
        [depth, 3 * WIDE + CLEAR, DEEP / 2],
        [depth, 3 * WIDE + CLEAR, 1.5 * DEEP],
      ].toSorted(),
      insideATable: [],
    },
    staggered: {
      numbers: ["1", "2", "3", "4", "5"],
      dimensions: [
        [width, WIDE / 2, -CLEAR],
        [width, 1.5 * WIDE, -CLEAR],
        [width, 2.5 * WIDE, -CLEAR],
        [width, WIDE, 2 * DEEP + CLEAR],
        [width, 2 * WIDE, 2 * DEEP + CLEAR],
        [depth, 3 * WIDE + CLEAR, DEEP / 2],
        [depth, 2.5 * WIDE + CLEAR, 1.5 * DEEP],
      ].toSorted(),
      insideATable: [],
    },
  });
});
