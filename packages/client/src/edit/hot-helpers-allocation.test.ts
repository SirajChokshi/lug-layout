import { allocationWindows } from "@brr/config/allocation";
import {
  OUTLINE_BOX_FLOATS,
  TrackClearance,
  outlineBox,
  outlinesOverlap,
  rotateOutline,
} from "@brr/domain";
import { planeHypot, planeHypotInto } from "@brr/math";
import { expect, it } from "vitest";
import { BOX_FLOATS } from "./local-box.ts";
import { writePosedPartBoxes } from "./placed-chunks.ts";

const WARMUP_WINDOWS = 2;
const WINDOW_CALLS = 10_000;
const WINDOWS = 5;

const EIGHTH_TURN = 2;
const SIXTEENTH_TURN = 1;
const PAIRS = 64;
const PART_BOXES = 8;
const POSE_X = 320;
const POSE_Z = -640;
const POSE_Y_LDU = 24;
const POSE_ROT = 1;
const SWEEP_LDU = 37.5;

function median(values: ReadonlyArray<number>): number {
  return values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? Number.NaN;
}

function medianBytesPerCall(call: () => void, inner = 1) {
  const windows = allocationWindows(call, {
    windowCalls: WINDOW_CALLS,
    warmWindows: WARMUP_WINDOWS,
    windows: WINDOWS,
  });
  const perCall = (bytes: number) => Math.round(bytes / (WINDOW_CALLS * inner));
  return {
    young: median(windows.map(({ young }) => perCall(young))),
    old: median(windows.map(({ old }) => perCall(old))),
  };
}

function offLatticePairs(): Float64Array {
  const values = new Float64Array(2 * PAIRS);
  for (let pair = 0; pair < PAIRS; pair++) {
    values[2 * pair] = (pair + 1) * SWEEP_LDU;
    values[2 * pair + 1] = (PAIRS - pair) * Math.SQRT2;
  }
  return values;
}

function turnedRectangle(halfWide: number, halfDeep: number, heading: number): Float64Array {
  return rotateOutline(
    Float64Array.of(
      -halfWide,
      -halfDeep,
      halfWide,
      -halfDeep,
      halfWide,
      halfDeep,
      -halfWide,
      halfDeep,
    ),
    heading,
    0,
    0,
  );
}

function shiftedOutline(outline: Float64Array, byX: number): Float64Array {
  const shifted = Float64Array.from(outline);
  for (let p = 0; p < shifted.length; p += 2) shifted[p] = (shifted[p] ?? 0) + byX;
  return shifted;
}

function meshPartBoxes(): Float32Array {
  const boxes = new Float32Array(PART_BOXES * BOX_FLOATS);
  for (let box = 0; box < PART_BOXES; box++) {
    const at = box * BOX_FLOATS;
    boxes[at] = -9.6 - box;
    boxes[at + 1] = 0.4 * box;
    boxes[at + 2] = -19.2 - box;
    boxes[at + 3] = 9.6 + box;
    boxes[at + 4] = 24.8 + 0.4 * box;
    boxes[at + 5] = 19.2 + box;
  }
  return boxes;
}

it("measures the plane hypotenuse of off-lattice spans without allocating in either generation, with inlining off", () => {
  const values = offLatticePairs();
  const out = new Float64Array(2);
  let pair = 0;

  const bytesPerCall = medianBytesPerCall(() => {
    planeHypotInto(values, 2 * pair, out, 0);
    if ((out[0] ?? 0) > (out[1] ?? 0)) out[1] = out[0] ?? 0;
    pair = pair + 1 === PAIRS ? 0 : pair + 1;
  });

  expect({ bytesPerCall, longest: out[1] }).toEqual({
    bytesPerCall: { young: 0, old: 0 },
    longest: planeHypot(PAIRS * SWEEP_LDU, Math.SQRT2),
  });
});

it("tests whether two turned outlines overlap without allocating in either generation, with inlining off", () => {
  const held = turnedRectangle(80, 40, EIGHTH_TURN);
  const laid = turnedRectangle(160, 20, SIXTEENTH_TURN);
  const apart = 20 * SWEEP_LDU;
  let shifted = 0;
  const seen = new Set<boolean>();

  const bytesPerCall = medianBytesPerCall(() => {
    shifted = shifted === 0 ? apart : 0;
    seen.add(outlinesOverlap(held, shifted, 0, laid, 0, 0));
  });

  expect({ bytesPerCall, verdicts: [...seen].toSorted() }).toEqual({
    bytesPerCall: { young: 0, old: 0 },
    verdicts: [false, true],
  });
});

it("asks whether a piece reaches outside the pieces it joins without allocating in either generation, with inlining off", () => {
  const clearance = new TrackClearance();
  const joined = Int32Array.of(clearance.add(turnedRectangle(160, 20, SIXTEENTH_TURN)));
  const apart = 300;
  const unjoined = clearance.add(shiftedOutline(turnedRectangle(80, 40, EIGHTH_TURN), apart));
  const held = turnedRectangle(80, 40, EIGHTH_TURN);
  const box = new Float64Array(OUTLINE_BOX_FLOATS);
  outlineBox(held, box, 0);
  let shifted = 0;
  const seen = new Set<number>();

  const bytesPerCall = medianBytesPerCall(() => {
    shifted = shifted === 0 ? apart : 0;
    seen.add(clearance.blockerExcept(held, box, shifted, 0, joined));
  });

  expect({ bytesPerCall, blockers: [...seen].toSorted() }).toEqual({
    bytesPerCall: { young: 0, old: 0 },
    blockers: [-1, unjoined],
  });
});

it("poses a model's part boxes into the world without allocating in either generation, with inlining off", () => {
  const boxes = meshPartBoxes();
  const out = new Float64Array(boxes.length);
  let yLdu = POSE_Y_LDU;

  const bytesPerCall = medianBytesPerCall(() => {
    yLdu = yLdu === POSE_Y_LDU ? POSE_Y_LDU + BOX_FLOATS : POSE_Y_LDU;
    writePosedPartBoxes(boxes, POSE_X, POSE_Z, yLdu, POSE_ROT, out);
  }, PART_BOXES);
  const posed = writePosedPartBoxes(boxes, POSE_X, POSE_Z, POSE_Y_LDU, POSE_ROT, out);

  expect({ bytesPerCall, minX: posed[0], maxY: posed[4] }).toEqual({
    bytesPerCall: { young: 0, old: 0 },
    minX: POSE_X - 19.200000762939453,
    maxY: POSE_Y_LDU + 24.799999237060547,
  });
});
