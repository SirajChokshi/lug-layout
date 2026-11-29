import {
  addExactDecimal,
  addExactRational,
  compareExactDecimal,
  EXACT_DECIMAL_ZERO,
  divideExactRational,
  exactDecimal,
  exactRational,
  exactRationalEquals,
  formatExactDecimal,
  multiplyExactDecimal,
  multiplyExactRational,
  parseExactDecimal,
  STUD_LDU,
  subtractExactDecimal,
  subtractExactRational,
  type ExactDecimal,
  type ExactRational,
} from "@brr/math";
import { exactPolygons } from "../ldraw/exact-walk.ts";
import type { LdrawLibrary } from "../ldraw/library.ts";
import {
  flatPolygons,
  levelScansFromTop,
  scanLineAlong,
  topRailPair,
  type ExactPlanPoint,
  type FlatPolygon,
  type Interval,
  type ScanLine,
  type TopRailPair,
} from "./rail-heads.ts";
import { findTrackEnds, type FaceTrackEnd } from "./track-ends.ts";

type PartAxis = "x" | "z";

interface WrittenInterval {
  readonly from: string;
  readonly to: string;
}

export interface RailSection {
  readonly x: string;
  readonly z: string;
  readonly across: PartAxis;
}

export interface RailProfile {
  readonly part: string;
  readonly section: RailSection;
  readonly railTopY: string;
  readonly railHeads: ReadonlyArray<WrittenInterval>;
  readonly railCentreSpacingLdu: string;
  readonly innerGaugeLdu: string;
  readonly innerGaugeMm: string;
  readonly railHeadWidthLdu: string;
  readonly trackWidthLdu: string;
  readonly railTopAboveUndersideLdu: string;
}

interface Section {
  readonly line: ScanLine;
  readonly pair: TopRailPair;
}

const ZERO = exactRational(0n, 1n);
const TWO = exactRational(2n, 1n);
const MINUS_ONE = exactRational(-1n, 1n);
const STUD = exactRational(BigInt(STUD_LDU), 1n);
const TEN = 10n;
const MM_PER_LDU = parseExactDecimal("0.4");
const HALF = parseExactDecimal("0.5");

function factorsOut(
  value: bigint,
  factor: bigint,
): { readonly rest: bigint; readonly count: number } {
  let rest = value;
  let count = 0;
  while (rest % factor === 0n) {
    rest /= factor;
    count += 1;
  }
  return { rest, count };
}

function decimalOf(value: ExactRational): ExactDecimal | null {
  const twos = factorsOut(value.denominator, 2n);
  const fives = factorsOut(twos.rest, 5n);
  if (fives.rest !== 1n) return null;
  const places = Math.max(twos.count, fives.count);
  return exactDecimal((value.numerator * TEN ** BigInt(places)) / value.denominator, places);
}

function axisOf(normal: ExactPlanPoint): PartAxis | null {
  if (exactRationalEquals(normal.z, ZERO)) return "x";
  if (exactRationalEquals(normal.x, ZERO)) return "z";
  return null;
}

function midpoint(a: ExactPlanPoint, b: ExactPlanPoint): ExactPlanPoint {
  return {
    x: divideExactRational(addExactRational(a.x, b.x), TWO),
    z: divideExactRational(addExactRational(a.z, b.z), TWO),
  };
}

function sectionAt(
  flat: ReadonlyArray<FlatPolygon>,
  end: FaceTrackEnd,
  studsPastFirst: ExactRational,
): Section | null {
  const inward = {
    x: multiplyExactRational(end.outwardNormal.x, MINUS_ONE),
    z: multiplyExactRational(end.outwardNormal.z, MINUS_ONE),
  };
  const centre = midpoint(end.face[0], end.face[1]);
  const start = {
    x: addExactRational(centre.x, multiplyExactRational(inward.x, studsPastFirst)),
    z: addExactRational(centre.z, multiplyExactRational(inward.z, studsPastFirst)),
  };
  const line = scanLineAlong(start, inward, end.face);
  const pair = topRailPair(levelScansFromTop(flat, line));
  return pair === null ? null : { line, pair };
}

