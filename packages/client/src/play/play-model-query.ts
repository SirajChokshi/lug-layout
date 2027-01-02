import type { SimTrack, TrackGraph } from "@brr/domain";
import type { LayoutLink } from "../layout/layout-link.ts";

interface QueryRails {
  readonly simTrack: SimTrack;
  readonly graph: Pick<TrackGraph, "openEnds" | "endXLdu" | "endZLdu">;
}

const SEGMENT_FLOATS = 5;
const END_FLOATS = 2;

export function playObstacleQuery(
  link: Pick<LayoutLink, "playObstacles">,
  rails: QueryRails,
  pastEnds: number,
): (boxes: Float64Array, reach: number, expand: number, keep: boolean) => Promise<Float64Array> {
  const track = rails.simTrack;
  let segments = 0;
  for (let edge = 0; edge < track.edgeCount; edge += 2) {
    const first = track.segmentStart[edge] ?? 0;
    segments += (track.segmentStart[edge + 1] ?? first) - first;
  }
  const { openEnds, endXLdu, endZLdu } = rails.graph;
  const ends = openEnds.length;
  const packed = new Float64Array(segments * SEGMENT_FLOATS + ends * END_FLOATS);
  let at = 0;
  for (let edge = 0; edge < track.edgeCount; edge += 2) {
    const first = track.segmentStart[edge] ?? 0;
    const end = track.segmentStart[edge + 1] ?? first;
    for (let i = first; i < end; i++) {
      packed[at++] = track.segmentX[i] ?? 0;
      packed[at++] = track.segmentZ[i] ?? 0;
      packed[at++] = track.segmentHeading[i] ?? 0;
      packed[at++] = track.segmentCurvature[i] ?? 0;
      packed[at++] = track.segmentLength[i] ?? 0;
    }
  }
  for (const end of openEnds) {
    packed[at++] = endXLdu[end] ?? 0;
    packed[at++] = endZLdu[end] ?? 0;
  }
  return async (boxes, reach, expand, keep) => {
    const selected = await link.playObstacles({
      track: packed,
      ends,
      boxes,
      reach,
      pastEnds,
      expand,
      keep,
    });
    if (selected === null) {
      throw new Error("the layout engine didn't answer which models stand near the track");
    }
    return selected;
  };
}
