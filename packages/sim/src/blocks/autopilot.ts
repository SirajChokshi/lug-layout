import { BLOCK_CLEARANCE_LDU, type BlockKeeper } from "./block-keeper.ts";
import { NO_BLOCK, type BlockMap } from "./block-map.ts";

export interface AutopilotTrains {
  readonly trains: number;
  active?(train: number): boolean;
  readonly trainSpeed: Float64Array;
  readonly trainBodyLength: Float64Array;
  solveBody(train: number): void;
  driveAtTopSpeed(train: number): void;
}

const XORSHIFT_A = 13;
const XORSHIFT_B = 17;
const XORSHIFT_C = 5;

export class Autopilot {
  private readonly state = new Uint32Array(1);
  private idleTicks: Int32Array;
  private readonly freeStops: Int32Array;

  constructor(
    private readonly blocks: BlockMap,
    private readonly keeper: BlockKeeper,
    seed: number,
    trainCapacity: number,
    private readonly dwellTicks: number,
    private readonly retryTicks: number,
  ) {
    this.state[0] = seed === 0 ? 1 : seed;
    this.idleTicks = new Int32Array(trainCapacity);
    this.freeStops = new Int32Array(blocks.blockCount);
  }

  update(trains: AutopilotTrains): void {
    if (this.idleTicks.length < trains.trains) {
      const grown = new Int32Array(trains.trains);
      grown.set(this.idleTicks);
      this.idleTicks = grown;
    }
    for (let train = 0; train < trains.trains; train++) {
      if (trains.active?.(train) === false) continue;
      const state = this.keeper.routeState(train);
      const stopped = trains.trainSpeed[train] === 0;
      if (state === "routed" || !stopped) {
        this.idleTicks[train] = 0;
        continue;
      }
      const idle = (this.idleTicks[train] ?? 0) + 1;
      this.idleTicks[train] = idle;
      const due = state === "waiting" ? idle >= this.retryTicks : idle >= this.dwellTicks;
      if (!due) continue;
      trains.solveBody(train);
      const target = this.pickStop(train, trains);
      if (target === NO_BLOCK) continue;
      this.keeper.goTo(train, target);
      trains.driveAtTopSpeed(train);
      this.idleTicks[train] = 0;
    }
  }

  private pickStop(train: number, trains: AutopilotTrains): number {
    const current = this.keeper.targetBlock[train] ?? NO_BLOCK;
    const neededLdu = (trains.trainBodyLength[train] ?? 0) + 2 * BLOCK_CLEARANCE_LDU;
    let count = 0;
    for (let block = 0; block < this.blocks.blockCount; block++) {
      if (
        block !== current &&
        this.blocks.blockIsJunction[block] === 0 &&
        this.keeper.blockIsFree(block) &&
        (this.blocks.blockLengthLdu[block] ?? 0) >= neededLdu
      ) {
        this.freeStops[count++] = block;
      }
    }
    if (count === 0) return NO_BLOCK;
    this.advanceRandom();
    return this.freeStops[(this.state[0] ?? 0) % count] ?? NO_BLOCK;
  }

  private advanceRandom(): void {
    let x = this.state[0] ?? 1;
    x ^= x << XORSHIFT_A;
    x ^= x >>> XORSHIFT_B;
    x ^= x << XORSHIFT_C;
    this.state[0] = x;
  }
}
