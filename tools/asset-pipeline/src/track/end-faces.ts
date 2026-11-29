import {
  addExactRational,
  compareExactDecimal,
  compareExactRational,
  divideExactRational,
  exactRational,
  exactRationalEquals,
  exactRationalFromDecimal,
  exactRationalToFloat64,
  formatExactRational,
  multiplyExactDecimal,
  multiplyExactRational,
  STUD_LDU,
  subtractExactDecimal,
  subtractExactRational,
  UNROUNDED_TOLERANCE_LDU,
  type ExactDecimal,
  type ExactRational,
} from "@brr/math";
import {
  applyExactly,
  composeExactly,
  EXACT_IDENTITY,
  exactPlacementTree,
  type ExactAffine,
  type ExactVec3,
  type PlacementNode,
  type PlacementTree,
} from "../ldraw/exact-walk.ts";
import type { LdrawLibrary } from "../ldraw/library.ts";
import {
  crossesScan,
  levelScansFromTop,
  mergedIntervals,
  railPairIntervals,
  scanLineAlong,
  type ExactPlanPoint,
  type FlatPolygon,
  type Interval,
  type ScanLine,
} from "./rail-heads.ts";

export interface TrackEndPose {
  readonly provenance: string;
  readonly x: number;
  readonly z: number;
  readonly outward: number;
  readonly toleranceLdu: number;
}

export interface FaceTrackEnd extends TrackEndPose {
  readonly face: readonly [ExactPlanPoint, ExactPlanPoint];
}

type Bounds = ReadonlyArray<number>;
type Axis = 0 | 1 | 2;
type Side = 1 | -1;

interface FaceVertex {
  readonly polygon: number;
  readonly vertex: number;
  readonly point: ExactPlanPoint;
  readonly across: ExactRational;
}

interface PolygonInPlane {
  readonly polygon: number;
  readonly least: FaceVertex;
  readonly greatest: FaceVertex;
  readonly lowest: ExactDecimal;
  readonly highest: ExactDecimal;
}

interface Plane {
  readonly direction: string;
  readonly normal: ExactPlanPoint;
  readonly offset: ExactRational;
  readonly polygons: PolygonInPlane[];
}

interface Face {
  readonly plane: Plane;
  readonly polygons: ReadonlyArray<PolygonInPlane>;
  readonly least: FaceVertex;
  readonly greatest: FaceVertex;
  readonly lowest: ExactDecimal;
  readonly highest: ExactDecimal;
}

interface Candidate {
  readonly face: Face;
  readonly side: Side;
  readonly along: ExactRational;
}

interface RailPair {
  readonly topY: ExactDecimal;
  readonly line: ScanLine;
  readonly heads: readonly [Interval, Interval];
}

interface Chain {
  readonly matrix: ExactAffine;
  readonly bounds: Bounds;
}

interface LocalVertex {
  readonly point: ExactVec3;
  readonly bounds: ReadonlyArray<number>;
}

interface Box {
  readonly minX: number;
  readonly maxX: number;
  readonly minZ: number;
  readonly maxZ: number;
}

const ZERO = exactRational(0n, 1n);
const ONE = exactRational(1n, 1n);
const MINUS_ONE = exactRational(-1n, 1n);
const TWO = exactRational(2n, 1n);
const FOUR = exactRational(4n, 1n);
const STUD = exactRational(BigInt(STUD_LDU), 1n);
const AXES: ReadonlyArray<Axis> = [0, 1, 2];
const SIDES: ReadonlyArray<Side> = [1, -1];
const TRANSLATION = 9;
const X_ROW = 0;
const Z_ROW = 2;
const CELL_ROW = 1 << 20;
const PROVENANCE = "end face in";
const EXACT_CHAIN: Chain = { matrix: EXACT_IDENTITY, bounds: EXACT_IDENTITY.map(() => 0) };

function float(value: ExactRational): number {
  return exactRationalToFloat64(value);
}

function negated(value: ExactRational): ExactRational {
  return multiplyExactRational(value, MINUS_ONE);
}

function absolute(value: ExactRational): ExactRational {
  return compareExactRational(value, ZERO) < 0 ? negated(value) : value;
}

function planPoint([x, , z]: ExactVec3): ExactPlanPoint {
  return { x: exactRationalFromDecimal(x), z: exactRationalFromDecimal(z) };
}

