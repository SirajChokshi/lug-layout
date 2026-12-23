import { expect, it } from "vitest";
import { POSE16_IDENTITY } from "@brr/math";
import {
  consistMembers,
  consistOf,
  memberTurned,
  namedConsist,
  onlyRenamed,
  membersSwapped,
  turnedRound,
  type ConsistAnchor,
  type CoupledVehicle,
} from "./consist-layout.ts";

const ANCHOR: ConsistAnchor = {
  track: { kind: "laid", piece: 0, placement: POSE16_IDENTITY, yPlates: 0 },
  route: 0,
  reversed: false,
  offsetLdu: 0,
};

function trains(): ReadonlyArray<ReadonlyArray<CoupledVehicle>> {
  const all: CoupledVehicle[][] = [];
  for (let count = 1; count <= 4; count++) {
    for (let facings = 0; facings < 1 << count; facings++) {
      all.push(
        Array.from({ length: count }, (_, at) => ({
          refId: at + 1,
          colorId: at % 2,
          reversed: (facings & (1 << at)) !== 0,
        })),
      );
    }
  }
  return all;
}

it("names a train with its trimmed name, clears the name when given only spaces, and keeps the name when given more than a label holds", () => {
  for (const members of trains()) {
    const plain = consistOf(members, ANCHOR);
    const named = namedConsist(plain, "  Night Mail \n");
    const cleared = namedConsist(named, " \t ");
    const tooLong = namedConsist(named, "x".repeat(201));
    expect(named).toEqual({ ...plain, name: "Night Mail" });
    expect(cleared).toEqual(plain);
    expect("name" in cleared).toBe(false);
    expect(tooLong).toBe(named);
    expect(namedConsist(plain, "x".repeat(200)).name).toBe("x".repeat(200));
    expect(onlyRenamed(plain, named)).toBe(true);
    expect(onlyRenamed(named, cleared)).toBe(true);
    expect(onlyRenamed(named, named)).toBe(false);
    expect(onlyRenamed(plain, { ...named, anchor: { ...ANCHOR, offsetLdu: 20 } })).toBe(false);
  }
});

it("keeps every vehicle and its facing through a consist pose, the lead's included", () => {
  for (const members of trains()) {
    expect(consistMembers(consistOf(members, ANCHOR))).toEqual(members);
  }
});

it("turns a train round so its last vehicle leads facing the other way, and turning it round again restores it", () => {
  for (const members of trains()) {
    const turned = turnedRound(members);
    const last = members.at(-1);
    expect(turned[0]).toEqual(last && { ...last, reversed: !last.reversed });
    expect(turnedRound(turned)).toEqual(members);
  }
});

it("turns only the vehicle named, and turning it again restores the train", () => {
  for (const members of trains()) {
    for (let at = 0; at < members.length; at++) {
      const turned = memberTurned(members, at);
      expect(turned.filter((member, i) => member !== members[i])).toHaveLength(1);
      expect(memberTurned(turned, at)).toEqual(members);
    }
  }
});

it("swaps only the two neighbours named, and swapping them again restores the train", () => {
  for (const members of trains()) {
    for (let at = 0; at + 1 < members.length; at++) {
      const swapped = membersSwapped(members, at, at + 1);
      expect([swapped[at], swapped[at + 1]]).toEqual([members[at + 1], members[at]]);
      expect(membersSwapped(swapped, at, at + 1)).toEqual(members);
    }
  }
});
