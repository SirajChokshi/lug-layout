import { pieceRails, RAILS_POWERED, RAILS_UNPOWERED } from "@brr/domain/track-power";
import type { TrackPiece } from "@brr/schema/bundle";
import type * as v from "valibot";
import { ldconfigColors } from "../ldraw/ldconfig-colors.ts";

const ELECTRIC_CONTACT = "Electric_Contact_";

export const POWER_RULE =
  "Decided Dec 1: an end's rails carry power when the colour its rail heads are drawn in on its end face is one the pinned LDConfig.ldr names an electric contact (Electric_Contact_*); a piece is powered when every end with a rail colour has a contact colour, unpowered when none has, and neither when no end has one or they disagree. Reason: power is read from the part's own geometry, as the real-world compatibility rule requires, and LDConfig.ldr is the pinned source that names contact colours. Not taken: a list of powered part numbers, systems or kinds. Decided Dec 7: when the top of an end face holds several colours, the one contact colour among them is the end's rail colour, and with no single contact colour there the end is unmeasured, its colours given as the reason. Reason: a conductor strip at the top of the face beside the running rails carries the power. Not taken: reading such a face as unknown with no reason.";

export interface ContactColor {
  readonly code: number;
  readonly name: string;
}

export type PieceRails = "powered" | "unpowered" | "neither";

export interface UnmeasuredEnd {
  readonly connector: number;
  readonly colors: ReadonlyArray<number | null>;
}

export interface TrackPowerReport {
  readonly rule: string;
  readonly contactColors: ReadonlyArray<ContactColor>;
  readonly pieces: ReadonlyArray<{
    readonly id: string;
    readonly railColors: ReadonlyArray<number | null>;
    readonly rails: PieceRails;
    readonly unmeasured?: ReadonlyArray<UnmeasuredEnd>;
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
    pieces: pieces.map((piece) => {
      const unmeasured = piece.connectors.flatMap(({ railColorReason }, connector) =>
        railColorReason === undefined ? [] : [{ connector, colors: railColorReason.colors }],
      );
      return {
        id: piece.id,
        railColors: piece.connectors.map(({ railColor }) => railColor ?? null),
        rails: railsOf(pieceRails(piece.connectors, codes)),
        ...(unmeasured.length === 0 ? {} : { unmeasured }),
      };
    }),
  };
}
