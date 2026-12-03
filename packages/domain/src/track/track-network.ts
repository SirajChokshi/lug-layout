import {
  HALF_TURN_16,
  STUD_LDU,
  ZETA16_COEFFICIENT_COUNT,
  ZETA16_ORDER,
  ZETA16_ZERO,
  composePose16,
  pose16,
  zeta16,
  type Pose16,
} from "@brr/math";
import type { CandidatePoses, LatticePose } from "../connect/candidate-poses.ts";
import { IntKeyMap, MISSING } from "../connect/int-key-map.ts";
import { QUARTER_TURNS } from "../connect/lattice-frame.ts";

export const LAID_TRACK_OWNER = 0xffffffff;
export const NO_TRACK_INSTANCE = 0xffffffff;
export const WORLD_NETWORK_FRAME = 0;
export const NO_EXCEPT = -1;

const COEFFICIENTS = ZETA16_COEFFICIENT_COUNT;
const HEADING_KEY = COEFFICIENTS;
const Y_KEY = COEFFICIENTS + 1;
const FRAME_KEY = COEFFICIENTS + 2;
const KEY_INTS = COEFFICIENTS + 3;
const POINT_HEADING = -1;
const REAL_AXIS = 0;
const QUARTER_AXIS = COEFFICIENTS / 2;
const STEPS_PER_TURN = ZETA16_ORDER / QUARTER_TURNS;
const NEAR_MISS_STUDS = 4;
const INITIAL_SLOTS = 64;
const NONE = -1;
const MEMBER_HEADER = 1;
const POOLED_MEMBER_ENDS = 8;
const INT32_MIN = -(2 ** 31);
const INT32_MAX = 2 ** 31 - 1;
const UINT32_MAX = 2 ** 32 - 1;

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

export class NetworkMates {
  count = 0;
  heldEnd = new Int32Array(8);
  owner = new Uint32Array(8);
  heldInstance = new Uint32Array(8);
  instance = new Uint32Array(8);

  clear(): void {
    this.count = 0;
  }

