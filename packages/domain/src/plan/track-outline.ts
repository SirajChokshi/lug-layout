import {
  HALF_TURN_16,
  QUARTER_TURN_16,
  STUD_LDU,
  ZETA16_COEFFICIENT_COUNT,
  composePose16,
  normalizeHeading16,
  zeta16,
  type Pose16,
  type Zeta16,
} from "@brr/math";
import { OUTLINE_UNITS_PER_LDU } from "@brr/schema/bundle";
import type { OutlineRing } from "./placed-outline.ts";
import { writeNetworkPose, type KernelPlanOutline } from "../layout-kernel.ts";
import { ALONG_X } from "./plan-table-edges.ts";

const UNIT = OUTLINE_UNITS_PER_LDU;
const ORIGIN_UNITS = BigInt(STUD_LDU) * BigInt(OUTLINE_UNITS_PER_LDU);
const COS_EIGHTH = Math.sqrt(2 + Math.SQRT2) / 2;
const COS_QUARTER = Math.SQRT1_2;
const COS_THREE_EIGHTHS = Math.sqrt(2 - Math.SQRT2) / 2;
const SAFE_COEFFICIENT = 2 ** 50;
const HALF_ORDER = ZETA16_COEFFICIENT_COUNT;

const AT_X = 0;
const AT_Z = 1;

const approximated = new Float64Array(2);
const coefficients = new Float64Array(ZETA16_COEFFICIENT_COUNT);

interface LinePiece {
  readonly low: bigint;
  readonly high: bigint;
  readonly sign: number;
}

interface LineGroup {
  readonly pieces: LinePiece[];
  readonly points: Map<bigint, readonly [number, number]>;
}

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) [x, y] = [y, x % y];
  return x;
}

function lineGroups(rings: ReadonlyArray<OutlineRing>): ReadonlyArray<LineGroup> {
  const groups = new Map<string, LineGroup>();
  for (const ring of rings) {
    ring.forEach((a, i) => {
      const b = ring[(i + 1) % ring.length];
      if (!b || (a[0] === b[0] && a[1] === b[1])) return;
      const [ax, az] = [BigInt(a[0]), BigInt(a[1])];
      const [bx, bz] = [BigInt(b[0]), BigInt(b[1])];
      const step = gcd(bx - ax, bz - az);
      let ux = (bx - ax) / step;
      let uz = (bz - az) / step;
      const backwards = ux < 0n || (ux === 0n && uz < 0n);
      if (backwards) [ux, uz] = [-ux, -uz];
      const key = `${ux}:${uz}:${ux * az - uz * ax}`;
      const group: LineGroup = groups.get(key) ?? { pieces: [], points: new Map() };
      groups.set(key, group);
      const ta = ux * ax + uz * az;
      const tb = ux * bx + uz * bz;
      group.pieces.push({
        low: ta < tb ? ta : tb,
        high: ta < tb ? tb : ta,
        sign: backwards ? -1 : 1,
      });
      group.points.set(ta, a);
      group.points.set(tb, b);
    });
  }
  return [...groups.values()];
}

function netSegments(
  group: LineGroup,
): ReadonlyArray<readonly [readonly [number, number], readonly [number, number], number]> {
  const stops = [...group.points.keys()].toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const segments: Array<readonly [readonly [number, number], readonly [number, number], number]> =
    [];
  let runStart: bigint | null = null;
  let runNet = 0;
  const close = (stop: bigint): void => {
    if (runStart === null || runNet === 0) return;
    const from = group.points.get(runStart);
    const to = group.points.get(stop);
    if (!from || !to) throw new Error("an outline edge lost its end points");
    segments.push(runNet > 0 ? [from, to, runNet] : [to, from, -runNet]);
  };
  for (let k = 0; k + 1 < stops.length; k++) {
    const low = stops[k] ?? 0n;
    const high = stops[k + 1] ?? 0n;
    let net = 0;
    for (const piece of group.pieces) if (piece.low <= low && high <= piece.high) net += piece.sign;
    if (net !== runNet) {
      close(low);
      runStart = low;
      runNet = net;
    }
  }
  close(stops[stops.length - 1] ?? 0n);
  return segments;
}

export class OutlineEdges {
  readonly x: Float64Array;
  readonly z: Float64Array;
  readonly from: Int32Array;
  readonly to: Int32Array;
  readonly weight: Int32Array;
  readonly extent: number;

