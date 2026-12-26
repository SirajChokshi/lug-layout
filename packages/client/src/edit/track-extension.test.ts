import { STUD_LDU, pose16, zeta16, type Pose16 } from "@brr/math";
import { expect, it } from "vitest";
import { TrackExtension, type ExtensionSite } from "./track-extension.ts";

const KINKED = new Set([1, 2]);

function endAt(xStuds: bigint, heading: number): Pose16 {
  return pose16(zeta16([xStuds, 0n, 0n, 0n, 0n, 0n, 0n, 0n]), heading);
}

function unused(): never {
  throw new Error("picking an end reads only the ends");
}

function siteWithAKinkInTheMiddle(): ExtensionSite {
  const ends = [endAt(0n, 0), endAt(50n, 0), endAt(50n, 7), endAt(100n, 0)];
  return {
    get kit(): never {
      return unused();
    },
    endPoses: () => ends,
    joinTargets: unused,
    endMayJoin: (end) => !KINKED.has(end),
    joinedEnd: unused,
    closure: unused,
    crosses: unused,
    pieceFit: unused,
    pieceLabel: unused,
    branchEnd: unused,
    onSeam: unused,
    descent: unused,
  };
}

it("steps through every open end that can take a piece, passing over ends that meet at a kink", () => {
  const site = siteWithAKinkInTheMiddle();
  const extension = new TrackExtension(site);
  const visited = Array.from({ length: 4 }, () => {
    extension.nextEnd();
    return extension["anchorEnd"];
  });

  expect(visited).toEqual([0, 3, 0, 3]);
});

it("arms the nearest end that can take a piece when the cursor is nearest a kink", () => {
  const extension = new TrackExtension(siteWithAKinkInTheMiddle());

  expect(extension.armNear(60 * STUD_LDU, 0)).toBe(true);
  expect(extension["anchorEnd"]).toBe(3);
});