function planCross(
  [ax, , az]: ExactVec3,
  [bx, , bz]: ExactVec3,
  [cx, , cz]: ExactVec3,
): ExactDecimal {
  return subtractExactDecimal(
    multiplyExactDecimal(subtractExactDecimal(bx, ax), subtractExactDecimal(cz, az)),
    multiplyExactDecimal(subtractExactDecimal(bz, az), subtractExactDecimal(cx, ax)),
  );
}

function samePlanPoint([ax, , az]: ExactVec3, [bx, , bz]: ExactVec3): boolean {
  return compareExactDecimal(ax, bx) === 0 && compareExactDecimal(az, bz) === 0;
}

function verticalLine(vertices: ReadonlyArray<ExactVec3>): readonly [ExactVec3, ExactVec3] | null {
  const [first, ...rest] = vertices;
  if (first === undefined) return null;
  const second = rest.find((vertex) => !samePlanPoint(first, vertex));
  if (second === undefined) return null;
  const inLine = vertices.every((vertex) => planCross(first, second, vertex).coefficient === 0n);
  const level = vertices.every((vertex) => compareExactDecimal(vertex[1], first[1]) === 0);
  return inLine && !level ? [first, second] : null;
}

function across(normal: ExactPlanPoint, point: ExactPlanPoint): ExactRational {
  return subtractExactRational(
    multiplyExactRational(normal.x, point.z),
    multiplyExactRational(normal.z, point.x),
  );
}

function rationalKey(value: ExactRational): string {
  const { numerator, denominator } = formatExactRational(value);
  return `${numerator}/${denominator}`;
}

function lesserVertex(a: FaceVertex, b: FaceVertex): FaceVertex {
  return compareExactRational(b.across, a.across) < 0 ? b : a;
}

function greaterVertex(a: FaceVertex, b: FaceVertex): FaceVertex {
  return compareExactRational(b.across, a.across) > 0 ? b : a;
}

function lower(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  return compareExactDecimal(b, a) > 0 ? b : a;
}

function higher(a: ExactDecimal, b: ExactDecimal): ExactDecimal {
  return compareExactDecimal(b, a) < 0 ? b : a;
}

function verticalPlanes(tree: PlacementTree): ReadonlyArray<Plane> {
  const planes = new Map<string, Plane>();
  tree.polygons.forEach((polygon, index) => {
    const line = verticalLine(polygon.vertices);
    if (line === null) return;
    const from = planPoint(line[0]);
    const to = planPoint(line[1]);
    const a = subtractExactRational(from.z, to.z);
    const b = subtractExactRational(to.x, from.x);
    const scale = compareExactRational(absolute(a), absolute(b)) >= 0 ? a : b;
    const normal = { x: divideExactRational(a, scale), z: divideExactRational(b, scale) };
    const offset = addExactRational(
      multiplyExactRational(normal.x, from.x),
      multiplyExactRational(normal.z, from.z),
    );
    const vertices = polygon.vertices.map((vertex, at): FaceVertex => {
      const point = planPoint(vertex);
      return { polygon: index, vertex: at, point, across: across(normal, point) };
    });
    const [first, ...rest] = vertices;
    if (first === undefined) return;
    const inPlane = {
      polygon: index,
      least: rest.reduce(lesserVertex, first),
      greatest: rest.reduce(greaterVertex, first),
      lowest: polygon.vertices.map((vertex) => vertex[1]).reduce(lower),
      highest: polygon.vertices.map((vertex) => vertex[1]).reduce(higher),
    };
    const direction = `${rationalKey(normal.x)} ${rationalKey(normal.z)}`;
    const key = `${direction} ${rationalKey(offset)}`;
    const plane = planes.get(key);
    if (plane === undefined) planes.set(key, { direction, normal, offset, polygons: [inPlane] });
    else plane.polygons.push(inPlane);
  });
  return [...planes.values()];
}

function faceOf(plane: Plane, polygons: ReadonlyArray<PolygonInPlane>): Face | null {
  const [first, ...rest] = polygons;
  if (first === undefined) return null;
  return {
    plane,
    polygons,
    least: rest.map((polygon) => polygon.least).reduce(lesserVertex, first.least),
    greatest: rest.map((polygon) => polygon.greatest).reduce(greaterVertex, first.greatest),
    lowest: rest.map((polygon) => polygon.lowest).reduce(lower, first.lowest),
    highest: rest.map((polygon) => polygon.highest).reduce(higher, first.highest),
  };
}

