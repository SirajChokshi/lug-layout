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
  readonly uncertain?: boolean;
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
  readonly pending?: boolean;
  readonly pendingOwners?: ReadonlyArray<HeadroomOwner>;
  readonly missing?: ReadonlyArray<HeadroomOwner>;
  readonly unidentified?: ReadonlyArray<HeadroomOwner>;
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

export const NO_HEADROOM: HeadroomReport = { train: null, sections: [] };

export function headroomInput(
  spans: HeadroomSpans,
  roads: ReadonlyArray<RoadPlacement>,
): Float64Array {
  let size = 3;
  for (let k = 0; k < spans.raised.length; k++) {
    const outline = spans.outlines[spans.raised[k] ?? -1];
    if (outline) size += 6 + outline.length;
  }
  for (let p = 0; p < spans.outlines.length; p++) {
    const outline = spans.outlines[p];
    if (outline) size += 6 + outline.length;
  }
  for (let r = 0; r < roads.length; r++) {
    const surface = roads[r]?.surface;
    if (surface) size += 9 + 2 * surface.columns * surface.rows;
  }
  const out = new Float64Array(size);
  let at = 3;
  let upper = 0;
  let lower = 0;
  for (let k = 0; k < spans.raised.length; k++) {
    const p = spans.raised[k] ?? -1;
    const outline = spans.outlines[p];
    if (!outline) continue;
    out[at++] = p;
    out[at++] = spans.bottom[p] ?? 0;
    out[at++] = spans.top[p] ?? 0;
    out[at++] = 0;
    out[at++] = spans.ramps[p] ?? 0;
    out[at++] = outline.length / 2;
    out.set(outline, at);
    at += outline.length;
    upper++;
  }
  for (let p = 0; p < spans.outlines.length; p++) {
    const outline = spans.outlines[p];
    if (!outline) continue;
    out[at++] = p;
    out[at++] = spans.bottom[p] ?? 0;
    out[at++] = spans.top[p] ?? 0;
    out[at++] = spans.railTop[p] ?? 0;
    out[at++] = 0;
    out[at++] = outline.length / 2;
    out.set(outline, at);
    at += outline.length;
    lower++;
  }
  for (let index = 0; index < roads.length; index++) {
    const road = roads[index];
    if (!road) continue;
    const s = road.surface;
    out[at++] = -1 - index;
    out[at++] = road.x;
    out[at++] = road.z;
    out[at++] = road.rot;
    out[at++] = s.minX;
    out[at++] = s.minZ;
    out[at++] = s.columns;
    out[at++] = s.rows;
    out[at++] = road.yLdu;
    for (let i = 0; i < s.columns * s.rows; i++) {
      out[at++] = s.topSixteenths[i] ?? 0;
      out[at++] = s.road[i] ?? 0;
    }
  }
  out[0] = upper;
  out[1] = lower;
  out[2] = roads.length;
  return out;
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
  if (report.pending) {
    return report.pendingOwners?.some((owner) => place(owner)?.inside)
      ? { summary: "Checking the space under raised track…", notes: [], rows: [] }
      : null;
  }
  const labels = (owners: ReadonlyArray<HeadroomOwner> | undefined): string[] =>
    (owners ?? []).flatMap((owner) => {
      const named = place(owner);
      return named ? [named.label] : [];
    });
  const missing = labels(report.missing);
  const unidentified = labels(report.unidentified);
  const unchecked = missing.length > 0 || unidentified.length > 0;
  const rows: HeadroomRow[] = [];
  let roads = false;
  for (const section of report.sections) {
    const upper = place(section.owner);
    if (!upper?.inside) continue;
    if (section.under.length === 0) {
      rows.push({
        placements: [upper.key],
        text: `${upper.label} over ${unchecked || section.unverified ? "unchecked space" : "open ground"}: ${heightText(section.groundGapLdu)} above ground level${section.unverified ? " · unverified track or ramp" : ""}`,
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
        text: under.uncertain
          ? `${upper.label} over ${road ? "road " : ""}${lower.label}: clearance unverified because their heights overlap`
          : `${upper.label} over ${road ? "road " : ""}${lower.label}: ${heightText(under.gapLdu)} clear${verdictText(under.gapLdu, train)}${unverified ? " · unverified track or ramp" : ""}`,
        low: under.uncertain === true || (train !== null && under.gapLdu < train.heightLdu),
        crossing: true,
      });
    }
  }
  const missingHere = [...(report.missing ?? []), ...(report.unidentified ?? [])].some(
    (owner) => place(owner)?.inside,
  );
  if (rows.length === 0 && !missingHere) return null;
  const notes: string[] = [];
  if (missing.length > 0) {
    notes.push(`Unverified: no outline is available for ${[...new Set(missing)].join(", ")}.`);
  }
  if (unidentified.length > 0) {
    notes.push(
      `Unverified: track positions could not be identified in ${[...new Set(unidentified)].join(", ")}.`,
    );
  }
  if (train?.unverified && train.unverified.length > 0) {
    notes.push(`Unverified train data: ${train.unverified.join(", ")}.`);
  }
  if (roads) {
    notes.push(
      "Unverified for road traffic: the catalog has no road vehicle heights, so roads are compared with the same train height.",
    );
  }
  if (rows.some((row) => row.crossing)) {
    notes.push(
      "Clearance is measured to the underside of the upper track. A bridge deck beneath that track reduces the available room.",
    );
  }
  const name = train ? (train.label ?? train.model) : "";
  const summary = train
    ? `Checked before placing trains against ${name}, the tallest ${train.heightUnavailable ? "measured " : ""}train in the catalog and your imports: needs ${heightText(train.heightLdu)}.`
    : "Measuring the trains in the catalog and your imports…";
  return { summary, notes, rows: rows.toSorted((a, b) => Number(b.low) - Number(a.low)) };
}

function verdictText(gapLdu: number, train: TallestTrain | null): string {
  if (!train) return "";
  if (gapLdu >= train.heightLdu)
    return train.heightUnavailable ? " · enough room for measured trains only" : " · enough room";
  const raise = Math.ceil((train.heightLdu - gapLdu) / PLATE_LDU);
  return ` · too low, raise by ${raise} ${raise === 1 ? "plate" : "plates"}`;
}
