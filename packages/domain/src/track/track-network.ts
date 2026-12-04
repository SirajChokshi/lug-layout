import {
  HALF_TURN_16,
  POSE16_IDENTITY,
  STUD_LDU,
  ZETA16_COEFFICIENT_COUNT,
  ZETA16_ORDER,
  ZETA16_ZERO,
  composePose16,
  pose16,
  zeta16,
  type Pose16,
  type Zeta16,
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
const ENDS_AT = 0;
const OWNER_AT = 1;
const PIECE_AT = 2;
const NEXT_AT = 3;
const PREVIOUS_AT = 4;
const LIVE_AT = 5;
const MEMBER_HEADER = 6;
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
  owner = new Int32Array(8);
  heldInstance = new Int32Array(8);
  instance = new Int32Array(8);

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

function headingSteps(heading: number): number {
  return ((heading % ZETA16_ORDER) + ZETA16_ORDER) % ZETA16_ORDER;
}

function turnedCoefficient(position: Zeta16, turns: number, power: number): number {
  const source = power - turns;
  if (source >= 0) return Number(position[source] ?? 0n);
  const wrapped = source + COEFFICIENTS;
  if (wrapped >= 0) return -Number(position[wrapped] ?? 0n);
  return Number(position[wrapped + COEFFICIENTS] ?? 0n);
}

function fitsWords(position: Zeta16): boolean {
  for (let k = 0; k < COEFFICIENTS; k++) {
    const coefficient = Number(position[k] ?? 0n);
    if (coefficient < INT32_MIN || coefficient > INT32_MAX) return false;
  }
  return true;
}

function composesInWords(member: NetworkMember): boolean {
  if (!fitsWords(member.ownerFrame.position) || !fitsWords(member.placement.position)) {
    return false;
  }
  for (let end = 0; end < member.ends.length; end++) {
    const pose = member.ends[end]?.pose;
    if (pose && !fitsWords(pose.position)) return false;
  }
  return true;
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
  private holderOwner = new Int32Array(INITIAL_SLOTS);
  private holderPiece = new Uint32Array(INITIAL_SLOTS);
  private holderEnd = new Int32Array(INITIAL_SLOTS);
  private holderInstance = new Int32Array(INITIAL_SLOTS);
  private holderNext = new Int32Array(INITIAL_SLOTS);
  private holders = 0;
  private free = NONE;
  private readonly memberAt = new IntKeyMap(2);
  private readonly memberKey = new Int32Array(2);
  private readonly ownerHead = new IntKeyMap(1);
  private readonly ownerKey = new Int32Array(1);
  private readonly piecePosition = new Float64Array(COEFFICIENTS);
  private pieceHeading = 0;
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
    this.memberAt.clear();
    this.ownerHead.clear();
    this.memberSlotsUsed = 0;
    this.freeMembers.fill(NONE);
    this.memberTotal = 0;
  }

  insert(member: NetworkMember): void {
    const { owner, piece, instance, frame, yPlates, ends } = member;
    checkNetworkId(owner, "owner");
    checkNetworkId(piece, "piece");
    checkNetworkId(instance, "instance");
    checkNetworkId(frame, "frame");
    checkNetworkWord(yPlates, "height");
    if (this.recordOf(owner, piece) !== MISSING) {
      throw new RangeError(`track network member ${owner}:${piece} is already a member`);
    }
    const poses = composesInWords(member) ? null : memberEnds(member);
    if (!poses) this.composePiece(member);
    const record = this.memberRecord(ends.length);
    for (let end = 0; end < ends.length; end++) {
      const plates = yPlates + (ends[end]?.risePlates ?? 0);
      const pose = poses?.[end];
      if (pose) this.writeKey(pose, plates, frame);
      else this.writeEndKey(ends[end]?.pose ?? POSE16_IDENTITY, plates, frame);
      const slot = this.slot();
      const holder = this.allocate();
      this.holderOwner[holder] = owner | 0;
      this.holderPiece[holder] = piece;
      this.holderEnd[holder] = end;
      this.holderInstance[holder] = instance | 0;
      this.holderNext[holder] = this.slotHead[slot] ?? NONE;
      this.slotHead[slot] = holder;
      this.slotCount[slot] = (this.slotCount[slot] ?? 0) + 1;
      this.countAtPoint(1);
      this.memberSlots[record + MEMBER_HEADER + end] = slot;
    }
    this.chain(record, owner, piece);
    this.memberTotal++;
  }

  remove(owner: number, piece: number): void {
    const record = this.recordOf(owner, piece);
    if (record === MISSING) {
      throw new RangeError(`track network member ${owner}:${piece} is not a member`);
    }
    this.removeRecord(record, owner, piece);
  }

  removeOwner(owner: number): number {
    this.ownerKey[0] = owner | 0;
    let record = this.ownerHead.get(this.ownerKey);
    let removed = 0;
    while (record !== MISSING) {
      const next = this.memberSlots[record + NEXT_AT] ?? NONE;
      this.removeRecord(record, owner, (this.memberSlots[record + PIECE_AT] ?? 0) >>> 0);
      removed++;
      record = next;
    }
    return removed;
  }

  private recordOf(owner: number, piece: number): number {
    this.memberKey[0] = owner | 0;
    this.memberKey[1] = piece | 0;
    return this.memberAt.get(this.memberKey);
  }

  private chain(record: number, owner: number, piece: number): void {
    this.ownerKey[0] = owner | 0;
    const head = this.ownerHead.get(this.ownerKey);
    const slots = this.memberSlots;
    slots[record + OWNER_AT] = owner | 0;
    slots[record + PIECE_AT] = piece | 0;
    slots[record + NEXT_AT] = head;
    slots[record + PREVIOUS_AT] = NONE;
    slots[record + LIVE_AT] = 1;
    if (head !== MISSING) slots[head + PREVIOUS_AT] = record;
    this.ownerHead.set(this.ownerKey, record);
    this.memberKey[0] = owner | 0;
    this.memberKey[1] = piece | 0;
    this.memberAt.set(this.memberKey, record);
  }

  private removeRecord(record: number, owner: number, piece: number): void {
    const slots = this.memberSlots;
    const ends = slots[record + ENDS_AT] ?? 0;
    for (let end = 0; end < ends; end++) {
      const slot = slots[record + MEMBER_HEADER + end] ?? 0;
      this.unlink(slot, owner, piece, end);
      this.slotCount[slot] = (this.slotCount[slot] ?? 0) - 1;
      this.copySlotKey(slot);
      this.countAtPoint(-1);
    }
    const next = slots[record + NEXT_AT] ?? NONE;
    const previous = slots[record + PREVIOUS_AT] ?? NONE;
    if (previous === NONE) {
      this.ownerKey[0] = owner | 0;
      this.ownerHead.set(this.ownerKey, next);
    } else slots[previous + NEXT_AT] = next;
    if (next !== NONE) slots[next + PREVIOUS_AT] = previous;
    slots[record + LIVE_AT] = 0;
    this.memberKey[0] = owner | 0;
    this.memberKey[1] = piece | 0;
    this.memberAt.set(this.memberKey, MISSING);
    this.freeMember(record);
    this.memberTotal--;
  }

  private composePiece(member: NetworkMember): void {
    const { ownerFrame, placement } = member;
    const turns = headingSteps(ownerFrame.heading);
    for (let power = 0; power < COEFFICIENTS; power++) {
      this.piecePosition[power] =
        Number(ownerFrame.position[power] ?? 0n) +
        turnedCoefficient(placement.position, turns, power);
    }
    this.pieceHeading = headingSteps(ownerFrame.heading + placement.heading);
  }

  private writeEndKey(local: Pose16, yPlates: number, frame: number): void {
    for (let k = 0; k < COEFFICIENTS; k++) {
      this.key[k] = checkNetworkWord(
        (this.piecePosition[k] ?? 0) + turnedCoefficient(local.position, this.pieceHeading, k),
        "track end coefficient",
      );
    }
    this.key[HEADING_KEY] = headingSteps(this.pieceHeading + local.heading);
    this.key[Y_KEY] = yPlates;
    this.key[FRAME_KEY] = frame | 0;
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
    this.memberSlots[record + ENDS_AT] = ends;
    this.memberSlotsUsed = end;
    return record;
  }

  private freeMember(record: number): void {
    const ends = this.memberSlots[record + ENDS_AT] ?? 0;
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
    const excepting = except !== NO_EXCEPT;
    const excepted = except | 0;
    for (let e = 0; e < this.heldEnds.length; e++) {
      const across = this.joinable(e, pose, except);
      if (across === NONE) continue;
      const heldInstance = (this.heldEnds[e]?.instance ?? NO_TRACK_INSTANCE) | 0;
      for (let h = this.slotHead[across] ?? NONE; h !== NONE; h = this.holderNext[h] ?? NONE) {
        if (excepting && this.holderOwner[h] === excepted) continue;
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
        if (
          this.holderOwner[h] === (partner | 0) &&
          this.holderInstance[h] === (partnerInstance | 0)
        ) {
          return true;
        }
      }
    }
    return false;
  }

  openEnds(): ReadonlyArray<NetworkEndRef> {
    const slots = this.memberSlots;
    const live: number[] = [];
    for (
      let record = 0;
      record < this.memberSlotsUsed;
      record += MEMBER_HEADER + Math.max(slots[record + ENDS_AT] ?? 0, 1)
    ) {
      if (slots[record + LIVE_AT] === 1) live.push(record);
    }
    const ownerOf = (record: number) => (slots[record + OWNER_AT] ?? 0) >>> 0;
    const pieceOf = (record: number) => (slots[record + PIECE_AT] ?? 0) >>> 0;
    live.sort((a, b) => ownerOf(a) - ownerOf(b) || pieceOf(a) - pieceOf(b));
    const open: NetworkEndRef[] = [];
    for (const record of live) {
      const ends = slots[record + ENDS_AT] ?? 0;
      for (let end = 0; end < ends; end++) {
        const slot = slots[record + MEMBER_HEADER + end] ?? 0;
        if (this.slotOpen(slot, NO_EXCEPT)) {
          open.push({ owner: ownerOf(record), piece: pieceOf(record), end });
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
      owner: (this.holderOwner[h] ?? 0) >>> 0,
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
          owner: (this.holderOwner[h] ?? 0) >>> 0,
          piece: this.holderPiece[h] ?? 0,
          end: this.holderEnd[h] ?? 0,
        });
      }
    }
    return holders;
  }

  private slotOf(owner: number, piece: number, end: number): number {
    const record = this.recordOf(owner, piece);
    if (record === MISSING || end < 0 || end >= (this.memberSlots[record + ENDS_AT] ?? 0)) {
      return NONE;
    }
    return this.memberSlots[record + MEMBER_HEADER + end] ?? NONE;
  }

  private joinable(e: number, pose: LatticePose, except: number): number {
    const end = this.heldEnds[e];
    if (!end || pose.x % STUD_LDU !== 0 || pose.z % STUD_LDU !== 0 || this.heldCrowded[e] === 1)
      return NONE;
    this.writeHeldKey(e, pose, end.yPlates + pose.yPlates);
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
    const excepted = except | 0;
    for (let h = this.slotHead[slot] ?? NONE; h !== NONE; h = this.holderNext[h] ?? NONE) {
      if (this.holderOwner[h] === excepted) live--;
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

  private writeHeldKey(e: number, pose: LatticePose, yPlates: number): void {
    const ends = this.heldEnds.length;
    const rot = ((pose.rot % QUARTER_TURNS) + QUARTER_TURNS) % QUARTER_TURNS;
    const turned = (rot * ends + e) * COEFFICIENTS;
    for (let k = 0; k < COEFFICIENTS; k++) this.key[k] = this.heldTurned[turned + k] ?? 0;
    this.key[REAL_AXIS] = checkNetworkWord(
      (this.key[REAL_AXIS] ?? 0) + pose.x / STUD_LDU,
      "track end coefficient",
    );
    this.key[QUARTER_AXIS] = checkNetworkWord(
      (this.key[QUARTER_AXIS] ?? 0) + pose.z / STUD_LDU,
      "track end coefficient",
    );
    this.key[HEADING_KEY] = this.heldHeading[rot * ends + e] ?? 0;
    this.key[Y_KEY] = yPlates;
    this.key[FRAME_KEY] = WORLD_NETWORK_FRAME;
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
      this.holderOwner = grown(this.holderOwner, new Int32Array(capacity));
      this.holderPiece = grown(this.holderPiece, new Uint32Array(capacity));
      this.holderEnd = grown(this.holderEnd, new Int32Array(capacity));
      this.holderInstance = grown(this.holderInstance, new Int32Array(capacity));
      this.holderNext = grown(this.holderNext, new Int32Array(capacity));
    }
    return this.holders++;
  }

  private unlink(slot: number, owner: number, piece: number, end: number): void {
    let previous = NONE;
    for (let h = this.slotHead[slot] ?? NONE; h !== NONE; h = this.holderNext[h] ?? NONE) {
      if (
        this.holderOwner[h] === (owner | 0) &&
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
