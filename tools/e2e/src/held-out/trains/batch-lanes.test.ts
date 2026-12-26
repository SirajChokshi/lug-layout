import { describe, expect, it } from "vitest";
import { batchesOf, inBatchOrder, type Lane } from "./batch-lanes.ts";

const ITEMS = Array.from({ length: 1000 }, (_, index) => `part-${index}`);

function after<Result>(turns: number, result: Result): Promise<Result> {
  return turns <= 0
    ? Promise.resolve(result)
    : Promise.resolve().then(() => after(turns - 1, result));
}

function sized(batch: ReadonlyArray<string>): Promise<number> {
  return after(batch.length % 3, batch.length);
}

describe("batchesOf", () => {
  it("deals every item to exactly one batch, in order, none larger than the size", () => {
    for (const size of [1, 7, 150, 999, 1000, 1001]) {
      const batches = batchesOf(ITEMS, size);
      expect(batches.flat()).toEqual(ITEMS);
      expect(batches.every((batch) => batch.length > 0 && batch.length <= size)).toBe(true);
    }
    expect(batchesOf([], 150)).toEqual([]);
  });

  it("refuses a size that holds nothing", () => {
    expect(() => batchesOf(ITEMS, 0)).toThrow("a batch holds 0 items");
    expect(() => batchesOf(ITEMS, 1.5)).toThrow("a batch holds 1.5 items");
  });
});

describe("inBatchOrder", () => {
  it("runs every batch exactly once and returns results in batch order, whichever lane finishes first", async () => {
    const batches = batchesOf(ITEMS, 7);
    for (const laneCount of [1, 2, 4, 9, 200]) {
      const ran: string[] = [];
      const lanes = Array.from(
        { length: laneCount },
        (_, lane): Lane<ReadonlyArray<string>, string> =>
          (batch) => {
            ran.push(...batch);
            return after((lane * 5 + batch.length + ran.length) % 11, batch.join(","));
          },
      );
      const results = await inBatchOrder(batches, lanes);
      expect(results).toEqual(batches.map((batch) => batch.join(",")));
      expect(ran.toSorted()).toEqual(ITEMS.toSorted());
    }
  });

  it("gives the same results on one lane as on many", async () => {
    const batches = batchesOf(ITEMS, 150);
    expect(await inBatchOrder(batches, [sized, sized, sized, sized])).toEqual(
      await inBatchOrder(batches, [sized]),
    );
  });

  it("fails when a batch fails, and stops handing out batches", async () => {
    const batches = batchesOf(ITEMS, 10);
    let taken = 0;
    const lane: Lane<ReadonlyArray<string>, number> = (batch) => {
      taken += 1;
      return batch[0] === "part-30" ? Promise.reject(new Error("thread gone")) : after(2, 1);
    };
    await expect(inBatchOrder(batches, [lane, lane])).rejects.toThrow("thread gone");
    await after(50, null);
    expect(taken).toBeLessThan(batches.length);
  });

  it("refuses to run without a lane, and returns nothing for no batches", async () => {
    await expect(inBatchOrder([["a"]], [])).rejects.toThrow("no lane takes the batches");
    expect(await inBatchOrder([], [() => Promise.resolve(1)])).toEqual([]);
  });
});
