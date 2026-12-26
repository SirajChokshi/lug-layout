import {
  NO_SWITCH,
  backwardEdge,
  buildSimTrack,
  forwardEdge,
  type SimRoute,
  type SimTrack,
} from "@brr/domain";
import type { TrainSpec } from "../src/simulation.ts";

export const RING_PIECES = 64;
export const RADIUS_LDU = 4000;
export const SWEEP = (2 * Math.PI) / RING_PIECES;
export const TRAIN: TrainSpec = {
  vehicles: [{ lengthLdu: 690, frontBogieLdu: 175, rearBogieLdu: 515 }],
  maxSpeedLduPerS: 400,
  accelerationLduPerS2: 150,
  brakingLduPerS2: 300,
};

export function ring(): SimTrack {
  const routes: SimRoute[] = [];
  for (let i = 0; i < RING_PIECES; i++) {
    const a = i * SWEEP;
    const b = a + SWEEP;
    routes.push({
      from: { x: RADIUS_LDU * Math.sin(a), z: -RADIUS_LDU * Math.cos(a), heading: a },
      to: { x: RADIUS_LDU * Math.sin(b), z: -RADIUS_LDU * Math.cos(b), heading: b },
      segments: [{ kind: "arc", radiusLdu: RADIUS_LDU, sweepRadians: SWEEP }],
    });
  }
  const successors: number[][] = [];
  for (let r = 0; r < RING_PIECES; r++) {
    successors.push(
      [forwardEdge((r + 1) % RING_PIECES)],
      [backwardEdge((r + RING_PIECES - 1) % RING_PIECES)],
    );
  }
  return buildSimTrack({
    routes,
    successors,
    switchOfEdge: successors.map(() => NO_SWITCH),
    switchCount: 0,
  }).track;
}
