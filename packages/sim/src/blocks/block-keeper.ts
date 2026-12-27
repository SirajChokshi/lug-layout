import { NO_EDGE, NO_SWITCH } from "@brr/domain";
import { STUD_LDU, UNROUNDED_TOLERANCE_LDU } from "@brr/math";
import type { RoutePlanner } from "../routing/route-planner.ts";
import { NO_BLOCK, nextEdge, reverseEdge, type BlockMap } from "./block-map.ts";

export const NO_TRAIN = -1;
export const SWITCH_FREE = 0;
export const SWITCH_ON = 1;
export const SWITCH_AHEAD = 2;
export const SWITCH_BEHIND = 3;
export type SwitchHold = 0 | 1 | 2 | 3;
export const BLOCK_CLEARANCE_LDU = STUD_LDU;
const ARRIVAL_WINDOW_LDU = STUD_LDU;

export type TrainRouteState = "manual" | "waiting" | "routed" | "arrived" | "reversing" | "line";

export interface LineFollower {
  follow(train: number, edge: number): number;
}

export interface KeeperTrainBodies {
  readonly trainEdge: Int32Array;
  readonly trainOffset: Float64Array;
  readonly trainBodyLength: Float64Array;
  solveBody(train: number): void;
}

export interface KeeperTrains extends KeeperTrainBodies {
  readonly trainSpeed: Float64Array;
  readonly trainBraking: Float64Array;
}

const MODE_MANUAL = 0;
const MODE_WAITING = 1;
const MODE_ROUTED = 2;
const MODE_ARRIVED = 3;
const MODE_REVERSING = 4;
const MODE_LINE = 5;
const MODE_NAMES: ReadonlyArray<TrainRouteState> = [
  "manual",
  "waiting",
  "routed",
  "arrived",
  "reversing",
  "line",
];

const SPAN_LO = 0;
const SPAN_HI = 1;
const SPAN_EDGE = 2;

export class BlockKeeper {
  chain = new Int32Array(3 * 64);
  chainLength = 0;
  readonly placementOwner: Int32Array;
  readonly blockHeldPieces: Int32Array;
  arrivals: Uint32Array;
  targetBlock: Int32Array;
  clearAheadLdu: Float64Array;
  heldBy: Int32Array;
  private readonly placementHolders: Int32Array;
  private trainHolds: Int32Array;
  private readonly span = new Float64Array(3);
  private gapBy = NO_TRAIN;
  private readonly ringCapacity: number;
  private ringEdge: Int32Array;
  private ringStartS: Float64Array;
  private ringHead: Int32Array;
  private ringNext: Int32Array;
  private frontSeq: Int32Array;
  private heldEndS: Float64Array;
  private placed: Uint8Array;
  private mode: Uint8Array;
  private readonly route: Int32Array;
  private readonly reverseRoute: Int32Array;
  private readonly reverseFromOffset = new Float64Array(1);
  private readonly penalty: Float64Array;
  private readonly occupiedPenaltyLdu: number;
  private lines: LineFollower | null = null;

  constructor(
    readonly blocks: BlockMap,
    private readonly planner: RoutePlanner,
    private trainCapacity: number,
  ) {
    const { graph } = blocks;
    this.placementOwner = new Int32Array(graph.placementCount).fill(NO_TRAIN);
    this.placementHolders = new Int32Array(graph.placementCount);
    this.trainHolds = new Int32Array(trainCapacity * graph.placementCount);
    this.blockHeldPieces = new Int32Array(blocks.blockCount);
    this.arrivals = new Uint32Array(trainCapacity);
    this.targetBlock = new Int32Array(trainCapacity).fill(NO_BLOCK);
    this.clearAheadLdu = new Float64Array(trainCapacity).fill(Number.POSITIVE_INFINITY);
    this.heldBy = new Int32Array(trainCapacity).fill(NO_TRAIN);
    this.ringCapacity = 2 * graph.edgeCount + 8;
    this.ringEdge = new Int32Array(trainCapacity * this.ringCapacity);
    this.ringStartS = new Float64Array(trainCapacity * this.ringCapacity);
    this.ringHead = new Int32Array(trainCapacity);
    this.ringNext = new Int32Array(trainCapacity);
    this.frontSeq = new Int32Array(trainCapacity);
    this.heldEndS = new Float64Array(trainCapacity);
    this.placed = new Uint8Array(trainCapacity);
    this.mode = new Uint8Array(trainCapacity);
    this.route = new Int32Array(graph.edgeCount);
    this.reverseRoute = new Int32Array(graph.edgeCount);
    this.penalty = new Float64Array(graph.placementCount);
    let total = 0;
    for (let edge = 0; edge < graph.edgeCount; edge++) total += blocks.edgeLengthLdu[edge] ?? 0;
    this.occupiedPenaltyLdu = total;
  }

