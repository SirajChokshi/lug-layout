import {
  PLATE_LDU,
  SIXTEENTHS_PER_LDU,
  STUD_LDU,
  isRot90,
  rot90Cos,
  rot90Sin,
  type Rot90,
} from "@brr/math";
import { PosedCells, type CellVolumes, type LatticePose } from "@brr/domain";

type PlacementBody = { readonly volumes: CellVolumes };

const originalCells = new WeakMap<object, PlacementBody>();

export function keepOracleCells(body: object, volumes: CellVolumes): void {
  originalCells.set(body, { volumes });
}

export function oracleBody(body: object): PlacementBody {
  const known = originalCells.get(body);
  if (!known) throw new Error("the test body has no original cells");
  return known;
}

const CELL = STUD_LDU * SIXTEENTHS_PER_LDU;
const HALF = CELL / 2;

interface Box {
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
  readonly bottom: number;
  readonly top: number;
}

export interface Neighbour {
  readonly body: PlacementBody;
  readonly pose: LatticePose;
}

function turnedBox(
  box: readonly [number, number, number, number],
  turn: Rot90,
): [number, number, number, number] {
  const cos = rot90Cos(turn);
  const sin = rot90Sin(turn);
  const xs: number[] = [];
  const zs: number[] = [];
  for (const [u, v] of [
    [box[0] - HALF, box[1] - HALF],
    [box[2] - HALF, box[3] - HALF],
  ] as const) {
    xs.push(cos * u + sin * v + HALF);
    zs.push(-sin * u + cos * v + HALF);
  }
  return [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)];
}

function partBoxes(body: PlacementBody, pose: LatticePose): Box[] {
  const posed = new PosedCells(body.volumes.count).place(body.volumes, pose);
  const boxes: Box[] = [];
  const { parts } = posed;
  for (let c = 0; c < posed.count; c++) {
    const bottom = posed.bottomLdu[c] ?? 0;
    const top = posed.topLdu[c] ?? 0;
    if (top <= bottom) continue;
    const x = (posed.cellX[c] ?? 0) * CELL;
    const z = (posed.cellZ[c] ?? 0) * CELL;
    const group = posed.partsAt[c] ?? -1;
    const from = group < 0 ? 0 : (parts.start[group] ?? 0);
    const to = group < 0 ? 0 : (parts.start[group + 1] ?? from);
    if (to <= from) {
      boxes.push({
        x0: x,
        z0: z,
        x1: x + CELL,
        z1: z + CELL,
        bottom: bottom * SIXTEENTHS_PER_LDU,
        top: top * SIXTEENTHS_PER_LDU,
      });
      continue;
    }
    for (let p = from; p < to; p++) {
      const [x0, z0, x1, z1] = turnedBox(
        [
          parts.cellBox[p * 4] ?? 0,
          parts.cellBox[p * 4 + 1] ?? 0,
          parts.cellBox[p * 4 + 2] ?? 0,
          parts.cellBox[p * 4 + 3] ?? 0,
        ],
        isRot90(posed.turn) ? posed.turn : 0,
      );
      boxes.push({
        x0: x + x0,
        z0: z + z0,
        x1: x + x1,
        z1: z + z1,
        bottom: (parts.heightBox[p * 2] ?? 0) + posed.sixteenthsUp,
        top: (parts.heightBox[p * 2 + 1] ?? 0) + posed.sixteenthsUp,
      });
    }
  }
  return boxes;
}

function lowestLayer(boxes: ReadonlyArray<Box>): Box[] {
  const lowest = Math.min(...boxes.map((b) => b.bottom));
  return boxes.filter((b) => b.bottom === lowest);
}

function span(a0: number, a1: number, b0: number, b1: number): number {
  return Math.min(a1, b1) - Math.max(a0, b0);
}

function meets(held: Box, placed: Box): boolean {
  if (span(held.bottom, held.top, placed.bottom, placed.top) <= 0) return false;
  const alongZ = span(held.z0, held.z1, placed.z0, placed.z1) > 0;
  const alongX = span(held.x0, held.x1, placed.x0, placed.x1) > 0;
  return (
    (alongZ && (held.x1 === placed.x0 || held.x0 === placed.x1)) ||
    (alongX && (held.z1 === placed.z0 || held.z0 === placed.z1))
  );
}

function cornersOf(boxes: ReadonlyArray<Box>, towardX: 1 | -1, towardZ: 1 | -1): Box[] {
  const x = Math.max(...boxes.map((b) => towardX * (towardX > 0 ? b.x1 : b.x0)));
  const z = Math.max(...boxes.map((b) => towardZ * (towardZ > 0 ? b.z1 : b.z0)));
  return boxes.filter(
    (b) =>
      towardX * (towardX > 0 ? b.x1 : b.x0) === x && towardZ * (towardZ > 0 ? b.z1 : b.z0) === z,
  );
}

function meetsCornerToCorner(own: ReadonlyArray<Box>, theirs: ReadonlyArray<Box>): boolean {
  return ([1, -1] as const).some((x) =>
    ([1, -1] as const).some((z) =>
      cornersOf(own, x, z).some((h) =>
        cornersOf(theirs, x > 0 ? -1 : 1, z > 0 ? -1 : 1).some(
          (t) =>
            span(h.bottom, h.top, t.bottom, t.top) > 0 &&
            (x > 0 ? h.x1 === t.x0 : h.x0 === t.x1) &&
            (z > 0 ? h.z1 === t.z0 : h.z0 === t.z1),
        ),
      ),
    ),
  );
}

function crosses(held: Box, placed: Box): boolean {
  return (
    span(held.bottom, held.top, placed.bottom, placed.top) > 0 &&
    span(held.x0, held.x1, placed.x0, placed.x1) > 0 &&
    span(held.z0, held.z1, placed.z0, placed.z1) > 0
  );
}

export function flushBeside(
  held: PlacementBody,
  pose: LatticePose,
  neighbours: ReadonlyArray<Neighbour>,
): boolean {
  const own = lowestLayer(partBoxes(held, pose));
  let touching = false;
  for (const neighbour of neighbours) {
    const theirs = lowestLayer(partBoxes(neighbour.body, neighbour.pose));
    for (const h of own) {
      for (const t of theirs) {
        if (crosses(h, t)) return false;
        if (meets(h, t)) touching = true;
      }
    }
    if (meetsCornerToCorner(own, theirs)) touching = true;
  }
  return touching && pose.yPlates * PLATE_LDU === 0;
}
