import { freshLayoutKernel } from "../layout-kernel.test-support.ts";
import { STUD_LDU } from "@brr/math";
import { expect, it } from "vitest";
import { addRunIssues, carriedRuns, decodeRunVerdict, encodeRunInput } from "./carried-runs.ts";
import type { PlanTable } from "./plan-region.ts";
import { regionContext, type PlanIssue, type PlanPlacement } from "./plan-rules.ts";
import { ALONG_Z } from "./plan-table-edges.ts";
import { flushSide } from "./seam-move-text.ts";

const kernel = freshLayoutKernel();
const TABLE_MM = 1600;
const SEAM_STUDS = 200;

function table(number: number, x: number): PlanTable {
  return {
    id: `t${number}`,
    number,
    name: `Table ${number}`,
    rect: { x, z: 0, width: TABLE_MM, depth: TABLE_MM },
    heightMm: 750,
  };
}

const twoTables = regionContext(
  {
    id: "plan",
    name: "Spare room",
    originChunkX: 0,
    originChunkZ: 0,
    footprint: {
      roomWidthMm: 2 * TABLE_MM,
      roomDepthMm: TABLE_MM,
      rooms: [],
      tables: [table(1, 0), table(2, TABLE_MM)],
      obstacles: [],
      aisles: [],
    },
    maxOverhangMm: 0,
    maxReachMm: 1000,
  },
  { kernel },
);

function pose(xStuds: number, zStuds: number): number[] {
  return [xStuds, 0, 0, 0, zStuds, 0, 0, 0, 0];
}

const NEIGHBOUR = 7;

const square = [-80, -80, 80, -80, 80, 80, -80, 80].map((ldu) => ldu * 1_000_000);
const outline = [...pose(0, 0), 4, ...square, 4, 0, 1, 1, 1, 2, 1, 2, 3, 1, 3, 0, 1, 0];

it("offers a move again once the connection it would have broken is gone, and says when what stands beside the module goes along", () => {
  const runs = carriedRuns({
    frame: Float64Array.from(pose(SEAM_STUDS, 100)),
    runs: Float64Array.from([1, -0.0005, -0.0005, 0.0005, 0.0005, 1, ...outline]),
  });
  runs.lookup = {
    verdict: (scene, moves) =>
      decodeRunVerdict(kernel.runFrame(encodeRunInput(scene, moves, runs.input))),
  };
  let joined = true;
  const [x, z] = [SEAM_STUDS * STUD_LDU, 100 * STUD_LDU];
  const module: PlanPlacement = {
    key: { chunkKey: 7, slot: 0 },
    ref: "custom:module",
    label: "module",
    box: { minX: x - 80, minZ: z - 80, maxX: x + 80, maxZ: z + 80 },
    shape: null,
    carried: { outlines: [], bodyBox: null, runs },
    anchor: { x, z },
    keepsConnections: () => !joined,
  };
  const advice = (...beside: number[]): string => {
    const issues: PlanIssue[] = [];
    addRunIssues(twoTables, { ...module, beside: Float64Array.from(beside) }, issues);
    return issues.map((issue) => issue.message).join(" ");
  };
  expect(advice()).toContain("No move of the model alone keeps its connections.");
  joined = false;
  expect(advice()).toContain('Move it 5 studs toward "Table 1" or 5 toward "Table 2".');
  const [behind, ahead] = [flushSide(ALONG_Z, -1), flushSide(ALONG_Z, 1)];
  expect(advice(NEIGHBOUR, behind)).toContain('Move it 5 studs toward "Table 2".');
  expect(advice(NEIGHBOUR, behind | ahead)).toContain(
    'Move it 5 studs toward "Table 1", along with what\'s beside it there.',
  );
});
