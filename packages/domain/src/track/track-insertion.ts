import { pose16, zeta16, type Pose16 } from "@brr/math";
import type {
  KernelHeldBlueprint,
  KernelLaidEnds,
  KernelStraight,
  LayoutKernel,
} from "../layout-kernel.ts";
import type { TrackArrangement } from "./track-arrangement.ts";
import type { TrackGraph } from "./track-graph.ts";
import type { TrackLayout } from "./track-layout.ts";

export type InsertionEnds = readonly [atRunEntry: number, atRunExit: number];

export interface TrackInsertion {
  readonly placement: Pose16;
  readonly yPlates: number;
  readonly replaces: ReadonlySet<number>;
  readonly joins: number;
  readonly ends: InsertionEnds;
  readonly otherRuns: number;
  readonly offJointStuds: number | null;
}

export type StraightThrough = KernelStraight;

const laidOf = new WeakMap<TrackGraph, ReadonlyArray<KernelLaidEnds>>();
const heldOf = new WeakMap<TrackArrangement, KernelHeldBlueprint>();
const straightOf = new WeakMap<TrackGraph, Map<string, StraightThrough | null>>();
const NO_HELD: ReadonlyArray<KernelHeldBlueprint> = [];

function laidEnds(graph: TrackGraph, layout: TrackLayout): ReadonlyArray<KernelLaidEnds> {
  const known = laidOf.get(graph);
  if (known) return known;
  const laid: KernelLaidEnds[] = [];
  for (let placement = 0; placement < graph.placementCount; placement++) {
    const start = graph.endStart[placement] ?? 0;
    const count = (graph.endStart[placement + 1] ?? 0) - start;
    const ends = [];
    const partners: number[] = [];
    for (let k = 0; k < count; k++) {
      ends.push(layout.connectorPose(placement, graph.endConnector[start + k] ?? 0));
      partners.push(graph.endPartner[start + k] ?? -1);
    }
    laid.push({
      piece: layout.piece(placement),
      yPlates: layout.yPlates(placement),
      rise: layout.rise(placement),
      ends,
      partners,
    });
  }
  laidOf.set(graph, laid);
  return laid;
}

function heldBlueprint(arrangement: TrackArrangement): KernelHeldBlueprint {
  const known = heldOf.get(arrangement);
  if (known) return known;
  const held = {
    pieces: arrangement.pieces.map(({ piece }) => piece),
    ends: arrangement.ends,
  };
  heldOf.set(arrangement, held);
  return held;
}

function survey(
  kernel: LayoutKernel,
  graph: TrackGraph,
  layout: TrackLayout,
  liftable: number,
  through: number,
  held: ReadonlyArray<KernelHeldBlueprint>,
) {
  const answer = kernel.trackCutIn(laidEnds(graph, layout), held, liftable, through);
  let straights = straightOf.get(graph);
  if (!straights) {
    straights = new Map();
    straightOf.set(graph, straights);
  }
  straights.set(`${liftable}:${through}`, answer.straight);
  return answer;
}

export function straightThrough(
  kernel: LayoutKernel,
  graph: TrackGraph,
  layout: TrackLayout,
  liftable: number,
  through: number,
): StraightThrough | null {
  const known = straightOf.get(graph);
  const key = `${liftable}:${through}`;
  if (known?.has(key)) return known.get(key) ?? null;
  return survey(kernel, graph, layout, liftable, through, NO_HELD).straight;
}

export function trackInsertions(
  kernel: LayoutKernel,
  graph: TrackGraph,
  layout: TrackLayout,
  liftable: number,
  through: number,
  arrangements: ReadonlyArray<TrackArrangement>,
): ReadonlyArray<ReadonlyArray<TrackInsertion>> {
  return survey(
    kernel,
    graph,
    layout,
    liftable,
    through,
    arrangements.map(heldBlueprint),
  ).choices.map((cuts) =>
    cuts.map((cut) => ({
      placement: pose16(zeta16(cut.position), cut.heading),
      yPlates: cut.yPlates,
      replaces: new Set(cut.replaces),
      joins: cut.joins,
      ends: cut.ends,
      otherRuns: cut.otherRuns,
      offJointStuds: cut.offJointStuds,
    })),
  );
}
