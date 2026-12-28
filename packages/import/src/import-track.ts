import {
  CUSTOM_PART_NAMESPACE,
  TrackPiece,
  type ImportedTrackPart,
  type PlanOutline,
  type RollingSurface,
} from "@brr/schema/bundle";
import type { ImportTrackContext } from "@brr/catalog";
import { TrackGeometryResults } from "@brr/schema/compiler-replies";
import { decode, decodedOrThrow } from "@brr/schema/decode";

export type ImportTrackInputs = ImportTrackContext;

export interface PoolWheelset {
  readonly surfaces: ReadonlyArray<RollingSurface>;
  readonly wheelset: number;
}

type ImportedTrackRow = ImportedTrackPart & { readonly partId: string };

export interface PlacedTrackPart {
  readonly partId: string;
  readonly catalogPart: string;
  readonly matrix: Float64Array;
}

export interface PairedRails {
  readonly catalogPart: string;
  readonly matrix: Float64Array;
  readonly rails?: readonly [number, number];
}

export interface DerivedTrackPiece extends TrackPiece {
  readonly outline?: PlanOutline;
}

export interface ImportedTrack {
  readonly parts: ReadonlyArray<ImportedTrackRow>;
  readonly pieces: ReadonlyArray<DerivedTrackPiece>;
  readonly placed: ReadonlyArray<PlacedTrackPart>;
  readonly paired?: ReadonlyArray<PairedRails>;
}

export const NO_IMPORTED_TRACK: ImportedTrack = { parts: [], pieces: [], placed: [] };

export type TrackPartOutcome = "derived" | "placed" | "none";

export interface TrackPartReport {
  readonly partId: string;
  readonly name: string;
  readonly outcome: TrackPartOutcome;
  readonly kind: string | null;
  readonly system: string | null;
  readonly placed: ReadonlyArray<string>;
  readonly unreadable: string | null;
  readonly refusal: string | null;
  readonly gate: ReadonlyArray<string | null>;
}

const LDRAW_NAMESPACE = "ldraw:";
const CUSTOM_ID_PREFIX = new RegExp(`^${CUSTOM_PART_NAMESPACE}[0-9a-f]{12}/`, "u");
const PART_EXTENSION = ".dat";
const JOIN_CLASS = "lego-train";

export function libraryReference(partId: string): string {
  return partId.startsWith(LDRAW_NAMESPACE) ? partId.slice(LDRAW_NAMESPACE.length) : partId;
}

export function withoutExtension(reference: string): string {
  return reference.toLowerCase().endsWith(PART_EXTENSION)
    ? reference.slice(0, -PART_EXTENSION.length)
    : reference;
}

function ridden(row: ImportedTrackPart): boolean {
  return (row.gate ?? []).some((end) => end.riders.length > 0);
}

function systemOf(row: ImportedTrackPart, partIds: ReadonlyMap<string, string>): string | null {
  const system = row.system;
  if (system === undefined) return null;
  if ("catalog" in system) return system.catalog;
  return system.own === null ? null : (partIds.get(system.own) ?? null);
}

function measuredAtImport(partId: string): string {
  return `measured at import from ${partId}, the user's own part, from its own end-face polygons`;
}

function derivedPiece(row: ImportedTrackRow, system: string): DerivedTrackPiece | null {
  const wire = row.piece;
  if (wire === undefined) return null;
  const piece = decodedOrThrow(
    decode(TrackPiece, {
      id: row.partId,
      part: row.partId,
      title: wire.title,
      kind: wire.kind,
      system,
      joinClass: JOIN_CLASS,
      status: wire.status,
      connectors: wire.connectors.map(({ endFace, ...connector }) =>
        endFace === undefined
          ? connector
          : { ...connector, endFace: { ...endFace, provenance: measuredAtImport(row.partId) } },
      ),
      routes: wire.routes,
      size: wire.size,
      partFrame: wire.partFrame,
      ...(wire.connectors.every((connector) => connector.railPart !== null)
        ? { railTopY: wire.railTopY }
        : {}),
    }),
    `${row.partId} derived at import`,
  );
  if (wire.outline === undefined) return piece;
  return { ...piece, outline: wire.outline };
}

