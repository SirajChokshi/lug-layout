import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import type { BufferAttribute, Mesh } from "three/webgpu";
import { expect, it } from "vitest";
import type { WorldBox } from "../scene-backend.ts";
import { PLAN_SELECTION_STYLE, PlanSelection } from "./plan-selection.ts";

const DRAG_STEP_LDU = 20;
const WINDOW_DRAG_STEPS = 5_000;
const WARM_WINDOWS = 4;
const WINDOWS = 10;
const ALLOCATES_NOTHING: ReadonlyArray<HeapAllocation> = Array.from({ length: WINDOWS }, () => ({
  young: 0,
  old: 0,
  collections: 0,
}));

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

it("moves a box-select or move drag's plan selection without allocating in either generation once warm even when V8 inlines nothing, and does no buffer work while the plan is hidden", () => {
  const selection = new PlanSelection(PLAN_SELECTION_STYLE);
  const here = selectionAt(0);
  const there = selectionAt(DRAG_STEP_LDU);
  const dragStep = (): void => {
    selection.set(here);
    selection.set(there);
  };
  const windows = { windowCalls: WINDOW_DRAG_STEPS, warmWindows: WARM_WINDOWS, windows: WINDOWS };
  selection.group.visible = true;
  const shown = allocationWindows(dragStep, windows);
  selection.group.visible = false;
  const versionsBefore = bufferVersions(selection);
  const hidden = allocationWindows(dragStep, windows);
  const versionsAfter = bufferVersions(selection);

  expect({
    shown,
    hidden,
    buffersRewrittenWhileHidden: versionsAfter.join() !== versionsBefore.join(),
  }).toEqual({
    shown: ALLOCATES_NOTHING,
    hidden: ALLOCATES_NOTHING,
    buffersRewrittenWhileHidden: false,
  });
}, 120_000);