function flatPolygonsOf(tree: PlacementTree): ReadonlyArray<FlatPolygon> {
  return tree.polygons.flatMap(({ vertices }) => {
    const [first] = vertices;
    if (first === undefined) return [];
    if (!vertices.every((vertex) => compareExactDecimal(vertex[1], first[1]) === 0)) return [];
    return [{ y: first[1], outline: vertices.map(planPoint) }];
  });
}

function boxOf(points: ReadonlyArray<ExactPlanPoint>): Box {
  const xs = points.map((point) => float(point.x));
  const zs = points.map((point) => float(point.z));
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minZ: Math.min(...zs),
    maxZ: Math.max(...zs),
  };
}

function boxesMeet(a: Box, b: Box): boolean {
  return a.minX <= b.maxX && b.minX <= a.maxX && a.minZ <= b.maxZ && b.minZ <= a.maxZ;
}

function cellOf(value: number): number {
  return Math.floor(value / STUD_LDU);
}

function forEachCell(box: Box, visit: (key: number) => void): void {
  for (let x = cellOf(box.minX); x <= cellOf(box.maxX); x += 1) {
    for (let z = cellOf(box.minZ); z <= cellOf(box.maxZ); z += 1) visit(x * CELL_ROW + z);
  }
}

class FlatIndex {
  private readonly cells = new Map<number, number[]>();
  private readonly polygons: ReadonlyArray<FlatPolygon>;
  private readonly boxes: ReadonlyArray<Box>;
  private readonly seen: Int32Array;
  private query = 0;

  constructor(polygons: ReadonlyArray<FlatPolygon>) {
    this.polygons = polygons;
    this.boxes = polygons.map((polygon) => boxOf(polygon.outline));
    this.seen = new Int32Array(polygons.length);
    this.boxes.forEach((box, index) => {
      forEachCell(box, (key) => {
        const cell = this.cells.get(key);
        if (cell === undefined) this.cells.set(key, [index]);
        else cell.push(index);
      });
    });
  }

  near(line: ScanLine): ReadonlyArray<FlatPolygon> {
    const segment = boxOf(
      [line.faceSpan.from, line.faceSpan.to].map((offset) => ({
        x: addExactRational(line.centre.x, multiplyExactRational(line.normal.x, offset)),
        z: addExactRational(line.centre.z, multiplyExactRational(line.normal.z, offset)),
      })),
    );
    this.query += 1;
    const found: number[] = [];
    forEachCell(segment, (key) => {
      for (const index of this.cells.get(key) ?? []) {
        const box = this.boxes[index];
        if (this.seen[index] === this.query || box === undefined || !boxesMeet(box, segment)) {
          continue;
        }
        this.seen[index] = this.query;
        found.push(index);
      }
    });
    return found.toSorted((a, b) => a - b).flatMap((index) => this.polygons[index] ?? []);
  }
}

interface RailScan {
  readonly pair: RailPair | null;
  readonly topHeads: number;
}

function railScan(index: FlatIndex, line: ScanLine): RailScan {
  const levels = levelScansFromTop(index.near(line), line);
  const topHeads = mergedIntervals(levels[0]?.intervals ?? []).length;
  for (let length = 1; length <= levels.length; length += 1) {
    const run = levels.slice(0, length);
    const [top] = run;
    const heads = railPairIntervals(run.flatMap((level) => level.intervals));
    if (top !== undefined && heads !== null)
      return { pair: { topY: top.y, line, heads }, topHeads };
  }
  return { pair: null, topHeads };
}

function nothingRisesAcross(index: FlatIndex, line: ScanLine, lowest: ExactDecimal): boolean {
  return !index
    .near(line)
    .some((polygon) => compareExactDecimal(polygon.y, lowest) < 0 && crossesScan(polygon, line));
}

function overlaps(a: Interval, b: Interval): boolean {
  return compareExactRational(a.from, b.to) < 0 && compareExactRational(b.from, a.to) < 0;
}

function midpoint(a: ExactPlanPoint, b: ExactPlanPoint): ExactPlanPoint {
  return {
    x: divideExactRational(addExactRational(a.x, b.x), TWO),
    z: divideExactRational(addExactRational(a.z, b.z), TWO),
  };
}

