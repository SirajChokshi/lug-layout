import {
  addExactRational,
  CERTIFIED_RESIDUAL_LIMIT_LDU,
  compareExactRational,
  exactRational,
  exactRationalFromDecimal,
  exactRationalFromFloat64,
  exactRationalToFloat64,
  multiplyExactRational,
  parseExactDecimal,
  subtractExactRational,
  type ExactRational,
} from "@brr/math";
import {
  levelScansFromTop,
  mergedIntervals,
  scanLineAlong,
  type ExactPlanPoint,
  type FlatPolygon,
  type Interval,
} from "./rail-heads.ts";
import type { RailProfile } from "./rail-profile.ts";

export interface MeasuredRail {
  readonly part: string;
  readonly bandEnds: ReadonlyArray<ExactRational>;
}

export interface EndFaceLine {
  readonly centre: ExactPlanPoint;
  readonly outward: number;
  readonly extremes: readonly [ExactPlanPoint, ExactPlanPoint];
}

export interface EndRail {
  readonly railPart: string | null;
  readonly bands: ReadonlyArray<Interval>;
  readonly residualLdu: number | null;
  readonly reason: string;
}

const ZERO = exactRational(0n, 1n);
const MINUS_ONE = exactRational(-1n, 1n);
const SCAN_LEAD = exactRational(20n, 1n);
const RESIDUAL = exactRationalFromDecimal(parseExactDecimal(String(CERTIFIED_RESIDUAL_LIMIT_LDU)));
const BANDS_PER_PAIR = 2;

export function measuredRails(profiles: ReadonlyArray<RailProfile>): ReadonlyArray<MeasuredRail> {
  const byHeads = new Map<string, MeasuredRail>();
  for (const profile of profiles) {
    const key = profile.railHeads.map((head) => `${head.from} ${head.to}`).join(" ");
    if (byHeads.has(key)) continue;
    byHeads.set(key, {
      part: profile.part,
      bandEnds: profile.railHeads
        .flatMap((head) => [head.from, head.to])
        .map((text) => exactRationalFromDecimal(parseExactDecimal(text))),
    });
  }
  return [...byHeads.values()];
}

function negated(value: ExactRational): ExactRational {
  return multiplyExactRational(value, MINUS_ONE);
}

function absolute(value: ExactRational): ExactRational {
  return compareExactRational(value, ZERO) < 0 ? negated(value) : value;
}

function faceBands(flat: ReadonlyArray<FlatPolygon>, face: EndFaceLine): ReadonlyArray<Interval> {
  const inward = face.outward + Math.PI;
  const direction = {
    x: exactRationalFromFloat64(Math.cos(inward)),
    z: exactRationalFromFloat64(Math.sin(inward)),
  };
  const start = {
    x: subtractExactRational(face.centre.x, multiplyExactRational(direction.x, SCAN_LEAD)),
    z: subtractExactRational(face.centre.z, multiplyExactRational(direction.z, SCAN_LEAD)),
  };
  const [top] = levelScansFromTop(flat, scanLineAlong(start, direction, face.extremes));
  return mergedIntervals(top?.intervals ?? []);
}

function closedUnderHalfTurn(bands: ReadonlyArray<Interval>): ReadonlyArray<Interval> {
  const images = bands.map((band) => ({ from: negated(band.to), to: negated(band.from) }));
  const closed: Interval[] = [];
  for (const band of [...bands, ...images].toSorted((a, b) =>
    compareExactRational(a.from, b.from),
  )) {
    const last = closed.at(-1);
    if (
      last !== undefined &&
      compareExactRational(subtractExactRational(band.from, last.to), RESIDUAL) <= 0
    ) {
      closed[closed.length - 1] = {
        from: last.from,
        to: compareExactRational(band.to, last.to) > 0 ? band.to : last.to,
      };
    } else {
      closed.push(band);
    }
  }
  return closed;
}

export function endFaceBands(
  flat: ReadonlyArray<FlatPolygon>,
  face: EndFaceLine,
): ReadonlyArray<Interval> {
  return closedUnderHalfTurn(faceBands(flat, face));
}

function largestDeviation(bands: ReadonlyArray<Interval>, rail: MeasuredRail): ExactRational {
  return bands
    .flatMap((band) => [band.from, band.to])
    .reduce((largest, end, at) => {
      const deviation = absolute(subtractExactRational(end, rail.bandEnds[at] ?? end));
      return compareExactRational(deviation, largest) > 0 ? deviation : largest;
    }, ZERO);
}

function ldu(value: ExactRational): string {
  return exactRationalToFloat64(value).toPrecision(3);
}

export function identifyEndRail(
  flat: ReadonlyArray<FlatPolygon>,
  face: EndFaceLine,
  rails: ReadonlyArray<MeasuredRail>,
): EndRail {
  const raw = faceBands(flat, face);
  if (raw.length === 0) {
    return {
      railPart: null,
      bands: [],
      residualLdu: null,
      reason: "its end face carries no rail head",
    };
  }
  const bands = closedUnderHalfTurn(raw);
  if (bands.length !== BANDS_PER_PAIR) {
    return {
      railPart: null,
      bands,
      residualLdu: null,
      reason: `its end face's rail heads, closed under the joint's half-turn, make ${bands.length} bands, not ${BANDS_PER_PAIR}`,
    };
  }
  const deviations = rails.map((rail) => ({ rail, deviation: largestDeviation(bands, rail) }));
  const within = deviations.filter(
    ({ deviation }) => compareExactRational(deviation, RESIDUAL) <= 0,
  );
  const [only] = within;
  if (only !== undefined && within.length === 1) {
    return {
      railPart: only.rail.part,
      bands,
      residualLdu: exactRationalToFloat64(only.deviation),
      reason: `identified to the rail measured on ${only.rail.part}, ${ldu(only.deviation)} LDU per coordinate at most`,
    };
  }
  const nearest = deviations.toSorted((a, b) => compareExactRational(a.deviation, b.deviation))[0];
  return {
    railPart: null,
    bands,
    residualLdu: null,
    reason:
      within.length > 1
        ? `${within.length} measured rails lie within ${CERTIFIED_RESIDUAL_LIMIT_LDU} LDU of its bands`
        : `no measured rail lies within ${CERTIFIED_RESIDUAL_LIMIT_LDU} LDU of its bands${
            nearest === undefined
              ? ""
              : `; the nearest, ${nearest.rail.part}, is ${ldu(nearest.deviation)} LDU off`
          }`,
  };
}

export function midpointOf(extremes: readonly [ExactPlanPoint, ExactPlanPoint]): ExactPlanPoint {
  const half = exactRational(1n, 2n);
  return {
    x: multiplyExactRational(addExactRational(extremes[0].x, extremes[1].x), half),
    z: multiplyExactRational(addExactRational(extremes[0].z, extremes[1].z), half),
  };
}