  place(train: number, trains: KeeperTrainBodies, switchStates: Uint8Array): void {
    if (this.placed[train] === 1) throw new Error(`train ${train} is already placed`);
    trains.solveBody(train);
    const frontEdge = trains.trainEdge[train] ?? 0;
    const frontOffsetLdu = trains.trainOffset[train] ?? 0;
    const lengthLdu = trains.trainBodyLength[train] ?? 0;
    const { graph, edgeLengthLdu } = this.blocks;
    const body = this.route;
    let count = 0;
    let edge = frontEdge;
    let covered = frontOffsetLdu;
    body[count++] = edge;
    while (covered < lengthLdu) {
      const behind = nextEdge(graph, reverseEdge(edge), switchStates);
      if (behind === NO_EDGE) throw new Error(`train ${train} would hang off an open end`);
      edge = reverseEdge(behind);
      body[count++] = edge;
      covered += edgeLengthLdu[edge] ?? 0;
    }
    for (let i = 0; i < count; i++) {
      const owner = this.otherHolder(this.placementOf(body[i] ?? 0), train);
      if (owner !== NO_TRAIN && this.holdsOtherRoute(owner, body[i] ?? 0)) {
        throw new Error(`train ${train} overlaps track held by train ${owner}`);
      }
    }
    this.ringHead[train] = 0;
    this.ringNext[train] = 0;
    this.placed[train] = 1;
    this.mode[train] = MODE_MANUAL;
    let startS = lengthLdu - frontOffsetLdu;
    for (let i = 1; i < count; i++) startS -= edgeLengthLdu[body[i] ?? 0] ?? 0;
    this.heldEndS[train] = startS;
    for (let i = count - 1; i >= 0; i--) this.append(train, body[i] ?? 0);
    this.frontSeq[train] = (this.ringNext[train] ?? 1) - 1;
    for (let i = 0; i < count; i++) this.checkBodiesApart(train, body[i] ?? 0, trains);
  }

  private checkBodiesApart(train: number, edge: number, trains: KeeperTrainBodies): void {
    const placement = this.placementOf(edge);
    if ((this.placementHolders[placement] ?? 0) < 2) return;
    if (!this.bodyOn(train, edge, trains)) return;
    const lo = this.span[SPAN_LO] ?? 0;
    const hi = this.span[SPAN_HI] ?? 0;
    for (let other = 0; other < this.trainCapacity; other++) {
      if (other === train || !this.holds(other, placement)) continue;
      if (!this.bodyOn(other, edge, trains)) continue;
      const overlap = Math.min(hi, this.span[SPAN_HI] ?? 0) - Math.max(lo, this.span[SPAN_LO] ?? 0);
      if (overlap > UNROUNDED_TOLERANCE_LDU) {
        throw new Error(`train ${train} overlaps track held by train ${other}`);
      }
    }
  }