function scaled(point: ExactPlanPoint, factor: ExactRational): ExactPlanPoint {
  return { x: multiplyExactRational(point.x, factor), z: multiplyExactRational(point.z, factor) };
}

function shifted(point: ExactPlanPoint, by: ExactPlanPoint): ExactPlanPoint {
  return { x: addExactRational(point.x, by.x), z: addExactRational(point.z, by.z) };
}

function scanFrom(face: Face, origin: ExactPlanPoint, direction: ExactPlanPoint): ScanLine {
  return scanLineAlong(origin, direction, [face.least.point, face.greatest.point]);
}

function coversMidline(face: Face, rails: RailPair): boolean {
  const [near, far] = rails.heads;
  const offset = divideExactRational(
    addExactRational(addExactRational(near.from, near.to), addExactRational(far.from, far.to)),
    FOUR,
  );
  const at = across(face.plane.normal, {
    x: addExactRational(rails.line.centre.x, multiplyExactRational(rails.line.normal.x, offset)),
    z: addExactRational(rails.line.centre.z, multiplyExactRational(rails.line.normal.z, offset)),
  });
  return face.polygons.some(
    ({ least, greatest }) =>
      compareExactRational(least.across, at) < 0 && compareExactRational(at, greatest.across) < 0,
  );
}

function strictlyInside(rails: RailPair): boolean {
  const [near, far] = rails.heads;
  return (
    compareExactRational(near.from, rails.line.faceSpan.from) > 0 &&
    compareExactRational(far.to, rails.line.faceSpan.to) < 0
  );
}

function outwardOf(face: Face, side: Side): ExactPlanPoint {
  return scaled(face.plane.normal, side === 1 ? ONE : MINUS_ONE);
}

type Verdict = "end" | "acrossPairs" | "none";

const PAIR_HEADS = 2;

function verdictOf(index: FlatIndex, face: Face, side: Side): Verdict {
  const outward = outwardOf(face, side);
  const inward = scaled(outward, MINUS_ONE);
  const centre = midpoint(face.least.point, face.greatest.point);
  if (!nothingRisesAcross(index, scanFrom(face, centre, outward), face.lowest)) return "none";
  const { pair: rails, topHeads } = railScan(index, scanFrom(face, centre, inward));
  if (rails === null) return topHeads > PAIR_HEADS ? "acrossPairs" : "none";
  if (compareExactDecimal(rails.topY, face.highest) > 0) return "none";
  if (!strictlyInside(rails) || !coversMidline(face, rails)) return "none";
  const { pair: deeper } = railScan(
    index,
    scanFrom(face, shifted(centre, scaled(inward, STUD)), inward),
  );
  if (deeper === null || compareExactDecimal(deeper.topY, rails.topY) !== 0) return "none";
  const continues = rails.heads.every((head, at) => {
    const continued = deeper.heads[at];
    return continued !== undefined && overlaps(head, continued);
  });
  return continues ? "end" : "none";
}

function nodeOf(tree: PlacementTree, at: number): PlacementNode {
  const node = tree.nodes[at];
  if (node === undefined) throw new Error(`placement ${at} was not recorded`);
  return node;
}

function polygonNode(tree: PlacementTree, polygon: number): number {
  const found = tree.polygons[polygon];
  if (found === undefined) throw new Error(`polygon ${polygon} was not recorded`);
  return found.node;
}

function commonAncestor(tree: PlacementTree, first: number, second: number): number {
  let a = first;
  let b = second;
  while (nodeOf(tree, a).depth > nodeOf(tree, b).depth) a = nodeOf(tree, a).parent;
  while (nodeOf(tree, b).depth > nodeOf(tree, a).depth) b = nodeOf(tree, b).parent;
  while (a !== b) {
    a = nodeOf(tree, a).parent;
    b = nodeOf(tree, b).parent;
  }
  return a;
}

function holderOf(tree: PlacementTree, face: Face): number {
  return face.polygons
    .map(({ polygon }) => polygonNode(tree, polygon))
    .reduce((a, b) => commonAncestor(tree, a, b));
}

function childToward(tree: PlacementTree, ancestor: number, node: number): number {
  let at = node;
  while (at !== ancestor && nodeOf(tree, at).parent !== ancestor) at = nodeOf(tree, at).parent;
  return at;
}

