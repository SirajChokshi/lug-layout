import {
  GENDER_MALE,
  SideConnectors,
  axisDimension,
  axisSign,
  type ModelConnectors,
  type SnapMating,
} from "@brr/domain";
import { SIDE_MARK_HOLE, SIDE_MARK_PIN, type GhostSideMarks } from "@brr/render";
import type { Placeable } from "./placeable.ts";

const X = 0;
const Z = 2;

function outwardX(axis: number): number {
  return axisDimension(axis) === X ? axisSign(axis) : 0;
}

function outwardZ(axis: number): number {
  return axisDimension(axis) === Z ? axisSign(axis) : 0;
}

function sameSite(sides: SideConnectors, a: number, b: number): boolean {
  const axis = sides.axis[a];
  if (axis !== sides.axis[b]) return false;
  return outwardX(axis ?? 0) === 0
    ? sides.endX[a] === sides.endX[b]
    : sides.endZ[a] === sides.endZ[b];
}

function beyond(sides: SideConnectors, a: number, b: number): boolean {
  const axis = sides.axis[a] ?? 0;
  const out = outwardX(axis) + outwardZ(axis);
  const along = outwardX(axis) === 0 ? sides.endZ : sides.endX;
  return ((along[a] ?? 0) - (along[b] ?? 0)) * out > 0;
}

function sideMarks(sides: SideConnectors): GhostSideMarks {
  const site = new Int32Array(sides.count);
  const kind = new Uint8Array(sides.count);
  let count = 0;
  for (let k = 0; k < sides.count; k++) {
    let s = 0;
    while (s < count && !sameSite(sides, site[s] ?? 0, k)) s++;
    if (s === count) {
      site[count] = k;
      kind[count] = SIDE_MARK_HOLE;
      count++;
    } else if (beyond(sides, k, site[s] ?? 0)) {
      site[s] = k;
    }
    if (sides.gender[k] === GENDER_MALE) kind[s] = SIDE_MARK_PIN;
  }
  const marks = {
    count,
    x: new Float64Array(count),
    z: new Float64Array(count),
    outwardX: new Int8Array(count),
    outwardZ: new Int8Array(count),
    kind: kind.slice(0, count),
  };
  for (let s = 0; s < count; s++) {
    const k = site[s] ?? 0;
    const axis = sides.axis[k] ?? 0;
    marks.x[s] = sides.endX[k] ?? 0;
    marks.z[s] = sides.endZ[k] ?? 0;
    marks.outwardX[s] = outwardX(axis);
    marks.outwardZ[s] = outwardZ(axis);
  }
  return marks;
}

export class HeldSides {
  private readonly known = new WeakMap<Placeable, GhostSideMarks>();

  constructor(private readonly mating: SnapMating) {}

  of(placeable: Placeable, model: ModelConnectors): GhostSideMarks {
    const known = this.known.get(placeable);
    if (known) return known;
    const marks = sideMarks(SideConnectors.of(model, this.mating, placeable.cells));
    this.known.set(placeable, marks);
    return marks;
  }
}
