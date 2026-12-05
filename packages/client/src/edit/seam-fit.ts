import {
  GENDER_MALE,
  NEAR_MISS_RADIUS_LDU,
  NO_SHAPE,
  axisDimension,
  axisSign,
  endsAtPointJoin,
  trackEndKey,
  type LatticePose,
  type MateReport,
  type SideConnectors,
  type TrackEnd,
} from "@brr/domain";
import {
  HALF_TURN_16,
  STUD_LDU,
  isRot90,
  normalizeHeading16,
  planeHypot,
  rot90Cos,
  rot90Sin,
  rotateZeta16,
  subtractZeta16,
  zeta16RealSign,
  zeta16ToStuds,
} from "@brr/math";
import {
  NO_SEAM,
  type PlacedModelView,
  type SeamFace,
  type SeamTrackMiss,
  type SeamView,
} from "./placement-hover.ts";

const X = 0;
const Z = 2;

export interface SidedModel {
  readonly sides: SideConnectors;
  readonly pose: LatticePose;
}

export interface SeamPartner extends SidedModel {
  readonly view: PlacedModelView;
}

export interface OwnedEnd {
  readonly end: TrackEnd;
  readonly placement: number;
}

export interface SeamInput {
  readonly held: SidedModel;
  readonly report: MateReport;
  readonly partner: (owner: number) => SeamPartner | null;
  readonly heldEnds: ReadonlyArray<TrackEnd>;
  readonly heldEndCount: number;
  readonly openEnds: ReadonlyArray<OwnedEnd>;
  readonly carrier: (placement: number) => PlacedModelView | null;
}

interface WorldSite {
  readonly outwardX: number;
  readonly outwardZ: number;
  readonly along: number;
}

function worldSite(model: SidedModel, k: number): WorldSite {
  const { rot } = model.pose;
  if (!isRot90(rot)) throw new Error(`rotation ${rot} is not a quarter turn 0-3`);
  const cos = rot90Cos(rot);
  const sin = rot90Sin(rot);
  const code = model.sides.axis[k] ?? 0;
  const dimension = axisDimension(code);
  const sign = axisSign(code);
  const localX = dimension === X ? sign : 0;
  const localZ = dimension === Z ? sign : 0;
  const endX = model.sides.endX[k] ?? 0;
  const endZ = model.sides.endZ[k] ?? 0;
  const outwardX = cos * localX + sin * localZ;
  const outwardZ = -sin * localX + cos * localZ;
  const x = model.pose.x + cos * endX + sin * endZ;
  const z = model.pose.z - sin * endX + cos * endZ;
  return { outwardX, outwardZ, along: outwardX === 0 ? x : z };
}

interface FaceSites {
  readonly male: number;
  readonly female: number;
}

function sitesFacing(model: SidedModel, outwardX: number, outwardZ: number): FaceSites {
  const male = new Set<number>();
  const female = new Set<number>();
  for (let k = 0; k < model.sides.count; k++) {
    const site = worldSite(model, k);
    if (site.outwardX !== outwardX || site.outwardZ !== outwardZ) continue;
    if (model.sides.gender[k] === GENDER_MALE) male.add(site.along);
    else female.add(site.along);
  }
  return { male: male.size, female: female.size };
}

function possibleJoins(held: FaceSites, partner: FaceSites): number {
  return Math.min(held.male, partner.female) + Math.min(held.female, partner.male);
}

interface MatedFace {
  readonly owner: number;
  readonly outwardX: number;
  readonly outwardZ: number;
  readonly along: Set<number>;
}

function matedFaces(held: SidedModel, report: MateReport): ReadonlyArray<MatedFace> {
  const sideOf = new Map<number, number>();
  for (let k = 0; k < held.sides.count; k++) sideOf.set(held.sides.connector[k] ?? 0, k);
  const faces = new Map<string, MatedFace>();
  for (let row = 0; row < report.count; row++) {
    if (report.shape[row] === NO_SHAPE) continue;
    const side = sideOf.get(report.connector[row] ?? 0);
    if (side === undefined) continue;
    const owner = report.partner[row] ?? 0;
    const site = worldSite(held, side);
    const key = `${owner}:${site.outwardX}:${site.outwardZ}`;
    let face = faces.get(key);
    if (!face) {
      face = { owner, outwardX: site.outwardX, outwardZ: site.outwardZ, along: new Set() };
      faces.set(key, face);
    }
    face.along.add(site.along);
  }
  return [...faces.values()];
}

function facesOf(input: SeamInput): ReadonlyArray<SeamFace> {
  const faces: SeamFace[] = [];
  for (const face of matedFaces(input.held, input.report)) {
    const partner = input.partner(face.owner);
    if (!partner) continue;
    const possible = possibleJoins(
      sitesFacing(input.held, face.outwardX, face.outwardZ),
      sitesFacing(partner, -face.outwardX, -face.outwardZ),
    );
    faces.push({ partner: partner.view, mated: face.along.size, possible });
  }
  return faces;
}

function viewKey(view: PlacedModelView | null): string {
  return view === null ? "" : `${view.item}@${view.pose.x},${view.pose.yPlates},${view.pose.z}`;
}

