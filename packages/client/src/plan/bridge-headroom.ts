import { PLATE_LDU } from "@brr/math";
import { heightText } from "../edit/size-labels.ts";
import type { PlacementKey, RoadPlacement } from "@brr/domain";
import type { HeadroomSpans } from "../edit/track-drawing.ts";
import type { TallestTrain } from "../trains/tallest-train.ts";

export interface HeadroomOwner {
  readonly kind: "track" | "model";
  readonly id: number;
}

export interface HeadroomUnder {
  readonly owner: HeadroomOwner;
  readonly kind: "track" | "road";
  readonly gapLdu: number;
  readonly unverified: boolean;
}

export interface HeadroomSection {
  readonly owner: HeadroomOwner;
  readonly under: ReadonlyArray<HeadroomUnder>;
  readonly groundGapLdu: number;
  readonly unverified: boolean;
}

export interface HeadroomReport {
  readonly train: TallestTrain | null;
  readonly sections: ReadonlyArray<HeadroomSection>;
  readonly pending: boolean;
}

export interface HeadroomRow {
  readonly placements: ReadonlyArray<PlacementKey>;
  readonly text: string;
  readonly low: boolean;
  readonly crossing: boolean;
}

export interface HeadroomView {
  readonly summary: string;
  readonly notes: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<HeadroomRow>;
}

export const NO_HEADROOM: HeadroomReport = { train: null, sections: [], pending: false };

export function headroomInput(
  spans: HeadroomSpans,
  roads: ReadonlyArray<RoadPlacement>,
): Float64Array {
  const out: number[] = [0, 0, roads.length];
  let upper = 0;
  let lower = 0;
  for (const p of spans.raised) {
    const outline = spans.outlines[p];
    if (!outline) continue;
    out.push(p, spans.bottom[p] ?? 0, 0, 0, 0, outline.length / 2);
    for (const value of outline) out.push(value);
    upper++;
  }
  spans.outlines.forEach((outline, p) => {
    if (!outline) return;
    out.push(
      p,
      spans.bottom[p] ?? 0,
      spans.top[p] ?? 0,
      spans.railTop[p] ?? 0,
      0,
      outline.length / 2,
    );
    for (const value of outline) out.push(value);
    lower++;
  });
  roads.forEach((road, index) => {
    const s = road.surface;
    out.push(-1 - index, road.x, road.z, road.rot, s.minX, s.minZ, s.columns, s.rows, road.yLdu);
    for (let i = 0; i < s.columns * s.rows; i++) {
      out.push(s.topSixteenths[i] ?? 0, s.road[i] ?? 0);
    }
  });
  out[0] = upper;
  out[1] = lower;
  return Float64Array.from(out);
}

export interface NamedHeadroomPlace {
  readonly key: PlacementKey;
  readonly label: string;
  readonly inside: boolean;
}

export function headroomView(
  report: HeadroomReport,
  place: (owner: HeadroomOwner) => NamedHeadroomPlace | null,
): HeadroomView | null {
  const { train } = report;
  const rows: HeadroomRow[] = [];
  let roads = false;
  for (const section of report.sections) {
    const upper = place(section.owner);
    if (!upper?.inside) continue;
    if (section.under.length === 0) {
      rows.push({
        placements: [upper.key],
        text: `${upper.label} over open ground: ${heightText(section.groundGapLdu)} above ground level${section.unverified ? " · unverified track or ramp" : ""}`,
        low: false,
        crossing: false,
      });
      continue;
    }
    for (const under of section.under) {
      const lower = place(under.owner);
      if (!lower) continue;
      const road = under.kind === "road";
      roads ||= road;
      const unverified = section.unverified || (!road && under.unverified);
      rows.push({
        placements: [upper.key, lower.key],
        text: `${upper.label} over ${road ? "road " : ""}${lower.label}: ${heightText(under.gapLdu)} clear${verdictText(under.gapLdu, train)}${unverified ? " · unverified track or ramp" : ""}`,
        low: train !== null && under.gapLdu < train.heightLdu,
        crossing: true,
      });
    }
  }
  if (rows.length === 0) return null;
  const notes: string[] = [];
  if (train?.unverified && train.unverified.length > 0) {
    notes.push(`Unverified train data: ${train.unverified.join(", ")}.`);
  }
  if (roads) {
    notes.push(
      "Unverified for road traffic: the catalog has no road vehicle heights, so roads are compared with the same train height.",
    );
  }
  const name = train ? (train.label ?? train.model) : "";
  const summary = report.pending
    ? "Checking the space under raised track…"
    : train
      ? `Checked before placing trains against ${name}, the tallest train in the catalog and your imports: needs ${heightText(train.heightLdu)}.`
      : "Measuring the trains in the catalog and your imports…";
  return { summary, notes, rows: rows.toSorted((a, b) => Number(b.low) - Number(a.low)) };
}

function verdictText(gapLdu: number, train: TallestTrain | null): string {
  if (!train) return "";
  if (gapLdu >= train.heightLdu) return " · enough room";
  const raise = Math.ceil((train.heightLdu - gapLdu) / PLATE_LDU);
  return ` · too low, raise by ${raise} ${raise === 1 ? "plate" : "plates"}`;
}
