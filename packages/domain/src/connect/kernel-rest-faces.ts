import { STUD_LDU } from "@brr/math";
import {
  NO_REST_PLACEMENT,
  REST_BLOCK_WORDS,
  REST_TOP_WORDS,
  type KernelPose,
  type LayoutKernel,
} from "../layout-kernel.ts";
import { NO_STUD, type RoadSurface } from "../road-joins.ts";
import { CELL_BOX_INTS, HEIGHT_BOX_INTS, type CellVolumes } from "../volume-index.ts";
import { checkPose } from "./lattice-frame.ts";

export const REST_UNTOUCHED = 0;
export const REST_TIPS = 1;
export const REST_RESTS = 2;
export type RestVerdict = typeof REST_UNTOUCHED | typeof REST_TIPS | typeof REST_RESTS;

export interface RestModel extends CellVolumes {
  readonly road: RoadSurface | null;
}

export interface RestAnswer {
  verdict: RestVerdict;
  owners: number[];
}

const NO_PARTS = -1;

function verdictOf(code: number): RestVerdict {
  if (code === REST_TIPS || code === REST_RESTS) return code;
  return REST_UNTOUCHED;
}

function flatTopCount(road: RoadSurface | null): number {
  if (!road) return 0;
  let count = 0;
  for (let cell = 0; cell < road.road.length; cell++) {
    if (road.road[cell] === 1 && road.studSixteenths[cell] === NO_STUD) count++;
  }
  return count;
}

function blockCount(volumes: CellVolumes): number {
  const { parts } = volumes;
  let count = 0;
  for (let c = 0; c < volumes.count; c++) {
    const at = volumes.partsAt[c] ?? NO_PARTS;
    if (at === NO_PARTS) continue;
    count += (parts.start[at + 1] ?? 0) - (parts.start[at] ?? 0);
  }
  return count;
}

export function restWords(model: RestModel): {
  readonly words: Uint32Array;
  readonly tops: number;
  readonly blocks: number;
} {
  const { road, parts } = model;
  const tops = flatTopCount(road);
  const blocks = blockCount(model);
  const ints = new Int32Array(tops * REST_TOP_WORDS + blocks * REST_BLOCK_WORDS);
  let at = 0;
  if (road) {
    const cellX0 = road.minX / STUD_LDU;
    const cellZ0 = road.minZ / STUD_LDU;
    for (let cell = 0; cell < road.road.length; cell++) {
      if (road.road[cell] !== 1 || road.studSixteenths[cell] !== NO_STUD) continue;
      ints[at++] = cellX0 + (cell % road.columns);
      ints[at++] = cellZ0 + Math.floor(cell / road.columns);
      ints[at++] = road.topSixteenths[cell] ?? 0;
    }
  }
  for (let c = 0; c < model.count; c++) {
    const partsAt = model.partsAt[c] ?? NO_PARTS;
    if (partsAt === NO_PARTS) continue;
    for (let h = parts.start[partsAt] ?? 0; h < (parts.start[partsAt + 1] ?? 0); h++) {
      ints[at++] = model.cellX[c] ?? 0;
      ints[at++] = model.cellZ[c] ?? 0;
      for (let k = 0; k < CELL_BOX_INTS; k++)
        ints[at++] = parts.cellBox[h * CELL_BOX_INTS + k] ?? 0;
      for (let k = 0; k < HEIGHT_BOX_INTS; k++) {
        ints[at++] = (parts.heightBox[h * HEIGHT_BOX_INTS + k] ?? 0) + model.sixteenthsUp;
      }
    }
  }
  return { words: new Uint32Array(ints.buffer), tops, blocks };
}

export class KernelRestFaces {
  private readonly index: number;
  private readonly keys = new WeakMap<RestModel, number>();
  private readonly released: FinalizationRegistry<number>;
  private nextKey = 1;

  constructor(private readonly kernel: LayoutKernel) {
    this.index = kernel.restNew();
    this.released = new FinalizationRegistry((key) => kernel.restUnload(this.index, key));
  }

  insert(model: RestModel, pose: KernelPose, owner: number): void {
    checkPose(pose);
    this.kernel.restInsert(this.index, owner, this.keyOf(model), pose);
  }

  remove(owner: number): void {
    this.kernel.restRemove(this.index, owner);
  }

  clear(): void {
    this.kernel.restClear(this.index);
  }

  rests(model: RestModel, pose: KernelPose, moving: number | null, out: RestAnswer): void {
    checkPose(pose);
    const count = this.kernel.restQuery(
      this.index,
      this.keyOf(model),
      pose,
      moving ?? NO_REST_PLACEMENT,
    );
    const view = this.kernel.rows(count + 1);
    out.verdict = verdictOf(view[0] ?? REST_UNTOUCHED);
    out.owners.length = 0;
    for (let k = 1; k <= count; k++) out.owners.push(view[k] ?? 0);
  }

  levels(
    model: RestModel,
    window: KernelPose,
    cells: number,
    plates: number,
    moving: number | null,
    out: number[],
  ): void {
    checkPose(window);
    const count = this.kernel.restLevels(
      this.index,
      this.keyOf(model),
      window,
      cells,
      plates,
      moving ?? NO_REST_PLACEMENT,
    );
    const view = this.kernel.rows(count);
    out.length = 0;
    for (let k = 0; k < count; k++) out.push(view[k] ?? 0);
  }

  private keyOf(model: RestModel): number {
    const known = this.keys.get(model);
    if (known !== undefined) return known;
    const key = this.nextKey++;
    const { words, tops, blocks } = restWords(model);
    this.kernel.restLoad(this.index, key, words, tops, blocks);
    this.keys.set(model, key);
    this.released.register(model, key);
    return key;
  }
}
