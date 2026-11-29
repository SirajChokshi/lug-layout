import {
  addExactRational,
  compareExactDecimal,
  compareExactRational,
  divideExactRational,
  exactRational,
  exactRationalFromDecimal,
  exactRationalFromFloat64,
  multiplyExactRational,
  STUD_LDU,
  subtractExactRational,
  type ExactDecimal,
  type ExactRational,
} from "@brr/math";
import { exactPolygons } from "../ldraw/exact-walk.ts";
import type { LdrawLibrary } from "../ldraw/library.ts";

const SCAN_INWARD_LDU = exactRational(BigInt(STUD_LDU), 1n);

export interface PlanPoint {
  readonly x: number;
  readonly z: number;
}

export interface ExactPlanPoint {
  readonly x: ExactRational;
  readonly z: ExactRational;
}

export interface ScanEnd {
  readonly origin: PlanPoint;
  readonly heading: number;
  readonly faceExtremes: readonly [ExactPlanPoint, ExactPlanPoint];
}

export interface RailHeads {
  readonly topY: ExactDecimal;
  readonly polygons: ReadonlyArray<ReadonlyArray<ExactPlanPoint>>;
}

export interface RailSection {
  readonly railCentresLdu: readonly [ExactRational, ExactRational];
  readonly railHalfSpacingLdu: ExactRational;
  readonly railCentreOffsetLdu: ExactRational;
}

export interface FlatPolygon {
  readonly y: ExactDecimal;
  readonly outline: ReadonlyArray<ExactPlanPoint>;
}

export interface Interval {
  readonly from: ExactRational;
  readonly to: ExactRational;
}

const ZERO = exactRational(0n, 1n);
const TWO = exactRational(2n, 1n);

function exactPlanPoint(point: PlanPoint): ExactPlanPoint {
  return { x: exactRationalFromFloat64(point.x), z: exactRationalFromFloat64(point.z) };
}

function sub(a: ExactPlanPoint, b: ExactPlanPoint): ExactPlanPoint {
  return { x: subtractExactRational(a.x, b.x), z: subtractExactRational(a.z, b.z) };
}

function cross(a: ExactPlanPoint, b: ExactPlanPoint): ExactRational {
  return subtractExactRational(multiplyExactRational(a.x, b.z), multiplyExactRational(a.z, b.x));
}

function lesser(a: ExactRational, b: ExactRational): ExactRational {
  return compareExactRational(a, b) <= 0 ? a : b;
}

function greater(a: ExactRational, b: ExactRational): ExactRational {
  return compareExactRational(a, b) >= 0 ? a : b;
}

const flatByLibrary = new WeakMap<LdrawLibrary, Map<string, ReadonlyArray<FlatPolygon>>>();

export function flatPolygons(library: LdrawLibrary, part: string): ReadonlyArray<FlatPolygon> {
  const byPart = flatByLibrary.get(library) ?? new Map<string, ReadonlyArray<FlatPolygon>>();
  flatByLibrary.set(library, byPart);
  const known = byPart.get(part);
  if (known !== undefined) return known;
  const flat = measuredFlatPolygons(library, part);
  byPart.set(part, flat);
  return flat;
}

function measuredFlatPolygons(library: LdrawLibrary, part: string): ReadonlyArray<FlatPolygon> {
  return exactPolygons(library, part, true).flatMap((polygon) => {
    const [first, ...rest] = polygon.vertices;
    if (first === undefined) return [];
    const flat = rest.every((vertex) => compareExactDecimal(vertex[1], first[1]) === 0);
    if (!flat) return [];
    const outline = polygon.vertices.map(([x, , z]) => ({
      x: exactRationalFromDecimal(x),
      z: exactRationalFromDecimal(z),
    }));
    return [{ y: first[1], outline }];
  });
}

export interface LevelScan {
  readonly y: ExactDecimal;
  readonly polygons: ReadonlyArray<ReadonlyArray<ExactPlanPoint>>;
  readonly intervals: ReadonlyArray<Interval>;
}

function adjacentRunsSmallestFirst<T>(fromTop: ReadonlyArray<T>): ReadonlyArray<ReadonlyArray<T>> {
  const runs: T[][] = [];
  for (let runLength = 1; runLength <= fromTop.length; runLength += 1) {
    for (let start = 0; start + runLength <= fromTop.length; start += 1) {
      runs.push(fromTop.slice(start, start + runLength));
    }
  }
  return runs;
}

