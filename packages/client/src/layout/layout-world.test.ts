import { partConnectors } from "@brr/catalog/connector-records";
import {
  AXIS_FREE,
  CONNECTOR_WORDS_FORMAT,
  ConnectorTable,
  ModelConnectors,
  SnapMating,
  SnapShapes,
  connectorWords,
  type FaceColumns,
} from "@brr/domain";
import { ConnectorIndexFile, ConnectorRecordFile } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { readFile } from "node:fs/promises";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { describe, expect, it } from "vitest";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

const bundle = new URL("../../../../tools/asset-pipeline/dist/bundle/standard/", import.meta.url);
const TECHNIC_BRICK = "ldraw:3701";
const TECHNIC_BRICK_SHORT = "ldraw:3700";
const GENDER_OUT_OF_RANGE = 2;
const WORDS_GENDER_REFUSAL = 4;
const FIRST_FACE_GENDER = 5;
const HEADER_FACES = 1;
const WORDS_TRUNCATED = 2;
const GROUPS_PAST_THE_WORDS = 0x1000_0000;
const MATRIX = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const STUD_LDU = 20;
const PAST_REACH_LDU = 134_217_740;
const LAST_STUD_IN_REACH_LDU = 67_108_860;
const REACH_SIXTEENTHS = 2 ** 30;
const FIRST_FACE_X = 7;
const WORDS_ORIGIN_REFUSAL = 13;

async function json(file: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(file, bundle), "utf8"));
}

async function table(part: string, shapes: SnapShapes): Promise<ConnectorTable> {
  const manifest = await json("manifest.json");
  const indexFile = (manifest as { connectors: { file: string } }).connectors.file;
  const index = decodedOrThrow(decode(ConnectorIndexFile, await json(indexFile)), indexFile);
  const entry = index.parts[part];
  if (!entry) throw new Error(`the bundle ships no connector record for ${part}`);
  const record = decodedOrThrow(decode(ConnectorRecordFile, await json(entry.file)), entry.file);
  return ConnectorTable.fromColumns(partConnectors([record]), shapes, part);
}

function withOrigin(faces: FaceColumns): number {
  let count = 0;
  for (let i = 0; i < faces.count; i++) if ((faces.axis[i] ?? AXIS_FREE) !== AXIS_FREE) count++;
  return count;
}

async function kernel() {
  return layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
}

