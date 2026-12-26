import { partConnectors } from "@brr/catalog/connector-records";
import { ConnectorTable, SnapShapes } from "@brr/domain";
import { CONNECTOR_SOURCE, type ConnectorRecordFile } from "@brr/schema/bundle";
import { expect, it } from "vitest";
import type { PartConnectorRecord } from "../catalog/placeable-catalog.ts";
import { Container } from "inversify";
import { mainThreadModules } from "../client.module.ts";
import { bindTestLayoutLoader } from "../layout/layout-module.test-support.ts";
import { ModelTables, inThreadModelTables } from "../layout/model-tables.ts";
import { LAYOUT_LINK } from "../tokens.ts";
import {
  ConnectorTables,
  type ConnectedPlaceable,
  type ConnectorRecordSource,
} from "./connector-tables.ts";

const MATRIX_FLOATS = 12;
const WITH_FACES = "ldraw:3023b";
const NO_FACES = "ldraw:57877";
const WITHOUT_RECORD = "ldraw:custom-1";
const MALFORMED = "ldraw:malformed";
const UNUSED = "ldraw:unused";
const PART_IDS = [WITH_FACES, NO_FACES, WITHOUT_RECORD, MALFORMED, UNUSED];
const NOT_LISTED = "the bundle's connector packages don't list it";

function record(part: string, sectionCount: number): ConnectorRecordFile {
  return {
    part,
    license: "CC BY 4.0",
    faces: {
      gender: [0, 1],
      source: [CONNECTOR_SOURCE.shadow, CONNECTOR_SOURCE.shadow],
      status: [0, 0],
      caps: [1, 2],
      slide: [false, false],
      group: ["", ""],
      origin: [160, 0, 0, 160, -128, 0],
      axis: [2, 3],
      sectionStart: [0, sectionCount],
      sectionCount: [sectionCount, sectionCount],
      sectionCode: Array.from({ length: 2 * sectionCount }, () => 0),
      sectionSize: Array.from({ length: 2 * sectionCount }, () => 6),
      sectionLength: Array.from({ length: 2 * sectionCount }, () => 4),
      piece: [0, 0],
    },
    free: { face: [], origin: [], axis: [] },
    unreadable: [],
  };
}

const RECORDS = new Map<string, PartConnectorRecord>([
  [WITH_FACES, { kind: "record", connectors: partConnectors([record(WITH_FACES, 1)]) }],
  [NO_FACES, { kind: "record", connectors: partConnectors([]) }],
  [WITHOUT_RECORD, { kind: "missing", reason: NOT_LISTED }],
  [MALFORMED, { kind: "record", connectors: partConnectors([record(MALFORMED, 0)]) }],
]);

function recordSource(asked: string[] = []) {
  return {
    parts: () => PART_IDS.map((id) => ({ id })),
    partConnectorRecord: async (
      _placeableId: string,
      partIndex: number,
    ): Promise<PartConnectorRecord> => {
      const id = PART_IDS[partIndex] ?? "";
      asked.push(id);
      return RECORDS.get(id) ?? { kind: "missing", reason: `no record for ${id}` };
    },
  };
}

const layoutContainer = new Container();
layoutContainer.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
bindTestLayoutLoader(layoutContainer);
const layoutLink = layoutContainer.get(LAYOUT_LINK);

function connectorTables(source: ConnectorRecordSource, shapes: SnapShapes): ConnectorTables {
  return new ConnectorTables(
    source,
    shapes,
    new ModelTables(shapes, inThreadModelTables(layoutLink)),
  );
}

function placeable(id: string, partIndex: ReadonlyArray<number>): ConnectedPlaceable {
  return {
    id,
    partTransforms: {
      count: partIndex.length,
      partIndex,
      matrices: new Float64Array(partIndex.length * MATRIX_FLOATS),
    },
  };
}

it("gives each part index a placeable uses its record's table, a zero-face table to a part whose record has no faces, and null to a part without a usable record, listed with the reason", async () => {
  const shapes = new SnapShapes();
  const tables = connectorTables(recordSource(), shapes);

  const loaded = await tables.load(placeable("test:model", [3, 0, 2, 1, 0]));

  const expected = RECORDS.get(WITH_FACES);
  if (expected?.kind !== "record") throw new Error("the fixture lost its record");
  expect(loaded.tables).toHaveLength(4);
  expect(loaded.tables[0]).toEqual(ConnectorTable.fromColumns(expected.connectors, shapes, "x"));
  expect(loaded.tables[1]?.count).toBe(0);
  expect([loaded.tables[2], loaded.tables[3]]).toEqual([null, null]);
  expect(loaded.withoutRecords).toEqual([
    { partIndex: 2, partId: WITHOUT_RECORD, reason: NOT_LISTED },
    {
      partIndex: 3,
      partId: MALFORMED,
      reason: expect.stringContaining("its connector record is malformed"),
    },
  ]);
});

