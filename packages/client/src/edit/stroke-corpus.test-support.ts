import type { PartBundle } from "@brr/catalog";
import { STUD_LDU, planeHypot, pose16, zeta16, type Pose16 } from "@brr/math";
import type { ColorTable } from "../scene/viewer-scene.ts";
import type { TrackDrawing } from "./track-drawing.ts";

export type StudPoint = readonly [number, number];

export interface CorpusLayout {
  readonly name: string;
  lay(drawing: TrackDrawing, bundle: PartBundle): void;
}

export interface CorpusStroke {
  readonly layout: string;
  readonly points: ReadonlyArray<StudPoint>;
}

const STRAIGHT = "ldraw:74746";
const LINE_STRAIGHTS = 8;
const RANDOM_STROKES = 48;
const STROKE_SEED = 0x5eed_7a0c;
const POINT_SPACING_STUDS = 1;
const FIELD_STUDS = 160;
const WAYPOINTS = 3;

export function studPose(xStuds: number, zStuds: number, heading: number): Pose16 {
  return pose16(zeta16([BigInt(xStuds), 0n, 0n, 0n, BigInt(zStuds), 0n, 0n, 0n]), heading);
}

function pieceIndex(bundle: PartBundle, id: string): number {
  const index = bundle.trackCatalog.pieces.findIndex((piece) => piece.id === id);
  if (index < 0) throw new Error(`${id} is not in the track catalog`);
  return index;
}

function layLine(
  drawing: TrackDrawing,
  bundle: PartBundle,
  start: StudPoint,
  heading: number,
  count: number,
): void {
  const straight = pieceIndex(bundle, STRAIGHT);
  const along = heading === 0 ? [1, 0] : [0, 1];
  for (let i = 0; i < count; i++) {
    const x = start[0] + (along[0] ?? 0) * 16 * i;
    const z = start[1] + (along[1] ?? 0) * 16 * i;
    drawing.applyTrack(
      drawing.arrangementChange(drawing.arrangementOfPiece(straight), studPose(x, z, heading), 0),
    );
  }
}

export const CORPUS_LAYOUTS: ReadonlyArray<CorpusLayout> = [
  {
    name: "line",
    lay: (drawing, bundle) => layLine(drawing, bundle, [0, 0], 0, LINE_STRAIGHTS),
  },
  {
    name: "double-line",
    lay: (drawing, bundle) => {
      layLine(drawing, bundle, [0, 0], 0, LINE_STRAIGHTS);
      layLine(drawing, bundle, [0, 32], 0, LINE_STRAIGHTS);
    },
  },
  {
    name: "oval",
    lay: (drawing) => {
      const oval = drawing.blueprint("oval", 4, 0);
      if (!oval) throw new Error("the 9V oval blueprint is not offered");
      drawing.applyTrack(drawing.arrangementChange(oval, studPose(0, 0, 0), 0));
    },
  },
];

export function linePoints(from: StudPoint, to: StudPoint): StudPoint[] {
  const length = planeHypot(to[0] - from[0], to[1] - from[1]);
  const steps = Math.max(1, Math.ceil(length / POINT_SPACING_STUDS));
  return Array.from({ length: steps + 1 }, (_v, i): StudPoint => {
    const t = i / steps;
    return [from[0] + t * (to[0] - from[0]), from[1] + t * (to[1] - from[1])];
  });
}

export function polyline(points: ReadonlyArray<StudPoint>): StudPoint[] {
  return points.flatMap((point, i) => {
    const previous = points[i - 1];
    return previous ? linePoints(previous, point).slice(1) : [point];
  });
}

