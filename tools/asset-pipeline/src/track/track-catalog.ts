import type {
  LdrawHelpPose,
  PieceKind,
  ThirdPartySourceId,
  TrackCatalog,
  TrackInterlock,
  TrackPathSegment,
  TrackPiece,
  TrackPieceSize,
} from "@brr/schema/bundle";
import type * as v from "valibot";
import {
  CERTIFIED_RESIDUAL_LIMIT_LDU,
  exactRationalToFloat64,
  formatExactRational,
  parseExactRational,
  STUD_LDU,
  ZETA16_ORDER,
  type ExactRationalText,
} from "@brr/math";
import type { LdrawLibrary } from "../ldraw/library.ts";
import { nativeTrack, rootsOf } from "./native-track.ts";
import { railProfile, rememberRailProfiles, type RailProfile } from "./rail-profile.ts";
import { trackPowerReport, type ContactColor, type TrackPowerReport } from "./track-power.ts";

type PathFamily = "straight" | "arc" | "arc-then-straight" | "straight-then-arc" | "reversed-arcs";

interface ConnectorCheck {
  readonly connector: number;
  readonly marker: string;
  readonly derivation: string;
  readonly markerResidualLdu: number;
  readonly railCentreOffsetLdu: ExactRationalText | null;
  readonly railHalfSpacingLdu: ExactRationalText | null;
  readonly railPart: string | null;
  readonly railResidualLdu: number | null;
  readonly rail: string;
}

interface RouteCheck {
  readonly from: number;
  readonly to: number;
  readonly family: PathFamily;
  readonly railCoverage: readonly [ExactRationalText, ExactRationalText];
  readonly rejected: ReadonlyArray<{
    readonly family: PathFamily;
    readonly worseRailCoverage: ExactRationalText;
  }>;
}

interface PieceChecks {
  readonly id: string;
  readonly railTopY: string;
  readonly connectors: ReadonlyArray<ConnectorCheck>;
  readonly routes: ReadonlyArray<RouteCheck>;
}

interface MeasuredCurveReport {
  readonly part: string;
  readonly centreLdu: readonly [number, number] | null;
  readonly cleanRings: number;
  readonly centrelineRadiusLdu: number | null;
  readonly radiusStuds: number | null;
  readonly turnDegrees: number | null;
  readonly endFaceOffsetsLdu: readonly [number, number] | null;
  readonly endFaces: ReadonlyArray<MeasuredEndFaceReport>;
  readonly offered: boolean;
  readonly reason: string;
  readonly system: string;
}

interface MeasuredEndFaceReport {
  readonly spanLdu: readonly [number, number];
  readonly across: readonly [ExactRationalText, ExactRationalText] | null;
  readonly reason: string;
}

interface ThirdPartyTrackReport {
  readonly source: string;
  readonly curves: ReadonlyArray<MeasuredCurveReport>;
}

interface TrackSystemsReport {
  readonly rule: string;
  readonly classes: ReadonlyArray<{
    readonly system: string;
    readonly namedAfter: string;
    readonly pieces: ReadonlyArray<string>;
  }>;
  readonly faces: ReadonlyArray<{
    readonly holders: ReadonlyArray<string>;
    readonly areaLdu2: number;
    readonly mirrorDifferenceLdu2: number;
    readonly ends: ReadonlyArray<string>;
  }>;
  readonly faceDifferences: ReadonlyArray<{
    readonly faces: readonly [number, number];
    readonly ldu2: number;
  }>;
  readonly unreadFaces: ReadonlyArray<{ readonly end: string; readonly reason: string }>;
}

export interface TrackCatalogReport {
  readonly frame: string;
  readonly n: v.InferInput<typeof TrackCatalog>["n"];
  readonly pieces: v.InferInput<typeof TrackCatalog>["pieces"];
  readonly checks: ReadonlyArray<PieceChecks>;
  readonly systems: TrackSystemsReport;
  readonly interlock: v.InferInput<typeof TrackInterlock>;
  readonly contactColors: ReadonlyArray<number>;
  readonly power: TrackPowerReport;
  readonly thirdParty: ReadonlyArray<ThirdPartyTrackReport>;
}