  regroup(
    changed: ReadonlyArray<number>,
    trails: ReadonlyArray<ReadonlyArray<number>>,
    trains: KeeperTrainBodies,
    absorbed: number,
    survivor: number,
  ): void {
    for (const train of changed) {
      if (train >= this.trainCapacity) this.grow(train + 1);
      if (this.placed[train] === 1) {
        while ((this.ringNext[train] ?? 0) > (this.ringHead[train] ?? 0)) this.dropOldest(train);
      }
      this.placed[train] = 0;
      this.mode[train] = MODE_MANUAL;
      this.targetBlock[train] = NO_BLOCK;
      this.heldBy[train] = NO_TRAIN;
      this.clearAheadLdu[train] = Number.POSITIVE_INFINITY;
      this.arrivals[train] = 0;
    }
    if (absorbed !== NO_TRAIN) {
      for (let t = 0; t < this.trainCapacity; t++) {
        if (this.heldBy[t] === absorbed) this.heldBy[t] = survivor;
      }
    }
    changed.forEach((train, k) => {
      const trail = trails[k] ?? [];
      if (trail.length === 0) return;
      trains.solveBody(train);
      const length = trains.trainBodyLength[train] ?? 0;
      let covered = trains.trainOffset[train] ?? 0;
      let count = 1;
      this.route[0] = trail[0] ?? 0;
      while (covered < length && count < trail.length) {
        const edge = trail[count] ?? NO_EDGE;
        this.route[count++] = edge;
        covered += this.blocks.edgeLengthLdu[edge] ?? 0;
      }
      this.ringHead[train] = 0;
      this.ringNext[train] = 0;
      this.placed[train] = 1;
      let startS = length - (trains.trainOffset[train] ?? 0);
      for (let i = 1; i < count; i++) {
        startS -= this.blocks.edgeLengthLdu[this.route[i] ?? 0] ?? 0;
      }
      this.heldEndS[train] = startS;
      for (let i = count - 1; i >= 0; i--) this.append(train, this.route[i] ?? 0);
      this.frontSeq[train] = (this.ringNext[train] ?? 1) - 1;
    });
  }

  private grow(capacity: number): void {
    this.trainHolds = grownArray(this.trainHolds, capacity * this.blocks.graph.placementCount);
    this.ringEdge = grownArray(this.ringEdge, capacity * this.ringCapacity);
    this.ringStartS = grownArray(this.ringStartS, capacity * this.ringCapacity);
    this.ringHead = grownArray(this.ringHead, capacity);
    this.ringNext = grownArray(this.ringNext, capacity);
    this.frontSeq = grownArray(this.frontSeq, capacity);
    this.heldEndS = grownArray(this.heldEndS, capacity);
    this.placed = grownArray(this.placed, capacity);
    this.mode = grownArray(this.mode, capacity);
    this.arrivals = grownArray(this.arrivals, capacity);
    this.targetBlock = grownArray(this.targetBlock, capacity, NO_BLOCK);
    this.clearAheadLdu = grownArray(this.clearAheadLdu, capacity, Number.POSITIVE_INFINITY);
    this.heldBy = grownArray(this.heldBy, capacity, NO_TRAIN);
    this.trainCapacity = capacity;
  }

  reseat(train: number, trains: KeeperTrainBodies, switchStates: Uint8Array): void {
    const mode = this.mode[train] ?? MODE_MANUAL;
    const target = this.targetBlock[train] ?? NO_BLOCK;
    while ((this.ringNext[train] ?? 0) > (this.ringHead[train] ?? 0)) this.dropOldest(train);
    this.placed[train] = 0;
    this.place(train, trains, switchStates);
    this.targetBlock[train] = target;
    this.mode[train] = mode === MODE_REVERSING || mode === MODE_ROUTED ? MODE_WAITING : mode;
  }

  followLines(lines: LineFollower): void {
    this.lines = lines;
  }

  followLine(train: number, trains: KeeperTrains): void {
    if (this.placed[train] !== 1) throw new Error(`train ${train} is not placed`);
    this.locateFront(train, trains.trainEdge[train] ?? 0);
    while ((this.ringNext[train] ?? 0) - 1 > (this.frontSeq[train] ?? 0)) this.dropNewest(train);
    this.targetBlock[train] = NO_BLOCK;
    this.mode[train] = MODE_LINE;
  }

