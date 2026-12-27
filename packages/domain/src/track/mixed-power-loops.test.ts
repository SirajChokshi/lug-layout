import { expect, it } from "vitest";
import { MixedPowerLoopFinder } from "./mixed-power-loops.ts";
import { RAILS_POWERED, RAILS_UNKNOWN, RAILS_UNPOWERED } from "./track-power.ts";
import {
  blockPlacements,
  cycleBlocks,
  randomTopology,
  type Topology,
} from "./track-topology.test-support.ts";
import { lcg } from "../random.test-support.ts";

const PROPERTY_TRIALS = 1000;
const MAX_LINKS = 13;
const RAIL_KINDS = [RAILS_UNKNOWN, RAILS_POWERED, RAILS_UNPOWERED] as const;

interface OracleLoop {
  readonly placements: ReadonlyArray<number>;
  readonly joint: number;
}

function oracleLoops(topology: Topology, rails: Uint8Array): ReadonlyArray<OracleLoop> {
  const { links, endPlacement } = topology;
  const blocks = cycleBlocks(topology);
  const inCycles = new Set(
    links.flatMap((_, k) =>
      blocks.cycles.some((cycle) => (cycle & (1 << k)) !== 0) ? [blocks.blockOf(k)] : [],
    ),
  );
  const railsAt = (end: number): number => rails[endPlacement[end] ?? -1] ?? RAILS_UNKNOWN;
  return [...inCycles].flatMap((block) => {
    const placements = blockPlacements(topology, blocks, block);
    const kinds = new Set(placements.map((p) => rails[p]));
    if (!kinds.has(RAILS_POWERED) || !kinds.has(RAILS_UNPOWERED)) return [];
    const joints = links.flatMap((link, k) =>
      link.placement < 0 && blocks.blockOf(k) === block && railsAt(link.a) !== railsAt(link.b)
        ? [Math.min(link.a, link.b)]
        : [],
    );
    return [{ placements, joint: Math.min(...joints) }];
  });
}

it("flags exactly the blocks of track on a cycle that hold both powered and unpowered pieces, on any topology, at the lowest joint where the rails change", () => {
  const next = lcg(20261201);
  const finder = new MixedPowerLoopFinder();
  let flagged = 0;
  let trials = 0;
  while (trials < PROPERTY_TRIALS) {
    const topology = randomTopology(next);
    if (topology.links.length > MAX_LINKS) continue;
    trials++;
    const rails = Uint8Array.from(
      { length: topology.placementCount },
      () => RAIL_KINDS[next() % RAIL_KINDS.length] ?? RAILS_UNKNOWN,
    );
    const found = finder.find(topology, rails);
    const actual = Array.from({ length: found.count }, (_, s) => ({
      placements: Array.from(
        found.placements.subarray(found.placementStart[s], found.placementStart[s + 1]),
      ),
      joint: found.jointEnd[s] ?? -1,
    }));
    flagged += actual.length;

    expect(actual.toSorted((a, b) => a.joint - b.joint)).toEqual(
      oracleLoops(topology, rails).toSorted((a, b) => a.joint - b.joint),
    );
  }
  expect(flagged).toBeGreaterThan(PROPERTY_TRIALS / 50);
});
