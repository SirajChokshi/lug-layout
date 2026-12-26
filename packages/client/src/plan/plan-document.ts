import {
  LayerTable,
  numberedByName,
  type IsolatedLoop,
  type MarkedEnd,
  type PlanFootprint,
  type PlanRegion,
  type PlanState,
  type PlanVenue,
  type TablePair,
  type VenueList,
} from "@brr/domain";
import type { Decoded, Issue } from "@brr/schema/decode";
import {
  BASE_LAYER_ID,
  OPACITY_PERCENT_MAX,
  UNSTATED_OBSTACLE_KIND,
  type LayerRecordV2,
  type PlanRecordV2,
  type PlanRegionRecordV2,
  type WorldDocument,
} from "@brr/schema/world";

export const PLAN_LAYER_NAME = "Tables";
export const NO_PLANS: PlanState = { regions: [], activePlanId: null, tableTypes: [] };

const PLAN_ID_PREFIX = "plan";
const PLAN_LAYERS_UNKEPT =
  "lies on another plan layer than the first plan, which this editor can't keep yet";

type PlanMarks = Pick<PlanFootprint, "joinedTables" | "markedEnds" | "isolatedLoops">;

type PieceBoxRecord = [number, number, number, number, number, number];

interface MarksRecord {
  joinedTables?: [number, number][];
  markedEnds?: MarkedEnd[];
  isolatedLoops?: { pieces: PieceBoxRecord[] }[];
}

function marksRecord(
  pairs: ReadonlyArray<TablePair>,
  ends: ReadonlyArray<MarkedEnd>,
  loops: ReadonlyArray<IsolatedLoop>,
): MarksRecord {
  return {
    ...(pairs.length === 0 ? {} : { joinedTables: pairs.map(([low, high]) => [low, high]) }),
    ...(ends.length === 0 ? {} : { markedEnds: [...ends] }),
    ...(loops.length === 0
      ? {}
      : {
          isolatedLoops: loops.map((loop) => ({
            pieces: loop.pieces.map((box): PieceBoxRecord => [...box]),
          })),
        }),
  };
}

export function marksOf(footprint: PlanMarks): PlanMarks {
  return {
    ...(footprint.joinedTables ? { joinedTables: footprint.joinedTables } : {}),
    ...(footprint.markedEnds ? { markedEnds: footprint.markedEnds } : {}),
    ...(footprint.isolatedLoops ? { isolatedLoops: footprint.isolatedLoops } : {}),
  };
}

function pairsByPosition(region: PlanRegion): ReadonlyArray<TablePair> {
  const { tables, joinedTables = [] } = region.footprint;
  const position = new Map(tables.map((table, i) => [table.number, i + 1]));
  return joinedTables
    .flatMap(([a, b]): TablePair[] => {
      const first = position.get(a);
      const second = position.get(b);
      if (first === undefined || second === undefined) return [];
      return [first < second ? [first, second] : [second, first]];
    })
    .toSorted((a, b) => a[0] - b[0] || a[1] - b[1]);
}

export function planIdAt(index: number): string {
  return `${PLAN_ID_PREFIX}-${index}`;
}

export function tableIdOf(planId: string, number: number): string {
  return `${planId}-table-${number}`;
}

export function venueItemIdOf(planId: string, list: VenueList, index: number): string {
  return `${planId}-${list}-${index}`;
}

export function withPlanIds(region: PlanRegion, index: number): PlanRegion {
  const id = planIdAt(index);
  const numbered = numberedByName(region);
  const { footprint } = numbered;
  return {
    ...numbered,
    id,
    footprint: {
      ...footprint,
      tables: footprint.tables.map((table) => ({ ...table, id: tableIdOf(id, table.number) })),
      rooms: footprint.rooms.map((room, i) => ({ ...room, id: venueItemIdOf(id, "rooms", i) })),
      obstacles: footprint.obstacles.map((obstacle, i) => ({
        ...obstacle,
        id: venueItemIdOf(id, "obstacles", i),
      })),
      aisles: footprint.aisles.map((aisle, i) => ({
        ...aisle,
        id: venueItemIdOf(id, "aisles", i),
      })),
    },
  };
}

export function planRecord(region: PlanRegion): PlanRecordV2 {
  const { rooms, tables, obstacles, aisles, roomWidthMm, roomDepthMm } = region.footprint;
  return {
    name: region.name,
    originChunkX: region.originChunkX,
    originChunkZ: region.originChunkZ,
    maxOverhangMm: region.maxOverhangMm,
    maxReachMm: region.maxReachMm,
    footprint: {
      roomWidthMm,
      roomDepthMm,
      tables: tables.map(({ name, rect, heightMm }) => ({ name, rect, heightMm })),
      obstacles: obstacles.map(({ name, rect, kind }) => ({
        name,
        rect,
        ...(kind === UNSTATED_OBSTACLE_KIND ? {} : { kind }),
      })),
      ...(rooms.length === 0 ? {} : { rooms: rooms.map(({ name, rect }) => ({ name, rect })) }),
      ...(aisles.length === 0
        ? {}
        : { aisles: aisles.map(({ name, rect, side }) => ({ name, rect, side })) }),
      ...marksRecord(
        pairsByPosition(region),
        region.footprint.markedEnds ?? [],
        region.footprint.isolatedLoops ?? [],
      ),
    },
  };
}