export function importedTrack(
  result: unknown,
  candidates: ReadonlyMap<string, string>,
): ImportedTrack {
  const rows = decodedOrThrow(
    decode(TrackGeometryResults["import-pieces"], result),
    "imported track",
  );
  const parts: ImportedTrackRow[] = rows.map((row) => {
    const partId = candidates.get(row.part);
    if (partId === undefined) throw new Error(`the import asked for no part ${row.part}`);
    return { ...row, partId };
  });
  const pieces: DerivedTrackPiece[] = [];
  const placed: PlacedTrackPart[] = [];
  for (const row of parts) {
    const system = systemOf(row, candidates);
    const piece = ridden(row) && system !== null ? derivedPiece(row, system) : null;
    if (piece !== null) {
      pieces.push(piece);
      continue;
    }
    for (const sub of row.placed ?? []) {
      placed.push({
        partId: row.partId,
        catalogPart:
          candidates.get(sub.part) ??
          (sub.part.startsWith(LDRAW_NAMESPACE) ? sub.part : `${LDRAW_NAMESPACE}${sub.part}`),
        matrix: Float64Array.from(sub.matrix, Number),
      });
    }
  }
  return { parts, pieces, placed };
}

function ownFileName(partId: string): string {
  return partId.replace(CUSTOM_ID_PREFIX, "");
}

function outcomeOf(row: ImportedTrackRow, track: ImportedTrack): TrackPartOutcome {
  if (track.pieces.some((piece) => piece.part === row.partId)) return "derived";
  return track.placed.some((sub) => sub.partId === row.partId) ? "placed" : "none";
}

export function placedLibraryReport(
  partIds: ReadonlyArray<string>,
  inputs: ImportTrackInputs | null,
): ReadonlyArray<TrackPartReport> {
  const used = new Set(partIds);
  return (inputs?.placedBy ?? [])
    .filter(({ part }) => used.has(part))
    .map(({ part, pieces }) => ({
      partId: part,
      name: part,
      outcome: "placed",
      kind: null,
      system: null,
      placed: pieces.map((piece) => piece.part),
      unreadable: null,
      refusal: null,
      gate: [],
    }));
}

export function trackReport(
  track: ImportedTrack,
  withoutReservedPaths: (text: string) => string,
): ReadonlyArray<TrackPartReport> {
  const reason = (text: string | undefined) =>
    text === undefined ? null : withoutReservedPaths(text);
  const placedName = (part: string) => {
    const own = withoutReservedPaths(part);
    return own === part ? `${LDRAW_NAMESPACE}${part}` : own;
  };
  return track.parts
    .filter(
      (row) =>
        row.unreadable !== undefined ||
        row.refusal !== undefined ||
        (row.faceEnds ?? 0) > 0 ||
        (row.measuredEnds ?? 0) > 0 ||
        (row.placed ?? []).length > 0,
    )
    .map((row) => {
      const piece = track.pieces.find((derived) => derived.part === row.partId);
      return {
        partId: row.partId,
        name: ownFileName(row.partId),
        outcome: outcomeOf(row, track),
        kind: row.piece?.kind ?? null,
        system: piece ? ownFileName(piece.system) : null,
        placed: (row.placed ?? []).map((sub) => placedName(sub.part)),
        unreadable: reason(row.unreadable),
        refusal: reason(row.refusal),
        gate: (row.gate ?? []).map((end) => end.reason),
      };
    });
}

export function pairedRailsOf(
  result: unknown,
  model: string,
  [seatX, seatZ]: readonly [number, number],
): ReadonlyArray<PairedRails> {
  const rows = decodedOrThrow(decode(TrackGeometryResults["import-pieces"], result), "loose rails");
  const placed = rows.find((entry) => entry.part === model)?.placed ?? [];
  return placed.map((sub) => {
    const matrix = Float64Array.from(sub.matrix, Number);
    matrix[3] = (matrix[3] ?? 0) + seatX;
    matrix[11] = (matrix[11] ?? 0) + seatZ;
    return {
      catalogPart: `${LDRAW_NAMESPACE}${sub.part}`,
      matrix,
      ...(sub.rails === undefined ? {} : { rails: sub.rails }),
    };
  });
}