  constructor(rings: ReadonlyArray<OutlineRing>) {
    for (const ring of rings) {
      for (const [px, pz] of ring) {
        if (!Number.isSafeInteger(px) || !Number.isSafeInteger(pz)) {
          throw new Error(`outline point ${px}, ${pz} is not a whole outline unit`);
        }
      }
    }
    const segments = lineGroups(rings).flatMap(netSegments);
    const index = new Map<string, number>();
    const points: Array<readonly [number, number]> = [];
    const vertex = (point: readonly [number, number]): number => {
      const key = `${point[0]}:${point[1]}`;
      const known = index.get(key);
      if (known !== undefined) return known;
      index.set(key, points.length);
      points.push(point);
      return points.length - 1;
    };
    this.from = Int32Array.from(segments, ([a]) => vertex(a));
    this.to = Int32Array.from(segments, ([, b]) => vertex(b));
    this.weight = Int32Array.from(segments, ([, , w]) => w);
    this.x = Float64Array.from(points, ([px]) => px);
    this.z = Float64Array.from(points, ([, pz]) => pz);
    this.extent = points.reduce((most, [px, pz]) => Math.max(most, Math.abs(px), Math.abs(pz)), 0);
  }
}

function seamNormal(heading: number, alongX: boolean): boolean {
  const across = alongX ? QUARTER_TURN_16 : 0;
  return heading === across || heading === across + HALF_TURN_16;
}

interface PlacedEnds {
  readonly heading: Int32Array;
  readonly coordinates: Float64Array;
  readonly exact: Uint8Array;
  readonly positions: ReadonlyArray<Zeta16>;
}

function placeEnd(placed: PlacedEnds, e: number, position: Zeta16): void {
  const [c0, c1, c2, c3, c4, c5, c6, c7] = position;
  const studs = BigInt(STUD_LDU);
  const axes = [
    [c0, c1 - c7, c2 - c6, c3 - c5],
    [c4, c1 + c7, c2 + c6, c3 + c5],
  ] as const;
  axes.forEach(([rational, first, second, third], axis) => {
    const at = 2 * e + axis;
    const exact = first === 0n && second === 0n && third === 0n;
    const weights =
      axis === AT_X
        ? [COS_EIGHTH, COS_QUARTER, COS_THREE_EIGHTHS]
        : [COS_THREE_EIGHTHS, COS_QUARTER, COS_EIGHTH];
    const irrational = [first, second, third].map((term) => Number(term * studs));
    placed.coordinates[at] =
      Number(rational * studs) +
      irrational.reduce((total, term, k) => total + term * (weights[k] ?? Number.NaN), 0);
    placed.exact[at] = exact && Number.isSafeInteger(Number(rational * studs)) ? 1 : 0;
  });
}

function placedEnds(pose: Pose16, ends: ReadonlyArray<Pose16>): PlacedEnds {
  const composed = ends.map((end) => composePose16(pose, end));
  const placed: PlacedEnds = {
    heading: Int32Array.from(composed, (end) => end.heading),
    coordinates: new Float64Array(2 * ends.length),
    exact: new Uint8Array(2 * ends.length),
    positions: composed.map((end) => end.position),
  };
  composed.forEach((end, e) => placeEnd(placed, e, end.position));
  return placed;
}

export interface SquareEnds {
  readonly count: number;
  readonly across: ReadonlyArray<number>;
}

export class TrackOutline {
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
  private readonly origin = new Float64Array(ZETA16_COEFFICIENT_COUNT);
  private readonly position: Zeta16;
  private readonly floats: boolean;
  private readonly xPower: number;
  private readonly xSign: number;
  private readonly zPower: number;
  private readonly zSign: number;
  private placed: PlacedEnds | null = null;
  private kernel: KernelPlanOutline | null = null;