function sameInterval(a: Interval, b: Interval): boolean {
  return exactRationalEquals(a.from, b.from) && exactRationalEquals(a.to, b.to);
}

function runsStraightIn(first: Section, second: Section): boolean {
  return (
    compareExactDecimal(first.pair.topY, second.pair.topY) === 0 &&
    first.pair.heads.every((head, at) => {
      const deeper = second.pair.heads[at];
      return deeper !== undefined && sameInterval(head, deeper);
    })
  );
}

interface ExactHead {
  readonly from: ExactDecimal;
  readonly to: ExactDecimal;
}

function decimalHead(head: Interval): ExactHead | null {
  const from = decimalOf(head.from);
  const to = decimalOf(head.to);
  return from === null || to === null ? null : { from, to };
}

function middle(head: ExactHead): ExactDecimal {
  return multiplyExactDecimal(addExactDecimal(head.from, head.to), HALF);
}

function absolute(value: ExactDecimal): ExactDecimal {
  return compareExactDecimal(value, EXACT_DECIMAL_ZERO) < 0
    ? subtractExactDecimal(EXACT_DECIMAL_ZERO, value)
    : value;
}

function width(head: ExactHead): ExactDecimal {
  return subtractExactDecimal(head.to, head.from);
}

function lowestY(library: LdrawLibrary, part: string): ExactDecimal {
  const ys = exactPolygons(library, part, true).flatMap((polygon) =>
    polygon.vertices.map((vertex) => vertex[1]),
  );
  const [first, ...rest] = ys;
  if (first === undefined) throw new Error(`${part} draws nothing`);
  return rest.reduce((a, b) => (compareExactDecimal(b, a) > 0 ? b : a), first);
}

function profileAt(
  library: LdrawLibrary,
  part: string,
  end: FaceTrackEnd,
  section: Section,
): RailProfile | null {
  const along = axisOf(end.outwardNormal);
  const centreX = decimalOf(section.line.centre.x);
  const centreZ = decimalOf(section.line.centre.z);
  const faceWidth = decimalOf(
    along === "x"
      ? subtractExactRational(end.face[1].z, end.face[0].z)
      : subtractExactRational(end.face[1].x, end.face[0].x),
  );
  const near = decimalHead(section.pair.heads[0]);
  const far = decimalHead(section.pair.heads[1]);
  if (along === null || centreX === null || centreZ === null || faceWidth === null) return null;
  if (near === null || far === null) return null;
  const innerGauge = subtractExactDecimal(far.from, near.to);
  return {
    part,
    section: {
      x: formatExactDecimal(centreX),
      z: formatExactDecimal(centreZ),
      across: along === "x" ? "z" : "x",
    },
    railTopY: formatExactDecimal(section.pair.topY),
    railHeads: [near, far].map((head) => ({
      from: formatExactDecimal(head.from),
      to: formatExactDecimal(head.to),
    })),
    railCentreSpacingLdu: formatExactDecimal(subtractExactDecimal(middle(far), middle(near))),
    innerGaugeLdu: formatExactDecimal(innerGauge),
    innerGaugeMm: formatExactDecimal(multiplyExactDecimal(innerGauge, MM_PER_LDU)),
    railHeadWidthLdu: formatExactDecimal(width(near)),
    trackWidthLdu: formatExactDecimal(absolute(faceWidth)),
    railTopAboveUndersideLdu: formatExactDecimal(
      subtractExactDecimal(lowestY(library, part), section.pair.topY),
    ),
  };
}

export function measureRailProfile(library: LdrawLibrary, part: string): RailProfile | null {
  const flat = flatPolygons(library, part);
  for (const end of findTrackEnds(library, part)) {
    if (axisOf(end.outwardNormal) === null) continue;
    const first = sectionAt(flat, end, ZERO);
    const second = sectionAt(flat, end, STUD);
    if (first === null || second === null || !runsStraightIn(first, second)) continue;
    const profile = profileAt(library, part, end, first);
    if (profile !== null) return profile;
  }
  return null;
}
