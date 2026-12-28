import { formatExactDecimal, parseExactDecimal, subtractExactDecimal } from "@brr/math";
import type { CompilerVehicles, TrackPiece } from "@brr/schema/bundle";

export interface RailHeadSource {
  readonly compiler?: { readonly vehicles?: CompilerVehicles | undefined } | null | undefined;
}

export function railHeadWidths(
  railHeads: CompilerVehicles["railHeads"],
): ReadonlyMap<string, string> {
  return new Map(
    railHeads.map(({ railPart, inner, outer }) => [
      railPart,
      formatExactDecimal(subtractExactDecimal(parseExactDecimal(outer), parseExactDecimal(inner))),
    ]),
  );
}

export function railPartAt(piece: TrackPiece, end: number): string | null {
  return piece.connectors[end]?.railPart ?? null;
}

export function railPartOf(piece: TrackPiece): string | null {
  return piece.connectors.find((connector) => connector.railPart)?.railPart ?? null;
}