export interface MeasuredCurveSource {
  readonly id: ThirdPartySourceId;
  readonly namespace: string;
  readonly vendor: string;
  readonly library: LdrawLibrary;
  readonly parts: ReadonlyArray<string>;
}

interface NativeRailReason {
  readonly kind: "no-rail-head" | "band-count" | "identified" | "ambiguous" | "unmatched";
  readonly count?: number;
  readonly nearest?: { readonly part: string; readonly deviation: unknown } | null;
}

interface NativeRailColorReason {
  readonly kind: "mixed-heads";
  readonly colors: ReadonlyArray<number | null>;
}

function railColorReasonOf(reason: NativeRailColorReason): {
  readonly kind: "mixed-heads";
  readonly colors: Array<number | null>;
} {
  return { kind: reason.kind, colors: [...reason.colors] };
}

interface NativeRail {
  readonly railPart: string | null;
  readonly color: number | null;
  readonly colorReason?: NativeRailColorReason;
  readonly deviation: unknown;
  readonly reason: NativeRailReason;
}

interface NativeSection {
  readonly railCentreOffsetLdu: unknown;
  readonly railHalfSpacingLdu: unknown;
}

interface NativePath {
  readonly family: PathFamily;
  readonly segments: ReadonlyArray<TrackPathSegment>;
  readonly lengthLdu: number;
  readonly railCoverage: readonly [unknown, unknown];
  readonly rejected: ReadonlyArray<{
    readonly family: PathFamily;
    readonly worseRailCoverage: unknown;
  }>;
}

interface NativeDerivation {
  readonly kind: "field-test" | "reference" | "arc-from-help" | "rail-joints";
  readonly radiusStuds?: number;
  readonly pivotX?: number;
  readonly pivotZ?: number;
  readonly turn?: number;
  readonly line?: number;
  readonly text?: string;
  readonly statedIn?: string;
}

interface NativePartFrame {
  readonly xLdu: number;
  readonly zLdu: number;
  readonly headingHalfSteps: number;
}

interface NativePiece {
  readonly part: string;
  readonly title: string;
  readonly kind: PieceKind;
  readonly system: string;
  readonly certified: boolean;
  readonly railJoint?: boolean;
  readonly connectors: ReadonlyArray<{
    readonly coefficients: ReadonlyArray<string>;
    readonly heading: number;
    readonly certified: boolean;
    readonly residualLdu: number;
    readonly railPart: string | null;
    readonly railColor: number | null;
    readonly railColorReason?: NativeRailColorReason;
  }>;
  readonly routes: ReadonlyArray<{
    readonly from: number;
    readonly to: number;
    readonly path: NativePath;
  }>;
  readonly size: TrackPieceSize;
  readonly partFrame: NativePartFrame;
  readonly railTopY: string;
  readonly form: { readonly others: ReadonlyArray<string>; readonly setRoute: number } | null;
  readonly checks: ReadonlyArray<{
    readonly marker: string;
    readonly derivation: NativeDerivation;
    readonly markerResidualLdu: number;
    readonly section: NativeSection | null;
    readonly rail: NativeRail;
  }>;
}

interface NativeCurve {
  readonly centre: readonly [number, number];
  readonly rings: number;
  readonly centrelineRadiusLdu: number;
  readonly mirroredRingPairs: number;
  readonly endFaceOffsetsLdu: readonly [number, number];
}

interface NativeMeasuredEnd {
  readonly coefficients: ReadonlyArray<string>;
  readonly heading: number;
  readonly residualLdu: number;
  readonly rail: NativeRail;
  readonly section: NativeSection | null;
  readonly faceSpanLdu: readonly [number, number];
  readonly faceAcross: readonly [unknown, unknown] | null;
}

interface NativeOutcome {
  readonly radiusStuds: number | null;
  readonly turn: number | null;
  readonly reason: { readonly kind: string; readonly halfSteps?: number };
  readonly piece: {
    readonly exitTurn: number;
    readonly faceOffsetsLdu: readonly [number, number];
    readonly ends: readonly [NativeMeasuredEnd, NativeMeasuredEnd];
    readonly path: NativePath;
    readonly size: TrackPieceSize;
    readonly partFrame: NativePartFrame;
    readonly railTopY: string;
  } | null;
}

