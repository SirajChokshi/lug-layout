import { CONNECTOR_WORDS_FORMAT, type KernelHeld, type LayoutKernel } from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { expect, it } from "vitest";
import { typedArraysConstructedDuring } from "../connect/typed-arrays.test-support.ts";
import { medianBytesPerCall } from "../connect/young-bytes.test-support.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

const CONSTRUCTION_CALLS = 1_000;
const HELD_PART = 1;
const HELD_PLACEMENT = 20;
const POSE_WORDS = 4;
const POSES = 16;
const QUARTER_TURNS = 4;
const STUD_LDU = 20;
const NEAR = { min: [-4000, -4000, -4000], max: [4000, 4000, 4000] } as const;

async function kernelHoldingAPartWithNoFaces(): Promise<LayoutKernel> {
  const layout = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
  expect(layout.partLoad(HELD_PART, Uint32Array.of(CONNECTOR_WORDS_FORMAT, 0, 0, 0))).toEqual({
    kind: "loaded",
    faces: 0,
  });
  return layout;
}

function heldAt(x: number, rot: number): KernelHeld {
  return { placement: HELD_PLACEMENT, part: HELD_PART, pose: { x, z: -x, yPlates: rot, rot } };
}

function posesAround(): Int32Array {
  const poses = new Int32Array(POSES * POSE_WORDS);
  for (let k = 0; k < POSES; k++) {
    poses[k * POSE_WORDS] = k * STUD_LDU;
    poses[k * POSE_WORDS + 1] = -k * STUD_LDU;
    poses[k * POSE_WORDS + 2] = k % QUARTER_TURNS;
    poses[k * POSE_WORDS + 3] = k % QUARTER_TURNS;
  }
  return poses;
}

it("counts what a held part joins at one pose without allocating, with inlining off", async () => {
  const layout = await kernelHoldingAPartWithNoFaces();
  const here = heldAt(STUD_LDU, 1);
  const there = heldAt(-STUD_LDU, 3);
  let held = here;
  let largest = -1;
  const count = (): void => {
    held = held === here ? there : here;
    const counted = layout.countHeld(held, NEAR);
    if (typeof counted === "number" && counted > largest) largest = counted;
  };

  const bytesPerCall = medianBytesPerCall(count);
  const constructed = await typedArraysConstructedDuring(() => {
    for (let i = 0; i < CONSTRUCTION_CALLS; i++) count();
  });

  expect({ bytesPerCall, constructed, largest }).toEqual({
    bytesPerCall: 0,
    constructed: 0,
    largest: 0,
  });
});

it("counts what a held part joins at a batch of poses into the caller's buffer without allocating, with inlining off", async () => {
  const layout = await kernelHoldingAPartWithNoFaces();
  const poses = posesAround();
  const out = new Uint32Array(POSES).fill(1);
  const held = { placement: HELD_PLACEMENT, part: HELD_PART };
  const count = (): void => {
    layout.countHeldPoses(held, poses, POSES, NEAR, out);
  };

  const bytesPerCall = medianBytesPerCall(count);
  const constructed = await typedArraysConstructedDuring(() => {
    for (let i = 0; i < CONSTRUCTION_CALLS; i++) count();
  });
  const answered = layout.countHeldPoses(held, poses, POSES, NEAR, out);

  expect({ bytesPerCall, constructed, intoOut: answered === out, out }).toEqual({
    bytesPerCall: 0,
    constructed: 0,
    intoOut: true,
    out: new Uint32Array(POSES),
  });
});
