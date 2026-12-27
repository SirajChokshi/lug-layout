import { expect, it } from "vitest";
import type { StagedModel } from "./layout-protocol.ts";
import {
  packColumns,
  ATTRIBUTE,
  packedAttribute,
  startedInstance,
  subsetColumns,
  UNPACKED,
  withoutPacked,
  unpackColumns,
  scratchMatrices,
} from "./packed-columns.ts";

const NONE = new Int32Array(0);

function model(count: number, distinct: number): StagedModel {
  const instances = Math.ceil(count / 3) * 2 + 1;
  const instance = Uint32Array.from({ length: count }, (_, i) => Math.floor(i / 3) * 2 + 1);
  const instanceStart = Int32Array.from({ length: instances + 1 }, (_, s) =>
    Math.min(count, Math.floor(s / 2) * 3),
  );
  const matrices = new Float64Array(instances * 12);
  for (let i = 0; i < matrices.length; i++) {
    const k = i % distinct;
    matrices[i] = k === 0 ? -0 : k === 1 ? Number.NaN : k * 0.1;
  }
  return {
    count,
    shape: Uint16Array.from({ length: count }, (_, i) => (i % distinct) * 7),
    gender: Uint8Array.from({ length: count }, (_, i) => i % 2),
    source: Uint8Array.from({ length: count }, (_, i) => 1 + (i % 3)),
    status: Uint8Array.from({ length: count }, (_, i) => i % 2),
    origin: Int32Array.from({ length: count * 3 }, (_, i) => (i % distinct) * 160 - 4000),
    axis: Int8Array.from({ length: count }, (_, i) => (i % 7) - 1),
    instance,
    instanceStart,
    trackEndCount: 0,
    track: {
      pieceCount: 0,
      pieceInstance: NONE,
      pieceRun: NONE,
      pieceYPlates: NONE,
      pieceEndStart: NONE,
      piecePosition: NONE,
      pieceHeading: NONE,
      runCount: 0,
      endHeading: new Uint8Array(0),
      endPosition: NONE,
      endYPlates: NONE,
      endInstance: NONE,
    },
    matrices,
  };
}

function bytes(column: ArrayBufferView | undefined): number[] {
  if (!column) throw new Error("a column is missing");
  return Array.from(new Uint8Array(column.buffer, column.byteOffset, column.byteLength));
}

it.each([
  [600, 12],
  [6000, 700],
  [600, 600],
])("restores %i connectors with %i distinct values bit for bit", (count, distinct) => {
  const given = model(count, distinct);
  const packed = packColumns(given);
  if (!packed) throw new Error("the model wasn't packed");
  const columns = unpackColumns(packed, withoutPacked(packed, given));
  const restored: StagedModel = packed.matrices
    ? { ...columns, matrices: scratchMatrices(packed.matrices) }
    : columns;
  for (const key of [
    "shape",
    "gender",
    "source",
    "status",
    "origin",
    "axis",
    "instance",
    "instanceStart",
    "matrices",
  ] as const) {
    expect(bytes(restored[key])).toEqual(bytes(given[key]));
  }
  const kept = [0, 1, 5, count - 1];
  const subset = subsetColumns(packed, withoutPacked(packed, given), kept);
  const expected = subsetColumns(UNPACKED, given, kept);
  for (const key of [
    "shape",
    "gender",
    "source",
    "status",
    "origin",
    "axis",
    "instance",
  ] as const) {
    expect(bytes(subset[key])).toEqual(bytes(expected[key]));
  }
  expect(Array.from(subset.origin.subarray(6, 9))).toEqual(
    Array.from(given.origin.subarray(15, 18)),
  );
  const connectors = Array.from({ length: count }, (_, i) => i);
  expect(connectors.map((i) => startedInstance(given.instanceStart, i))).toEqual(
    Array.from(given.instance),
  );
  expect(startedInstance(given.instanceStart, count)).toBeUndefined();
});

it.each([
  [600, 12],
  [6000, 210],
])("reads each of %i connectors' packed attributes in place", (count, distinct) => {
  const given = model(count, distinct);
  const attributes = packColumns(given)?.attributes;
  if (!attributes) throw new Error("the attributes weren't packed");
  const connectors = Array.from({ length: count }, (_, i) => i);
  expect(
    connectors.map((i) => [
      packedAttribute(attributes, i, ATTRIBUTE.shape),
      packedAttribute(attributes, i, ATTRIBUTE.gender),
      packedAttribute(attributes, i, ATTRIBUTE.source),
      packedAttribute(attributes, i, ATTRIBUTE.status),
    ]),
  ).toEqual(
    connectors.map((i) => [given.shape[i], given.gender[i], given.source[i], given.status[i]]),
  );
  expect(packedAttribute(attributes, count, ATTRIBUTE.shape)).toBeUndefined();
});
