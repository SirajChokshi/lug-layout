export type Lane<Batch, Result> = (batch: Batch) => Promise<Result>;

export function batchesOf<Item>(
  items: ReadonlyArray<Item>,
  size: number,
): ReadonlyArray<ReadonlyArray<Item>> {
  if (!Number.isInteger(size) || size < 1) throw new Error(`a batch holds ${size} items`);
  const batches: Item[][] = [];
  for (let start = 0; start < items.length; start += size) {
    batches.push(items.slice(start, start + size));
  }
  return batches;
}

export async function inBatchOrder<Batch, Result>(
  batches: ReadonlyArray<Batch>,
  lanes: ReadonlyArray<Lane<Batch, Result>>,
): Promise<ReadonlyArray<Result>> {
  if (lanes.length === 0) throw new Error("no lane takes the batches");
  const results = new Map<number, Result>();
  let next = 0;
  let failed = false;
  const drain = async (lane: Lane<Batch, Result>): Promise<void> => {
    while (!failed && next < batches.length) {
      const index = next;
      next += 1;
      try {
        results.set(index, await lane(batches[index] as Batch));
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(lanes.map(drain));
  return batches.map((_, index) => {
    if (!results.has(index)) throw new Error(`batch ${index} of ${batches.length} never ran`);
    return results.get(index) as Result;
  });
}
