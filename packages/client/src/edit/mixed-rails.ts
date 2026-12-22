import {
  RAIL_HEAD_CONTACT,
  RAIL_HEAD_PLAIN,
  RAIL_HEAD_UNREAD,
  RAILS_MIXED,
  type KernelEndRail,
  type LayoutKernel,
} from "@brr/domain";
import type { CompilerVehicles, TrackPiece } from "@brr/schema/bundle";

const NO_RAIL = -1;

interface NamedRailMeeting {
  readonly piece: string;
  readonly part: string;
  readonly run: string;
  readonly pieceRailsLdu: string | null;
  readonly runRailsLdu: string | null;
}

export function mixedRailText({
  piece,
  part,
  run,
  pieceRailsLdu,
  runRailsLdu,
}: NamedRailMeeting): string {
  const rails =
    pieceRailsLdu === null || runRailsLdu === null || pieceRailsLdu === runRailsLdu
      ? ""
      : ` (rails ${pieceRailsLdu} vs ${runRailsLdu} LDU wide)`;
  if (part !== "") return `Mixed track systems: ${piece} ${part} in a ${run} run${rails}`;
  const meeting = piece === run ? `two kinds of ${piece} track meet` : `${piece} meets ${run}`;
  return `Mixed track systems: ${meeting}${rails}`;
}

function headOf(
  color: number | null | undefined,
  contactColors: ReadonlySet<number>,
): KernelEndRail["head"] {
  if (color === undefined || color === null) return RAIL_HEAD_UNREAD;
  return contactColors.has(color) ? RAIL_HEAD_CONTACT : RAIL_HEAD_PLAIN;
}

export class MixedRails {
  constructor(
    private readonly meetings: Uint8Array,
    private readonly count: number,
    private readonly byPiece: ReadonlyArray<Int32Array>,
  ) {}

  static of(
    kernel: LayoutKernel,
    pieces: ReadonlyArray<TrackPiece>,
    railHeads: CompilerVehicles["railHeads"],
    contactColors: ReadonlySet<number>,
  ): MixedRails {
    const bands = new Map(railHeads.map((heads) => [heads.railPart, heads]));
    const rails: KernelEndRail[] = [];
    const known = new Map<string, number>();
    const byPiece = pieces.map((piece) =>
      Int32Array.from(piece.connectors, ({ railPart, railColor }) => {
        const band = railPart ? bands.get(railPart) : undefined;
        const rail: KernelEndRail = {
          inner: band?.inner ?? null,
          outer: band?.outer ?? null,
          head: headOf(railColor, contactColors),
        };
        const key = `${rail.inner ?? ""}\n${rail.outer ?? ""}\n${rail.head}`;
        let at = known.get(key);
        if (at === undefined) {
          at = rails.length;
          rails.push(rail);
          known.set(key, at);
        }
        return at;
      }),
    );
    return new MixedRails(kernel.trackRailMeetings(rails), rails.length, byPiece);
  }

  mixed(firstPiece: number, firstEnd: number, secondPiece: number, secondEnd: number): boolean {
    const first = this.byPiece[firstPiece]?.[firstEnd] ?? NO_RAIL;
    const second = this.byPiece[secondPiece]?.[secondEnd] ?? NO_RAIL;
    if (first === NO_RAIL || second === NO_RAIL) return false;
    return this.meetings[first * this.count + second] === RAILS_MIXED;
  }
}
