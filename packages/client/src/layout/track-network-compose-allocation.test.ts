import { allocationWindows } from "@brr/config/allocation";
import { TrackNetwork, WORLD_NETWORK_FRAME, type NetworkMember } from "@brr/domain";
import { pose16, zeta16 } from "@brr/math";
import { expect, it } from "vitest";

const OWNER = 7;
const PIECE = 0;
const QUARTER_TURN = 4;
const CALLS_PER_WINDOW = 10_000;
const WARM_WINDOWS = 1;
const MEASURED_WINDOWS = 20;
const QUIET_WINDOW = { young: 0, old: 0, collections: 0 };
const TIMEOUT_MS = 60_000;
const TURNED_OWNER = pose16(zeta16([3n, 0n, 0n, 0n, 5n, 0n, 0n, 0n]), QUARTER_TURN);
const PLACEMENT = pose16(zeta16([2n, 0n, 0n, 0n, 1n, 0n, 0n, 0n]), 0);
const END_POSES = [
  pose16(zeta16([0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 0),
  pose16(zeta16([4n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 8),
];

function turnedMember(): NetworkMember {
  return {
    owner: OWNER,
    piece: PIECE,
    instance: 0,
    frame: WORLD_NETWORK_FRAME,
    yPlates: 0,
    ownerFrame: TURNED_OWNER,
    placement: PLACEMENT,
    ends: END_POSES.map((pose) => ({ pose, risePlates: 0 })),
  };
}

it(
  "composes a member turned in its owner's frame into the TypeScript twin, swapping in an equal member object each call, without allocating",
  () => {
    const network = new TrackNetwork();
    const members = [turnedMember(), turnedMember()];
    network.insert(members[0] ?? turnedMember());
    let call = 0;
    const swapMember = (): void => {
      network.remove(OWNER, PIECE);
      call++;
      network.insert(members[call % 2] ?? members[0] ?? turnedMember());
    };
    const windows = allocationWindows(swapMember, {
      windowCalls: CALLS_PER_WINDOW,
      warmWindows: WARM_WINDOWS,
      windows: MEASURED_WINDOWS,
    });

    expect({ windows, members: network.memberCount, open: network.openEnds().length }).toEqual({
      windows: Array.from({ length: MEASURED_WINDOWS }, () => QUIET_WINDOW),
      members: 1,
      open: END_POSES.length,
    });
  },
  TIMEOUT_MS,
);
