import { expect, it } from "vitest";
import { PartnerCounts } from "./left-joins.ts";

const HIGHEST_LAID_OWNER = 2 ** 30 - 1;
const PARTNERS_EACH_WAY = [3, 700, 5];

it("totals joints by partner in the order partners are first met, through clears and growth, for placement ids counting up from 1 and laid track's ids counting down from 2^30 - 1", () => {
  const counts = new PartnerCounts();
  for (const partners of PARTNERS_EACH_WAY) {
    counts.clear();
    const expected = new Map<number, number>();
    for (const joints of [1, 2]) {
      for (let k = 0; k < partners; k++) {
        for (const partner of [1 + k, HIGHEST_LAID_OWNER - k]) {
          counts.add(partner, joints);
          expected.set(partner, (expected.get(partner) ?? 0) + joints);
        }
      }
    }
    const rows = Array.from({ length: counts.size }, (_, k) => [
      counts.partnerAt(k),
      counts.countAt(k),
    ]);
    expect(rows).toEqual([...expected]);
    expect([partners, partners + 1].map((partner) => counts.has(partner))).toEqual([true, false]);
  }
});
