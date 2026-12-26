import { RAILS_BAND_ONLY, RAILS_MIXED, type KernelEndRail } from "@brr/domain";
import type { CompilerVehicles, RailRides, TrackPiece } from "@brr/schema/bundle";
import type { LayoutTrackEngine } from "../layout/layout-link.ts";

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
  const rails =
    pieceRailsLdu === null || runRailsLdu === null
      ? ""
      : ` (rails ${pieceRailsLdu} vs ${runRailsLdu} LDU wide)`;
  const note =
    part !== ""
      ? `${piece} ${part} in a ${run} run${rails}`
      : `${piece === run ? `two kinds of ${piece} track meet` : `${piece} meets ${run}`}${rails}`;
  return mixedSystems ? `Mixed track systems: ${note}` : note;
}

export class MixedRails {
  constructor(
    private readonly meetings: Uint8Array,
    private readonly count: number,
    private readonly byPiece: ReadonlyArray<Int32Array>,
  ) {}

  static of(
    engine: Pick<LayoutTrackEngine, "trackRailMeetings">,
    pieces: ReadonlyArray<TrackPiece>,
    railHeads: CompilerVehicles["railHeads"],
    railRides: ReadonlyArray<RailRides>,
  ): MixedRails {
    const bands = new Map(railHeads.map((heads) => [heads.railPart, heads]));
    const rides = new Map(
      railRides.map((ride) => [ride.railPart, [...new Set(ride.ends.flat())].toSorted()]),
    );
    const rails: KernelEndRail[] = [];
    const known = new Map<string, number>();
    const byPiece = pieces.map((piece) =>
      Int32Array.from(piece.connectors, ({ railPart }) => {
        const band = railPart ? bands.get(railPart) : undefined;
        const ridden = band && railPart ? rides.get(railPart) : undefined;
        const riders = ridden && ridden.length > 0 ? ridden : null;
        const rail: KernelEndRail = {
          inner: band?.inner ?? null,
          outer: band?.outer ?? null,
          riders,
        };
        const key = `${rail.inner ?? ""}\n${rail.outer ?? ""}\n${riders?.join(",") ?? ""}`;
        let at = known.get(key);
        if (at === undefined) {
          at = rails.length;
          rails.push(rail);
          known.set(key, at);
        }
        return at;
      }),
    );
    return new MixedRails(engine.trackRailMeetings(rails), rails.length, byPiece);
  }

  differs(firstPiece: number, firstEnd: number, secondPiece: number, secondEnd: number): boolean {
    const meeting = this.meeting(firstPiece, firstEnd, secondPiece, secondEnd);
    return meeting === RAILS_MIXED || meeting === RAILS_BAND_ONLY;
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