export function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const AIMED_STROKES: ReadonlyArray<CorpusStroke> = [
  {
    layout: "line",
    points: polyline([
      [64, -48],
      [64, 48],
    ]),
  },
  {
    layout: "line",
    points: polyline([
      [40, -40],
      [88, 40],
    ]),
  },
  {
    layout: "line",
    points: polyline([
      [128, 0],
      [176, 0],
      [176, -40],
    ]),
  },
  {
    layout: "line",
    points: polyline([
      [128, 0],
      [160, 0],
      [160, -48],
      [72, -48],
      [72, 40],
    ]),
  },
  {
    layout: "line",
    points: polyline([
      [-40, 8],
      [40, 8],
    ]),
  },
  {
    layout: "double-line",
    points: polyline([
      [56, -40],
      [56, 72],
    ]),
  },
  {
    layout: "double-line",
    points: polyline([
      [24, -40],
      [100, 72],
    ]),
  },
  {
    layout: "double-line",
    points: polyline([
      [128, 0],
      [150, 16],
      [128, 32],
    ]),
  },
  {
    layout: "oval",
    points: polyline([
      [-60, 40],
      [140, 40],
    ]),
  },
  {
    layout: "oval",
    points: polyline([
      [32, -60],
      [32, 140],
    ]),
  },
];

function randomStrokes(): ReadonlyArray<CorpusStroke> {
  const random = seeded(STROKE_SEED);
  const coordinate = (): number => Math.round((random() * 2 - 0.5) * FIELD_STUDS) / 2;
  return Array.from({ length: RANDOM_STROKES }, (_v, i) => {
    const layout = CORPUS_LAYOUTS[i % CORPUS_LAYOUTS.length]?.name ?? "line";
    const corners = Array.from({ length: 2 + Math.floor(random() * WAYPOINTS) }, (): StudPoint => [
      coordinate(),
      coordinate(),
    ]);
    return { layout, points: polyline(corners) };
  });
}

export const CORPUS_STROKES: ReadonlyArray<CorpusStroke> = [...AIMED_STROKES, ...randomStrokes()];

function poseText(pose: Pose16 | null): string | null {
  return pose === null ? null : `${pose.heading}:${pose.position.join(",")}`;
}

export function drawCorpusStroke(
  drawing: TrackDrawing,
  points: ReadonlyArray<StudPoint>,
  colors: Pick<ColorTable, "codeAt">,
): unknown {
  const [first, ...rest] = points;
  if (!first) throw new Error("a stroke has at least one point");
  drawing.beginDrag(
    first[0] * STUD_LDU,
    first[1] * STUD_LDU,
    Math.round(first[0]) * STUD_LDU,
    Math.round(first[1]) * STUD_LDU,
  );
  for (const [x, z] of rest) drawing.moveDrag(x * STUD_LDU, z * STUD_LDU);
  const view = drawing.dragView();
  const shown = drawing.ghost();
  const runParts = shown === null ? 0 : shown.instances.count - (shown.fitCopy ? 1 : 0);
  const ghost = shown === null || runParts === 0 ? null : shown;
  const outcome = drawing.endDrag();
  drawing.applyTrack(outcome.change);
  return {
    view:
      view === null
        ? null
        : {
            pieces: view.pieces,
            straights: view.straights,
            curves: view.curves,
            missStuds: view.missStuds,
            closure: view.closure,
            blocked: view.blocked,
            withheld: view.withheld,
            fromOpenEnd: view.fromOpenEnd,
          },
    ghost:
      ghost === null
        ? null
        : {
            count: runParts,
            parts: Array.from(ghost.instances.partIndex.subarray(0, runParts)),
            colorCodes: Array.from(ghost.instances.colorIndex.subarray(0, runParts), (index) =>
              colors.codeAt(index),
            ),
            overhangs: ghost.overhangs,
          },
    outcome: {
      refusal: outcome.refusal,
      blocked: outcome.blocked,
      withheld: outcome.withheld,
      goal: poseText(outcome.goal),
      end: poseText(outcome.end),
      lift: outcome.change.lift.map((at) => [at.index, at.piece, poseText(at.pose), at.yPlates]),
      lay: outcome.change.lay.map((at) => [
        at.index,
        at.piece,
        poseText(at.pose),
        at.yPlates,
        at.rise,
      ]),
    },
    openEnds: drawing.openEnds().length,
    joins: drawing.joinedPairs(),
  };
}