interface NativeCurveInterlock {
  readonly face: string;
  readonly bandsIdentify: boolean;
}

interface NativeEndName {
  readonly part: string;
  readonly end: number;
}

interface NativeSystems {
  readonly classes: ReadonlyArray<{
    readonly system: string;
    readonly namedAfter: string;
    readonly pieces: ReadonlyArray<string>;
  }>;
  readonly faces: ReadonlyArray<{
    readonly holders: ReadonlyArray<string>;
    readonly areaLdu2: number;
    readonly mirrorDifferenceLdu2: number;
    readonly ends: ReadonlyArray<NativeEndName>;
  }>;
  readonly faceDifferences: ReadonlyArray<{
    readonly faces: readonly [number, number];
    readonly ldu2: number;
  }>;
  readonly unreadFaces: ReadonlyArray<NativeEndName & { readonly reason: string }>;
}

interface NativeInterlock {
  readonly faces: ReadonlyArray<ReadonlyArray<ReadonlyArray<readonly [unknown, unknown]>>>;
  readonly ends: ReadonlyArray<{
    readonly system: string;
    readonly face: number;
    readonly bands: ReadonlyArray<{ readonly from: unknown; readonly to: unknown }>;
  }>;
}

interface NativeCatalog {
  readonly rails: ReadonlyArray<RailProfile>;
  readonly pieces: ReadonlyArray<NativePiece>;
  readonly curves: ReadonlyArray<{
    readonly id: string;
    readonly parts: ReadonlyArray<{
      readonly part: string;
      readonly curve: NativeCurve | null;
      readonly outcome: NativeOutcome;
      readonly interlock: NativeCurveInterlock;
    }>;
  }>;
  readonly systems: NativeSystems;
  readonly interlock: NativeInterlock;
}

function facePoint([across, height]: readonly [unknown, unknown]): [
  ExactRationalText,
  ExactRationalText,
] {
  return [rationalText(across), rationalText(height)];
}

function interlockReport(native: NativeInterlock): v.InferInput<typeof TrackInterlock> {
  return {
    faces: native.faces.map((face) =>
      face.map((triangle) => {
        const [a, b, c] = triangle;
        if (!a || !b || !c) throw new Error("a face triangle has three points");
        return [facePoint(a), facePoint(b), facePoint(c)];
      }),
    ),
    ends: native.ends.map((end) => ({
      system: bundlePartId(end.system),
      face: end.face,
      bands: end.bands.map((band) => ({
        from: rationalText(band.from),
        to: rationalText(band.to),
      })),
    })),
  };
}

const SYSTEM_RULE =
  "two ends interlock when their end faces are the same exact region, each read across its own end looking outward in the frame of the sub-file that holds it, and their rail bands identify within 0.0005 LDU per coordinate; a system is a class of pieces joined by interlocking ends, named after its first straight in palette order, or its first piece when it has none (coordinator decision 2026-11-28, pending owner review)";

function endName({ part, end }: NativeEndName): string {
  return `${bundlePartId(part)} end ${end}`;
}

function systemsReport(native: NativeSystems): TrackSystemsReport {
  return {
    rule: SYSTEM_RULE,
    classes: native.classes.map((entry) => ({
      system: bundlePartId(entry.system),
      namedAfter: entry.namedAfter,
      pieces: entry.pieces.map(bundlePartId),
    })),
    faces: native.faces.map((face) => ({
      holders: [...face.holders],
      areaLdu2: face.areaLdu2,
      mirrorDifferenceLdu2: face.mirrorDifferenceLdu2,
      ends: face.ends.map(endName),
    })),
    faceDifferences: native.faceDifferences.map((difference) => ({
      faces: [difference.faces[0], difference.faces[1]],
      ldu2: difference.ldu2,
    })),
    unreadFaces: native.unreadFaces.map((unread) => ({
      end: endName(unread),
      reason: unread.reason,
    })),
  };
}

