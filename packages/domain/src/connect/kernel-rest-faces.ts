import {
  NO_REST_PLACEMENT,
  stagedRestWords,
  type KernelPose,
  type LayoutKernel,
} from "../layout-kernel.ts";
import type { RoadSurface } from "../road-joins.ts";
import type { CellVolumes } from "../volume-index.ts";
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

function verdictOf(code: number): RestVerdict {
  if (code === REST_TIPS || code === REST_RESTS) return code;
  return REST_UNTOUCHED;
}

export const restWords: (model: RestModel) => {
  readonly words: Uint32Array;
  readonly tops: number;
  readonly blocks: number;
} = stagedRestWords;

export class KernelRestFaces {
  readonly index: number;
  private readonly keys = new WeakMap<RestModel, number>();
  private readonly released: FinalizationRegistry<number>;
  private nextKey = 1;

  constructor(private readonly kernel: LayoutKernel) {
    this.index = kernel.restNew();
    this.released = kernel.finalizer<number>((key) => kernel.restUnload(this.index, key));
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

  keyOf(model: RestModel): number {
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
