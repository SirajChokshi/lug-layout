import {
  STUD_LDU,
  ZETA16_COEFFICIENT_COUNT,
  ZETA16_ORDER,
  ZETA16_ZERO,
  pose16,
  zeta16,
  type Pose16,
} from "@brr/math";
import type { CandidatePoses, LatticePose } from "../connect/candidate-poses.ts";
import { QUARTER_TURNS } from "../connect/lattice-frame.ts";

export const LAID_TRACK_OWNER = 0xffffffff;
export const NO_TRACK_INSTANCE = 0xffffffff;
export const WORLD_NETWORK_FRAME = 0;
export const NO_EXCEPT = -1;

const REAL_AXIS = 0;
const QUARTER_AXIS = ZETA16_COEFFICIENT_COUNT / 2;
const STEPS_PER_TURN = ZETA16_ORDER / QUARTER_TURNS;
const FIRST_MATES = 8;

export interface NetworkPieceEnd {
  readonly pose: Pose16;
  readonly risePlates: number;
}

export interface NetworkMember {
  readonly owner: number;
  readonly piece: number;
  readonly instance: number;
  readonly frame: number;
  readonly yPlates: number;
  readonly ownerFrame: Pose16;
  readonly placement: Pose16;
  readonly ends: ReadonlyArray<NetworkPieceEnd>;
}

export interface NetworkHeldEnd {
  readonly pose: Pose16;
  readonly yPlates: number;
  readonly instance: number;
}

export interface NetworkEndRef {
  readonly owner: number;
  readonly piece: number;
  readonly end: number;
}

export interface NetworkWindow extends LatticePose {
  readonly turns: number;
  readonly cells: number;
}

function grown<T extends Int32Array>(from: T, to: T): T {
  to.set(from);
  return to;
}

export class NetworkMates {
  count = 0;
  heldEnd = new Int32Array(FIRST_MATES);
  owner = new Int32Array(FIRST_MATES);
  heldInstance = new Int32Array(FIRST_MATES);
  instance = new Int32Array(FIRST_MATES);

  clear(): void {
    this.count = 0;
  }

  push(heldEnd: number, owner: number, heldInstance: number, instance: number): void {
    if (this.count === this.heldEnd.length) {
      const capacity = this.count * 2;
      this.heldEnd = grown(this.heldEnd, new Int32Array(capacity));
      this.owner = grown(this.owner, new Int32Array(capacity));
      this.heldInstance = grown(this.heldInstance, new Int32Array(capacity));
      this.instance = grown(this.instance, new Int32Array(capacity));
    }
    const k = this.count++;
    this.heldEnd[k] = heldEnd;
    this.owner[k] = owner;
    this.heldInstance[k] = heldInstance;
    this.instance[k] = instance;
  }
}

export interface TrackNetworkIndex {
  readonly current: TrackNetworkIndex;
  readonly memberCount: number;
  clear(): void;
  insert(member: NetworkMember): void;
  remove(owner: number, piece: number): void;
  removeOwner(owner: number): number;
  withdrawOwner(owner: number): number;
  hold(ends: ReadonlyArray<NetworkHeldEnd>): void;
  propose(window: NetworkWindow, except: number, out: CandidatePoses): void;
  count(pose: LatticePose, except: number): number;
  mates(pose: LatticePose, except: number, out: NetworkMates): void;
  joinsPart(
    pose: LatticePose,
    except: number,
    instance: number,
    partner: number,
    partnerInstance: number,
  ): boolean;
  openEnds(): ReadonlyArray<NetworkEndRef>;
  joins(): number;
  partner(owner: number, piece: number, end: number): NetworkEndRef | null;
  pointHolders(owner: number, piece: number, end: number): ReadonlyArray<NetworkEndRef>;
}

function headingOfTurn(rot: number): number {
  return (((-rot * STEPS_PER_TURN) % ZETA16_ORDER) + ZETA16_ORDER) % ZETA16_ORDER;
}

export function latticeNetworkFrame(pose: LatticePose): Pose16 | null {
  if (pose.x % STUD_LDU !== 0 || pose.z % STUD_LDU !== 0) return null;
  const position = [...ZETA16_ZERO];
  position[REAL_AXIS] = BigInt(pose.x / STUD_LDU);
  position[QUARTER_AXIS] = BigInt(pose.z / STUD_LDU);
  return pose16(zeta16(position), headingOfTurn(pose.rot));
}