function vendorSystem(source: MeasuredCurveSource, interlock: NativeCurveInterlock): string {
  const bands = interlock.bandsIdentify
    ? ""
    : ", and its rail bands identify with no official end's";
  return `${source.id}: it keeps its source's profile, because ${interlock.face}${bands}`;
}

const BUNDLE_PART_PREFIX = "ldraw:";
const DEGREES_PER_RADIAN = 180 / Math.PI;
const FIELD_TEST = "field test: unique ℤ[ζ₁₆] candidate, residual ≤ 0.0005 LDU per coordinate";
const REFERENCE_END = "reference end";
const PART_FILE_EXTENSION = ".dat";
const MEASURED_REFERENCE =
  "reference end: the radial joint plane at the identified centreline radius";
const RADIAL_JOINT = "radial joint plane";
const BANDS_PER_PAIR = 2;

export function bundlePartId(part: string): `${typeof BUNDLE_PART_PREFIX}${string}` {
  return `${BUNDLE_PART_PREFIX}${part}`;
}

export function ldrawPartOf(bundleId: string): string {
  if (!bundleId.startsWith(BUNDLE_PART_PREFIX))
    throw new Error(`${bundleId} is not an LDraw part id`);
  return bundleId.slice(BUNDLE_PART_PREFIX.length);
}

function rationalText(value: unknown): ExactRationalText {
  return formatExactRational(parseExactRational(value));
}

function ldu(value: unknown): string {
  return exactRationalToFloat64(parseExactRational(value)).toPrecision(3);
}

function railReason(rail: NativeRail): string {
  const { reason } = rail;
  switch (reason.kind) {
    case "no-rail-head":
      return "its end face carries no rail head";
    case "band-count":
      return `its end face's rail heads, closed under the joint's half-turn, make ${reason.count} bands, not ${BANDS_PER_PAIR}`;
    case "identified":
      return `identified to the rail measured on ${rail.railPart}, ${ldu(rail.deviation)} LDU per coordinate at most`;
    case "ambiguous":
      return `${reason.count} measured rails lie within ${CERTIFIED_RESIDUAL_LIMIT_LDU} LDU of its bands`;
    case "unmatched":
      return `no measured rail lies within ${CERTIFIED_RESIDUAL_LIMIT_LDU} LDU of its bands${
        reason.nearest === null || reason.nearest === undefined
          ? ""
          : `; the nearest, ${reason.nearest.part}, is ${exactRationalToFloat64(parseExactRational(reason.nearest.deviation)).toFixed(6)} LDU off`
      }`;
    default: {
      const unknown: never = reason.kind;
      throw new Error(`unknown rail reason ${String(unknown)}`);
    }
  }
}

function railPartId(rail: NativeRail): string | null {
  return rail.railPart === null ? null : bundlePartId(rail.railPart);
}

function railChecks(rail: NativeRail, section: NativeSection | null) {
  const identified = rail.railPart !== null;
  return {
    railCentreOffsetLdu:
      identified && section !== null ? rationalText(section.railCentreOffsetLdu) : null,
    railHalfSpacingLdu:
      identified && section !== null ? rationalText(section.railHalfSpacingLdu) : null,
    railPart: railPartId(rail),
    railResidualLdu:
      rail.reason.kind === "identified"
        ? exactRationalToFloat64(parseExactRational(rail.deviation))
        : null,
    rail: railReason(rail),
  };
}

function helpPose(
  library: LdrawLibrary,
  part: string,
  derivation: NativeDerivation,
): LdrawHelpPose {
  const reference = derivation.statedIn ?? `${part}${PART_FILE_EXTENSION}`;
  const file = library.resolve(reference);
  const sha256 = library.sha256(reference);
  const { line, text } = derivation;
  if (file === undefined || sha256 === undefined || line === undefined || text === undefined)
    throw new Error(`${part}'s exit comes from a !HELP line the library can't name`);
  return { kind: "ldraw-help", file, line, text, sha256 };
}

