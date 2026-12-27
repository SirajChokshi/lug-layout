import {
  TRACK_DRAG_RAMP_BAND,
  TRACK_DRAG_RAMP_DRAG,
  TRACK_DRAG_RAMP_KIT,
  TRACK_DRAG_RAMP_REST,
  TRACK_DRAG_RAMP_END,
  type TrackDragEngine,
  type TrackMove,
} from "@brr/domain";
import { PLATE_LDU, type Pose16 } from "@brr/math";
import type { LayingBand, TrackBands } from "./track-bands.ts";
import type { DragField } from "./track-drag.ts";

const COEFFICIENTS = 8;
const RAMP_ENDS = 2;
const PIECE_HEAD = 5;
const END_FLOATS = COEFFICIENTS + 1;
const BAND_HEAD = 2;
const SEAT_MODEL_WORDS = 3;
const SEAT_STUD_WORDS = 4;
const SEAT_MODEL_FLOATS = 7;
const INITIAL = 256;
const BAND_OFFSET = 512;
const BAND_SPAN = 1024;
const LOW_END = 0;
const NO_SEAT_MODELS: readonly [] = [];

export interface RampPart {
  readonly catalogIndex: number;
  readonly partFrame: {
    readonly xLdu: number;
    readonly zLdu: number;
    readonly headingHalfSteps: number;
  };
  readonly connectors: ReadonlyArray<Pose16>;
  readonly origins: Int32Array;
}

export interface RampKit {
  readonly engine: TrackDragEngine;
  readonly kit: number;
  readonly moves: ReadonlyArray<TrackMove>;
  readonly parts: ReadonlyArray<RampPart>;
  readonly partOf: (move: TrackMove) => number;
}

interface StagedBand {
  readonly field: DragField;
}

export class TrackRampInputs {
  private words = new Int32Array(INITIAL);
  private floats = new Float64Array(INITIAL);
  private readonly bands: (StagedBand | undefined)[] = [];
  private engine: TrackDragEngine | null = null;
  private kit = -1;
  private armedClearance = -1;
  private armedFrom = 0;
  private armedToward = 0;
  private armedRise = 0;

  private wordRoom(count: number): void {
    if (this.words.length < count)
      this.words = new Int32Array(Math.max(count, this.words.length * 2));
  }

  private floatRoom(count: number): Float64Array {
    if (this.floats.length < count)
      this.floats = new Float64Array(Math.max(count, this.floats.length * 2));
    return this.floats;
  }

  private call(
    op: number,
    clearance: number,
    flatTops: number,
    heading: number,
    blocker: number,
    wordCount: number,
    floatCount: number,
  ): number {
    const engine = this.engine;
    if (engine === null) return 0;
    const words = engine.wordSpace(wordCount);
    for (let k = 0; k < wordCount; k++) words[k] = this.words[k] ?? 0;
    const floats = engine.floatSpace(floatCount);
    for (let k = 0; k < floatCount; k++) floats[k] = this.floats[k] ?? 0;
    return engine.call(
      op,
      this.kit,
      clearance,
      flatTops,
      heading,
      0,
      blocker,
      0,
      wordCount,
      floatCount,
    );
  }

  useKit(kit: RampKit): void {
    this.engine = kit.engine;
    this.kit = kit.kit;
    this.bands.length = 0;
    this.armedClearance = -1;
    let floatCount = 0;
    for (const part of kit.parts) {
      floatCount +=
        PIECE_HEAD + Math.min(RAMP_ENDS, part.connectors.length) * END_FLOATS + part.origins.length;
    }
    const floats = this.floatRoom(floatCount);
    let f = 0;
    for (const part of kit.parts) {
      const ends = Math.min(RAMP_ENDS, part.connectors.length);
      floats[f++] = part.partFrame.xLdu;
      floats[f++] = part.partFrame.zLdu;
      floats[f++] = part.partFrame.headingHalfSteps;
      floats[f++] = ends;
      floats[f++] = part.origins.length / 2;
      for (let c = 0; c < ends; c++) {
        const end = part.connectors[c];
        if (!end) throw new RangeError("a track end is off the grid");
        for (let k = 0; k < COEFFICIENTS; k++) floats[f + k] = Number(end.position[k] ?? 0);
        floats[f + COEFFICIENTS] = end.heading;
        f += END_FLOATS;
      }
      for (let o = 0; o < part.origins.length; o++) floats[f++] = part.origins[o] ?? 0;
    }
    const wordCount = 2 + 2 * kit.moves.length;
    this.wordRoom(wordCount);
    this.words[0] = kit.parts.length;
    this.words[1] = kit.moves.length;
    kit.moves.forEach((move, k) => {
      this.words[2 + 2 * k] = kit.partOf(move);
      this.words[3 + 2 * k] = move.from === LOW_END ? 1 : 0;
    });
    this.call(TRACK_DRAG_RAMP_KIT, 0, 0, 0, 0, wordCount, f);
  }

