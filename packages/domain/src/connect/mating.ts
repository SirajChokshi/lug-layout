import { SIXTEENTHS_PER_LDU } from "@brr/math";
import { LayoutKernel, type KernelModelTable, type ModelJobResult } from "../layout-kernel.ts";
import type { BodyFacts, PlacementBody, TableColumns } from "../layout/kernel-search-world.ts";
import type { TrackEnd } from "../track/end-gaps.ts";
import { AXIS_FREE, ConnectorTable, GENDER_MALE } from "./connector-table.ts";
import { FrozenTechnic } from "./frozen-technic.ts";
import { ModelConnectors, type ModelTrackPiece } from "./model-connectors.ts";
import { partBoxes, type PartBoxes } from "./part-boxes.ts";
import { FrozenVolumes } from "./placeable-volumes.ts";
import type { SnapShapes } from "./snap-shapes.ts";
import { StudSolids } from "./stud-solids.ts";
import type { PartInstances } from "./submodel-frames.ts";

const AXIS_SIGN = 1;
const PAIR_KEY_SPAN = 2 ** 16;
const NO_OFFSETS = new Int32Array(0);
const SPAN_VALUES = 7;
const SPAN_WORDS = 2 * SPAN_VALUES;

function axisLine(axis: number): number {
  return axis === AXIS_FREE ? AXIS_FREE : axis & ~AXIS_SIGN;
}

function tableOf(table: TableColumns | null): ConnectorTable | null {
  if (table === null || table instanceof ConnectorTable) return table;
  const { shape, gender, source, status, origin, axis, axisFree, piece, originFree } = table;
  return new ConnectorTable(
    shape,
    gender,
    source,
    status,
    origin,
    axis,
    axisFree,
    piece,
    originFree,
    table.unreadable,
  );
}

export const SPAN_FROM = 0;
export const SPAN_TO = 1;
export const SPAN_WIDEST = 2;
export const SPAN_FLOATS = 3;

export interface MateFreedom {
  readonly spins: boolean;
  readonly axis: number;
  readonly freeAboutVertical: boolean;
}

export interface BuiltBody {
  readonly table?: KernelModelTable | undefined;
  readonly volumes?: ModelJobResult | undefined;
  readonly studs?: ModelJobResult | undefined;
  readonly boxes?: PartBoxes | undefined;
}

const bits = new Float64Array(1);
const words = new Uint32Array(bits.buffer);

function floatAt(out: Int32Array, at: number): number {
  words[0] = out[at] ?? 0;
  words[1] = out[at + 1] ?? 0;
  return bits[0] ?? 0;
}

export class SnapMating {
  private readonly rangeMemo = new Map<number, Int32Array>();
  private readonly widestMemo = new Map<number, number>();
  private readonly answer = new Float64Array(SPAN_VALUES);
  private readonly spanMemo = new Map<number, Float64Array>();

  constructor(readonly shapes: SnapShapes) {}

  private kernel(): LayoutKernel {
    return LayoutKernel.ofShapes(this.shapes);
  }

  private ask(maleShape: number, femaleShape: number, offsetSixteenths: number): Int32Array {
    const kernel = this.kernel();
    kernel.mateShapes(this.shapes);
    return kernel.modelMate(maleShape, femaleShape, offsetSixteenths);
  }

  private readSpan(out: Int32Array): number {
    const at = 1 + 2 * (out[0] ?? 0);
    for (let k = 0; k < SPAN_VALUES; k++) this.answer[k] = floatAt(out, at + 2 * k);
    return at + SPAN_WORDS;
  }

  model(
    parts: ReadonlyArray<TableColumns | null>,
    instances: PartInstances,
    trackEnds: ReadonlyArray<TrackEnd> = [],
    trackPieces: ReadonlyArray<ModelTrackPiece> = [],
    table?: KernelModelTable,
  ): ModelConnectors {
    const tables = parts.map(tableOf);
    const built = table ?? ModelConnectors.table(this.kernel(), tables, instances, this.shapes);
    return ModelConnectors.fromTable(built, tables, instances, this.shapes, trackEnds, trackPieces);
  }