function splitAtHolder(tree: PlacementTree, face: Face): ReadonlyArray<Face> {
  const holder = holderOf(tree, face);
  const groups = new Map<number, PolygonInPlane[]>();
  for (const polygon of face.polygons) {
    const child = childToward(tree, holder, polygonNode(tree, polygon.polygon));
    groups.set(child, [...(groups.get(child) ?? []), polygon]);
  }
  if (groups.size < 2) return [];
  return [...groups.values()].flatMap((group) => faceOf(face.plane, group) ?? []);
}

function endFacesWithin(
  tree: PlacementTree,
  index: FlatIndex,
  face: Face,
  side: Side,
): ReadonlyArray<Face> {
  const verdict = verdictOf(index, face, side);
  if (verdict === "end") return [face];
  if (verdict === "none") return [];
  return splitAtHolder(tree, face).flatMap((part) => endFacesWithin(tree, index, part, side));
}

function outermostPerSide(candidates: ReadonlyArray<Candidate>): ReadonlyArray<Candidate> {
  const sides = new Map<string, Candidate[]>();
  for (const candidate of candidates) {
    const key = `${candidate.face.plane.direction} ${candidate.side}`;
    sides.set(key, [...(sides.get(key) ?? []), candidate]);
  }
  return [...sides.values()].flatMap((side) => {
    const kept: Candidate[] = [];
    for (const candidate of side.toSorted((a, b) => compareExactRational(b.along, a.along))) {
      const span = { from: candidate.face.least.across, to: candidate.face.greatest.across };
      const behind = kept.some((outer) =>
        overlaps(span, { from: outer.face.least.across, to: outer.face.greatest.across }),
      );
      if (!behind) kept.push(candidate);
    }
    return kept;
  });
}

function pathBelow(tree: PlacementTree, ancestor: number, node: number): ReadonlyArray<number> {
  const path: number[] = [];
  for (let at = node; at !== ancestor; at = nodeOf(tree, at).parent) path.push(at);
  return path.toReversed();
}

function magnitude(value: ExactDecimal | undefined): number {
  return value === undefined ? 0 : Math.abs(float(exactRationalFromDecimal(value)));
}

function bound(bounds: Bounds, at: number): number {
  return bounds[at] ?? 0;
}

function productBound(
  matrix: ExactAffine,
  matrixBounds: Bounds,
  row: Axis,
  vector: (k: Axis) => ExactDecimal | undefined,
  vectorBound: (k: Axis) => number,
): number {
  return AXES.reduce<number>((sum, k) => {
    const at = row * 3 + k;
    return (
      sum +
      magnitude(matrix[at]) * vectorBound(k) +
      bound(matrixBounds, at) * (magnitude(vector(k)) + vectorBound(k))
    );
  }, 0);
}

function composeBounds(outer: Chain, inner: ExactAffine, innerBounds: Bounds): Bounds {
  const linear = AXES.flatMap((row) =>
    AXES.map((column) =>
      productBound(
        outer.matrix,
        outer.bounds,
        row,
        (k) => inner[k * 3 + column],
        (k) => bound(innerBounds, k * 3 + column),
      ),
    ),
  );
  const translation = AXES.map(
    (row) =>
      bound(outer.bounds, TRANSLATION + row) +
      productBound(
        outer.matrix,
        outer.bounds,
        row,
        (k) => inner[TRANSLATION + k],
        (k) => bound(innerBounds, TRANSLATION + k),
      ),
  );
  return [...linear, ...translation];
}

function chainTo(tree: PlacementTree, start: Chain, path: ReadonlyArray<number>): Chain {
  return path.reduce((chain, at) => {
    const node = nodeOf(tree, at);
    return {
      matrix: composeExactly(chain.matrix, node.local),
      bounds: composeBounds(chain, node.local, node.localUnits),
    };
  }, start);
}

function localVertex(tree: PlacementTree, holder: number, vertex: FaceVertex): LocalVertex {
  const polygon = tree.polygons[vertex.polygon];
  const point = polygon?.local[vertex.vertex];
  const units = polygon?.localUnits[vertex.vertex];
  if (polygon === undefined || point === undefined || units === undefined) {
    throw new Error(`face vertex ${vertex.polygon}/${vertex.vertex} was not recorded`);
  }
  const chain = chainTo(tree, EXACT_CHAIN, pathBelow(tree, holder, polygon.node));
  return {
    point: applyExactly(chain.matrix, point),
    bounds: AXES.map(
      (row) =>
        bound(chain.bounds, TRANSLATION + row) +
        productBound(
          chain.matrix,
          chain.bounds,
          row,
          (k) => point[k],
          (k) => units[k] ?? 0,
        ),
    ),
  };
}

