import { HALF_TURN_16, POSE16_IDENTITY, pose16, zeta16 } from "@brr/math";
import { describe, expect, it } from "vitest";
import { TrackNetwork, WORLD_NETWORK_FRAME, type NetworkMember } from "./track-network.ts";

const WORD_SPAN = 2n ** 32n;
const PAST_INT32 = 3n * WORD_SPAN + 7n;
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
  const network = new TrackNetwork();
  network.insert(endAt(1, WIDE_POSITION, 0));
  network.insert(endAt(2, position, HALF_TURN_16));
  return { joins: network.joins(), open: network.openEnds().length };
}

describe("TrackNetwork past int32", () => {
  it("joins two facing ends at the same exact position, and never two whose positions differ by 2^32 in one coefficient", () => {
    expect({
      samePosition: facingAcross(WIDE_POSITION),
      aWordApart: WIDE_POSITION.map((_, coefficient) => facingAcross(aWordApartIn(coefficient))),
    }).toEqual({
      samePosition: { joins: 1, open: 0 },
      aWordApart: WIDE_POSITION.map(() => ({ joins: 0, open: 2 })),
    });
  });
});