  push(heldEnd: number, owner: number, heldInstance: number, instance: number): void {
    if (this.count === this.heldEnd.length) {
      const capacity = this.count * 2;
      this.heldEnd = grown(this.heldEnd, new Int32Array(capacity));
      this.owner = grown(this.owner, new Uint32Array(capacity));
      this.heldInstance = grown(this.heldInstance, new Uint32Array(capacity));
      this.instance = grown(this.instance, new Uint32Array(capacity));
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

export function headingOfTurn(rot: number): number {
  return (((-rot * STEPS_PER_TURN) % ZETA16_ORDER) + ZETA16_ORDER) % ZETA16_ORDER;
}

export function latticeNetworkFrame(pose: LatticePose): Pose16 | null {
  if (pose.x % STUD_LDU !== 0 || pose.z % STUD_LDU !== 0) return null;
  const position = [...ZETA16_ZERO];
  position[REAL_AXIS] = BigInt(pose.x / STUD_LDU);
  position[QUARTER_AXIS] = BigInt(pose.z / STUD_LDU);
  return pose16(zeta16(position), headingOfTurn(pose.rot));
}

function isIdentity(pose: Pose16): boolean {
  return pose.heading === 0 && pose.position.every((coefficient) => coefficient === 0n);
}

export function memberEnds(member: NetworkMember): ReadonlyArray<Pose16> {
  if (isIdentity(member.ownerFrame) && isIdentity(member.placement)) {
    return member.ends.map((end) => end.pose);
  }
  const piece = composePose16(member.ownerFrame, member.placement);
  return member.ends.map((end) => composePose16(piece, end.pose));
}

export function checkNetworkWord(value: number, what: string): number {
  if (!Number.isInteger(value) || value < INT32_MIN || value > INT32_MAX) {
    throw new RangeError(`${what} ${value} does not fit the track network's int32 words`);
  }
  return value;
}

export function checkNetworkId(value: number, what: string): number {
  if (!Number.isInteger(value) || value < 0 || value > UINT32_MAX) {
    throw new RangeError(`${what} ${value} is not a uint32 track network id`);
  }
  return value;
}

export function coefficientWord(value: bigint, what: string): number {
  return checkNetworkWord(Number(value), what);
}

export class TrackNetwork implements TrackNetworkIndex {
  private readonly index = new IntKeyMap(KEY_INTS);
  private readonly points = new IntKeyMap(KEY_INTS);
  private readonly key = new Int32Array(KEY_INTS);
  private slots = 0;
  private slotPosition = new Int32Array(INITIAL_SLOTS * COEFFICIENTS);
  private slotHeading = new Uint8Array(INITIAL_SLOTS);
  private slotY = new Int32Array(INITIAL_SLOTS);
  private slotFrame = new Uint32Array(INITIAL_SLOTS);
  private slotCount = new Int32Array(INITIAL_SLOTS);
  private slotHead = new Int32Array(INITIAL_SLOTS).fill(NONE);
  private readonly byHeading: number[][] = Array.from({ length: ZETA16_ORDER }, () => []);
  private holderOwner = new Uint32Array(INITIAL_SLOTS);
  private holderPiece = new Uint32Array(INITIAL_SLOTS);
  private holderEnd = new Int32Array(INITIAL_SLOTS);
  private holderInstance = new Uint32Array(INITIAL_SLOTS);
  private holderNext = new Int32Array(INITIAL_SLOTS);
  private holders = 0;
  private free = NONE;
  private readonly members = new Map<number, Map<number, number>>();
  private memberSlots = new Int32Array(INITIAL_SLOTS * (MEMBER_HEADER + 2));
  private memberSlotsUsed = 0;
  private readonly freeMembers = new Int32Array(POOLED_MEMBER_ENDS + 1).fill(NONE);
  private memberTotal = 0;
  private heldEnds: ReadonlyArray<NetworkHeldEnd> = [];
  private heldTurned: Int32Array = new Int32Array(0);
  private heldHeading: Uint8Array = new Uint8Array(0);
  private heldCrowded: Uint8Array = new Uint8Array(0);

  get current(): TrackNetworkIndex {
    return this;
  }

  get memberCount(): number {
    return this.memberTotal;
  }

  clear(): void {
    this.index.clear();
    this.points.clear();
    this.slots = 0;
    for (const bucket of this.byHeading) bucket.length = 0;
    this.holders = 0;
    this.free = NONE;
    this.members.clear();
    this.memberSlotsUsed = 0;
    this.freeMembers.fill(NONE);
    this.memberTotal = 0;
  }

  insert(member: NetworkMember): void {
    const { owner, piece, instance, frame, yPlates } = member;
    checkNetworkId(owner, "owner");
    checkNetworkId(piece, "piece");
    checkNetworkId(instance, "instance");
    checkNetworkId(frame, "frame");
    checkNetworkWord(yPlates, "height");
    if (this.members.get(owner)?.has(piece)) {
      throw new RangeError(`track network member ${owner}:${piece} is already a member`);
    }
    const poses = memberEnds(member);
    const record = this.memberRecord(poses.length);
    poses.forEach((pose, end) => {
      this.writeKey(pose, yPlates + (member.ends[end]?.risePlates ?? 0), frame);
      const slot = this.slot();
      const holder = this.allocate();
      this.holderOwner[holder] = owner;
      this.holderPiece[holder] = piece;
      this.holderEnd[holder] = end;
      this.holderInstance[holder] = instance;
      this.holderNext[holder] = this.slotHead[slot] ?? NONE;
      this.slotHead[slot] = holder;
      this.slotCount[slot] = (this.slotCount[slot] ?? 0) + 1;
      this.countAtPoint(1);
      this.memberSlots[record + MEMBER_HEADER + end] = slot;
    });
    let pieces = this.members.get(owner);
    if (!pieces) {
      pieces = new Map();
      this.members.set(owner, pieces);
    }
    pieces.set(piece, record);
    this.memberTotal++;
  }

  remove(owner: number, piece: number): void {
    const pieces = this.members.get(owner);
    const record = pieces?.get(piece);
    if (!pieces || record === undefined) {
      throw new RangeError(`track network member ${owner}:${piece} is not a member`);
    }
    const ends = this.memberSlots[record] ?? 0;
    for (let end = 0; end < ends; end++) {
      const slot = this.memberSlots[record + MEMBER_HEADER + end] ?? 0;
      this.unlink(slot, owner, piece, end);
      this.slotCount[slot] = (this.slotCount[slot] ?? 0) - 1;
      this.copySlotKey(slot);
      this.countAtPoint(-1);
    }
    this.freeMember(record);
    pieces.delete(piece);
    if (pieces.size === 0) this.members.delete(owner);
    this.memberTotal--;
  }

  removeOwner(owner: number): number {
    const pieces = this.members.get(owner);
    if (!pieces) return 0;
    const owned = [...pieces.keys()];
    for (const piece of owned) this.remove(owner, piece);
    return owned.length;
  }

  private memberRecord(ends: number): number {
    const pooled = ends <= POOLED_MEMBER_ENDS ? (this.freeMembers[ends] ?? NONE) : NONE;
    if (pooled !== NONE) {
      this.freeMembers[ends] = this.memberSlots[pooled + MEMBER_HEADER] ?? NONE;
      return pooled;
    }
    const record = this.memberSlotsUsed;
    const end = record + MEMBER_HEADER + Math.max(ends, 1);
    if (end > this.memberSlots.length) {
      const wider = new Int32Array(Math.max(end, this.memberSlots.length * 2));
      wider.set(this.memberSlots);
      this.memberSlots = wider;
    }
    this.memberSlots[record] = ends;
    this.memberSlotsUsed = end;
    return record;
  }

  private freeMember(record: number): void {
    const ends = this.memberSlots[record] ?? 0;
    if (ends > POOLED_MEMBER_ENDS) return;
    this.memberSlots[record + MEMBER_HEADER] = this.freeMembers[ends] ?? NONE;
    this.freeMembers[ends] = record;
  }

  hold(ends: ReadonlyArray<NetworkHeldEnd>): void {
    this.heldEnds = ends;
    this.heldTurned = new Int32Array(QUARTER_TURNS * ends.length * COEFFICIENTS);
    this.heldHeading = new Uint8Array(QUARTER_TURNS * ends.length);
    for (let rot = 0; rot < QUARTER_TURNS; rot++) {
      const frame = pose16(ZETA16_ZERO, headingOfTurn(rot));
      ends.forEach((end, e) => {
        const turned = composePose16(frame, end.pose);
        const at = (rot * ends.length + e) * COEFFICIENTS;
        for (let k = 0; k < COEFFICIENTS; k++) {
          this.heldTurned[at + k] = coefficientWord(turned.position[k] ?? 0n, "held coefficient");
        }
        this.heldHeading[rot * ends.length + e] = turned.heading;
      });
    }
    this.heldCrowded = Uint8Array.from(ends, (end, e) =>
      ends.some(
        (other, o) =>
          o !== e &&
          other.yPlates === end.yPlates &&
          other.pose.position.every((coefficient, k) => coefficient === end.pose.position[k]),
      )
        ? 1
        : 0,
    );
  }

  propose(window: NetworkWindow, except: number, out: CandidatePoses): void {
    const reach = (window.cells + NEAR_MISS_STUDS) * STUD_LDU;
    const reachSquared = reach * reach;
    const ends = this.heldEnds.length;
    for (let t = 0; t < Math.min(window.turns, QUARTER_TURNS); t++) {
      const rot = (window.rot + t) % QUARTER_TURNS;
      for (let e = 0; e < ends; e++) {
        if (this.heldCrowded[e] === 1) continue;
        const at = (rot * ends + e) * COEFFICIENTS;
        const facing = ((this.heldHeading[rot * ends + e] ?? 0) + HALF_TURN_16) % ZETA16_ORDER;
        const bucket = this.byHeading[facing] ?? [];
        for (let b = 0; b < bucket.length; b++) {
          const slot = bucket[b] ?? 0;
          if (this.liveExcept(slot, except) === 0) continue;
          if (!this.offAxisEqual(slot, at)) continue;
          const x =
            ((this.slotPosition[slot * COEFFICIENTS + REAL_AXIS] ?? 0) -
              (this.heldTurned[at + REAL_AXIS] ?? 0)) *
            STUD_LDU;
          const z =
            ((this.slotPosition[slot * COEFFICIENTS + QUARTER_AXIS] ?? 0) -
              (this.heldTurned[at + QUARTER_AXIS] ?? 0)) *
            STUD_LDU;
          const dx = x - window.x;
          const dz = z - window.z;
          if (dx * dx + dz * dz > reachSquared) continue;
          this.copySlotKey(slot);
          if (this.pointLive(except) !== 1) continue;
          out.add(x, z, (this.slotY[slot] ?? 0) - (this.heldEnds[e]?.yPlates ?? 0), rot);
        }
      }
    }
  }

  count(pose: LatticePose, except: number): number {
    let n = 0;
    for (let e = 0; e < this.heldEnds.length; e++) {
      const across = this.joinable(e, pose, except);
      if (across !== NONE) n += this.liveExcept(across, except);
    }
    return n;
  }

  mates(pose: LatticePose, except: number, out: NetworkMates): void {
    out.clear();
    for (let e = 0; e < this.heldEnds.length; e++) {
      const across = this.joinable(e, pose, except);
      if (across === NONE) continue;
      const heldInstance = this.heldEnds[e]?.instance ?? NO_TRACK_INSTANCE;
      for (let h = this.slotHead[across] ?? NONE; h !== NONE; h = this.holderNext[h] ?? NONE) {
        if (this.holderOwner[h] === except) continue;
        out.push(e, this.holderOwner[h] ?? 0, heldInstance, this.holderInstance[h] ?? 0);
      }
    }
  }

  joinsPart(
    pose: LatticePose,
    except: number,
    instance: number,
    partner: number,
    partnerInstance: number,
  ): boolean {
    if (partner === except) return false;
    for (let e = 0; e < this.heldEnds.length; e++) {
      if (this.heldEnds[e]?.instance !== instance) continue;
      const across = this.joinable(e, pose, except);
      if (across === NONE) continue;
      for (let h = this.slotHead[across] ?? NONE; h !== NONE; h = this.holderNext[h] ?? NONE) {
        if (this.holderOwner[h] === partner && this.holderInstance[h] === partnerInstance) {
          return true;
        }
      }
    }
    return false;
  }

  openEnds(): ReadonlyArray<NetworkEndRef> {
    const open: NetworkEndRef[] = [];
    const owners = [...this.members.keys()].toSorted((a, b) => a - b);
    for (const owner of owners) {
      const pieces = this.members.get(owner);
      if (!pieces) continue;
      for (const piece of [...pieces.keys()].toSorted((a, b) => a - b)) {
        const record = pieces.get(piece);
        if (record === undefined) continue;
        const ends = this.memberSlots[record] ?? 0;
        for (let end = 0; end < ends; end++) {
          const slot = this.memberSlots[record + MEMBER_HEADER + end] ?? 0;
          if (this.slotOpen(slot, NO_EXCEPT)) open.push({ owner, piece, end });
        }
      }
    }
    return open;
  }

  joins(): number {
    let pairs = 0;
    for (let slot = 0; slot < this.slots; slot++) {
      if ((this.slotHeading[slot] ?? 0) >= HALF_TURN_16) continue;
      if (this.joined(slot, NO_EXCEPT)) pairs++;
    }
    return pairs;
  }

  partner(owner: number, piece: number, end: number): NetworkEndRef | null {
    const slot = this.slotOf(owner, piece, end);
    if (slot === NONE || !this.joined(slot, NO_EXCEPT)) return null;
    this.copySlotKey(slot);
    this.key[HEADING_KEY] = ((this.key[HEADING_KEY] ?? 0) + HALF_TURN_16) % ZETA16_ORDER;
    const across = this.index.get(this.key);
    const h = across === MISSING ? NONE : (this.slotHead[across] ?? NONE);
    if (h === NONE) return null;
    return {
      owner: this.holderOwner[h] ?? 0,
      piece: this.holderPiece[h] ?? 0,
      end: this.holderEnd[h] ?? 0,
    };
  }

  pointHolders(owner: number, piece: number, end: number): ReadonlyArray<NetworkEndRef> {
    const slot = this.slotOf(owner, piece, end);
    if (slot === NONE) return [];
    const holders: NetworkEndRef[] = [];
    this.copySlotKey(slot);
    for (let heading = 0; heading < ZETA16_ORDER; heading++) {
      this.key[HEADING_KEY] = heading;
      const at = this.index.get(this.key);
      if (at === MISSING) continue;
      for (let h = this.slotHead[at] ?? NONE; h !== NONE; h = this.holderNext[h] ?? NONE) {
        holders.push({
          owner: this.holderOwner[h] ?? 0,
          piece: this.holderPiece[h] ?? 0,
          end: this.holderEnd[h] ?? 0,
        });
      }
    }
    return holders;
  }

  private slotOf(owner: number, piece: number, end: number): number {
    const record = this.members.get(owner)?.get(piece);
    if (record === undefined || end < 0 || end >= (this.memberSlots[record] ?? 0)) return NONE;
    return this.memberSlots[record + MEMBER_HEADER + end] ?? NONE;
  }

  private joinable(e: number, pose: LatticePose, except: number): number {
    const end = this.heldEnds[e];
    const frame = latticeNetworkFrame(pose);
    if (!end || !frame || this.heldCrowded[e] === 1) return NONE;
    this.writeKey(composePose16(frame, end.pose), end.yPlates + pose.yPlates, WORLD_NETWORK_FRAME);
    if (this.pointLive(except) !== 1) return NONE;
    this.key[HEADING_KEY] = ((this.key[HEADING_KEY] ?? 0) + HALF_TURN_16) % ZETA16_ORDER;
    const across = this.index.get(this.key);
    return across === MISSING || this.liveExcept(across, except) !== 1 ? NONE : across;
  }

  private joined(slot: number, except: number): boolean {
    if (this.liveExcept(slot, except) !== 1) return false;
    this.copySlotKey(slot);
    if (this.pointLive(except) !== 2) return false;
    this.key[HEADING_KEY] = ((this.key[HEADING_KEY] ?? 0) + HALF_TURN_16) % ZETA16_ORDER;
    return this.liveAt(except) === 1;
  }

  private slotOpen(slot: number, except: number): boolean {
    return !this.joined(slot, except);
  }

  private countAtPoint(change: number): void {
    const heading = this.key[HEADING_KEY] ?? 0;
    this.key[HEADING_KEY] = POINT_HEADING;
    const known = this.points.get(this.key);
    this.points.set(this.key, (known === MISSING ? 0 : known) + change);
    this.key[HEADING_KEY] = heading;
  }

  private pointLive(except: number): number {
    const heading = this.key[HEADING_KEY] ?? 0;
    if (except === NO_EXCEPT) {
      this.key[HEADING_KEY] = POINT_HEADING;
      const known = this.points.get(this.key);
      this.key[HEADING_KEY] = heading;
      return known === MISSING ? 0 : known;
    }
    let live = 0;
    for (let h = 0; h < ZETA16_ORDER; h++) {
      this.key[HEADING_KEY] = h;
      live += this.liveAt(except);
    }
    this.key[HEADING_KEY] = heading;
    return live;
  }

  private liveAt(except: number): number {
    const slot = this.index.get(this.key);
    return slot === MISSING ? 0 : this.liveExcept(slot, except);
  }

  private liveExcept(slot: number, except: number): number {
    let live = this.slotCount[slot] ?? 0;
    if (except === NO_EXCEPT) return live;
    for (let h = this.slotHead[slot] ?? NONE; h !== NONE; h = this.holderNext[h] ?? NONE) {
      if (this.holderOwner[h] === except) live--;
    }
    return live;
  }

  private offAxisEqual(slot: number, heldAt: number): boolean {
    const from = slot * COEFFICIENTS;
    for (let k = 0; k < COEFFICIENTS; k++) {
      if (k === REAL_AXIS || k === QUARTER_AXIS) continue;
      if (this.slotPosition[from + k] !== this.heldTurned[heldAt + k]) return false;
    }
    return true;
  }

  private writeKey(pose: Pose16, yPlates: number, frame: number): void {
    for (let k = 0; k < COEFFICIENTS; k++) {
      this.key[k] = coefficientWord(pose.position[k] ?? 0n, "track end coefficient");
    }
    this.key[HEADING_KEY] = pose.heading;
    this.key[Y_KEY] = yPlates;
    this.key[FRAME_KEY] = frame | 0;
  }

  private copySlotKey(slot: number): void {
    const from = slot * COEFFICIENTS;
    for (let k = 0; k < COEFFICIENTS; k++) this.key[k] = this.slotPosition[from + k] ?? 0;
    this.key[HEADING_KEY] = this.slotHeading[slot] ?? 0;
    this.key[Y_KEY] = this.slotY[slot] ?? 0;
    this.key[FRAME_KEY] = (this.slotFrame[slot] ?? 0) | 0;
  }

  private slot(): number {
    const known = this.index.get(this.key);
    if (known !== MISSING) return known;
    if (this.slots === this.slotCount.length) this.growSlots();
    const slot = this.slots++;
    this.slotPosition.set(this.key.subarray(0, COEFFICIENTS), slot * COEFFICIENTS);
    this.slotHeading[slot] = this.key[HEADING_KEY] ?? 0;
    this.slotY[slot] = this.key[Y_KEY] ?? 0;
    this.slotFrame[slot] = (this.key[FRAME_KEY] ?? 0) >>> 0;
    this.slotCount[slot] = 0;
    this.slotHead[slot] = NONE;
    if (this.slotFrame[slot] === WORLD_NETWORK_FRAME)
      this.byHeading[this.slotHeading[slot] ?? 0]?.push(slot);
    this.index.set(this.key, slot);
    return slot;
  }

  private allocate(): number {
    if (this.free !== NONE) {
      const holder = this.free;
      this.free = this.holderNext[holder] ?? NONE;
      return holder;
    }
    if (this.holders === this.holderOwner.length) {
      const capacity = this.holders * 2;
      this.holderOwner = grown(this.holderOwner, new Uint32Array(capacity));
      this.holderPiece = grown(this.holderPiece, new Uint32Array(capacity));
      this.holderEnd = grown(this.holderEnd, new Int32Array(capacity));
      this.holderInstance = grown(this.holderInstance, new Uint32Array(capacity));
      this.holderNext = grown(this.holderNext, new Int32Array(capacity));
    }
    return this.holders++;
  }

  private unlink(slot: number, owner: number, piece: number, end: number): void {
    let previous = NONE;
    for (let h = this.slotHead[slot] ?? NONE; h !== NONE; h = this.holderNext[h] ?? NONE) {
      if (
        this.holderOwner[h] === owner &&
        this.holderPiece[h] === piece &&
        this.holderEnd[h] === end
      ) {
        const next = this.holderNext[h] ?? NONE;
        if (previous === NONE) this.slotHead[slot] = next;
        else this.holderNext[previous] = next;
        this.holderNext[h] = this.free;
        this.free = h;
        return;
      }
      previous = h;
    }
  }

  private growSlots(): void {
    const capacity = this.slotCount.length * 2;
    this.slotPosition = grown(this.slotPosition, new Int32Array(capacity * COEFFICIENTS));
    this.slotHeading = grown(this.slotHeading, new Uint8Array(capacity));
    this.slotY = grown(this.slotY, new Int32Array(capacity));
    this.slotFrame = grown(this.slotFrame, new Uint32Array(capacity));
    this.slotCount = grown(this.slotCount, new Int32Array(capacity));
    this.slotHead = grown(this.slotHead, new Int32Array(capacity).fill(NONE));
  }
}

function grown<T extends Int32Array | Uint32Array | Uint8Array>(from: T, to: T): T {
  to.set(from);
  return to;
}
