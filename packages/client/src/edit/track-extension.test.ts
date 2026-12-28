import type { TrackMove } from "@brr/domain";
import { STUD_LDU, ZETA16_ORDER, pose16, zeta16, type Pose16 } from "@brr/math";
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
    graphSettling: false,
    endPoses: () => ends,
    joinTargets: unused,
    endMayJoin: (end) => !KINKED.has(end),
    endStands: unused,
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

function move(turn: number): TrackMove {
  return {
    piece: { id: `piece-${turn}`, connectors: [] },
    from: 0,
    to: 1,
    delta: zeta16([0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]),
    turn,
  };
}

function descentSite() {
  const straight = move(0);
  const ends = [endAt(0n, 0), endAt(100n, 0)];
  const state = { pending: false, descent: true };
  const site: ExtensionSite = {
    kit: {
      straight,
      straightStuds: 16n,
      left: move(1),
      right: move(ZETA16_ORDER - 1),
      arc: unused,
    },
    graphSettling: false,
    endPoses: () => ends,
    joinTargets: () => [],
    endMayJoin: () => true,
    endStands: unused,
    joinedEnd: () => null,
    closure: unused,
    crosses: () => null,
    pieceFit: unused,
    pieceLabel: unused,
    branchEnd: () => false,
    onSeam: () => false,
    descent: () => {
      if (state.pending) throw new Error("pending");
      return state.descent
        ? { moves: [straight], joins: null, blocked: null, rises: new Int8Array([-1]) }
        : null;
    },
  };
  return { extension: new TrackExtension(site), state };
}

function selected(extension: TrackExtension): string | undefined {
  return extension.chosen()?.choice.kind;
}

it("keeps the selected descent when obstacles change and the recomputed choices are pending", () => {
  const { extension, state } = descentSite();
  extension.focusOn(1);
  expect(extension.chooseDescent()).toBe(true);
  const before = extension.chosen()?.choice;

  extension.endsChanged(true);
  state.pending = true;
  expect(() => extension.focusOn(1)).toThrow("pending");
  extension.endsChanged(true);
  state.pending = false;
  extension.focusOn(1);
  extension.tablesChanged();

  expect(selected(extension)).toBe("descent");
  expect(extension.chosen()?.choice).not.toBe(before);

  extension.focusOn(0);
  expect(selected(extension)).toBe("straight");
  extension.focusOn(1);
  expect(selected(extension)).toBe("straight");
});

it("uses the suggested choice when the selected descent disappears or the track ends change", () => {
  const { extension, state } = descentSite();
  extension.focusOn(0);
  extension.chooseDescent();
  state.descent = false;
  extension.endsChanged(true);
  extension.focusOn(0);
  expect(selected(extension)).toBe("straight");

  state.descent = true;
  extension.endsChanged(true);
  extension.focusOn(0);
  extension.chooseDescent();
  extension.endsChanged(true);
  extension.endsChanged();
  extension.focusOn(0);
  expect(selected(extension)).toBe("straight");

  extension.chooseDescent();
  extension.endsChanged(true);
  extension.drop();
  extension.focusOn(0);
  expect(selected(extension)).toBe("straight");
});
