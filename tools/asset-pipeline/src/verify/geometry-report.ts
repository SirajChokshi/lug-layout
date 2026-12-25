import { TablePlane, type TrackEnd } from "@brr/schema/bundle";
import type { LdrawLibrary } from "../ldraw/library.ts";
import { IDENTIFICATION_ACCEPTED_DEVIATION_LDU, SIXTEENTHS_PER_LDU, ZETA16_ORDER } from "@brr/math";
import { measureRailProfile } from "../track/rail-profile.ts";
import type { TrackCatalogReport } from "../track/track-catalog.ts";
import { bundlePartId } from "../track/track-catalog.ts";
import * as v from "valibot";
import {
  composeDivergingWithCurve,
  crossCheckLdcadTrackSnaps,
  hasLdcadTrackSnaps,
  measureBaseplate,
  measureFlexBend,
  measureMarkingBands,
  measureRecessedPlate,
  measureStudZones,
  reportTrackEnds,
  type TrackEndReport,
} from "./geometry.ts";

interface GeometryLibraries {
  readonly official: LdrawLibrary;
  readonly shadow: LdrawLibrary;
}

type CatalogPiece = TrackCatalogReport["pieces"][number];

const CERTIFIED = "certified";
const ENTRY_HEADING_STEPS = ZETA16_ORDER / 2;
const STRAIGHT_HEADING_STEPS = 0;
const BASEPLATES = ["3811", "3857", "3867", "4186", "782", "44336", "2358", "610", "606", "30225b"];
const ROAD_STUD_ZONES = ["44336", "44341", "44342", "44343", "2358", "610", "606", "30225b"];
const ROAD_MARKINGS = ["44336p01", "44336p04"];
const RECESSED_ROAD_PLATES = ["69958", "71772", "71772p01"];
const FLEX = ["64022c01", "64022c02"];
const FLEX_MOVING_HALF = "88493.dat";

function composeSwitchWithCurve(
  switchPart: TrackEndReport | undefined,
  curve: TrackEndReport | undefined,
) {
  return composeDivergingWithCurve(turningEnd(switchPart), turningEnd(curve), [
    switchPart?.part ?? "",
    curve?.part ?? "",
  ]);
}

function turningEnd(report: TrackEndReport | undefined): TrackEnd {
  const end = report?.relative.find(
    (candidate) =>
      candidate.headingSteps !== ENTRY_HEADING_STEPS &&
      candidate.headingSteps !== STRAIGHT_HEADING_STEPS,
  );
  if (end === undefined) throw new Error(`no turning end on ${report?.part ?? "missing part"}`);
  return end;
}

function tightestCurveLdu(pieces: ReadonlyArray<CatalogPiece>, railPart: string): number | null {
  const radii = pieces
    .filter(
      (piece) =>
        piece.status === CERTIFIED &&
        piece.thirdParty === undefined &&
        piece.connectors.some((connector) => connector.railPart === railPart),
    )
    .flatMap((piece) => piece.routes.flatMap((route) => route.segments))
    .flatMap((segment) => (segment.kind === "arc" ? [segment.radiusLdu] : []));
  return radii.length === 0 ? null : identifiedLdu(Math.min(...radii));
}

function identifiedLdu(measured: number): number {
  const identified = Math.round(measured * SIXTEENTHS_PER_LDU) / SIXTEENTHS_PER_LDU;
  return Math.abs(measured - identified) <= IDENTIFICATION_ACCEPTED_DEVIATION_LDU
    ? identified
    : measured;
}

function certified(
  pieces: ReadonlyArray<CatalogPiece>,
  kind: CatalogPiece["kind"],
): ReadonlyArray<CatalogPiece> {
  return pieces.filter((piece) => piece.kind === kind && piece.status === CERTIFIED);
}

function switchesWithTheirCurves(
  pieces: ReadonlyArray<CatalogPiece>,
): ReadonlyArray<readonly [string, string]> {
  const curves = certified(pieces, "curve");
  return certified(pieces, "switch").flatMap((switchPiece) =>
    curves
      .filter((curve) => curve.system === switchPiece.system)
      .map((curve) => [switchPiece.part, curve.part] as const),
  );
}

export const DerivedTablePlane = v.object({
  ...TablePlane.entries,
  derivation: v.string(),
  parts: v.pipe(v.array(v.string()), v.minLength(1)),
});
export type DerivedTablePlane = v.InferOutput<typeof DerivedTablePlane>;

export function buildGeometryReport(
  libraries: GeometryLibraries,
  topStudPrimitives: ReadonlyArray<string>,
  trackParts: ReadonlyArray<string>,
  catalog: TrackCatalogReport,
  tablePlane: DerivedTablePlane,
) {
  const trackEnds = new Map(
    trackParts.map((part) => [part, reportTrackEnds(libraries.official, part)]),
  );
  const byPiece = new Map<string, TrackEndReport | undefined>(
    trackParts.map((part) => [bundlePartId(part), trackEnds.get(part)]),
  );
  const baseplates = BASEPLATES.map((part) => measureBaseplate(libraries.official, part));
  return {
    trackEnds: [...trackEnds.values()],
    ldcadTrackSnapCrossCheck: trackParts
      .filter((part) => hasLdcadTrackSnaps(libraries.official, libraries.shadow, part))
      .map((part) =>
        crossCheckLdcadTrackSnaps(
          libraries.official,
          libraries.shadow,
          part,
          trackEnds.get(part)?.ends ?? [],
        ),
      ),
    switchThenReverseCurve: switchesWithTheirCurves(catalog.pieces).map(([switchPiece, curve]) =>
      composeSwitchWithCurve(byPiece.get(switchPiece), byPiece.get(curve)),
    ),
    rails: trackParts.flatMap((part) => {
      const profile = measureRailProfile(libraries.official, part);
      if (profile === null) return [];
      return [
        { ...profile, tightestCurveLdu: tightestCurveLdu(catalog.pieces, bundlePartId(part)) },
      ];
    }),
    baseplates,
    tablePlane,
    roadStudZones: ROAD_STUD_ZONES.map((part) =>
      measureStudZones(libraries.official, part, topStudPrimitives),
    ),
    roadMarkings: ROAD_MARKINGS.map((part) => ({
      part,
      markingBandsByColor: measureMarkingBands(libraries.official, part),
    })),
    recessedRoadPlates: RECESSED_ROAD_PLATES.map((part) =>
      measureRecessedPlate(libraries.official, part, topStudPrimitives),
    ),
    flex: FLEX.map((part) => measureFlexBend(libraries.official, part, FLEX_MOVING_HALF)),
  };
}
