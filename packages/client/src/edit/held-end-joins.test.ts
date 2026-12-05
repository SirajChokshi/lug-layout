import { WORLD_TRACK_FRAME, type TrackEnd } from "@brr/domain";
import {
  composePose16,
  HALF_TURN_16,
  pose16,
  posesJoin16,
  zeta16,
  ZETA16_COEFFICIENT_COUNT,
  type Pose16,
} from "@brr/math";
import { expect, it } from "vitest";
import { HeldEndJoins, NO_HELD_END_PAIR, type LaidOpenEnds } from "./held-end-joins.ts";

const EXACT_DOUBLE_INTEGERS = 2n ** 53n;
const LATTICE_Z_POWER = ZETA16_COEFFICIENT_COUNT / 2;
const EAST = 0;
const UNTURNED = 0;
const ON_THE_TABLE = 0;

function latticePoint(xStuds: bigint, zStuds: bigint) {
  const coefficients = Array.from({ length: ZETA16_COEFFICIENT_COUNT }, () => 0n);
  coefficients[0] = xStuds;
  coefficients[LATTICE_Z_POWER] = zStuds;
  return zeta16(coefficients);
}

const HELD_END: TrackEnd = {
  pose: pose16(latticePoint(0n, 0n), EAST),
  yPlates: ON_THE_TABLE,
  frame: WORLD_TRACK_FRAME,
};

function laidEndAt(xStuds: bigint): LaidOpenEnds {
  const poses: ReadonlyArray<Pose16> = [pose16(latticePoint(xStuds, 0n), EAST + HALF_TURN_16)];
  return { version: 1, endPoses: () => poses, endHeight: () => ON_THE_TABLE };
}

function joinsExactly(laid: LaidOpenEnds, frameXStuds: number): boolean {
  const frame = pose16(latticePoint(BigInt(frameXStuds), 0n), EAST);
  const open = laid.endPoses()[0];
  return open !== undefined && posesJoin16(open, composePose16(frame, HELD_END.pose));
}

it("joins a held end to a laid end around 2^53 studs away exactly when the BigInt join on the nearest double frame does, and refuses a found partner that no double frame reaches", () => {
  const shifts = [
    ["2^53 - 1", EXACT_DOUBLE_INTEGERS - 1n],
    ["2^53", EXACT_DOUBLE_INTEGERS],
    ["2^53 + 1", EXACT_DOUBLE_INTEGERS + 1n],
    ["2^53 + 2", EXACT_DOUBLE_INTEGERS + 2n],
  ] as const;

  const outcomes = shifts.map(([shift, xStuds]) => {
    const laid = laidEndAt(xStuds);
    const joins = new HeldEndJoins();
    joins.prepare({ openEnds: [HELD_END] }, UNTURNED, laid);
    const frameXStuds = Number(xStuds);
    return {
      shift,
      partnerFound: joins.pairWithOpenEnd(0, 0) !== NO_HELD_END_PAIR,
      joins: joins.joinCount(frameXStuds, 0, ON_THE_TABLE, laid),
      bigIntJoins: joinsExactly(laid, frameXStuds),
    };
  });

  expect(outcomes).toEqual([
    { shift: "2^53 - 1", partnerFound: true, joins: 1, bigIntJoins: true },
    { shift: "2^53", partnerFound: true, joins: 1, bigIntJoins: true },
    { shift: "2^53 + 1", partnerFound: true, joins: 0, bigIntJoins: false },
    { shift: "2^53 + 2", partnerFound: true, joins: 1, bigIntJoins: true },
  ]);
});