function rationalEntry(matrix: ExactAffine, at: number): ExactRational {
  const value = matrix[at];
  if (value === undefined) throw new Error(`an affine transform has no entry ${at}`);
  return exactRationalFromDecimal(value);
}

function placedRow(
  matrix: ReadonlyArray<number>,
  row: Axis,
  direction: ReadonlyArray<ExactRational>,
): number {
  const largest = direction
    .map(absolute)
    .reduce((a, b) => (compareExactRational(b, a) > 0 ? b : a));
  const terms = AXES.flatMap((k) => {
    const component = direction[k];
    if (component === undefined || exactRationalEquals(component, ZERO)) return [];
    return [(matrix[row * 3 + k] ?? 0) * float(divideExactRational(component, largest))];
  });
  const [first = 0, ...rest] = terms;
  return rest.reduce((sum, term) => sum + term, first);
}

function toleranceOf(tree: PlacementTree, holder: number, face: Face): number {
  const least = localVertex(tree, holder, face.least);
  const greatest = localVertex(tree, holder, face.greatest);
  const local = AXES.map((k) =>
    float(
      divideExactRational(
        addExactRational(
          exactRationalFromDecimal(least.point[k]),
          exactRationalFromDecimal(greatest.point[k]),
        ),
        TWO,
      ),
    ),
  );
  const localBounds = AXES.map((k) => ((least.bounds[k] ?? 0) + (greatest.bounds[k] ?? 0)) / 2);
  const world = chainTo(tree, EXACT_CHAIN, pathBelow(tree, 0, holder));
  const along = (row: Axis) =>
    bound(world.bounds, TRANSLATION + row) +
    AXES.reduce<number>((sum, k) => {
      const at = row * 3 + k;
      return (
        sum +
        magnitude(world.matrix[at]) * (localBounds[k] ?? 0) +
        bound(world.bounds, at) * (Math.abs(local[k] ?? 0) + (localBounds[k] ?? 0))
      );
    }, 0);
  return Math.max(Math.max(along(X_ROW), along(Z_ROW)), UNROUNDED_TOLERANCE_LDU);
}

function endOf(tree: PlacementTree, candidate: Candidate): FaceTrackEnd {
  const { face, side } = candidate;
  const holder = holderOf(tree, face);
  const node = nodeOf(tree, holder);
  const outward = outwardOf(face, side);
  const localNormal = AXES.map((k) =>
    addExactRational(
      multiplyExactRational(rationalEntry(node.world, X_ROW * 3 + k), outward.x),
      multiplyExactRational(rationalEntry(node.world, Z_ROW * 3 + k), outward.z),
    ),
  );
  const centre = midpoint(face.least.point, face.greatest.point);
  return {
    provenance: `${PROVENANCE} ${node.file}`,
    x: float(centre.x),
    z: float(centre.z),
    outward: Math.atan2(
      placedRow(node.floatWorld, Z_ROW, localNormal),
      placedRow(node.floatWorld, X_ROW, localNormal),
    ),
    toleranceLdu: toleranceOf(tree, holder, face),
    face: [face.least.point, face.greatest.point],
  };
}

export function findEndFaces(library: LdrawLibrary, part: string): ReadonlyArray<FaceTrackEnd> {
  const tree = exactPlacementTree(library, part, true);
  const index = new FlatIndex(flatPolygonsOf(tree));
  const candidates = verticalPlanes(tree).flatMap((plane) => {
    const whole = faceOf(plane, plane.polygons);
    if (whole === null) return [];
    return SIDES.flatMap((side) =>
      endFacesWithin(tree, index, whole, side).map((face): Candidate => ({
        face,
        side,
        along: side === 1 ? plane.offset : negated(plane.offset),
      })),
    );
  });
  return outermostPerSide(candidates)
    .map((candidate) => endOf(tree, candidate))
    .toSorted((p, q) => p.x - q.x || p.z - q.z);
}