  goTo(train: number, block: number): void {
    if (this.placed[train] !== 1) throw new Error(`train ${train} is not placed`);
    if (block < 0 || block >= this.blocks.blockCount || this.blocks.blockIsJunction[block] === 1) {
      throw new RangeError(`block ${block} is not a stopping block`);
    }
    this.targetBlock[train] = block;
    this.mode[train] = MODE_WAITING;
  }

  drive(train: number): void {
    this.targetBlock[train] = NO_BLOCK;
    this.mode[train] = MODE_MANUAL;
  }

  routeState(train: number): TrainRouteState {
    return MODE_NAMES[this.mode[train] ?? MODE_MANUAL] ?? "manual";
  }

  heldChain(train: number, edge: number): void {
    const next = this.ringNext[train] ?? 0;
    const limit = next - (this.frontSeq[train] ?? 0);
    this.chainLength = 0;
    let current = edge;
    while (this.chainLength < limit) {
      let seq = this.frontSeq[train] ?? 0;
      while (seq < next && this.ringEdge[this.slot(train, seq)] !== current) seq++;
      if (seq + 1 >= next) break;
      const following = this.ringEdge[this.slot(train, seq + 1)] ?? NO_EDGE;
      if (following === NO_EDGE) break;
      const switchId = this.blocks.edgeSwitchSetting(following);
      const at = this.chainLength * 3;
      if (at + 2 >= this.chain.length) {
        const grown = new Int32Array(this.chain.length * 2);
        grown.set(this.chain);
        this.chain = grown;
      }
      this.chain[at] = following;
      this.chain[at + 1] = switchId;
      this.chain[at + 2] =
        switchId === NO_SWITCH ? 0 : (this.blocks.graph.edgeRoute[following] ?? 0);
      this.chainLength++;
      current = following;
    }
  }

  switchHolder(switchId: number): number {
    const end = this.blocks.graph.switchEnd[switchId] ?? 0;
    const placement = this.blocks.graph.endPlacement[end] ?? 0;
    return this.placementOwner[placement] ?? NO_TRAIN;
  }

  switchHold(switchId: number, trains: KeeperTrainBodies): SwitchHold {
    const holder = this.switchHolder(switchId);
    if (holder === NO_TRAIN) return SWITCH_FREE;
    const { graph, edgeLengthLdu } = this.blocks;
    const placement = graph.endPlacement[graph.switchEnd[switchId] ?? 0] ?? 0;
    const next = this.ringNext[holder] ?? 0;
    const frontEdge = trains.trainEdge[holder] ?? 0;
    let front = this.frontSeq[holder] ?? 0;
    while (front + 1 < next && this.ringEdge[this.slot(holder, front)] !== frontEdge) front++;
    const sFront =
      (this.ringStartS[this.slot(holder, front)] ?? 0) + (trains.trainOffset[holder] ?? 0);
    trains.solveBody(holder);
    const sTail = sFront - (trains.trainBodyLength[holder] ?? 0);
    let hold: SwitchHold = SWITCH_AHEAD;
    for (let seq = this.ringHead[holder] ?? 0; seq < next; seq++) {
      const at = this.slot(holder, seq);
      const edge = this.ringEdge[at] ?? 0;
      if (this.placementOf(edge) !== placement) continue;
      const start = this.ringStartS[at] ?? 0;
      const end = start + (edgeLengthLdu[edge] ?? 0);
      if (end <= sTail) {
        if (hold === SWITCH_AHEAD) hold = SWITCH_BEHIND;
        continue;
      }
      if (start <= sFront) return SWITCH_ON;
    }
    return hold;
  }

  canThrow(switchId: number): boolean {
    return this.switchHolder(switchId) === NO_TRAIN;
  }

  hasRoomAhead(train: number): boolean {
    return (this.clearAheadLdu[train] ?? 0) > UNROUNDED_TOLERANCE_LDU;
  }