export function venueOf(
  footprint: PlanRecordV2["footprint"],
  idOf: (list: VenueList, index: number) => string,
): PlanVenue {
  return {
    rooms: (footprint.rooms ?? []).map((room, i) => ({ id: idOf("rooms", i), ...room })),
    obstacles: footprint.obstacles.map(({ name, rect, kind }, i) => ({
      id: idOf("obstacles", i),
      name,
      rect,
      kind: kind ?? UNSTATED_OBSTACLE_KIND,
    })),
    aisles: (footprint.aisles ?? []).map((aisle, i) => ({ id: idOf("aisles", i), ...aisle })),
  };
}

function planRegionRecord(region: PlanRegion, layer: number): PlanRegionRecordV2 {
  const record = planRecord(region);
  const { joinedTables: _byPosition, aisles: _unowned, ...footprint } = record.footprint;
  const { aisles } = region.footprint;
  return {
    ...record,
    footprint: {
      ...footprint,
      tables: region.footprint.tables.map(({ id: _id, typeId, ...table }) => ({
        ...table,
        ...(typeId === undefined ? {} : { type: typeId }),
      })),
      ...(aisles.length === 0 ? {} : { aisles: aisles.map(({ id: _id, ...aisle }) => aisle) }),
      ...marksRecord(
        region.footprint.joinedTables ?? [],
        region.footprint.markedEnds ?? [],
        region.footprint.isolatedLoops ?? [],
      ),
    },
    layer,
  };
}

const storedNumbersOf = new WeakMap<PlanRegion, ReadonlyArray<number>>();

export function storedTableIdsOf(
  regions: ReadonlyArray<PlanRegion>,
): ReadonlyMap<string, ReadonlyArray<string>> {
  const stored = new Map<string, ReadonlyArray<string>>();
  for (const region of regions) {
    const numbers = storedNumbersOf.get(region);
    if (numbers) {
      stored.set(
        region.id,
        numbers.map((number) => tableIdOf(region.id, number)),
      );
    }
  }
  return stored;
}

function savedRegion(record: PlanRegionRecordV2, index: number): PlanRegion {
  const id = planIdAt(index);
  const { footprint } = record;
  const region = withPlanIds(
    {
      id,
      name: record.name,
      originChunkX: record.originChunkX,
      originChunkZ: record.originChunkZ,
      footprint: {
        roomWidthMm: footprint.roomWidthMm,
        roomDepthMm: footprint.roomDepthMm,
        tables: footprint.tables.map(({ type, ...table }) => ({
          id: tableIdOf(id, table.number),
          ...table,
          ...(type === undefined ? {} : { typeId: type }),
        })),
        ...venueOf(footprint, (list, i) => venueItemIdOf(id, list, i)),
        ...marksOf(footprint),
      },
      maxOverhangMm: record.maxOverhangMm,
      maxReachMm: record.maxReachMm,
    },
    index,
  );
  storedNumbersOf.set(
    region,
    footprint.tables.map((table) => table.number),
  );
  return region;
}

function planLayerIssues(plans: ReadonlyArray<PlanRegionRecordV2>): Issue[] {
  const first = plans[0]?.layer;
  return plans.flatMap((plan, i) =>
    plan.layer === first ? [] : [{ path: `plans.${i}.layer`, message: PLAN_LAYERS_UNKEPT }],
  );
}

export function planStateOf(document: WorldDocument): Decoded<PlanState> {
  const plans = document.plans ?? [];
  const issues = planLayerIssues(plans);
  if (issues.length > 0) return { ok: false, issues };
  const regions = plans.map(savedRegion);
  const active = document.activePlan === undefined ? undefined : regions[document.activePlan];
  return {
    ok: true,
    value: {
      regions,
      activePlanId: active?.id ?? null,
      tableTypes: document.tableTypes ?? [],
    },
  };
}

function isPlanLayer(layer: LayerRecordV2): boolean {
  return layer.kind === "plan";
}

function freeLayerId(layers: ReadonlyArray<LayerRecordV2>): number {
  const used = new Set(layers.map((layer) => layer.id));
  let id = BASE_LAYER_ID + 1;
  while (used.has(id)) id++;
  return id;
}

function withPlanLayer(layers: ReadonlyArray<LayerRecordV2>): LayerRecordV2[] {
  if (layers.some(isPlanLayer)) return [...layers];
  const layer: LayerRecordV2 = {
    id: freeLayerId(layers),
    name: PLAN_LAYER_NAME,
    kind: "plan",
    visible: true,
    locked: false,
    opacity: OPACITY_PERCENT_MAX,
  };
  return [layer, ...layers];
}

export function planLayerAdded(table: LayerTable): { table: LayerTable; id: number } | null {
  if (table.layers.some(isPlanLayer)) return null;
  const layers = withPlanLayer(table.layers);
  const added = LayerTable.of(layers, "layers");
  const id = layers[0]?.id;
  return added.ok && id !== undefined ? { table: added.value, id } : null;
}

export function withPlanState(document: WorldDocument, state: PlanState): WorldDocument {
  const { plans: stored, activePlan: _storedActive, tableTypes: _storedTypes, ...kept } = document;
  const typed = state.tableTypes.length === 0 ? {} : { tableTypes: [...state.tableTypes] };
  if (state.regions.length === 0) return { ...kept, ...typed };
  const layers = withPlanLayer(document.layers);
  const storedLayer = stored?.[0]?.layer;
  const layer =
    layers.find((row) => row.id === storedLayer && isPlanLayer(row))?.id ??
    layers.find(isPlanLayer)?.id ??
    BASE_LAYER_ID;
  const activePlan = state.regions.findIndex((region) => region.id === state.activePlanId);
  return {
    ...kept,
    layers,
    plans: state.regions.map((region) => planRegionRecord(region, layer)),
    ...(activePlan < 0 ? {} : { activePlan }),
    ...typed,
  };
}
