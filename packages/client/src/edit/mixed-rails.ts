import {
  RAIL_HEAD_CONTACT,
  RAIL_HEAD_PLAIN,
  RAIL_HEAD_UNREAD,
  RAILS_BAND_ONLY,
  RAILS_MIXED,
  type KernelEndRail,
  type LayoutKernel,
} from "@brr/domain";
import type { CompilerVehicles, RailRides, TrackPiece } from "@brr/schema/bundle";

const NO_RAIL = -1;

interface NamedRailMeeting {
  readonly piece: string;
  readonly part: string;
  readonly run: string;
  readonly pieceRailsLdu: string | null;
  readonly runRailsLdu: string | null;
  readonly mixedSystems: boolean;
}

export function mixedRailText({
  piece,
  part,
  run,
  pieceRailsLdu,
  runRailsLdu,
  mixedSystems,
}: NamedRailMeeting): string {
  if (!mixedSystems) {
    const widths =
      pieceRailsLdu === null || runRailsLdu === null
        ? ""
        : ` (rails ${pieceRailsLdu} vs ${runRailsLdu} LDU wide)`;
    return `${piece} ${part} in a ${run} run${widths}`;
  }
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
    railRides: ReadonlyArray<RailRides>,
  ): MixedRails {
    const bands = new Map(railHeads.map((heads) => [heads.railPart, heads]));
    const rides = new Map(
      railRides.map((ride) => [ride.railPart, [...new Set(ride.ends.flat())].toSorted()]),
    );
    const rails: KernelEndRail[] = [];
    const known = new Map<string, number>();
    const byPiece = pieces.map((piece) =>
      Int32Array.from(piece.connectors, ({ railPart, railColor }) => {
        const band = railPart ? bands.get(railPart) : undefined;
        const ridden = band && railPart ? rides.get(railPart) : undefined;
        const riders = ridden && ridden.length > 0 ? ridden : null;
        const rail: KernelEndRail = {
          inner: band?.inner ?? null,
          outer: band?.outer ?? null,
          head: headOf(railColor, contactColors),
          riders,
        };
        const key = `${rail.inner ?? ""}\n${rail.outer ?? ""}\n${rail.head}\n${riders?.join(",") ?? ""}`;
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
    return this.meeting(firstPiece, firstEnd, secondPiece, secondEnd) === RAILS_MIXED;
  }

  bandOnly(firstPiece: number, secondPiece: number): boolean {
    const first = this.byPiece[firstPiece]?.[0] ?? NO_RAIL;
    const second = this.byPiece[secondPiece]?.[0] ?? NO_RAIL;
    if (first === NO_RAIL || second === NO_RAIL) return false;
    return this.meetings[first * this.count + second] === RAILS_BAND_ONLY;
  }

  private meeting(firstPiece: number, firstEnd: number, secondPiece: number, secondEnd: number) {
    const first = this.byPiece[firstPiece]?.[firstEnd] ?? NO_RAIL;
    const second = this.byPiece[secondPiece]?.[secondEnd] ?? NO_RAIL;
    if (first === NO_RAIL || second === NO_RAIL) return undefined;
    return this.meetings[first * this.count + second];
  }
}