  heldEndIsOpen(train: number, switchStates: Uint8Array): boolean {
    if (this.mode[train] === MODE_LINE) return false;
    const last = this.ringEdge[this.slot(train, (this.ringNext[train] ?? 1) - 1)] ?? 0;
    return nextEdge(this.blocks.graph, last, switchStates) === NO_EDGE;
  }

  blockIsFree(block: number): boolean {
    return this.blockHeldPieces[block] === 0;
  }

  updateClearAhead(train: number, trains: KeeperTrains, switchStates: Uint8Array): void {
    trains.solveBody(train);
    const frontEdge = trains.trainEdge[train] ?? 0;
    const speedLduPerS = trains.trainSpeed[train] ?? 0;
    this.locateFront(train, frontEdge);
    this.releaseBehind(train, trains);
    this.heldBy[train] = NO_TRAIN;
    const mode = this.mode[train] ?? MODE_MANUAL;
    if (mode === MODE_MANUAL || mode === MODE_LINE) {
      this.extendAhead(train, trains, switchStates);
    } else if (mode === MODE_WAITING && speedLduPerS === 0) {
      this.acquireRoute(train, frontEdge, trains);
    }
    const now = this.mode[train];
    if ((now === MODE_WAITING || now === MODE_REVERSING) && speedLduPerS === 0) {
      this.clearAheadLdu[train] = 0;
      return;
    }
    const sFront = (this.ringStartS[this.frontSlot(train)] ?? 0) + (trains.trainOffset[train] ?? 0);
    const toEnd = (this.heldEndS[train] ?? 0) - sFront;
    const held = toEnd - BLOCK_CLEARANCE_LDU;
    if (this.mode[train] === MODE_ROUTED && speedLduPerS === 0 && held <= ARRIVAL_WINDOW_LDU) {
      this.mode[train] = MODE_ARRIVED;
      this.arrivals[train] = (this.arrivals[train] ?? 0) + 1;
    }
    const body = this.bodyGap(train, sFront, trains);
    const limit = this.endsAtBody(train) ? toEnd : held;
    if (body <= limit) this.heldBy[train] = this.gapBy;
    const clear = Math.min(limit, body);
    this.clearAheadLdu[train] = clear > 0 ? clear : 0;
  }

  private placementOf(edge: number): number {
    return this.blocks.graph.edgePlacement[edge] ?? 0;
  }

  private holds(train: number, placement: number): boolean {
    return (this.trainHolds[train * this.blocks.graph.placementCount + placement] ?? 0) > 0;
  }

  private otherHolder(placement: number, train: number): number {
    const owner = this.placementOwner[placement] ?? NO_TRAIN;
    if (owner !== train) return owner;
    if ((this.placementHolders[placement] ?? 0) < 2) return NO_TRAIN;
    for (let other = 0; other < this.trainCapacity; other++) {
      if (other !== train && this.holds(other, placement)) return other;
    }
    return NO_TRAIN;
  }

  private holdsOtherRoute(train: number, edge: number): boolean {
    const placement = this.placementOf(edge);
    const next = this.ringNext[train] ?? 0;
    for (let seq = this.ringHead[train] ?? 0; seq < next; seq++) {
      const held = this.ringEdge[this.slot(train, seq)] ?? 0;
      if (this.placementOf(held) === placement && held >> 1 !== edge >> 1) return true;
    }
    return false;
  }

  private bodyOn(train: number, edge: number, trains: KeeperTrainBodies): boolean {
    const sFront = (this.ringStartS[this.frontSlot(train)] ?? 0) + (trains.trainOffset[train] ?? 0);
    const sTail = sFront - (trains.trainBodyLength[train] ?? 0);
    const front = this.frontSeq[train] ?? 0;
    for (let seq = this.ringHead[train] ?? 0; seq <= front; seq++) {
      const at = this.slot(train, seq);
      const held = this.ringEdge[at] ?? 0;
      if (held >> 1 !== edge >> 1) continue;
      const start = this.ringStartS[at] ?? 0;
      const length = this.blocks.edgeLengthLdu[held] ?? 0;
      const lo = Math.max(0, sTail - start);
      const hi = Math.min(length, sFront - start);
      if (hi <= lo) return false;
      const same = held === edge;
      this.span[SPAN_LO] = same ? lo : length - hi;
      this.span[SPAN_HI] = same ? hi : length - lo;
      this.span[SPAN_EDGE] = held;
      return true;
    }
    return false;
  }