function derivationText(library: LdrawLibrary, part: string, derivation: NativeDerivation): string {
  switch (derivation.kind) {
    case "field-test":
      return FIELD_TEST;
    case "reference":
      return REFERENCE_END;
    case "rail-joints":
      return `arc of radius ${derivation.radiusStuds} studs about the centre (${derivation.pivotX}/${derivation.pivotZ}) where the running rails' own outermost end faces meet, the rails paired by their underside stud connectors, turn ${derivation.turn} step from the rails' joints; certified from the rails' own geometry`;
    case "arc-from-help": {
      const { file, line, text, sha256 } = helpPose(library, part, derivation);
      if (derivation.statedIn !== undefined) {
        return `arc of radius ${derivation.radiusStuds} studs about the rotation centre that ${file} line ${line} states in its own frame ("${text}", sha256 ${sha256}), carried into the part's frame by its placement to (${derivation.pivotX}/${derivation.pivotZ}), turn ${derivation.turn} step from the end faces; not certified: the centre is stated in a sub-file, not by the part file's own !HELP line`;
      }
      return `LDraw's own value: arc of radius ${derivation.radiusStuds} studs about the rotation point (${derivation.pivotX}/${derivation.pivotZ}) that ${file} line ${line} gives ("${text}", sha256 ${sha256}), turn ${derivation.turn} step from the end faces; certified from that line of the part file, not by the field test`;
    }
    default: {
      const unknown: never = derivation.kind;
      throw new Error(`unknown derivation ${String(unknown)}`);
    }
  }
}

function segment(value: TrackPathSegment): TrackPathSegment {
  return value.kind === "straight"
    ? { kind: "straight", lengthLdu: value.lengthLdu }
    : { kind: "arc", radiusLdu: value.radiusLdu, sweepRadians: value.sweepRadians };
}

function partFrame(frame: NativePartFrame): NativePartFrame {
  return { xLdu: frame.xLdu, zLdu: frame.zLdu, headingHalfSteps: frame.headingHalfSteps };
}

function routeCheck(from: number, to: number, path: NativePath): RouteCheck {
  return {
    from,
    to,
    family: path.family,
    railCoverage: [rationalText(path.railCoverage[0]), rationalText(path.railCoverage[1])],
    rejected: path.rejected.map((rejected) => ({
      family: rejected.family,
      worseRailCoverage: rationalText(rejected.worseRailCoverage),
    })),
  };
}

function officialPiece(
  library: LdrawLibrary,
  native: NativePiece,
): {
  readonly piece: v.InferInput<typeof TrackPiece>;
  readonly checks: PieceChecks;
} {
  const id = bundlePartId(native.part);
  const fromHelp = native.checks.find(
    (check) => check.derivation.kind === "arc-from-help" && check.derivation.statedIn === undefined,
  );
  const piece: v.InferInput<typeof TrackPiece> = {
    id,
    part: id,
    title: native.title,
    kind: native.kind,
    system: bundlePartId(native.system),
    joinClass: "lego-train",
    status: native.certified ? "certified" : "unverified",
    connectors: native.connectors.map((connector) => ({
      coefficients: [...connector.coefficients],
      heading: connector.heading,
      status: connector.certified ? "certified" : "unverified",
      residualLdu: connector.residualLdu,
      railPart: connector.railPart === null ? null : bundlePartId(connector.railPart),
      railColor: connector.railColor,
      ...(connector.railColorReason === undefined
        ? {}
        : { railColorReason: railColorReasonOf(connector.railColorReason) }),
    })),
    routes: native.routes.map(({ from, to, path }) => ({
      from,
      to,
      lengthLdu: path.lengthLdu,
      segments: path.segments.map(segment),
    })),
    size: native.size,
    partFrame: partFrame(native.partFrame),
    ...(native.form === null
      ? {}
      : {
          form: { others: native.form.others.map(bundlePartId), setRoute: native.form.setRoute },
        }),
    ...(fromHelp === undefined
      ? {}
      : { poseSource: helpPose(library, native.part, fromHelp.derivation) }),
    ...(native.railJoint === true ? { railJoint: true as const } : {}),
  };
  const checks: PieceChecks = {
    id,
    railTopY: native.railTopY,
    connectors: native.checks.map((check, connector) => ({
      connector,
      marker: check.marker,
      derivation: derivationText(library, native.part, check.derivation),
      markerResidualLdu: check.markerResidualLdu,
      ...railChecks(check.rail, check.section),
    })),
    routes: native.routes.map(({ from, to, path }) => routeCheck(from, to, path)),
  };
  return { piece, checks };
}

