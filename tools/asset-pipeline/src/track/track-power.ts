import { pieceRails, RAILS_POWERED, RAILS_UNPOWERED } from "@brr/domain/track-power";
import type { TrackPiece } from "@brr/schema/bundle";
import type * as v from "valibot";
import { ldconfigColors } from "../ldraw/ldconfig-colors.ts";

const ELECTRIC_CONTACT = "Electric_Contact_";

export const POWER_RULE =
  "an end's rails carry power when the colour its rail heads are drawn in on its end face is one the pinned LDConfig.ldr names an electric contact (Electric_Contact_*); a piece is powered when every end with a rail colour has a contact colour, unpowered when none has, and neither when no end has one or they disagree (coordinator decision, Dec 1, pending owner review)";

export interface ContactColor {
  readonly code: number;
  readonly name: string;
}

export type PieceRails = "powered" | "unpowered" | "neither";

export interface TrackPowerReport {
  readonly rule: string;
  readonly contactColors: ReadonlyArray<ContactColor>;
  readonly pieces: ReadonlyArray<{
    readonly id: string;
    readonly railColors: ReadonlyArray<number | null>;
    readonly rails: PieceRails;
  }>;
}

export function contactColorsOf(ldconfig: string): ReadonlyArray<ContactColor> {
  return ldconfigColors(ldconfig)
    .filter(({ name }) => name.startsWith(ELECTRIC_CONTACT))
    .map(({ code, name }) => ({ code, name }));
}

function railsOf(rails: number): PieceRails {
  if (rails === RAILS_POWERED) return "powered";
  return rails === RAILS_UNPOWERED ? "unpowered" : "neither";
}

export function trackPowerReport(
  pieces: ReadonlyArray<v.InferInput<typeof TrackPiece>>,
  contacts: ReadonlyArray<ContactColor>,
): TrackPowerReport {
  const codes = new Set(contacts.map(({ code }) => code));
  return {
    rule: POWER_RULE,
    contactColors: contacts,
    pieces: pieces.map((piece) => ({
      id: piece.id,
      railColors: piece.connectors.map(({ railColor }) => railColor ?? null),
      rails: railsOf(pieceRails(piece.connectors, codes)),
    })),
  };
}
