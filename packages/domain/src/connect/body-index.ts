import { LayoutKernel, type KernelModelTable, type ModelJobResult } from "../layout-kernel.ts";
import type { TechnicSet } from "../technic-fit.ts";
import type { CellVolumes } from "../volume-index.ts";
import type { LatticePose } from "./candidate-poses.ts";
import { ConnectorTable } from "./connector-table.ts";
import { FrozenTechnic } from "./frozen-technic.ts";
import { ModelConnectors, type ModelTrackPiece } from "./model-connectors.ts";
import { partBoxes, type PartBoxes } from "./part-boxes.ts";
import { FrozenVolumes } from "./placeable-volumes.ts";
import type { SnapShapes } from "./snap-shapes.ts";
import { StudSolids } from "./stud-solids.ts";
import type { PartInstances } from "./submodel-frames.ts";
import type { TrackEnd } from "../track/end-gaps.ts";
import type { KernelBodyIndex } from "../layout/kernel-body-index.ts";
import type { BodyFacts, PlacementBody, TableColumns } from "../layout/kernel-search-world.ts";

export interface SearchBody {
  readonly volumes: CellVolumes;
  readonly boxes: PartBoxes;
  readonly technic: TechnicSet;
  readonly studs: StudSolids;
}

export interface HeldCells {
  readonly local: CellVolumes;
  readonly pose: LatticePose;
  readonly posed: CellVolumes;
}

export type TableCellCovered = (cellX: number, cellZ: number) => boolean;

export interface IBodyIndex {
  add(placement: number, body: SearchBody, pose: LatticePose, item: string): void;
  remove(placement: number): void;
  clear(): void;
  withhold(placements: ReadonlySet<number>): void;
  checkIndex(): KernelBodyIndex;
  restingOn(held: HeldCells, moving: number): number[];
  restingOnInto(held: HeldCells, moving: number, out: number[]): number;
  standsOnTable(
    held: HeldCells,
    standing: number,
    tableLdu: number,
    covered: TableCellCovered,
  ): boolean;
}

export interface BuiltBody {
  readonly table?: KernelModelTable | undefined;
  readonly volumes?: ModelJobResult | undefined;
  readonly studs?: ModelJobResult | undefined;
  readonly boxes?: PartBoxes | undefined;
}

function tableOf(table: TableColumns | null): ConnectorTable | null {
  if (table === null || table instanceof ConnectorTable) return table;
  const { shape, gender, source, status, origin, axis, axisFree, piece, originFree, unreadable } =
    table;
  return new ConnectorTable(
    shape,
    gender,
    source,
    status,
    origin,
    axis,
    axisFree,
    piece,
    originFree,
    unreadable,
  );
}

export function assembleModel(
  shapes: SnapShapes,
  parts: ReadonlyArray<TableColumns | null>,
  instances: PartInstances,
  trackEnds: ReadonlyArray<TrackEnd> = [],
  trackPieces: ReadonlyArray<ModelTrackPiece> = [],
  table?: KernelModelTable,
): ModelConnectors {
  const tables = parts.map(tableOf);
  const built =
    table ?? ModelConnectors.table(LayoutKernel.ofShapes(shapes), tables, instances, shapes);
  return ModelConnectors.fromTable(built, tables, instances, shapes, trackEnds, trackPieces);
}

export function assembleBody(
  shapes: SnapShapes,
  facts: BodyFacts,
  built: BuiltBody = {},
): PlacementBody {
  const { instances, primitiveBoxes } = facts;
  const tables = facts.tables.map(tableOf);
  const model = assembleModel(
    shapes,
    tables,
    instances,
    facts.trackEnds,
    facts.trackPieces,
    built.table,
  );
  const kernel = built.volumes && built.studs && built.boxes ? null : LayoutKernel.ofShapes(shapes);
  const boxes = built.boxes ?? partBoxes(facts.partBoxes, kernel);
  return {
    model,
    volumes: FrozenVolumes.ofPlaceable(facts, built.volumes ?? kernel),
    boxes,
    technic: FrozenTechnic.ofParts(facts.technic, instances, boxes),
    studs: StudSolids.of({
      prebuilt: built.studs,
      kernel,
      instances,
      parts: facts.studParts,
      tables,
      primitiveBoxes,
      model,
    }),
  };
}
