import { HALF_TURN_16, ZETA16_COEFFICIENT_COUNT, normalizeHeading16, type Pose16 } from "@brr/math";
import { endYPlatesOf, type TrackPieceSpec } from "@brr/domain";

const COEFFICIENTS = ZETA16_COEFFICIENT_COUNT;
const INITIAL_ENDS = 32;
const NO_END = -1;
const ALL_CONNECTORS = -1;
const SMALL_INTEGER_BITS = 0x3fffffff;

const constantCoefficients = new WeakMap<Pose16, Float64Array>();

function writeCoefficients(out: Float64Array, pose: Pose16): Float64Array {
  for (let power = 0; power < COEFFICIENTS; power++) {
    out[power] = Number(pose.position[power] ?? 0n);
  }
  return out;
}

function constantCoefficientsOf(pose: Pose16): Float64Array {
  const known = constantCoefficients.get(pose);
  if (known) return known;
  const made = writeCoefficients(new Float64Array(COEFFICIENTS), pose);
  constantCoefficients.set(pose, made);
  return made;
}

function composeInto(
  out: Float64Array,
  base: Float64Array,
  baseHeading: number,
  local: Pose16,
): number {
  const coefficients = constantCoefficientsOf(local);
  for (let power = 0; power < COEFFICIENTS; power++) {
    const source = power - baseHeading;
    const wrapped = source + COEFFICIENTS;
    const rotated =
      source >= 0
        ? (coefficients[source] ?? 0)
        : wrapped >= 0
          ? -(coefficients[wrapped] ?? 0)
          : (coefficients[wrapped + COEFFICIENTS] ?? 0);
    out[power] = (base[power] ?? 0) + rotated;
  }
  return normalizeHeading16(baseHeading + local.heading);
}

function hashOf(coefficients: Float64Array, offset: number, yPlates: number): number {
  let hash = yPlates | 0;
  for (let power = 0; power < COEFFICIENTS; power++) {
    hash = (Math.imul(hash, 31) + ((coefficients[offset + power] ?? 0) | 0)) | 0;
  }
  return hash & SMALL_INTEGER_BITS;
}

class EndTable {
  coefficients = new Float64Array(INITIAL_ENDS * COEFFICIENTS);
  headings = new Uint8Array(INITIAL_ENDS);
  yPlates = new Float64Array(INITIAL_ENDS);
  count = 0;

  clear(): void {
    this.count = 0;
  }

  push(coefficients: Float64Array, heading: number, yPlates: number): void {
    if (this.count === this.headings.length) this.grow();
    this.coefficients.set(coefficients, this.count * COEFFICIENTS);
    this.headings[this.count] = heading;
    this.yPlates[this.count] = yPlates;
    this.count++;
  }

  sameKey(end: number, other: EndTable, otherEnd: number): boolean {
    if (this.yPlates[end] !== other.yPlates[otherEnd]) return false;
    const mine = end * COEFFICIENTS;
    const theirs = otherEnd * COEFFICIENTS;
    for (let power = 0; power < COEFFICIENTS; power++) {
      if (this.coefficients[mine + power] !== other.coefficients[theirs + power]) return false;
    }
    return true;
  }

  hash(end: number): number {
    return hashOf(this.coefficients, end * COEFFICIENTS, this.yPlates[end] ?? 0);
  }

  private grow(): void {
    const capacity = this.headings.length * 2;
    const coefficients = new Float64Array(capacity * COEFFICIENTS);
    coefficients.set(this.coefficients);
    const headings = new Uint8Array(capacity);
    headings.set(this.headings);
    const yPlates = new Float64Array(capacity);
    yPlates.set(this.yPlates);
    this.coefficients = coefficients;
    this.headings = headings;
    this.yPlates = yPlates;
  }
}

export class MovedTrackEnds {
  readonly ends = new EndTable();
  private readonly frame = new Float64Array(COEFFICIENTS);
  private readonly piece = new Float64Array(COEFFICIENTS);
  private readonly end = new Float64Array(COEFFICIENTS);

  clear(): void {
    this.ends.clear();
  }

  addPiece(
    spec: TrackPieceSpec,
    pose: Pose16,
    yPlates: number,
    rise: number,
    connectors: number,
  ): void {
    if (connectors === 0) return;
    writeCoefficients(this.piece, pose);
    this.addEnds(spec, normalizeHeading16(pose.heading), yPlates, rise, connectors);
  }

  addLatticeFramedPiece(
    spec: TrackPieceSpec,
    xStuds: number,
    zStuds: number,
    frameHeading: number,
    local: Pose16,
    yPlates: number,
  ): void {
    this.frame.fill(0);
    this.frame[0] = xStuds;
    this.frame[COEFFICIENTS / 2] = zStuds;
    const heading = composeInto(this.piece, this.frame, normalizeHeading16(frameHeading), local);
    this.addEnds(spec, heading, yPlates, 0, ALL_CONNECTORS);
  }

  private addEnds(
    spec: TrackPieceSpec,
    heading: number,
    yPlates: number,
    rise: number,
    connectors: number,
  ): void {
    for (let connector = 0; connector < spec.connectors.length; connector++) {
      const local = spec.connectors[connector];
      if (!local || (connectors & (1 << connector)) === 0) continue;
      const endHeading = composeInto(this.end, this.piece, heading, local);
      this.ends.push(this.end, endHeading, endYPlatesOf(yPlates, rise, connector));
    }
  }
}

export class StillOpenEnds {
  private readonly ends = new EndTable();
  private readonly scratch = new Float64Array(COEFFICIENTS);
  private readonly first = new Map<number, number>();
  private next = new Int32Array(0);
  private shared = new Uint8Array(0);

  add(pose: Pose16, yPlates: number): void {
    this.ends.push(
      writeCoefficients(this.scratch, pose),
      normalizeHeading16(pose.heading),
      yPlates,
    );
  }

  seal(): void {
    const { count } = this.ends;
    this.next = new Int32Array(count).fill(NO_END);
    this.shared = new Uint8Array(count);
    for (let end = 0; end < count; end++) {
      const hash = this.ends.hash(end);
      for (
        let other = this.first.get(hash) ?? NO_END;
        other !== NO_END;
        other = this.next[other] ?? NO_END
      ) {
        if (this.ends.sameKey(end, this.ends, other)) {
          this.shared[end] = 1;
          this.shared[other] = 1;
        }
      }
      this.next[end] = this.first.get(hash) ?? NO_END;
      this.first.set(hash, end);
    }
  }

  get size(): number {
    return this.ends.count;
  }

  rejoined(moved: MovedTrackEnds): number {
    const landed = moved.ends;
    let kept = 0;
    for (let end = 0; end < landed.count; end++) {
      const still = this.onlyEndAt(landed, end);
      if (still === NO_END || this.landedTwice(landed, end)) continue;
      const turn = normalizeHeading16(
        (landed.headings[end] ?? 0) - (this.ends.headings[still] ?? 0),
      );
      if (turn === HALF_TURN_16) kept++;
    }
    return kept;
  }

  private onlyEndAt(landed: EndTable, end: number): number {
    const hash = landed.hash(end);
    for (
      let still = this.first.get(hash) ?? NO_END;
      still !== NO_END;
      still = this.next[still] ?? NO_END
    ) {
      if (landed.sameKey(end, this.ends, still)) return this.shared[still] === 1 ? NO_END : still;
    }
    return NO_END;
  }

  private landedTwice(landed: EndTable, end: number): boolean {
    for (let other = 0; other < landed.count; other++) {
      if (other !== end && landed.sameKey(end, landed, other)) return true;
    }
    return false;
  }
}
