import { STUD_LDU } from "@brr/math";
import { KernelRoadWorld, LIVE_ROAD_VIEW, type RoadFitCounts } from "./kernel-roads.ts";
import { freshLayoutKernel } from "./layout-kernel.test-support.ts";
import type { RoadJoinReport, RoadPlacement } from "./road-joins.ts";
import type { RoadMeeting } from "./road-meeting.ts";

const kernel = freshLayoutKernel();
const AT_ORIGIN = { x: 0, z: 0, yPlates: 0, rot: 0 };
const LIVE_WORLDS = 32;
const TOP_BOX_FLOATS = 5;

interface CellRect {
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
}

export class BlockBeside {
  constructor(
    readonly id: number,
    readonly cells: CellRect,
    readonly topLdu: number,
    readonly standing: { readonly cells: CellRect; readonly topLdu: number } | null = null,
  ) {}
}

export class SwitchedBlock {
  placed = false;

  constructor(readonly block: BlockBeside) {}
}

export type BlockSurroundings = BlockBeside | SwitchedBlock;

type Edit = (world: KernelRoadWorld) => void;

function blocksOf(surroundings: BlockSurroundings | null): ReadonlyArray<BlockBeside> {
  if (surroundings === null) return [];
  if (surroundings instanceof SwitchedBlock) return surroundings.placed ? [surroundings.block] : [];
  return [surroundings];
}

const liveNetworks: RoadNetwork[] = [];

export class RoadNetwork {
  private world: KernelRoadWorld | null = null;
  private readonly edits: Edit[] = [];

  constructor(
    placements: ReadonlyArray<RoadPlacement>,
    private readonly surroundings: BlockSurroundings | null = null,
  ) {
    for (const placement of placements) this.add(placement);
  }

  add(placement: RoadPlacement): void {
    this.edit((world) => world.add(placement));
  }

  remove(id: number): void {
    this.edit((world) => world.remove(id));
  }

  clear(): void {
    this.edit((world) => world.clear());
  }

  touch(minCellX: number, minCellZ: number, maxCellX: number, maxCellZ: number): void {
    this.edit((world) => world.touch(minCellX, minCellZ, maxCellX, maxCellZ));
  }

  report(): RoadJoinReport {
    let report: RoadJoinReport | null = null;
    const blocks = blocksOf(this.surroundings);
    this.edit((world) => {
      standBlocks(world, blocks);
      report = world.report();
    });
    if (report === null) throw new Error("the road world gave no report");
    return report;
  }

  fit<T extends RoadFitCounts>(candidate: RoadPlacement, into: T): T {
    this.worldOf().fit(LIVE_ROAD_VIEW, candidate, into);
    return into;
  }

  cleanFit<T extends RoadFitCounts>(candidate: RoadPlacement, into: T): T | null {
    return this.worldOf().cleanFit(LIVE_ROAD_VIEW, candidate, into) === null ? null : into;
  }

  cleanContact<T extends RoadFitCounts>(candidate: RoadPlacement, into: T): T | null {
    return this.worldOf().cleanContact(LIVE_ROAD_VIEW, candidate, into) === null ? null : into;
  }

  describe(
    candidate: RoadPlacement,
    surroundings: BlockSurroundings | null,
    into: RoadMeeting,
  ): RoadMeeting {
    const world = this.worldOf();
    standBlocks(world, blocksOf(surroundings));
    world.describe(LIVE_ROAD_VIEW, candidate, surroundings !== null, into);
    return into;
  }

  private edit(change: Edit): void {
    change(this.worldOf());
    this.edits.push(change);
  }

  private worldOf(): KernelRoadWorld {
    const at = liveNetworks.indexOf(this);
    if (at >= 0) liveNetworks.splice(at, 1);
    liveNetworks.push(this);
    if (this.world !== null) return this.world;
    if (liveNetworks.length > LIVE_WORLDS) liveNetworks.shift()?.release();
    const world = new KernelRoadWorld(kernel);
    for (const change of this.edits) change(world);
    this.world = world;
    return world;
  }

  private release(): void {
    this.world?.dispose();
    this.world = null;
  }
}

function boxOf({ minX, minZ, maxX, maxZ }: CellRect) {
  return {
    minX: minX * STUD_LDU,
    minZ: minZ * STUD_LDU,
    maxX: (maxX + 1) * STUD_LDU,
    maxZ: (maxZ + 1) * STUD_LDU,
  };
}

function standBlocks(world: KernelRoadWorld, blocks: ReadonlyArray<BlockBeside>): void {
  world.unplaceAll();
  for (const block of blocks) {
    const box = boxOf(block.cells);
    const tops = [block, ...(block.standing ? [block.standing] : [])].flatMap((part) => {
      const { minX, minZ, maxX, maxZ } = boxOf(part.cells);
      return [minX, minZ, maxX, maxZ, part.topLdu];
    });
    const key = world.newKey();
    world.body(key, tops, tops.length / TOP_BOX_FLOATS, false);
    world.place(block.id, key, AT_ORIGIN, box);
  }
}