  private bodyGap(train: number, sFront: number, trains: KeeperTrains): number {
    this.gapBy = NO_TRAIN;
    let gap = Number.POSITIVE_INFINITY;
    const next = this.ringNext[train] ?? 0;
    for (let seq = this.frontSeq[train] ?? 0; seq < next; seq++) {
      const at = this.slot(train, seq);
      const edge = this.ringEdge[at] ?? 0;
      const placement = this.placementOf(edge);
      if ((this.placementHolders[placement] ?? 0) < 2) continue;
      const start = this.ringStartS[at] ?? 0;
      for (let other = 0; other < this.trainCapacity; other++) {
        if (other === train || !this.holds(other, placement)) continue;
        if (!this.bodyOn(other, edge, trains)) continue;
        if (start + (this.span[SPAN_HI] ?? 0) <= sFront + UNROUNDED_TOLERANCE_LDU) continue;
        let apart = start + (this.span[SPAN_LO] ?? 0) - sFront;
        const speed = trains.trainSpeed[other] ?? 0;
        if (this.span[SPAN_EDGE] !== edge && speed > 0) {
          apart -= (speed * speed) / (2 * (trains.trainBraking[other] ?? 1));
        }
        if (apart < gap) {
          gap = apart;
          this.gapBy = other;
        }
      }
    }
    return gap;
  }

  private endsAtBody(train: number): boolean {
    const last = this.ringEdge[this.slot(train, (this.ringNext[train] ?? 1) - 1)] ?? 0;
    return (this.placementHolders[this.placementOf(last)] ?? 0) > 1;
  }

  private sharingBlocker(train: number, edge: number, trains: KeeperTrains): number {
    const placement = this.placementOf(edge);
    for (let other = 0; other < this.trainCapacity; other++) {
      if (other === train || !this.holds(other, placement)) continue;
      if (this.holdsOtherRoute(other, edge)) return other;
      if (this.bodyOn(other, edge, trains)) continue;
      if (this.mode[other] !== MODE_MANUAL || (trains.trainSpeed[other] ?? 0) !== 0) return other;
      while ((this.ringNext[other] ?? 0) - 1 > (this.frontSeq[other] ?? 0)) this.dropNewest(other);
      if (this.holds(other, placement) && !this.bodyOn(other, edge, trains)) return other;
    }
    return NO_TRAIN;
  }

  private hold(train: number, edge: number): void {
    const placement = this.placementOf(edge);
    const at = train * this.blocks.graph.placementCount + placement;
    const holds = (this.trainHolds[at] ?? 0) + 1;
    this.trainHolds[at] = holds;
    if (holds !== 1) return;
    const holders = (this.placementHolders[placement] ?? 0) + 1;
    this.placementHolders[placement] = holders;
    if (holders === 1) {
      this.placementOwner[placement] = train;
      const block = this.blocks.placementBlock[placement] ?? 0;
      this.blockHeldPieces[block] = (this.blockHeldPieces[block] ?? 0) + 1;
    }
  }

  private unhold(train: number, edge: number): void {
    const placement = this.placementOf(edge);
    const at = train * this.blocks.graph.placementCount + placement;
    const holds = (this.trainHolds[at] ?? 0) - 1;
    this.trainHolds[at] = holds;
    if (holds !== 0) return;
    const holders = (this.placementHolders[placement] ?? 0) - 1;
    this.placementHolders[placement] = holders;
    if (holders === 0) {
      this.placementOwner[placement] = NO_TRAIN;
      const block = this.blocks.placementBlock[placement] ?? 0;
      this.blockHeldPieces[block] = (this.blockHeldPieces[block] ?? 0) - 1;
    } else if (this.placementOwner[placement] === train) {
      this.placementOwner[placement] = NO_TRAIN;
      for (let other = 0; other < this.trainCapacity; other++) {
        if (other !== train && this.holds(other, placement)) {
          this.placementOwner[placement] = other;
          break;
        }
      }
    }
  }

