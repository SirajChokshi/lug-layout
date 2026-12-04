import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import {
  ConnectorTable,
  ModelConnectors,
  type CandidatePoses,
  type LatticePose,
  type MateReport,
  type SnapMating,
  type SnapShapes,
} from "@brr/domain";
import { Container } from "inversify";
import { mainThreadModules } from "../client.module.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";

const OFFICIAL_PARTS = [
  "ldraw:3001",
  "ldraw:3020",
  "ldraw:3021",
  "ldraw:3958",
  "ldraw:3795",
  "ldraw:3700",
  "ldraw:3701",
  "ldraw:32000",
  "ldraw:87079",
  "ldraw:6141",
  "ldraw:3747a",
  "ldraw:4282",
  "ldraw:3040b",
  "ldraw:15068",
  "ldraw:15535",
  "ldraw:2453",
  "ldraw:6215",
  "ldraw:4079",
  "ldraw:92438",
  "ldraw:69958",
] as const;
const MAX_INSTANCES = 5;
const HALF_STUD_LDU = 10;
const OFF_PHASE_LDU = 4;
const PLATE_LDU = 8;
const SPREAD_HALF_STUDS = 6;
const QUERY_REACH_STUDS = 4;
const STUD_LDU = 20;
const STACKING_PLATES = [-3, -1, 1, 3] as const;
const QUERY_REACH_PLATES = 4;
export const QUARTER_TURNS = 4;
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] as const;

export type Random = () => number;

export function seeded(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

export function between(random: Random, low: number, high: number): number {
  return low + Math.floor(random() * (high - low + 1));
}

export function pick<T>(random: Random, items: ReadonlyArray<T>): T {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error("picked from an empty list");
  return item;
}

export async function officialTables(shapes: SnapShapes): Promise<ConnectorTable[]> {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  const loader = container.get(PART_BUNDLE_LOADER);
  return Promise.all(
    OFFICIAL_PARTS.map(async (part) => {
      const connectors = await loader.loadPartConnectors("standard", part);
      if (!connectors) throw new Error(`the bundle ships no connectors for ${part}`);
      return ConnectorTable.fromColumns(connectors, shapes, part);
    }),
  );
}

function turnMatrix(turn: number, flipped: boolean): number[] {
  const cos = [1, 0, -1, 0][turn] ?? 1;
  const sin = [0, 1, 0, -1][turn] ?? 0;
  const flip = flipped ? -1 : 1;
  return [cos, 0, sin * flip, 0, 0, flip, 0, 0, -sin, 0, cos * flip, 0];
}

function translationStep(random: Random): number {
  return random() < 0.1 ? OFF_PHASE_LDU : HALF_STUD_LDU;
}

export function builtModel(
  random: Random,
  tables: ConnectorTable[],
  mating: SnapMating,
): ModelConnectors {
  const count = between(random, 2, MAX_INSTANCES);
  const partIndex: number[] = [];
  const matrices: number[] = [];
  for (let i = 0; i < count; i++) {
    partIndex.push(between(random, 0, tables.length - 1));
    const matrix = turnMatrix(between(random, 0, QUARTER_TURNS - 1), random() < 0.15);
    matrix[3] = translationStep(random) * between(random, -SPREAD_HALF_STUDS, SPREAD_HALF_STUDS);
    matrix[7] = PLATE_LDU * between(random, -3, 3);
    matrix[11] = translationStep(random) * between(random, -SPREAD_HALF_STUDS, SPREAD_HALF_STUDS);
    matrices.push(...matrix);
  }
  return ModelConnectors.fromParts(
    tables,
    { count, partIndex, matrices: Float64Array.from(matrices) },
    mating,
  );
}

export function officialTable(
  tables: ReadonlyArray<ConnectorTable>,
  part: (typeof OFFICIAL_PARTS)[number],
): ConnectorTable {
  const table = tables[OFFICIAL_PARTS.indexOf(part)];
  if (!table) throw new Error(`${part} is not in the official parts`);
  return table;
}

export function singleModel(table: ConnectorTable, mating: SnapMating): ModelConnectors {
  return ModelConnectors.fromParts(
    [table],
    { count: 1, partIndex: [0], matrices: Float64Array.from(IDENTITY) },
    mating,
  );
}

export function mateRows(report: MateReport): number[][] {
  const rows: number[][] = [];
  for (let r = 0; r < report.count; r++) {
    rows.push([
      report.connector[r] ?? 0,
      report.shape[r] ?? 0,
      report.gender[r] ?? 0,
      report.partnerShape[r] ?? 0,
      report.partnerGender[r] ?? 0,
      report.sourceMask[r] ?? 0,
      report.status[r] ?? 0,
      report.partner[r] ?? 0,
      report.instance[r] ?? 0,
      report.partnerInstance[r] ?? 0,
    ]);
  }
  return rows;
}

export function proposed(out: CandidatePoses): number[][] {
  const rows: number[][] = [];
  for (let k = 0; k < out.count; k++) {
    rows.push([out.x[k] ?? 0, out.z[k] ?? 0, out.yPlates[k] ?? 0, out.rot[k] ?? 0]);
  }
  return rows;
}

function reach(random: Random): number {
  return random() < 0.8
    ? STUD_LDU * between(random, -QUERY_REACH_STUDS, QUERY_REACH_STUDS)
    : HALF_STUD_LDU * between(random, -2 * QUERY_REACH_STUDS, 2 * QUERY_REACH_STUDS);
}

function rise(random: Random): number {
  return random() < 0.7
    ? pick(random, STACKING_PLATES)
    : between(random, -QUERY_REACH_PLATES, QUERY_REACH_PLATES);
}

export function nearby(random: Random, around: LatticePose): LatticePose {
  return {
    x: around.x + reach(random),
    z: around.z + reach(random),
    yPlates: around.yPlates + rise(random),
    rot: between(random, 0, QUARTER_TURNS - 1),
  };
}

export function freshPose(random: Random): LatticePose {
  return {
    x: HALF_STUD_LDU * between(random, -40, 40),
    z: HALF_STUD_LDU * between(random, -40, 40),
    yPlates: between(random, -6, 6),
    rot: between(random, 0, QUARTER_TURNS - 1),
  };
}
