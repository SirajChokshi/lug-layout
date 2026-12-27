import { HALF_TURN_16, POSE16_IDENTITY, pose16, zeta16 } from "@brr/math";
import { describe, expect, it } from "vitest";
import type { KernelEndFit } from "../layout-kernel.ts";
import { freshLayoutKernel } from "../layout-kernel.test-support.ts";
import { KernelTrackNetwork } from "./kernel-track-network.ts";
import { WORLD_NETWORK_FRAME, type NetworkMember } from "./track-network.ts";

const WORD_SPAN = 2n ** 32n;
const PAST_INT32 = 3n * WORD_SPAN + 7n;
const PAST_INT64 = 2n ** 63n;
const WIDE_POSITION: ReadonlyArray<bigint> = [
  PAST_INT32,
  0n,
  -5n,
  0n,
  PAST_INT32 + 11n,
  0n,
  9n,
  0n,
];

function endAt(owner: number, position: ReadonlyArray<bigint>, heading: number): NetworkMember {
  return {
    owner,
    piece: 0,
    instance: 0,
    frame: WORLD_NETWORK_FRAME,
    yPlates: 0,
    ownerFrame: POSE16_IDENTITY,
    placement: pose16(zeta16(position), heading),
    ends: [{ pose: POSE16_IDENTITY, risePlates: 0 }],
  };
}

function aWordApartIn(coefficient: number): ReadonlyArray<bigint> {
  return WIDE_POSITION.map((value, k) => (k === coefficient ? value + WORD_SPAN : value));
}

function facingAcross(position: ReadonlyArray<bigint>) {
  const network = new KernelTrackNetwork(freshLayoutKernel());
  network.insert(endAt(1, WIDE_POSITION, 0));
  network.insert(endAt(2, position, HALF_TURN_16));
  return { joins: network.joins(), open: network.openEnds().length };
}

describe("the layout module's track network past int32", () => {
  it("joins two facing ends at the same exact position, and never two whose positions differ by 2^32 in one coefficient", () => {
    expect({
      samePosition: facingAcross(WIDE_POSITION),
      aWordApart: WIDE_POSITION.map((_, coefficient) => facingAcross(aWordApartIn(coefficient))),
    }).toEqual({
      samePosition: { joins: 1, open: 0 },
      aWordApart: WIDE_POSITION.map(() => ({ joins: 0, open: 2 })),
    });
  });

  it("refuses a member whose coefficient passes the network's 64-bit words, naming it", () => {
    const network = new KernelTrackNetwork(freshLayoutKernel());

    expect(() =>
      network.insert(
        endAt(
          1,
          WIDE_POSITION.map((value, k) => (k === 0 ? PAST_INT64 : value)),
          0,
        ),
      ),
    ).toThrow(`track coefficient ${PAST_INT64} passes the network's 64-bit words`);
    expect(network.memberCount).toBe(0);
  });
});

function noEndFit(): KernelEndFit {
  return {
    along: 0,
    aside: 0,
    rise: 0,
    turn: 0,
    quarter: 0,
    skewed: false,
    fitted: false,
    fit: { x: 0, z: 0, plates: 0, rot: 0 },
  };
}

describe("the layout module's track misses past exact doubles", () => {
  const PELL_NUMERATOR = 14_398_739_476_117_879n;
  const PELL_DENOMINATOR = 10_181_446_324_101_389n;
  const far = zeta16([PELL_NUMERATOR, 0n, -PELL_DENOMINATOR, 0n, 0n, 0n, PELL_DENOMINATOR, 0n]);
  const ahead = zeta16([
    PELL_NUMERATOR + 1n,
    0n,
    -PELL_DENOMINATOR,
    0n,
    0n,
    0n,
    PELL_DENOMINATOR,
    0n,
  ]);

  it("names a held end a stud short of a laid end, and a laid end above it, whose coefficients pass exact doubles", () => {
    const kernel = freshLayoutKernel();

    const origin = { x: 0, z: 0, plates: 0, rot: 0 };
    const short = noEndFit();
    const higher = noEndFit();
    const missed = [
      kernel.trackEndFit(origin, pose16(far, 0), 0, pose16(ahead, HALF_TURN_16), 0, short),
      kernel.trackEndFit(origin, pose16(far, 0), 0, pose16(far, HALF_TURN_16), 2, higher),
    ];
    expect({
      missed,
      short: short.along,
      higher: higher.rise,
    }).toEqual({
      missed: [true, true],
      short: 1,
      higher: 2,
    });
  });
});
