import { PLATE_LDU, PLATE_SIXTEENTHS, STUD_SIXTEENTHS } from "@brr/math";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { freshLayoutKernel } from "../layout-kernel.test-support.ts";
import { KernelRestFaces, type RestModel } from "./kernel-rest-faces.ts";

setFlagsFromString("--expose-gc");
const collectGarbage: () => void = runInNewContext("gc");

const ORIGIN = { x: 0, z: 0, yPlates: 0, rot: 0 };
const PLACED = 7;
const LATER = 8;
const ROUNDS_TO_COLLECT = 100;

function brickColumn(): RestModel {
  return {
    count: 1,
    cellX: [0],
    cellZ: [0],
    bottomLdu: [0],
    topLdu: [3 * PLATE_LDU],
    partsAt: [0],
    parts: {
      start: [0, 1],
      instance: [0],
      cellBox: [0, 0, STUD_SIXTEENTHS, STUD_SIXTEENTHS],
      heightBox: [0, 3 * PLATE_SIXTEENTHS],
    },
    turn: 0,
    sixteenthsUp: 0,
    road: null,
  };
}

interface Dropped {
  readonly key: number;
  readonly watch: FinalizationRegistry<undefined>;
  readonly collected: () => boolean;
}

function placeAndDrop(faces: KernelRestFaces): Dropped {
  const model = brickColumn();
  const key = faces.keyOf(model);
  faces.insert(model, ORIGIN, PLACED);
  let gone = false;
  const watch = new FinalizationRegistry<undefined>(() => {
    gone = true;
  });
  watch.register(model, undefined);
  return { key, watch, collected: () => gone };
}

function nextTask(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

it("lets the finalizer release a model a dropped world still has placed, keeping its shape until the placement goes", async () => {
  const kernel = freshLayoutKernel();
  const faces = new KernelRestFaces(kernel);
  const thrown: unknown[] = [];
  const caught = (error: unknown): void => {
    thrown.push(error);
  };
  process.on("uncaughtException", caught);
  let dropped: Dropped;
  try {
    dropped = placeAndDrop(faces);
    for (let round = 0; round < ROUNDS_TO_COLLECT && !dropped.collected(); round++) {
      collectGarbage();
      await nextTask();
    }
    await nextTask();
    await nextTask();
  } finally {
    process.off("uncaughtException", caught);
  }
  const later = (): void => kernel.restInsert(faces.index, LATER, dropped.key, ORIGIN);

  expect({ collected: dropped.collected(), thrown }).toEqual({ collected: true, thrown: [] });
  expect(later).toThrow("the layout module's rest faces have no such part");
  expect(() => faces.remove(PLACED)).not.toThrow();
});
