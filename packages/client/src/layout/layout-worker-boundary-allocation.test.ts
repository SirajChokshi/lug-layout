import { GCProfiler, getHeapSpaceStatistics } from "node:v8";
import { afterEach, expect, it, vi } from "vitest";
import { holdingYard, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

const MOVES = 8;
const WARMUP_MOVES = 400;
const MEASURED_MOVES = 400;
const BYTES_PER_MOVE = 64_000;

afterEach(() => {
  vi.unstubAllGlobals();
});

function youngBytes(): number {
  let bytes = 0;
  for (const space of getHeapSpaceStatistics()) {
    if (space.space_name === "new_space" || space.space_name === "new_large_object_space") {
      bytes += space.space_used_size;
    }
  }
  return bytes;
}

function allocatedBy(run: () => void): number {
  const profiler = new GCProfiler();
  profiler.start();
  const before = youngBytes();
  run();
  const after = youngBytes();
  let bytes = 0;
  let segment = before;
  for (const collection of profiler.stop().statistics) {
    for (const space of collection.beforeGC.heapSpaceStatistics) {
      if (space.spaceName === "new_space" || space.spaceName === "new_large_object_space") {
        bytes += space.spaceUsedSize;
      }
    }
    bytes -= segment;
    segment = 0;
    for (const space of collection.afterGC.heapSpaceStatistics) {
      if (space.spaceName === "new_space" || space.spaceName === "new_large_object_space") {
        segment += space.spaceUsedSize;
      }
    }
  }
  return bytes + after - segment;
}

it("hands every hover reply over as a transferred buffer and keeps a hover move across the cloning worker boundary under the size of a copied reply", async () => {
  const collect = globalThis.gc;
  if (!collect) throw new Error("run this test with --expose-gc");
  const wires: Wire[] = [];
  const { editor, backend } = await holdingYard(wires);
  const current = wires[0];
  if (!current) throw new Error("no layout worker started");
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  current.quiet = true;
  let move = 0;
  const hover = (): void => {
    move = (move + 1) % MOVES;
    backend.aim(40 + move * 20, 40 + (move % 3) * 20);
    editor.pointerMove(0, 0);
    current.pump();
  };
  for (let k = 0; k < WARMUP_MOVES; k++) hover();
  const replies = current.hoverReplies;
  replies.sent = 0;
  replies.detached = 0;
  replies.copiedBytes = 0;
  collect();
  const bytes = allocatedBy(() => {
    for (let k = 0; k < MEASURED_MOVES; k++) hover();
  });

  expect({
    replies: replies.sent >= MEASURED_MOVES,
    detached: replies.detached === replies.sent,
    copiedBytes: replies.copiedBytes,
    bounded: bytes / MEASURED_MOVES < BYTES_PER_MOVE,
  }).toEqual({ replies: true, detached: true, copiedBytes: 0, bounded: true });
}, 240_000);