  constructor(
    readonly edges: OutlineEdges,
    private readonly pose: Pose16,
    private readonly ends: ReadonlyArray<Pose16>,
  ) {
    const heading = normalizeHeading16(pose.heading);
    this.xPower = heading % HALF_ORDER;
    this.xSign = heading < HALF_ORDER ? 1 : -1;
    const quarter = normalizeHeading16(heading + HALF_ORDER / 2);
    this.zPower = quarter % HALF_ORDER;
    this.zSign = quarter < HALF_ORDER ? 1 : -1;
    this.position = zeta16(pose.position.map((coefficient) => coefficient * ORIGIN_UNITS));
    let floats = edges.extent < SAFE_COEFFICIENT;
    this.position.forEach((coefficient, power) => {
      const value = Number(coefficient);
      this.origin[power] = value;
      if (!(Math.abs(value) < SAFE_COEFFICIENT)) floats = false;
    });
    this.floats = floats;
    let minX = Number.POSITIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < edges.x.length; i++) {
      this.approximateLdu(i);
      const x = approximated[AT_X] ?? Number.NaN;
      const z = approximated[AT_Z] ?? Number.NaN;
      minX = Math.min(minX, x);
      minZ = Math.min(minZ, z);
      maxX = Math.max(maxX, x);
      maxZ = Math.max(maxZ, z);
    }
    this.minX = Math.floor(minX) - 1;
    this.minZ = Math.floor(minZ) - 1;
    this.maxX = Math.ceil(maxX) + 1;
    this.maxZ = Math.ceil(maxZ) + 1;
  }

  kernelOutline(): KernelPlanOutline {
    this.kernel ??= {
      x: this.edges.x,
      z: this.edges.z,
      from: this.edges.from,
      to: this.edges.to,
      weight: this.edges.weight,
      ends: this.ends,
    };
    return this.kernel;
  }

  writeKernelPiece(
    words: Uint32Array,
    wordAt: number,
    floats: Float64Array,
    floatAt: number,
  ): void {
    words[wordAt] = 0;
    writeNetworkPose(words, wordAt + 1, this.pose);
    floats[floatAt] = this.minX;
    floats[floatAt + 1] = this.minZ;
    floats[floatAt + 2] = this.maxX;
    floats[floatAt + 3] = this.maxZ;
  }

  private placedEnds(): PlacedEnds {
    this.placed ??= placedEnds(this.pose, this.ends);
    return this.placed;
  }

  squareEnds(seamAxis: number): SquareEnds {
    const alongX = seamAxis === ALONG_X;
    const across = alongX ? AT_Z : AT_X;
    const ends = this.placedEnds();
    let count = 0;
    const coordinates: number[] = [];
    for (let e = 0; e < ends.heading.length; e++) {
      if (!seamNormal(ends.heading[e] ?? -1, alongX)) continue;
      count++;
      const at = 2 * e + across;
      if (ends.exact[at] === 1) coordinates.push(ends.coordinates[at] ?? Number.NaN);
    }
    return { count, across: coordinates };
  }

  private approximateLdu(i: number): void {
    if (!this.floats) {
      const exact = this.exactVertex(i);
      approximated[AT_X] = zeta16RealPart(exact) / UNIT;
      approximated[AT_Z] = zeta16ImaginaryPart(exact) / UNIT;
      return;
    }
    const origin = this.origin;
    for (let k = 0; k < ZETA16_COEFFICIENT_COUNT; k++) coefficients[k] = origin[k] ?? 0;
    const px = this.edges.x[i] ?? 0;
    const pz = this.edges.z[i] ?? 0;
    coefficients[this.xPower] = (coefficients[this.xPower] ?? 0) + this.xSign * px;
    coefficients[this.zPower] = (coefficients[this.zPower] ?? 0) + this.zSign * pz;
    const c0 = coefficients[0] ?? 0;
    const c1 = coefficients[1] ?? 0;
    const c2 = coefficients[2] ?? 0;
    const c3 = coefficients[3] ?? 0;
    const c4 = coefficients[4] ?? 0;
    const c5 = coefficients[5] ?? 0;
    const c6 = coefficients[6] ?? 0;
    const c7 = coefficients[7] ?? 0;
    approximated[AT_X] =
      (c0 + (c1 - c7) * COS_EIGHTH + (c2 - c6) * COS_QUARTER + (c3 - c5) * COS_THREE_EIGHTHS) /
      UNIT;
    approximated[AT_Z] =
      (c4 + (c1 + c7) * COS_THREE_EIGHTHS + (c2 + c6) * COS_QUARTER + (c3 + c5) * COS_EIGHTH) /
      UNIT;
  }

  private exactVertex(i: number): Zeta16 {
    const values = [...this.position];
    values[this.xPower] = (values[this.xPower] ?? 0n) + BigInt(this.xSign * (this.edges.x[i] ?? 0));
    values[this.zPower] = (values[this.zPower] ?? 0n) + BigInt(this.zSign * (this.edges.z[i] ?? 0));
    return zeta16(values);
  }
}
function zeta16RealPart(value: Zeta16): number {
  const [c0, c1, c2, c3, , c5, c6, c7] = value;
  return (
    Number(c0) +
    Number(c1 - c7) * COS_EIGHTH +
    Number(c2 - c6) * COS_QUARTER +
    Number(c3 - c5) * COS_THREE_EIGHTHS
  );
}

function zeta16ImaginaryPart(value: Zeta16): number {
  const [, c1, c2, c3, c4, c5, c6, c7] = value;
  return (
    Number(c4) +
    Number(c1 + c7) * COS_THREE_EIGHTHS +
    Number(c2 + c6) * COS_QUARTER +
    Number(c3 + c5) * COS_EIGHTH
  );
}
