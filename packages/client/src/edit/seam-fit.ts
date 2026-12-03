import {
  GENDER_MALE,
  NEAR_MISS_RADIUS_LDU,
  NO_SHAPE,
  axisDimension,
  axisSign,
  trackEndsJoin,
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
  type SeamTrackJoin,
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

function facesOf(
  held: SidedModel,
  report: MateReport,
  partnerOf: (owner: number) => SeamPartner | null,
): ReadonlyArray<SeamFace> {
  const faces: SeamFace[] = [];
  for (const face of matedFaces(held, report)) {
    const partner = partnerOf(face.owner);
    if (!partner) continue;
    const possible = possibleJoins(
      sitesFacing(held, face.outwardX, face.outwardZ),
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

interface TrackSide {
  readonly openEnds: ReadonlyArray<OwnedEnd>;
  readonly carrier: (placement: number) => PlacedModelView | null;
}

function pinnedTo(side: TrackSide, faces: ReadonlyArray<SeamFace>) {
  const partners = new Set(faces.map((face) => viewKey(face.partner)));
  return (candidate: OwnedEnd): boolean => {
    const owner = side.carrier(candidate.placement);
    return owner !== null && partners.has(viewKey(owner));
  };
}

function missOf(
  end: TrackEnd,
  side: TrackSide,
  across: (candidate: OwnedEnd) => boolean,
): SeamTrackMiss | null {
  const miss = nearestMiss(end, side.openEnds, across);
  if (!miss) return null;
  return {
    partner: side.carrier(miss.placement),
    gapLdu: gapLdu(end, miss.end),
    plates: miss.end.yPlates - end.yPlates,
  };
}

function trackOf(
  input: SeamInput,
  faces: ReadonlyArray<SeamFace>,
): Pick<SeamView, "trackJoins" | "trackMisses"> {
  const across = pinnedTo(input, faces);
  const joins = new Map<string, { partner: PlacedModelView | null; ends: number }>();
  const misses: SeamTrackMiss[] = [];
  for (const end of input.heldEnds) {
    const joined = input.openEnds.find((open) => trackEndsJoin(end, open.end));
    if (joined) {
      const partner = input.carrier(joined.placement);
      const key = viewKey(partner);
      const known = joins.get(key);
      joins.set(key, { partner, ends: (known?.ends ?? 0) + 1 });
      continue;
    }
    const miss = missOf(end, input, across);
    if (miss) misses.push(miss);
  }
  return { trackJoins: [...joins.values()], trackMisses: misses };
}

function seamOf(
  faces: ReadonlyArray<SeamFace>,
  track: Pick<SeamView, "trackJoins" | "trackMisses">,
) {
  if (faces.length === 0 && track.trackJoins.length === 0 && track.trackMisses.length === 0) {
    return NO_SEAM;
  }
  return { faces, ...track };
}

export function seamFit(input: SeamInput): SeamView {
  const faces = facesOf(input.held, input.report, input.partner);
  return seamOf(faces, trackOf(input, faces));
}

export interface PlacedSeamInput extends TrackSide {
  readonly placed: SidedModel;
  readonly report: MateReport;
  readonly partner: (owner: number) => SeamPartner | null;
  readonly view: (owner: number) => PlacedModelView | null;
  readonly ownEnds: ReadonlyArray<TrackEnd>;
}

function joinsInReport(input: PlacedSeamInput): ReadonlyArray<SeamTrackJoin> {
  const ends = new Map<number, Set<number>>();
  for (let row = 0; row < input.report.count; row++) {
    if (input.report.shape[row] !== NO_SHAPE) continue;
    const owner = input.report.partner[row] ?? 0;
    const joined = ends.get(owner) ?? new Set<number>();
    joined.add(input.report.connector[row] ?? 0);
    ends.set(owner, joined);
  }
  return [...ends].flatMap(([owner, joined]) => {
    const partner = input.view(owner);
    return partner ? [{ partner, ends: joined.size }] : [];
  });
}

export function placedSeam(input: PlacedSeamInput): SeamView {
  const faces = facesOf(input.placed, input.report, input.partner);
  const across = pinnedTo(input, faces);
  const misses = input.ownEnds.flatMap((end) => missOf(end, input, across) ?? []);
  return seamOf(faces, { trackJoins: joinsInReport(input), trackMisses: misses });
}

export function partlyJoined(seam: SeamView): boolean {
  return seam.trackMisses.length > 0 || seam.faces.some((face) => face.mated < face.possible);
}
