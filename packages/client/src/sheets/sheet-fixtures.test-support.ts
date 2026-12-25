import { mmRectInWorld, studsInside, type PlanRegion, type TableTop } from "@brr/domain";
import { Container } from "inversify";
import { mainThreadModules } from "../client.module.ts";
import type { PlanSheet, SheetPlacement } from "../plan/plan-sheet.ts";

export const DISCLAIMER = "Not affiliated with any brick maker.";

export function sheetServices(disclaimer = "unused"): Container {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer }));
  return container;
}

export function placement(
  fields: Omit<SheetPlacement, "top" | "colours" | "issue"> & Partial<SheetPlacement>,
): SheetPlacement {
  return { top: 0, colours: [], issue: null, ...fields };
}

export function tableTops(region: PlanRegion): TableTop[] {
  return region.footprint.tables.map((table) => ({
    id: table.id,
    name: table.name,
    number: table.number,
    heightMm: table.heightMm,
    surface: mmRectInWorld(region, table.rect),
    studs: studsInside(region, table.rect),
  }));
}

export function planSheet(
  region: PlanRegion,
  fields: Pick<PlanSheet, "placements" | "partsList"> & Partial<PlanSheet>,
): PlanSheet {
  const { roomWidthMm: width, roomDepthMm: depth } = region.footprint;
  return {
    name: region.name,
    event: null,
    originX: 0,
    originZ: 0,
    room: mmRectInWorld(region, { x: 0, z: 0, width, depth }),
    rooms: [],
    tables: tableTops(region),
    obstacles: [],
    aisles: [],
    roadway: [],
    ramps: [],
    notes: [],
    verdict: {
      buildable: true,
      issues: { errors: 0, warnings: 0 },
      unmeasured: 0,
      waitingChecks: 0,
      notChecked: [],
      unchecked: null,
      problems: [],
    },
    tableShortfalls: [],
    disclaimer: DISCLAIMER,
    ...fields,
  };
}

export type Matrix = readonly [number, number, number, number, number, number];

export function times(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}