  body(facts: BodyFacts, built: BuiltBody = {}): PlacementBody {
    const { instances, primitiveBoxes } = facts;
    const tables = facts.tables.map(tableOf);
    const model = this.model(tables, instances, facts.trackEnds, facts.trackPieces, built.table);
    const kernel = built.volumes && built.studs && built.boxes ? null : this.kernel();
    const boxes = built.boxes ?? partBoxes(facts.partBoxes, kernel);
    return {
      model,
      volumes: FrozenVolumes.ofPlaceable(facts, built.volumes ?? kernel),
      boxes,
      technic: FrozenTechnic.ofParts(facts.technic, instances, boxes),
      studs: StudSolids.of({
        prebuilt: built.studs,
        kernel,
        instances,
        parts: facts.studParts,
        tables,
        primitiveBoxes,
        model,
      }),
    };
  }

  ranges(maleShape: number, femaleShape: number): Int32Array {
    const key = maleShape * PAIR_KEY_SPAN + femaleShape;
    let ranges = this.rangeMemo.get(key);
    if (!ranges) {
      const out = this.ask(maleShape, femaleShape, 0);
      const count = out[0] ?? 0;
      ranges = count === 0 ? NO_OFFSETS : out.slice(1, 1 + 2 * count);
      this.rangeMemo.set(key, ranges);
    }
    return ranges;
  }

  engages(maleShape: number, femaleShape: number, offsetSixteenths: number): boolean {
    const ranges = this.ranges(maleShape, femaleShape);
    for (let i = 0; i < ranges.length; i += 2) {
      if (offsetSixteenths < (ranges[i] ?? 0)) return false;
      if (offsetSixteenths <= (ranges[i + 1] ?? 0)) return true;
    }
    return false;
  }

  engagedSpan(
    maleShape: number,
    femaleShape: number,
    offsetSixteenths: number,
    out: Float64Array,
  ): void {
    const key = maleShape * PAIR_KEY_SPAN + femaleShape;
    let limits = this.spanMemo.get(key);
    if (!limits) {
      this.readSpan(this.ask(maleShape, femaleShape, 0));
      limits = Float64Array.of(this.answer[5] ?? 0, this.answer[6] ?? 0, this.answer[2] ?? 0);
      this.spanMemo.set(key, limits);
    }
    out[SPAN_FROM] = Math.max(0, offsetSixteenths);
    out[SPAN_TO] = Math.min(limits[0] ?? 0, offsetSixteenths + (limits[1] ?? 0));
    out[SPAN_WIDEST] = limits[2] ?? 0;
  }

  freedom(
    maleShape: number,
    femaleShape: number,
    offsetSixteenths: number,
    maleAxis: number,
  ): MateFreedom {
    if (!this.engages(maleShape, femaleShape, offsetSixteenths)) {
      throw new RangeError(
        `shapes ${maleShape} and ${femaleShape} don't mate at offset ${offsetSixteenths}/${SIXTEENTHS_PER_LDU} LDU, so they have no freedom to report`,
      );
    }
    const out = this.ask(maleShape, femaleShape, offsetSixteenths);
    const at = this.readSpan(out);
    return {
      spins: out[at] === 1,
      axis: axisLine(maleAxis),
      freeAboutVertical: out[at + 1] === 1,
    };
  }

  widest(shape: number, gender: number): number {
    const key = shape * 2 + (gender === GENDER_MALE ? 0 : 1);
    let widest = this.widestMemo.get(key);
    if (widest === undefined) {
      this.readSpan(this.ask(shape, shape, 0));
      widest = this.answer[gender === GENDER_MALE ? 3 : 4] ?? 0;
      this.widestMemo.set(key, widest);
    }
    return widest;
  }
}