  private slot(train: number, seq: number): number {
    return train * this.ringCapacity + (seq % this.ringCapacity);
  }

  private frontSlot(train: number): number {
    return this.slot(train, this.frontSeq[train] ?? 0);
  }

  private locateFront(train: number, frontEdge: number): void {
    let seq = this.frontSeq[train] ?? 0;
    const next = this.ringNext[train] ?? 0;
    while (seq < next && this.ringEdge[this.slot(train, seq)] !== frontEdge) seq++;
    if (seq === next) {
      throw new Error(`train ${train} reached edge ${frontEdge}, which it does not hold`);
    }
    this.frontSeq[train] = seq;
  }

  private append(train: number, edge: number): void {
    const next = this.ringNext[train] ?? 0;
    if (next - (this.ringHead[train] ?? 0) >= this.ringCapacity) {
      throw new RangeError(`train ${train} holds more than ${this.ringCapacity} edges`);
    }
    const at = this.slot(train, next);
    const startS = this.heldEndS[train] ?? 0;
    this.ringEdge[at] = edge;
    this.ringStartS[at] = startS;
    this.heldEndS[train] = startS + (this.blocks.edgeLengthLdu[edge] ?? 0);
    this.ringNext[train] = next + 1;
    this.hold(train, edge);
  }

  private dropOldest(train: number): void {
    const head = this.ringHead[train] ?? 0;
    this.ringHead[train] = head + 1;
    this.unhold(train, this.ringEdge[this.slot(train, head)] ?? 0);
  }

  private dropNewest(train: number): void {
    const last = (this.ringNext[train] ?? 1) - 1;
    const at = this.slot(train, last);
    this.ringNext[train] = last;
    this.heldEndS[train] = this.ringStartS[at] ?? 0;
    this.unhold(train, this.ringEdge[at] ?? 0);
  }

  private releaseBehind(train: number, trains: KeeperTrainBodies): void {
    const { edgeLengthLdu } = this.blocks;
    const sTail =
      (this.ringStartS[this.frontSlot(train)] ?? 0) +
      (trains.trainOffset[train] ?? 0) -
      (trains.trainBodyLength[train] ?? 0);
    while ((this.ringHead[train] ?? 0) < (this.frontSeq[train] ?? 0)) {
      const head = this.slot(train, this.ringHead[train] ?? 0);
      const endS = (this.ringStartS[head] ?? 0) + (edgeLengthLdu[this.ringEdge[head] ?? 0] ?? 0);
      if (endS + BLOCK_CLEARANCE_LDU > sTail) break;
      this.dropOldest(train);
    }
  }

  private extendAhead(train: number, trains: KeeperTrains, switchStates: Uint8Array): void {
    const { graph } = this.blocks;
    const speedLduPerS = trains.trainSpeed[train] ?? 0;
    const stopping = (speedLduPerS * speedLduPerS) / (2 * (trains.trainBraking[train] ?? 0));
    const untilS =
      (this.ringStartS[this.frontSlot(train)] ?? 0) +
      (trains.trainOffset[train] ?? 0) +
      stopping +
      2 * BLOCK_CLEARANCE_LDU;
    while ((this.heldEndS[train] ?? 0) < untilS) {
      const last = this.ringEdge[this.slot(train, (this.ringNext[train] ?? 1) - 1)] ?? 0;
      const onLine = this.mode[train] === MODE_LINE && this.lines !== null;
      const next =
        onLine && this.lines ? this.lines.follow(train, last) : nextEdge(graph, last, switchStates);
      if (next < 0) return;
      const blocker = this.sharingBlocker(train, next, trains);
      if (blocker !== NO_TRAIN) {
        this.heldBy[train] = blocker;
        return;
      }
      this.append(train, next);
      if (onLine) {
        const switchId = this.blocks.edgeSwitchSetting(next);
        if (switchId !== NO_SWITCH) switchStates[switchId] = graph.edgeRoute[next] ?? 0;
      }
      if (this.endsAtBody(train)) return;
    }
  }