export function levelScansFromTop(
  flat: ReadonlyArray<FlatPolygon>,
  line: ScanLine,
): ReadonlyArray<LevelScan> {
  const crossed = flat
    .map((polygon) => ({ y: polygon.y, intervals: scanIntervals([polygon.outline], line) }))
    .filter((crossing) => crossing.intervals.length > 0);
  const levelsFromTop = crossed
    .map((crossing) => crossing.y)
    .toSorted(compareExactDecimal)
    .filter(
      (y, index, sorted) => index === 0 || compareExactDecimal(y, sorted[index - 1] ?? y) !== 0,
    );
  return levelsFromTop.map((y) => {
    const onLevel = (polygonY: ExactDecimal) => compareExactDecimal(polygonY, y) === 0;
    return {
      y,
      polygons: flat.filter((polygon) => onLevel(polygon.y)).map((polygon) => polygon.outline),
      intervals: crossed
        .filter((crossing) => onLevel(crossing.y))
        .flatMap((crossing) => crossing.intervals),
    };
  });
}

export function railHeadsAtEnd(flat: ReadonlyArray<FlatPolygon>, end: ScanEnd): RailHeads | null {
  const levelScans = levelScansFromTop(flat, scanLine(end));
  for (const run of adjacentRunsSmallestFirst(levelScans)) {
    const [top] = run;
    if (top === undefined) continue;
    if (railPairIntervals(run.flatMap((level) => level.intervals)) === null) continue;
    return { topY: top.y, polygons: run.flatMap((level) => level.polygons) };
  }
  return null;
}

function insidePolygon(polygon: ReadonlyArray<ExactPlanPoint>, point: ExactPlanPoint): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i, i += 1) {
    const a = polygon[i];
    const b = polygon[j];
    if (a === undefined || b === undefined) continue;
    const aAbove = compareExactRational(a.z, point.z) > 0;
    const bAbove = compareExactRational(b.z, point.z) > 0;
    if (aAbove === bAbove) continue;
    const crossingX = addExactRational(
      divideExactRational(
        multiplyExactRational(subtractExactRational(b.x, a.x), subtractExactRational(point.z, a.z)),
        subtractExactRational(b.z, a.z),
      ),
      a.x,
    );
    if (compareExactRational(point.x, crossingX) < 0) inside = !inside;
  }
  return inside;
}

export function onRailHead(heads: RailHeads, point: PlanPoint): boolean {
  const exact = exactPlanPoint(point);
  return heads.polygons.some((polygon) => insidePolygon(polygon, exact));
}

interface Fraction {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

interface FractionVector {
  readonly x: Fraction;
  readonly z: Fraction;
}

function signOf(value: bigint): -1 | 0 | 1 {
  return value < 0n ? -1 : value > 0n ? 1 : 0;
}

function difference(a: Fraction, b: Fraction): Fraction {
  return {
    numerator: a.numerator * b.denominator - b.numerator * a.denominator,
    denominator: a.denominator * b.denominator,
  };
}

function between(a: ExactPlanPoint, b: ExactPlanPoint): FractionVector {
  return { x: difference(a.x, b.x), z: difference(a.z, b.z) };
}

function fractionCross(a: FractionVector, b: FractionVector): Fraction {
  return {
    numerator:
      a.x.numerator * b.z.numerator * a.z.denominator * b.x.denominator -
      a.z.numerator * b.x.numerator * a.x.denominator * b.z.denominator,
    denominator: a.x.denominator * b.z.denominator * a.z.denominator * b.x.denominator,
  };
}

function sideOf(point: ExactPlanPoint, centre: ExactPlanPoint, normal: ExactPlanPoint): -1 | 0 | 1 {
  return signOf(fractionCross(between(point, centre), normal).numerator);
}

function crossingInterval(
  polygon: ReadonlyArray<ExactPlanPoint>,
  centre: ExactPlanPoint,
  normal: ExactPlanPoint,
): Interval | null {
  const sides = polygon.map((point) => sideOf(point, centre, normal));
  if (sides.every((side) => side > 0) || sides.every((side) => side < 0)) return null;
  const crossings: ExactRational[] = [];
  for (let i = 0; i < polygon.length; i += 1) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    if (a === undefined || b === undefined) continue;
    const edge = between(b, a);
    const toStart = between(a, centre);
    const denominator = fractionCross(normal, edge);
    if (denominator.numerator === 0n) continue;
    const along = fractionCross(toStart, normal);
    const alongNumerator = along.numerator * denominator.denominator;
    const alongDenominator = along.denominator * denominator.numerator;
    const alongSign = signOf(alongNumerator) * signOf(alongDenominator);
    if (alongSign < 0) continue;
    const pastEnd = signOf(alongNumerator - alongDenominator) * signOf(alongDenominator);
    if (pastEnd > 0) continue;
    const offset = fractionCross(toStart, edge);
    crossings.push(
      exactRational(
        offset.numerator * denominator.denominator,
        offset.denominator * denominator.numerator,
      ),
    );
  }
  const [first, ...rest] = crossings;
  if (first === undefined) return null;
  return { from: rest.reduce(lesser, first), to: rest.reduce(greater, first) };
}