describe("connector words through the brick-layout module's world", () => {
  it("loads the faces with an origin of official parts and of a model built from them", async () => {
    const layout = await kernel();
    const shapes = new SnapShapes();
    const brick = await table(TECHNIC_BRICK, shapes);
    const short = await table(TECHNIC_BRICK_SHORT, shapes);
    const pair = ModelConnectors.fromParts(
      [brick],
      {
        count: 2,
        partIndex: [0, 0],
        matrices: Float64Array.from([
          ...MATRIX,
          ...MATRIX.map((v, k) => (k === 11 ? STUD_LDU : v)),
        ]),
      },
      new SnapMating(shapes),
    );
    for (const [part, faces] of [
      [1, brick],
      [2, short],
      [3, pair],
    ] as const) {
      const words = connectorWords(faces, shapes);
      expect(words[0]).toBe(CONNECTOR_WORDS_FORMAT);
      expect(withOrigin(faces)).toBeGreaterThan(0);
      expect(layout.partLoad(part, words)).toEqual({ kind: "loaded", faces: withOrigin(faces) });
    }
    expect(withOrigin(pair)).toBe(2 * withOrigin(brick));
  });

  it("places and unplaces loaded parts, refuses what the world can't hold, and proposes and counts nothing with no bridge, for the world or a held part at one pose or many", async () => {
    const layout = await kernel();
    const shapes = new SnapShapes();
    const brick = connectorWords(await table(TECHNIC_BRICK, shapes), shapes);
    const short = connectorWords(await table(TECHNIC_BRICK_SHORT, shapes), shapes);
    layout.partLoad(1, brick);
    expect(layout.placePart(10, 1, { x: 0, z: 0, yPlates: 0, rot: 0 })).toBe("placed");
    expect(layout.placePart(11, 1, { x: 80, z: 0, yPlates: 0, rot: 1 })).toBe("placed");
    expect(layout.placePart(11, 1, { x: 0, z: 0, yPlates: 3, rot: 0 })).toBe("placed-twice");
    expect(layout.placePart(12, 2, { x: 0, z: 0, yPlates: 0, rot: 0 })).toBe("unknown-part");
    expect(layout.partLoad(1, short)).toEqual({ kind: "placed" });
    expect(layout.partUnload(1)).toBe("placed");
    const near = { min: [-4000, -4000, -4000], max: [4000, 4000, 4000] } as const;
    const nothing = { completions: [], unmet: [] };
    const held = { placement: 20, part: 1, pose: { x: 20, z: 0, yPlates: 3, rot: 2 } };
    expect(layout.propose(near)).toEqual(nothing);
    expect(layout.proposeHeld(held, near)).toEqual(nothing);
    expect(layout.proposeHeld({ ...held, part: 2 }, near)).toBe("unknown-part");
    expect(layout.countHeld(held, near)).toBe(0);
    expect(layout.countHeld({ ...held, part: 2 }, near)).toBe("unknown-part");
    const poses = Int32Array.of(0, 0, 0, 0, 20, -40, 3, 1, -60, 20, -2, 3, 40, 0, 1, 5);
    const untouched = 7;
    const counts = Uint32Array.of(untouched, untouched, untouched, untouched);
    expect(layout.countHeldPoses(held, poses, 3, near, counts)).toEqual(
      Uint32Array.of(0, 0, 0, untouched),
    );
    expect(layout.countHeldPoses({ ...held, part: 2 }, poses, 3, near, counts)).toBe(
      "unknown-part",
    );
    expect(() => layout.countHeldPoses(held, poses, 5, near, new Uint32Array(5))).toThrow(
      RangeError,
    );
    expect(() => layout.countHeldPoses(held, poses, 3, near, new Uint32Array(2))).toThrow(
      RangeError,
    );
    expect(layout.unplacePart(10)).toBe(true);
    expect(layout.unplacePart(10)).toBe(false);
    expect(layout.unplacePart(11)).toBe(true);
    expect(layout.partUnload(1)).toBe("unloaded");
    const broken = Uint32Array.from(short);
    broken[FIRST_FACE_GENDER] = GENDER_OUT_OF_RANGE;
    expect(layout.partLoad(2, broken)).toEqual({ kind: "words", code: WORDS_GENDER_REFUSAL });
    const groupsPastTheWords = Uint32Array.of(CONNECTOR_WORDS_FORMAT, 0, 0, GROUPS_PAST_THE_WORDS);
    expect(layout.partLoad(2, groupsPastTheWords)).toEqual({
      kind: "words",
      code: WORDS_TRUNCATED,
    });
    expect(layout.partLoad(2, short)).toEqual({ kind: "loaded", faces: short[HEADER_FACES] });
    expect(layout.countHeld({ ...held, part: 2 }, near)).toBe(0);
  });

  it("refuses a pose past its reach when placing any part, faceless or not, holding or counting, and a face past it when loading, where a part at the last stud in reach is placed and counted", async () => {
    const layout = await kernel();
    const shapes = new SnapShapes();
    const brick = connectorWords(await table(TECHNIC_BRICK, shapes), shapes);
    layout.partLoad(1, brick);
    const pastReach = { x: PAST_REACH_LDU, z: 0, yPlates: 0, rot: 0 };
    const lastStud = { x: LAST_STUD_IN_REACH_LDU, z: 0, yPlates: 0, rot: 0 };
    const near = { min: [-4000, -4000, -4000], max: [4000, 4000, 4000] } as const;
    const heldPart = { placement: 20, part: 1 };
    const refusal = "the layout module refused a pose past its reach";
    const poses = Int32Array.of(LAST_STUD_IN_REACH_LDU, 0, 0, 0, PAST_REACH_LDU, 0, 0, 0);
    const farFace = Uint32Array.from(brick);
    farFace[FIRST_FACE_X] = REACH_SIXTEENTHS;

    expect(() => layout.placePart(10, 1, pastReach)).toThrow(refusal);
    expect(layout.partLoad(3, Uint32Array.of(CONNECTOR_WORDS_FORMAT, 0, 0, 0))).toEqual({
      kind: "loaded",
      faces: 0,
    });
    expect(() => layout.placePart(11, 3, pastReach)).toThrow(refusal);
    expect(() => layout.proposeHeld({ ...heldPart, pose: pastReach }, near)).toThrow(refusal);
    expect(() => layout.countHeld({ ...heldPart, pose: pastReach }, near)).toThrow(refusal);
    expect(() => layout.countHeldPoses(heldPart, poses, 2, near, new Uint32Array(2))).toThrow(
      refusal,
    );
    expect(layout.partLoad(2, farFace)).toEqual({ kind: "words", code: WORDS_ORIGIN_REFUSAL });
    expect(layout.placePart(10, 1, lastStud)).toBe("placed");
    expect(layout.countHeld({ ...heldPart, pose: lastStud }, near)).toBe(0);
    expect(layout.countHeldPoses(heldPart, poses, 1, near, new Uint32Array(1))).toEqual(
      Uint32Array.of(0),
    );
  });
});
