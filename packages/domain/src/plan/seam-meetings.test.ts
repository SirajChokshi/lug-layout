import { describe, expect, it } from "vitest";
import { ALONG_X, ALONG_Z } from "./plan-table-edges.ts";
import { besideOn, MEETING_FLOATS, meetingStretches } from "./seam-meetings.ts";

function stretches(
  low: ReadonlyArray<number>,
  high: ReadonlyArray<number>,
  highAt: readonly [number, number] = [0, 0],
): number[][] {
  const out: number[] = [];
  meetingStretches(Float64Array.from(low), 0, 0, Float64Array.from(high), ...highAt, out);
  return Array.from({ length: out.length / MEETING_FLOATS }, (_, k) =>
    out.slice(k * MEETING_FLOATS, (k + 1) * MEETING_FLOATS - 1),
  );
}

describe("meetingStretches", () => {
  it.each([
    {
      name: "a footing in two strips meets its neighbour along one stretch",
      low: [0, 0, 640, 320, 0, 320, 640, 640],
      high: [0, 0, 640, 640],
      highAt: [640, 0] as const,
      expected: [[ALONG_Z, 640, 0, 640]],
    },
    {
      name: "a neighbour that only reaches part of the edge meets it over the common stretch",
      low: [0, 0, 640, 640],
      high: [0, 0, 320, 320],
      highAt: [640, 160] as const,
      expected: [[ALONG_Z, 640, 160, 480]],
    },
    {
      name: "an L-shaped footing round a neighbour's corner meets it on two lines",
      low: [0, 0, 320, 640, 320, 0, 640, 320],
      high: [0, 0, 320, 320],
      highAt: [320, 320] as const,
      expected: [
        [ALONG_X, 320, 320, 640],
        [ALONG_Z, 320, 320, 640],
      ],
    },
    {
      name: "a neighbour on the low side, or one only touching at a corner, meets nothing",
      low: [0, 0, 640, 640],
      high: [0, 0, 640, 640, 1280, 640, 1920, 1280],
      highAt: [-640, 0] as const,
      expected: [],
    },
  ])("$name", ({ low, high, highAt, expected }) => {
    expect(stretches(low, high, highAt)).toEqual(expected);
  });

  it("tells on which of a footing's sides a neighbour stands flush, whichever of the two comes first", () => {
    const plate = Float64Array.of(0, 0, 640, 640);
    const sidesAt = (x: number, z: number) => {
      const sides = meetingStretches(plate, 0, 0, plate, x, z, []);
      return [
        besideOn(sides, ALONG_Z, -1),
        besideOn(sides, ALONG_Z, 1),
        besideOn(sides, ALONG_X, -1),
        besideOn(sides, ALONG_X, 1),
      ];
    };

    expect({
      left: sidesAt(-640, 0),
      right: sidesAt(640, 320),
      behind: sidesAt(-320, -640),
      ahead: sidesAt(0, 640),
      atACorner: sidesAt(640, 640),
      aStudAway: sidesAt(660, 0),
    }).toEqual({
      left: [true, false, false, false],
      right: [false, true, false, false],
      behind: [false, false, true, false],
      ahead: [false, false, false, true],
      atACorner: [false, false, false, false],
      aStudAway: [false, false, false, false],
    });
  });
});
