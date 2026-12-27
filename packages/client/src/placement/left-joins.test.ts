import { expect, it } from "vitest";
import { addLeftJoints, PartnerCounts } from "./left-joins.ts";

const HIGH_ID = 2 ** 30 - 1;
const MEGABYTE = 1024 * 1024;

function listed(counts: PartnerCounts): ReadonlyArray<readonly [number, number]> {
  return Array.from(
    { length: counts.size },
    (_, k) => [counts.partnerAt(k), counts.countAt(k)] as const,
  ).toSorted(([a], [b]) => a - b);
}

it("adds up each partner's joints, for more partners than it started with room for and ids that share a cell, and forgets them all when cleared", () => {
  const counts = new PartnerCounts();
  const partners = Array.from({ length: 200 }, (_, k) => (k % 2 === 0 ? k * 64 : k * 64 - 63));
  for (const partner of partners) counts.add(partner, 1);
  for (const partner of partners) counts.add(partner, 2);

  expect(listed(counts)).toEqual(
    partners.map((partner) => [partner, 3] as const).toSorted(([a], [b]) => a - b),
  );
  expect(partners.every((partner) => counts.has(partner))).toBe(true);
  expect(counts.has(7)).toBe(false);

  counts.clear();

  expect(counts.size).toBe(0);
  expect(partners.some((partner) => counts.has(partner))).toBe(false);
  counts.add(64, 4);
  expect(listed(counts)).toEqual([[64, 4]]);
});

it("takes memory for the partners it counts, not for every id below the highest: a brick on laid track's studs, whose ids count down from 2^30, costs under a megabyte", () => {
  const counts = new PartnerCounts();
  const before = process.memoryUsage().arrayBuffers;

  counts.add(3, 2);
  counts.add(HIGH_ID, 1);
  counts.add(HIGH_ID - 13, 4);
  counts.add(HIGH_ID, 1);

  expect(process.memoryUsage().arrayBuffers - before).toBeLessThan(MEGABYTE);
  expect(listed(counts)).toEqual([
    [3, 2],
    [HIGH_ID - 13, 4],
    [HIGH_ID, 2],
  ]);
});

it("lists the joints a move leaves behind: each partner joined before and not after, with its joints", () => {
  const before = new PartnerCounts();
  const after = new PartnerCounts();
  const left = new PartnerCounts();
  before.add(5, 2);
  before.add(70, 3);
  before.add(9, 1);
  after.add(9, 4);
  after.add(11, 1);

  addLeftJoints(before, after, left);

  expect(listed(left)).toEqual([
    [5, 2],
    [70, 3],
  ]);
});
