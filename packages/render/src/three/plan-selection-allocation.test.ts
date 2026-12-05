import { setFlagsFromString } from "node:v8";
import type { BufferAttribute, Mesh } from "three/webgpu";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { WorldBox } from "../scene-backend.ts";
import { PlanSelection } from "./plan-selection.ts";
import { youngAllocatedBy } from "./young-allocation.test-support.ts";

const WARM_UP_MOVES = 100_000;
const MEASURED_MOVES = 100_000;
const DRAG_STEP_LDU = 20;

beforeAll(() => {
  setFlagsFromString("--no-turbo-inlining --no-maglev-inlining");
});

afterAll(() => {
  setFlagsFromString("--turbo-inlining --maglev-inlining");
});

function box(minX: number, minZ: number, size: number, height: number): WorldBox {
  return { minX, minY: 0, minZ, maxX: minX + size, maxY: height, maxZ: minZ + size };
}

function selectionAt(offsetLdu: number): ReadonlyArray<WorldBox> {
  return [
    box(offsetLdu, 0, 640, 104),
    box(offsetLdu + 700, 40, 80, 24),
    box(offsetLdu - 320, 640, 320, 8),
  ];
}

function bufferVersions(selection: PlanSelection): ReadonlyArray<number> {
  return selection.group.children.flatMap((child) => {
    const { geometry } = child as Mesh;
    return Object.values(geometry.attributes).map((attribute) => {
      const buffer = attribute as BufferAttribute;
      return buffer.version;
    });
  });
}

it("moves a box-select or move drag's plan selection without allocating once warm even when V8 inlines nothing, and does no buffer work while the plan is hidden", () => {
  const selection = new PlanSelection();
  const here = selectionAt(0);
  const there = selectionAt(DRAG_STEP_LDU);
  const drag = (moves: number): void => {
    for (let move = 0; move < moves; move += 2) {
      selection.set(here);
      selection.set(there);
    }
  };
  selection.group.visible = true;
  drag(WARM_UP_MOVES);
  const shown = youngAllocatedBy(() => drag(MEASURED_MOVES));
  selection.group.visible = false;
  const versionsBefore = bufferVersions(selection);
  drag(WARM_UP_MOVES);
  const hidden = youngAllocatedBy(() => drag(MEASURED_MOVES));
  const versionsAfter = bufferVersions(selection);

  expect({
    shownBytesPerMove: Math.round(shown.bytes / MEASURED_MOVES),
    shownCollections: shown.collections,
    hiddenBytesPerMove: Math.round(hidden.bytes / MEASURED_MOVES),
    hiddenCollections: hidden.collections,
    buffersRewrittenWhileHidden: versionsAfter.join() !== versionsBefore.join(),
  }).toEqual({
    shownBytesPerMove: 0,
    shownCollections: 0,
    hiddenBytesPerMove: 0,
    hiddenCollections: 0,
    buffersRewrittenWhileHidden: false,
  });
}, 120_000);
