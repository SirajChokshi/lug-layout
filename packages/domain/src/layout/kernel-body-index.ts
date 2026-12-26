import type { LatticePose } from "../connect/candidate-poses.ts";
import type { SnapMating } from "../connect/mating.ts";
import { type LayoutKernel, stagedBodyWords, stagedVolumeWords } from "../layout-kernel.ts";
import { type CellVolumes, NO_OVERLAP } from "../volume-index.ts";
import type { HeldCells, IBodyIndex, SearchBody, TableCellCovered } from "../connect/body-index.ts";

const NO_MOVING = -1;
function movingOrNull(moving: number): number | null {
  return moving === NO_MOVING ? null : moving;
}

export class KernelBodyIndex implements IBodyIndex {
  readonly world: number;
  private readonly volumeKeys = new WeakMap<CellVolumes, number>();
  private readonly bodyKeys = new WeakMap<SearchBody, number>();
  private readonly releasedVolumes: FinalizationRegistry<number>;
  private readonly releasedBodies: FinalizationRegistry<number>;
  private readonly items = new Map<string, number>();
  private nextKey = 1;
  private withheldWords = new Uint32Array(0);
  private withheldCount = 0;
  private readonly stageWithheld = (placement: number): void => {
    this.withheldWords[this.withheldCount++] = placement;
  };

  constructor(
    readonly kernel: LayoutKernel,
    private readonly mating: SnapMating,
  ) {
    this.world = kernel.volumesNew();
    this.releasedVolumes = new FinalizationRegistry((key) => kernel.volumesUnload(this.world, key));
    this.releasedBodies = new FinalizationRegistry((key) =>
      kernel.volumesBodyUnload(this.world, key),
    );
  }

  add(placement: number, body: SearchBody, pose: LatticePose, item: string): void {
    this.kernel.volumesAdd(this.world, placement, this.bodyKeyOf(body), pose, this.itemOf(item));
  }

  remove(placement: number): void {
    this.kernel.volumesRemove(this.world, placement);
  }

  clear(): void {
    this.kernel.volumesClear(this.world);
  }

  checkIndex(): KernelBodyIndex {
    return this;
  }

  withhold(placements: ReadonlySet<number>): void {
    if (this.withheldWords.length < placements.size) {
      this.withheldWords = new Uint32Array(placements.size);
    }
    this.withheldCount = 0;
    placements.forEach(this.stageWithheld);
    this.kernel.volumesWithhold(this.world, this.withheldWords, this.withheldCount);
  }

  restingOn(held: HeldCells, moving: number): number[] {
    const owners: number[] = [];
    this.restingOnInto(held, moving, owners);
    return owners;
  }

  restingOnInto(held: HeldCells, moving: number, out: number[]): number {
    const count = this.kernel.volumesRestingOn(
      this.world,
      this.volumesKeyOf(held.local),
      held.pose,
      movingOrNull(moving),
    );
    const rows = this.kernel.rows(count);
    for (let i = 0; i < count; i++) out[i] = rows[i] ?? 0;
    return count;
  }

  standsOnTable(
    held: HeldCells,
    standing: number,
    tableLdu: number,
    covered: TableCellCovered,
  ): boolean {
    const posed = held.posed;
    const key = this.volumesKeyOf(held.local);
    let from = 0;
    let next: number;
    do {
      next = this.kernel.volumesStandingCell(this.world, key, held.pose, standing, tableLdu, from);
      const end = next === NO_OVERLAP ? posed.count : next + 1;
      for (let c = from; c < end; c++) {
        const bottom = posed.bottomLdu[c] ?? 0;
        if (bottom > tableLdu || (posed.topLdu[c] ?? 0) <= bottom) continue;
        const uncovered = !covered(posed.cellX[c] ?? 0, posed.cellZ[c] ?? 0);
        if (uncovered && c === next) return true;
      }
      from = next + 1;
    } while (next !== NO_OVERLAP);
    return false;
  }

  private itemOf(item: string): number {
    let id = this.items.get(item);
    if (id !== undefined) return id;
    id = this.items.size;
    this.kernel.volumesItem(this.world, id, item);
    this.items.set(item, id);
    return id;
  }

  private volumesKeyOf(local: CellVolumes): number {
    let key = this.volumeKeys.get(local);
    if (key !== undefined) return key;
    key = this.nextKey++;
    this.loadVolumes(local, key);
    this.volumeKeys.set(local, key);
    this.releasedVolumes.register(local, key);
    return key;
  }

  bodyKeyOf(body: SearchBody): number {
    let key = this.bodyKeys.get(body);
    if (key !== undefined) return key;
    const volumes = this.volumesKeyOf(body.volumes);
    key = this.nextKey++;
    const words = stagedBodyWords(body);
    this.kernel.mirror(this.mating.shapes);
    this.kernel.volumesBody(this.world, key, volumes, words, words.length, body);
    this.bodyKeys.set(body, key);
    this.releasedBodies.register(body, key);
    return key;
  }

  private loadVolumes(local: CellVolumes, key: number): void {
    const staged = stagedVolumeWords(local);
    this.kernel.volumesLoad(this.world, key, staged.words, staged.shape);
  }
}