function measuredReason(curve: NativeCurve | null, outcome: NativeOutcome): string {
  const { reason } = outcome;
  const turn = outcome.turn ?? 0;
  switch (reason.kind) {
    case "no-centre":
      return "no centre of curvature measured";
    case "radius-not-whole":
      return `its centreline radius ${curve?.centrelineRadiusLdu} LDU is no whole number of studs within 0.0005 LDU`;
    case "unstepped-turn":
      return `it turns ${(turn * DEGREES_PER_RADIAN).toFixed(4)}°, which is no 22.5° or 11.25° step`;
    case "needs-32":
      return `it turns ${(reason.halfSteps ?? 0) * 11.25}°, which needs N = 32 (ℤ[ζ₃₂]) track arithmetic`;
    case "no-rail-pair-at-entry":
      return "no rail pair at its entry end";
    case "no-rail-pair-across-entry":
      return "no rail pair across its entry";
    default:
      return measuredDerivation(curve, outcome);
  }
}

function measuredDerivation(curve: NativeCurve | null, outcome: NativeOutcome): string {
  const piece = outcome.piece;
  if (curve === null || piece === null) throw new Error("an offered curve has a measurement");
  const [entryOffset, exitOffset] = piece.faceOffsetsLdu;
  return `arc: radius ${outcome.radiusStuds} studs (centreline ${curve.centrelineRadiusLdu} LDU, the radius ${curve.mirroredRingPairs} pairs of its ${curve.rings} clean vertex rings mirror about), turn ${piece.exitTurn} step from the end faces' directions; not certified: its end faces lie ${entryOffset.toFixed(4)} and ${exitOffset.toFixed(4)} LDU inside the radial joint planes`;
}

function faceAcrossText(
  across: readonly [unknown, unknown] | null,
): readonly [ExactRationalText, ExactRationalText] | null {
  return across === null ? null : [rationalText(across[0]), rationalText(across[1])];
}

function endFaceReports(outcome: NativeOutcome): ReadonlyArray<MeasuredEndFaceReport> {
  const centrelineLdu = (outcome.radiusStuds ?? 0) * STUD_LDU;
  return (outcome.piece?.ends ?? []).map((end) => {
    const [inner, outer] = end.faceSpanLdu;
    const across = faceAcrossText(end.faceAcross);
    const span = `its end-face polygons reach ${inner} to ${outer} LDU from the centre along the face`;
    return {
      spanLdu: [inner, outer],
      across,
      reason:
        across === null
          ? `${span}, which don't identify to sixteenths within 0.0005 LDU of the ${centrelineLdu} LDU centreline`
          : `${span}: ${(inner - centrelineLdu).toFixed(6)} and ${(outer - centrelineLdu).toFixed(6)} LDU from the ${centrelineLdu} LDU centreline, identified to sixteenths within 0.0005 LDU`,
    };
  });
}

function measuredReport(
  source: MeasuredCurveSource,
  part: string,
  curve: NativeCurve | null,
  outcome: NativeOutcome,
  interlock: NativeCurveInterlock,
): MeasuredCurveReport {
  return {
    part,
    centreLdu: curve === null ? null : [curve.centre[0], curve.centre[1]],
    cleanRings: curve?.rings ?? 0,
    centrelineRadiusLdu: curve?.centrelineRadiusLdu ?? null,
    radiusStuds: outcome.radiusStuds,
    turnDegrees: outcome.turn === null ? null : outcome.turn * DEGREES_PER_RADIAN,
    endFaceOffsetsLdu:
      curve === null ? null : [curve.endFaceOffsetsLdu[0], curve.endFaceOffsetsLdu[1]],
    endFaces: endFaceReports(outcome),
    offered: outcome.piece !== null,
    reason: measuredReason(curve, outcome),
    system: vendorSystem(source, interlock),
  };
}