  private routeHolder(train: number, route: Int32Array, count: number): number {
    for (let i = 1; i < count; i++) {
      const owner = this.otherHolder(this.placementOf(route[i] ?? 0), train);
      if (owner !== NO_TRAIN) return owner;
    }
    return NO_TRAIN;
  }

  private routeIsFree(train: number, route: Int32Array, count: number): boolean {
    return count > 0 && this.routeHolder(train, route, count) === NO_TRAIN;
  }

  private planBehind(train: number, target: number, trains: KeeperTrainBodies): number {
    const sTail =
      (this.ringStartS[this.frontSlot(train)] ?? 0) +
      (trains.trainOffset[train] ?? 0) -
      (trains.trainBodyLength[train] ?? 0);
    let seq = this.ringHead[train] ?? 0;
    const front = this.frontSeq[train] ?? 0;
    while (seq < front) {
      const at = this.slot(train, seq);
      const end =
        (this.ringStartS[at] ?? 0) + (this.blocks.edgeLengthLdu[this.ringEdge[at] ?? 0] ?? 0);
      if (end > sTail) break;
      seq++;
    }
    const at = this.slot(train, seq);
    const tailEdge = this.ringEdge[at] ?? 0;
    const length = this.blocks.edgeLengthLdu[tailEdge] ?? 0;
    const intoTail = sTail - (this.ringStartS[at] ?? 0);
    this.reverseFromOffset[0] = Math.min(Math.max(length - intoTail, 0), length);
    return this.planner.plan(
      reverseEdge(tailEdge),
      this.reverseFromOffset,
      0,
      target,
      this.penalty,
      this.reverseRoute,
    );
  }

  private acquireRoute(train: number, frontEdge: number, trains: KeeperTrains): void {
    for (let p = 0; p < this.penalty.length; p++) {
      this.penalty[p] = this.otherHolder(p, train) === NO_TRAIN ? 0 : this.occupiedPenaltyLdu;
    }
    const target = this.targetBlock[train] ?? NO_BLOCK;
    const count = this.planner.plan(
      frontEdge,
      trains.trainOffset,
      train,
      target,
      this.penalty,
      this.route,
    );
    const ahead = this.routeIsFree(train, this.route, count);
    const aheadLength = this.planner.lastLengthLdu;
    const behindCount = this.planBehind(train, target, trains);
    const behind = this.routeIsFree(train, this.reverseRoute, behindCount);
    if (behind && (!ahead || this.planner.lastLengthLdu < aheadLength)) {
      this.mode[train] = MODE_REVERSING;
      return;
    }
    if (!ahead) {
      this.heldBy[train] = this.routeHolder(train, this.route, count);
      return;
    }
    while ((this.ringNext[train] ?? 0) - 1 > (this.frontSeq[train] ?? 0)) this.dropNewest(train);
    const frontSlot = this.frontSlot(train);
    this.heldEndS[train] =
      (this.ringStartS[frontSlot] ?? 0) +
      (this.blocks.edgeLengthLdu[this.ringEdge[frontSlot] ?? 0] ?? 0);
    for (let i = 1; i < count; i++) this.append(train, this.route[i] ?? 0);
    this.mode[train] = MODE_ROUTED;
  }
}

export function grownArray<T extends Int32Array | Float64Array | Uint8Array | Uint32Array>(
  array: T,
  length: number,
  fill = 0,
): T {
  const Constructor = array.constructor as new (length: number) => T;
  const next = new Constructor(length);
  next.fill(fill);
  next.set(array as T);
  return next;
}
