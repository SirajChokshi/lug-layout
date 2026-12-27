import { pose16, zeta16, type Pose16 } from "@brr/math";
import type {
  KernelEndFitOf as FitOf,
  KernelLaidEnds,
  KernelStraight,
  KernelZetaPose,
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
  readonly line: Pose16;
  readonly bypass: -1 | 0 | 1;
}
export type StraightThrough = KernelStraight;
const prepared = new WeakMap<LayoutKernel, readonly [TrackGraph, FitOf | undefined]>();
const straightOf = new WeakMap<TrackGraph, Map<string, StraightThrough | null>>();
function laidEnds(graph: TrackGraph, layout: TrackLayout): ReadonlyArray<KernelLaidEnds> {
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
      pose: layout.pose(placement),
      ends,
      partners,
      connectors: graph.endConnector.subarray(start, start + count),
    });
  }
  return laid;
}
function prepare(kernel: LayoutKernel, graph: TrackGraph, layout: TrackLayout, fitOf?: FitOf) {
  const [graphOf, fitsOf] = prepared.get(kernel) ?? [];
  if (graphOf !== graph || fitsOf !== fitOf) {
    kernel.trackInsertionsPrepare(laidEnds(graph, layout), fitOf);
    prepared.set(kernel, [graph, fitOf]);
  }
  return kernel;
}

function poseOf({ position, heading }: KernelZetaPose): Pose16 {
  return pose16(zeta16(position), heading);
}

export function straightThrough(
  kernel: LayoutKernel,
  graph: TrackGraph,
  layout: TrackLayout,
  liftable: number,
  through: number,
  fitOf?: FitOf,
): StraightThrough | null {
  let known = straightOf.get(graph);
  if (!known) {
    known = new Map();
    straightOf.set(graph, known);
  }
  const key = `${liftable}:${through}`;
  if (known.has(key)) return known.get(key) ?? null;
  const straight = prepare(kernel, graph, layout, fitOf).trackStraightThrough(liftable, through);
  known.set(key, straight);
  return straight;
}

export function trackInsertions(
  kernel: LayoutKernel,
  graph: TrackGraph,
  layout: TrackLayout,
  liftable: number,
  through: number,
  arrangements: ReadonlyArray<TrackArrangement>,
  fitOf?: FitOf,
  modelEnds?: Parameters<LayoutKernel["trackInsertions"]>[0]["modelEnds"],
): ReadonlyArray<ReadonlyArray<TrackInsertion>> {
  const ready = prepare(kernel, graph, layout, fitOf);
  return arrangements.map((arrangement) =>
    ready.trackInsertions({ ...arrangement, modelEnds }, liftable, through).map((cut) => ({
      placement: poseOf(cut.placement),
      yPlates: cut.yPlates,
      replaces: new Set(cut.replaces),
      joins: cut.joins,
      ends: cut.ends,
      otherRuns: cut.otherRuns,
      offJointStuds: cut.offJointStuds,
      line: poseOf(cut.line),
      bypass: cut.bypass,
    })),
  );
}