function measuredPiece(
  source: MeasuredCurveSource,
  part: string,
  curve: NativeCurve | null,
  outcome: NativeOutcome,
): { readonly piece: v.InferInput<typeof TrackPiece>; readonly checks: PieceChecks } | null {
  const native = outcome.piece;
  if (native === null) return null;
  const id = `${source.namespace}:${part}`;
  const derivation = measuredDerivation(curve, outcome);
  const piece: v.InferInput<typeof TrackPiece> = {
    id,
    part: id,
    title: `${source.vendor} Curve R${outcome.radiusStuds}`,
    kind: "curve",
    system: source.id,
    joinClass: "lego-train",
    status: "unverified",
    thirdParty: { source: source.id, vendor: source.vendor },
    connectors: native.ends.map((end) => {
      const across = faceAcrossText(end.faceAcross);
      return {
        coefficients: [...end.coefficients],
        heading: end.heading,
        status: "unverified" as const,
        residualLdu: end.residualLdu,
        railPart: railPartId(end.rail),
        railColor: end.rail.color,
        ...(end.rail.colorReason === undefined
          ? {}
          : { railColorReason: railColorReasonOf(end.rail.colorReason) }),
        ...(across === null
          ? {}
          : { endFace: { from: across[0], to: across[1], status: "unverified" as const } }),
      };
    }),
    routes: [
      {
        from: 0,
        to: 1,
        lengthLdu: native.path.lengthLdu,
        segments: native.path.segments.map(segment),
      },
    ],
    size: native.size,
    partFrame: partFrame(native.partFrame),
  };
  const checks: PieceChecks = {
    id,
    railTopY: native.railTopY,
    connectors: native.ends.map((end, connector) => ({
      connector,
      marker: RADIAL_JOINT,
      derivation: connector === 0 ? MEASURED_REFERENCE : derivation,
      markerResidualLdu: end.residualLdu,
      ...railChecks(end.rail, end.section),
    })),
    routes: [routeCheck(0, 1, native.path)],
  };
  return { piece, checks };
}

export function buildTrackCatalog(
  library: LdrawLibrary,
  parts: ReadonlyArray<string>,
  thirdParty: ReadonlyArray<MeasuredCurveSource> = [],
  contacts: ReadonlyArray<ContactColor> = [],
): TrackCatalogReport {
  const native = nativeTrack({
    op: "catalog",
    roots: rootsOf(library),
    parts,
    contactColors: contacts.map(({ code }) => code),
    curves: thirdParty.map((source) => ({
      id: source.id,
      namespace: source.namespace,
      roots: rootsOf(source.library),
      parts: source.parts,
    })),
  }) as NativeCatalog;
  rememberRailProfiles(library, parts, native.rails.map(railProfile));
  const built = native.pieces.map((piece) => officialPiece(library, piece));
  const measured = thirdParty.map((source, index) => {
    const curves = native.curves[index]?.parts ?? [];
    return {
      source: source.id,
      reports: curves.map(({ part, curve, outcome, interlock }) =>
        measuredReport(source, part, curve, outcome, interlock),
      ),
      offered: curves.flatMap(
        ({ part, curve, outcome }) => measuredPiece(source, part, curve, outcome) ?? [],
      ),
    };
  });
  const offered = measured.flatMap(({ offered: pieces }) => pieces);
  const pieces = [...built, ...offered].map(({ piece }) => piece);
  return {
    frame: "bundle +Y up (z = −z_LDraw); x → Re, z → Im; connector 0 at the origin facing −x",
    n: ZETA16_ORDER,
    pieces,
    checks: [...built, ...offered].map(({ checks }) => checks),
    systems: systemsReport(native.systems),
    interlock: interlockReport(native.interlock),
    contactColors: contacts.map(({ code }) => code),
    power: trackPowerReport(pieces, contacts),
    thirdParty: measured.map(({ source, reports }) => ({ source, curves: reports })),
  };
}