export function mergedIntervals(intervals: ReadonlyArray<Interval>): ReadonlyArray<Interval> {
  const merged: Interval[] = [];
  for (const interval of intervals.toSorted((a, b) => compareExactRational(a.from, b.from))) {
    const last = merged.at(-1);
    if (last !== undefined && compareExactRational(interval.from, last.to) <= 0) {
      merged[merged.length - 1] = { from: last.from, to: greater(last.to, interval.to) };
    } else {
      merged.push(interval);
    }
  }
  return merged.filter((interval) => compareExactRational(interval.from, interval.to) < 0);
}

export interface ScanLine {
  readonly centre: ExactPlanPoint;
  readonly normal: ExactPlanPoint;
  readonly faceSpan: Interval;
}

function headingDirection(heading: number): ExactPlanPoint {
  return exactPlanPoint({ x: Math.cos(heading), z: Math.sin(heading) });
}

function offsetAcross(
  point: ExactPlanPoint,
  centre: ExactPlanPoint,
  normal: ExactPlanPoint,
  direction: ExactPlanPoint,
): ExactRational {
  return divideExactRational(cross(sub(point, centre), direction), cross(normal, direction));
}

export function scanLine(end: ScanEnd): ScanLine {
  return scanLineAlong(exactPlanPoint(end.origin), headingDirection(end.heading), end.faceExtremes);
}

export function scanLineAlong(
  start: ExactPlanPoint,
  direction: ExactPlanPoint,
  faceExtremes: ScanEnd["faceExtremes"],
): ScanLine {
  const normal = { x: subtractExactRational(ZERO, direction.z), z: direction.x };
  const centre = {
    x: addExactRational(start.x, multiplyExactRational(direction.x, SCAN_INWARD_LDU)),
    z: addExactRational(start.z, multiplyExactRational(direction.z, SCAN_INWARD_LDU)),
  };
  const [leastExtreme, greatestExtreme] = faceExtremes;
  const first = offsetAcross(leastExtreme, centre, normal, direction);
  const second = offsetAcross(greatestExtreme, centre, normal, direction);
  const faceSpan = { from: lesser(first, second), to: greater(first, second) };
  return { centre, normal, faceSpan };
}

function scanIntervals(
  polygons: ReadonlyArray<ReadonlyArray<ExactPlanPoint>>,
  line: ScanLine,
): ReadonlyArray<Interval> {
  return polygons.flatMap((polygon) => {
    const interval = crossingInterval(polygon, line.centre, line.normal);
    if (interval === null) return [];
    const clipped = {
      from: greater(interval.from, line.faceSpan.from),
      to: lesser(interval.to, line.faceSpan.to),
    };
    return compareExactRational(clipped.from, clipped.to) <= 0 ? [clipped] : [];
  });
}

export interface TopRailPair {
  readonly topY: ExactDecimal;
  readonly heads: readonly [Interval, Interval];
}

export function topRailPair(levels: ReadonlyArray<LevelScan>): TopRailPair | null {
  for (let length = 1; length <= levels.length; length += 1) {
    const run = levels.slice(0, length);
    const [top] = run;
    const heads = railPairIntervals(run.flatMap((level) => level.intervals));
    if (top !== undefined && heads !== null) return { topY: top.y, heads };
  }
  return null;
}

export function crossesScan(polygon: FlatPolygon, line: ScanLine): boolean {
  return scanIntervals([polygon.outline], line).length > 0;
}

export function railPairIntervals(
  intervals: ReadonlyArray<Interval>,
): readonly [Interval, Interval] | null {
  const merged = mergedIntervals(intervals);
  const [nearInterval, farInterval] = merged;
  return merged.length === 2 && nearInterval !== undefined && farInterval !== undefined
    ? [nearInterval, farInterval]
    : null;
}

function intervalMidpoint(interval: Interval): ExactRational {
  return divideExactRational(addExactRational(interval.from, interval.to), TWO);
}

function railSectionFromIntervals(intervals: ReadonlyArray<Interval>): RailSection | null {
  const pair = railPairIntervals(intervals);
  if (pair === null) return null;
  const [nearInterval, farInterval] = pair;
  const nearCentre = intervalMidpoint(nearInterval);
  const farCentre = intervalMidpoint(farInterval);
  return {
    railCentresLdu: [nearCentre, farCentre],
    railHalfSpacingLdu: divideExactRational(subtractExactRational(farCentre, nearCentre), TWO),
    railCentreOffsetLdu: divideExactRational(addExactRational(farCentre, nearCentre), TWO),
  };
}

export function railSection(heads: RailHeads, end: ScanEnd): RailSection | null {
  return railSectionFromIntervals(scanIntervals(heads.polygons, scanLine(end)));
}
