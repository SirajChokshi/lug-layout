import {
  GENDER_MALE,
  SideConnectors,
  axisDimension,
  axisSign,
  streetSides,
  type ModelConnectors,
  type SnapMating,
  type StreetSide,
} from "@brr/domain";
import {
  SIDE_MARK_HOLE,
  SIDE_MARK_PIN,
  type GhostSideMarks,
  type GhostStreetSide,
} from "@brr/render";
import type { Placeable } from "./placeable.ts";

const X = 0;
const Z = 2;

const NO_CONNECTOR_MARKS = {
  count: 0,
  x: new Float64Array(0),
  z: new Float64Array(0),
  outwardX: new Int8Array(0),
  outwardZ: new Int8Array(0),
  kind: new Uint8Array(0),
};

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

function streetMark(street: StreetSide): GhostStreetSide {
  const middle = (street.from + street.to) / 2;
  const acrossX = street.outwardX !== 0;
  return {
    x: acrossX ? street.line : middle,
    yLdu: street.topLdu,
    z: acrossX ? middle : street.line,
    outwardX: street.outwardX,
    outwardZ: street.outwardZ,
    halfLength: (street.to - street.from) / 2,
  };
}

function sideMarks(
  sides: SideConnectors | null,
  streets: ReadonlyArray<StreetSide>,
): GhostSideMarks {
  if (sides === null) return { ...NO_CONNECTOR_MARKS, streets: streets.map(streetMark) };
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
    streets: streets.map(streetMark),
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
  private readonly streetsOnly = new WeakMap<Placeable, GhostSideMarks>();
  private readonly connectors = new WeakMap<Placeable, SideConnectors>();

  constructor(private readonly mating: SnapMating) {}

  connectorsOf(placeable: Placeable, model: ModelConnectors): SideConnectors {
    let sides = this.connectors.get(placeable);
    if (!sides) {
      sides = SideConnectors.of(model, this.mating, placeable.cells);
      this.connectors.set(placeable, sides);
    }
    return sides;
  }

  of(placeable: Placeable, model: ModelConnectors | null): GhostSideMarks {
    const cache = model === null ? this.streetsOnly : this.known;
    const known = cache.get(placeable);
    if (known) return known;
    const connectors = model === null ? null : this.connectorsOf(placeable, model);
    const marks = sideMarks(connectors, streetSides(placeable.road));
    cache.set(placeable, marks);
    return marks;
  }
}
