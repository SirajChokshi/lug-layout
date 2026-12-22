import { describe, expect, it } from "vitest";
import { FRAME_OFFSET_INTS, restFrameOffset } from "./frame-snap.ts";

function restOffset(undersideLdu: number): ReadonlyArray<number> {
  const out = new Int32Array(FRAME_OFFSET_INTS).fill(-1);
  restFrameOffset(undersideLdu, out);
  return [...out];
}

describe("restFrameOffset", () => {
  it("raises an underside that identifies to a sixteenth onto the next plate line, and leaves one off every sixteenth where it is", () => {
    expect({
      onItsFloor: restOffset(0),
      threeUp: restOffset(3),
      oneSixteenthUp: restOffset(0.0625),
      withinTheResidual: restOffset(3.0005),
      justBeyond: restOffset(3.0006),
      roundCollar: restOffset(0.199),
    }).toEqual({
      onItsFloor: [0, 0, 0],
      threeUp: [0, 80, 0],
      oneSixteenthUp: [0, 127, 0],
      withinTheResidual: [0, 80, 0],
      justBeyond: [0, 0, 0],
      roundCollar: [0, 0, 0],
    });
  });
});