it("serves a placeable replaced by one with the same id from the same result at once, and builds one table per record however many placeables share it", async () => {
  const asked: string[] = [];
  const tables = connectorTables(recordSource(asked), new SnapShapes());
  const pending = placeable("import:abc", [0, 2]);
  const checked = placeable("import:abc", [0, 2]);

  const first = await tables.load(pending);
  const swapped = tables.loaded(checked);
  const other = await tables.load(placeable("omr:other", [0, 2]));

  expect(swapped).toBe(first);
  expect(asked).toEqual([WITH_FACES, WITHOUT_RECORD, WITH_FACES, WITHOUT_RECORD]);
  expect(other.tables[0]).toBe(first.tables[0]);
});

it("rejects, and keeps nothing, when a part's record can't be read, so the next load reads it again", async () => {
  let unreachable = true;
  const source = recordSource();
  const tables = connectorTables(
    {
      parts: source.parts,
      partConnectorRecord: async (placeableId, partIndex) => {
        if (unreachable) throw new Error("GET connectivity-3023b.json failed with 503");
        return source.partConnectorRecord(placeableId, partIndex);
      },
    },
    new SnapShapes(),
  );
  const model = placeable("omr:retry", [0]);

  await expect(tables.load(model)).rejects.toThrow("failed with 503");
  const afterFailure = tables.loaded(model);
  unreachable = false;
  const retried = await tables.load(model);

  expect(afterFailure).toBeNull();
  expect(retried.tables[0]?.count).toBe(2);
});

const NARROW = "ldraw:narrow";
const WIDE = "ldraw:wide";
const SIZED = [NARROW, WIDE];

function sizedRecord(part: string, size: number): PartConnectorRecord {
  const file = record(part, 1);
  return {
    kind: "record",
    connectors: partConnectors([{ ...file, faces: { ...file.faces, sectionSize: [size, size] } }]),
  };
}

const SIZED_RECORDS = [sizedRecord(NARROW, 6), sizedRecord(WIDE, 8)];

function heldRecords() {
  const held = new Map<number, () => void>();
  return {
    held,
    source: {
      parts: () => SIZED.map((id) => ({ id })),
      partConnectorRecord: (_placeableId: string, partIndex: number) =>
        new Promise<PartConnectorRecord>((resolve) => {
          held.set(partIndex, () =>
            resolve(SIZED_RECORDS[partIndex] ?? { kind: "missing", reason: "no record" }),
          );
        }),
    },
  };
}

async function shapesWhenReleased(
  order: ReadonlyArray<number>,
  load: (tables: ConnectorTables) => Promise<ReadonlyArray<Uint16Array | undefined>>,
): Promise<ReadonlyArray<ReadonlyArray<number>>> {
  const { held, source } = heldRecords();
  const tables = connectorTables(source, new SnapShapes());
  const loading = load(tables);
  await expect.poll(() => held.size).toBe(SIZED.length);
  for (const partIndex of order) held.get(partIndex)?.();
  return (await loading).map((shape) => [...(shape ?? [])]);
}

async function onePlaceable(tables: ConnectorTables) {
  const loaded = await tables.load(placeable("test:both", [0, 1]));
  return loaded.tables.map((table) => table?.shape);
}

async function twoPlaceables(tables: ConnectorTables) {
  const [narrow, wide] = await Promise.all([
    tables.load(placeable("test:narrow", [0])),
    tables.load(placeable("test:wide", [1])),
  ]);
  return [narrow.tables[0]?.shape, wide.tables[1]?.shape];
}

const IN_REQUEST_ORDER = [
  [0, 1],
  [2, 3],
];

it("gives a placeable's parts shape ids in part-index order whatever order their records arrive in", async () => {
  const inOrder = await shapesWhenReleased([0, 1], onePlaceable);
  const reversed = await shapesWhenReleased([1, 0], onePlaceable);

  expect({ inOrder, reversed }).toEqual({ inOrder: IN_REQUEST_ORDER, reversed: IN_REQUEST_ORDER });
});

it("gives two placeables' parts shape ids in the order the placeables were asked for, whatever order their records arrive in", async () => {
  const inOrder = await shapesWhenReleased([0, 1], twoPlaceables);
  const reversed = await shapesWhenReleased([1, 0], twoPlaceables);

  expect({ inOrder, reversed }).toEqual({ inOrder: IN_REQUEST_ORDER, reversed: IN_REQUEST_ORDER });
});
