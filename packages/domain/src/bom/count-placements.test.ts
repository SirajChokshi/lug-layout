import { CHUNK_LDU, STUD_LDU } from "@brr/math";
import { describe, expect, it } from "vitest";
import { World, type PlacementHandle } from "../world.ts";
import { BomCounter } from "./bom-counter.ts";
import { PlacedCounts, countPlacements } from "./count-placements.ts";

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function below(random: () => number, limit: number): number {
  return Math.floor(random() * limit);
}

const NO_PARTS = new BomCounter([], []);

function recounted(world: World): ReadonlyMap<number, number> {
  const counts = new Map<number, number>();
  countPlacements(
    world,
    { addTo: (_counter, refId) => counts.set(refId, (counts.get(refId) ?? 0) + 1) },
    NO_PARTS,
    null,
  );
  return counts;
}

function sorted(counts: ReadonlyMap<number, number>): ReadonlyArray<readonly [number, number]> {
  return [...counts].toSorted(([a], [b]) => a - b);
}

const CHUNKS_ACROSS = 3;
const STUDS_ACROSS = (CHUNKS_ACROSS * CHUNK_LDU) / STUD_LDU;
const PLACEABLES = 5;
const STEPS = 400;

describe("PlacedCounts", () => {
  it("counts each placeable as a fresh recount does after every add, remove, move and regroup across chunks, and starts over for another world", () => {
    const random = seeded(0x5eed_c41c);
    const counts = new PlacedCounts();
    const world = new World();
    const live: PlacementHandle[] = [];
    const add = () =>
      world.add(
        below(random, PLACEABLES),
        0,
        below(random, STUDS_ACROSS) * STUD_LDU - CHUNK_LDU,
        below(random, STUDS_ACROSS) * STUD_LDU - CHUNK_LDU,
        0,
        0,
        0,
        null,
      );
    const mismatches: number[] = [];
    for (let step = 0; step < STEPS; step++) {
      const action = below(random, 4);
      const at = below(random, Math.max(live.length, 1));
      const handle = live[at];
      if (action === 0 || handle === undefined) live.push(add());
      else if (action === 1) {
        world.remove(handle);
        live.splice(at, 1);
      } else if (action === 2) {
        world.remove(handle);
        live[at] = add();
      } else world.regroup(handle, step % 2 === 0 ? null : 1);
      if (JSON.stringify(sorted(counts.of(world))) !== JSON.stringify(sorted(recounted(world)))) {
        mismatches.push(step);
      }
    }
    const other = new World();
    other.add(PLACEABLES, 0, 0, 0, 0, 0, 0, null);

    expect({ mismatches, other: sorted(counts.of(other)) }).toEqual({
      mismatches: [],
      other: [[PLACEABLES, 1]],
    });
  });
});