  private stageBand(bands: TrackBands, low: number, high: number): void {
    const band: LayingBand = bands.laying(low, high);
    const key = (low + BAND_OFFSET) * BAND_SPAN + (high + BAND_OFFSET);
    const known = this.bands[key];
    if (known?.field === band.field) return;
    const { field } = band;
    const clearance = field.clearance.engineHandle();
    const flatTops = field.flatTops.engineHandle();
    const seatInputs = band.seats.seatInputs;
    const seatModels = seatInputs?.[1] ?? NO_SEAT_MODELS;
    let seatWords = 1;
    for (let k = 0; k < seatModels.length; k++) {
      const lattice = seatModels[k]?.placeable.studLattice;
      seatWords += SEAT_MODEL_WORDS + (lattice?.onLattice.length ?? 0) * SEAT_STUD_WORDS;
    }
    const owners = field.ownerCount;
    const flats = field.flatTopOwners;
    const wordCount = BAND_HEAD + 2 + owners + flats.length + seatWords;
    this.wordRoom(wordCount);
    const words = this.words;
    let w = 0;
    words[w++] = low;
    words[w++] = high;
    words[w++] = owners;
    field.writeOwners(words, w);
    w += owners;
    words[w++] = flats.length;
    for (let k = 0; k < flats.length; k++) words[w++] = flats[k] ?? -1;
    words[w++] = seatModels.length;
    const floatCount = 1 + seatModels.length * SEAT_MODEL_FLOATS;
    const floats = this.floatRoom(floatCount);
    let f = 0;
    floats[f++] = seatInputs?.[0] ?? 0;
    for (let k = 0; k < seatModels.length; k++) {
      const model = seatModels[k];
      if (!model) continue;
      const { box, handle } = model;
      const lattice = model.placeable.studLattice;
      const studs = handle ? lattice.onLattice.length : 0;
      words[w++] = seatInputs?.[2][k] ?? -1;
      words[w++] = handle?.rot ?? 0;
      words[w++] = studs;
      for (let s = 0; s < studs; s++) {
        words[w++] = lattice.onLattice[s] ?? 0;
        words[w++] = lattice.cellX[s] ?? 0;
        words[w++] = lattice.cellZ[s] ?? 0;
        words[w++] = lattice.baseLdu[s] ?? 0;
      }
      floats[f++] = box.minX;
      floats[f++] = box.minZ;
      floats[f++] = box.maxX;
      floats[f++] = box.maxZ;
      floats[f++] = handle?.x ?? 0;
      floats[f++] = handle?.z ?? 0;
      floats[f++] = (handle?.yPlates ?? 0) * PLATE_LDU;
    }
    this.call(TRACK_DRAG_RAMP_BAND, clearance, flatTops, 0, 0, w, f);
    this.bands[key] = { field };
  }

  private stageSpans(bands: TrackBands, from: number, toward: number, rise: number): void {
    const low = Math.min(from, toward);
    const high = Math.max(from, toward);
    for (let plates = low; plates <= high + 1; plates++) {
      this.stageBand(bands, plates, plates);
      for (let span = 1; span <= rise && plates + span <= high; span++) {
        this.stageBand(bands, plates, plates + span);
      }
    }
  }

  arm(bands: TrackBands, field: DragField, from: number, toward: number, rise: number): void {
    if (this.engine === null) return;
    const clearance = field.clearance.engineHandle();
    if (from === toward || rise === 0) {
      this.disarm();
      return;
    }
    this.stageSpans(bands, from, toward, rise);
    if (
      this.armedClearance === clearance &&
      this.armedFrom === from &&
      this.armedToward === toward &&
      this.armedRise === rise
    ) {
      return;
    }
    this.armedClearance = clearance;
    this.armedFrom = from;
    this.armedToward = toward;
    this.armedRise = rise;
    this.wordRoom(4);
    this.words[0] = 1;
    this.words[1] = from;
    this.words[2] = toward;
    this.words[3] = rise;
    this.call(TRACK_DRAG_RAMP_DRAG, clearance, clearance, 0, 0, 4, 0);
  }

  disarm(): void {
    if (this.engine === null || this.armedClearance < 0) return;
    this.armedClearance = -1;
    this.wordRoom(4);
    this.words[0] = 0;
    this.words[1] = 0;
    this.words[2] = 0;
    this.words[3] = 0;
    this.call(TRACK_DRAG_RAMP_DRAG, 0, 0, 0, 0, 4, 0);
  }

  endSeated(
    bands: TrackBands,
    part: number,
    placement: Pose16,
    end: number,
    plates: number,
  ): boolean {
    if (this.engine === null) return false;
    this.stageBand(bands, plates, plates);
    const clearance = bands.laying(plates, plates).field.clearance.engineHandle();
    this.wordRoom(3);
    this.words[0] = part;
    this.words[1] = end;
    this.words[2] = plates;
    const floats = this.floatRoom(COEFFICIENTS);
    for (let k = 0; k < COEFFICIENTS; k++) floats[k] = Number(placement.position[k] ?? 0);
    return (
      this.call(
        TRACK_DRAG_RAMP_END,
        clearance,
        clearance,
        placement.heading,
        0,
        3,
        COEFFICIENTS,
      ) === 1
    );
  }

  rests(
    bands: TrackBands,
    field: DragField,
    blocker: number,
    part: number,
    placement: Pose16,
    yPlates: number,
    rise: number,
  ): boolean {
    if (this.engine === null || rise === 0 || blocker < 0) return false;
    this.stageSpans(bands, yPlates, yPlates + rise, Math.abs(rise));
    const clearance = field.clearance.engineHandle();
    this.wordRoom(3);
    this.words[0] = part;
    this.words[1] = yPlates;
    this.words[2] = rise;
    const floats = this.floatRoom(COEFFICIENTS);
    for (let k = 0; k < COEFFICIENTS; k++) floats[k] = Number(placement.position[k] ?? 0);
    return (
      this.call(
        TRACK_DRAG_RAMP_REST,
        clearance,
        clearance,
        placement.heading,
        blocker,
        3,
        COEFFICIENTS,
      ) === 1
    );
  }
}
