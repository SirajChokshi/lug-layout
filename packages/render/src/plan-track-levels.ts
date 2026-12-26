import { PLATE_LDU } from "@brr/math";

export const RAISED_TRACK_MIN_LDU = PLATE_LDU / 2;
export const GROUND_CENTRELINE_SRGB = 0xd96c1f;

const FILL_STOPS_SRGB = [0xd3efe9, 0xcad8f6, 0xd8c6f0] as const;
const INK_STOPS_SRGB = [0x14736c, 0x2a50b0, 0x5e2a9c] as const;
const INK_WIDTH_LOW_PX = 3;
const INK_WIDTH_HIGH_PX = 5;
const CHANNEL_SHIFTS = [16, 8, 0] as const;
const CHANNEL_MASK = 0xff;

export interface TrackLevelTone {
  readonly fillSrgb: number;
  readonly inkSrgb: number;
  readonly inkWidthPx: number;
}

function between(stops: ReadonlyArray<number>, t: number): number {
  const scaled = Math.min(Math.max(t, 0), 1) * (stops.length - 1);
  const low = Math.min(Math.floor(scaled), stops.length - 2);
  const along = scaled - low;
  const from = stops[low] ?? 0;
  const to = stops[low + 1] ?? from;
  let srgb = 0;
  for (const shift of CHANNEL_SHIFTS) {
    const a = (from >> shift) & CHANNEL_MASK;
    const b = (to >> shift) & CHANNEL_MASK;
    srgb |= Math.round(a + (b - a) * along) << shift;
  }
  return srgb;
}

function toneAt(t: number): TrackLevelTone {
  return {
    fillSrgb: between(FILL_STOPS_SRGB, t),
    inkSrgb: between(INK_STOPS_SRGB, t),
    inkWidthPx: INK_WIDTH_LOW_PX + (INK_WIDTH_HIGH_PX - INK_WIDTH_LOW_PX) * t,
  };
}

export function trackLevelTone(rank: number, count: number): TrackLevelTone {
  return toneAt(count === 0 ? 1 : (rank + 1) / count);
}

export function trackRampFootTone(): TrackLevelTone {
  return toneAt(0);
}

export const EVERY_LEVEL_FROM = Number.NEGATIVE_INFINITY;
export const EVERY_LEVEL_TO = Number.POSITIVE_INFINITY;
export const DIMMED_LEVEL_OPACITY = 0.3;

export class LevelBand {
  fromLdu = EVERY_LEVEL_FROM;
  toLdu = EVERY_LEVEL_TO;

  get active(): boolean {
    return this.fromLdu !== EVERY_LEVEL_FROM || this.toLdu !== EVERY_LEVEL_TO;
  }

  set(fromLdu: number, toLdu: number): boolean {
    if (fromLdu === this.fromLdu && toLdu === this.toLdu) return false;
    this.fromLdu = fromLdu;
    this.toLdu = toLdu;
    return true;
  }

  holds(bottomLdu: number): boolean {
    const lifted = bottomLdu + RAISED_TRACK_MIN_LDU;
    return lifted >= this.fromLdu && lifted < this.toLdu;
  }
}

export function srgbHex(srgb: number): string {
  return `#${srgb.toString(16).padStart(6, "0")}`;
}