function facing(a: TrackEnd, b: TrackEnd): boolean {
  return normalizeHeading16(a.pose.heading - b.pose.heading) === HALF_TURN_16;
}

function gapLdu(a: TrackEnd, b: TrackEnd): number {
  const from = zeta16ToStuds(a.pose.position);
  const to = zeta16ToStuds(b.pose.position);
  return planeHypot(to.x - from.x, to.z - from.z) * STUD_LDU;
}

function acrossTheSameSeam(a: TrackEnd, b: TrackEnd): boolean {
  const between = subtractZeta16(b.pose.position, a.pose.position);
  return zeta16RealSign(rotateZeta16(between, -a.pose.heading)) === 0;
}

function nearestMiss(
  end: TrackEnd,
  open: ReadonlyArray<OwnedEnd>,
  across: (candidate: OwnedEnd) => boolean,
): OwnedEnd | null {
  let nearest: OwnedEnd | null = null;
  let nearestGap = Number.POSITIVE_INFINITY;
  for (const candidate of open) {
    if (!facing(end, candidate.end)) continue;
    const gap = gapLdu(end, candidate.end);
    if (gap >= nearestGap) continue;
    const near = candidate.end.yPlates === end.yPlates && gap <= NEAR_MISS_RADIUS_LDU;
    if (!near && !(acrossTheSameSeam(end, candidate.end) && across(candidate))) continue;
    nearest = candidate;
    nearestGap = gap;
  }
  return nearest;
}

function pointOf(end: TrackEnd): string {
  return trackEndKey(end.pose, end.yPlates, end.frame.id);
}

function openEndsByPoint(ends: ReadonlyArray<OwnedEnd>): Map<string, OwnedEnd[]> {
  const byPoint = new Map<string, OwnedEnd[]>();
  for (const open of ends) {
    const point = pointOf(open.end);
    const there = byPoint.get(point);
    if (there) there.push(open);
    else byPoint.set(point, [open]);
  }
  return byPoint;
}

export function endsSharingPoint(ends: ReadonlyArray<TrackEnd>, end: TrackEnd): number {
  const point = pointOf(end);
  let sharing = 0;
  for (const other of ends) if (pointOf(other) === point) sharing += 1;
  return sharing;
}

export function endsLeftOpen(ends: ReadonlyArray<TrackEnd>): ReadonlyArray<TrackEnd> {
  const atPoint = new Map<string, TrackEnd[]>();
  for (const end of ends) {
    const point = pointOf(end);
    const there = atPoint.get(point);
    if (there) there.push(end);
    else atPoint.set(point, [end]);
  }
  return ends.filter((end) => {
    const there = atPoint.get(pointOf(end)) ?? [];
    return !endsAtPointJoin(there.length, there[0]?.pose, there[1]?.pose);
  });
}

function trackOf(
  input: SeamInput,
  faces: ReadonlyArray<SeamFace>,
): Pick<SeamView, "trackJoins" | "trackMisses"> {
  const partners = new Set(faces.map((face) => viewKey(face.partner)));
  const joins = new Map<string, { partner: PlacedModelView | null; ends: number }>();
  const misses: SeamTrackMiss[] = [];
  const pinnedTo = (candidate: OwnedEnd): boolean => {
    const owner = input.carrier(candidate.placement);
    return owner !== null && partners.has(viewKey(owner));
  };
  const openAt = openEndsByPoint(input.openEnds);
  const loneOpen = input.openEnds.filter((open) => openAt.get(pointOf(open.end))?.length === 1);
  const heldAt = new Map<string, number>();
  for (const end of input.heldEnds) {
    const point = pointOf(end);
    heldAt.set(point, (heldAt.get(point) ?? 0) + 1);
  }
  for (const end of input.heldEnds) {
    const point = pointOf(end);
    const open = openAt.get(point) ?? [];
    const endsAtPoint = open.length + (heldAt.get(point) ?? 0);
    const [joined] = open;
    if (joined && endsAtPointJoin(endsAtPoint, end.pose, joined.end.pose)) {
      const partner = input.carrier(joined.placement);
      const key = viewKey(partner);
      const known = joins.get(key);
      joins.set(key, { partner, ends: (known?.ends ?? 0) + 1 });
      continue;
    }
    if (endsAtPoint > 1) continue;
    const miss = nearestMiss(end, loneOpen, pinnedTo);
    if (miss) {
      misses.push({
        partner: input.carrier(miss.placement),
        gapLdu: gapLdu(end, miss.end),
        plates: miss.end.yPlates - end.yPlates,
      });
    }
  }
  return { trackJoins: [...joins.values()], trackMisses: misses };
}

export function seamFit(input: SeamInput): SeamView {
  const faces = facesOf(input);
  const track = trackOf(input, faces);
  const trackEnds = input.heldEndCount;
  if (faces.length === 0 && trackEnds === 0 && track.trackMisses.length === 0) return NO_SEAM;
  return { faces, trackEnds, ...track };
}

export function trackJoinCount(seam: SeamView): number {
  return seam.trackJoins.reduce((sum, join) => sum + join.ends, 0);
}

export function partlyJoined(seam: SeamView): boolean {
  return seam.trackMisses.length > 0 || seam.faces.some((face) => face.mated < face.possible);
}
