import { ZETA16_COEFFICIENT_COUNT, type Pose16 } from "@brr/math";
import type { CandidatePoses, LatticePose } from "../connect/candidate-poses.ts";
import { IntKeyMap, MISSING } from "../connect/int-key-map.ts";
import type { LayoutKernel } from "../layout-kernel.ts";
import {
  checkNetworkId,
  checkNetworkWord,
  coefficientWord,
  poseFitsNetworkWords,
  type NetworkEndRef,
  type NetworkHeldEnd,
  type NetworkMates,
  type NetworkMember,
  type NetworkWindow,
  type TrackNetworkIndex,
  NO_EXCEPT,
} from "./track-network.ts";

const COEFFICIENTS = ZETA16_COEFFICIENT_COUNT;
const POSE_WORDS = COEFFICIENTS + 1;
const PIECE_END_WORDS = POSE_WORDS + 1;
const HELD_END_WORDS = POSE_WORDS + 2;
const POSE_OUT_WORDS = 4;
const MATE_OUT_WORDS = 4;
const END_OUT_WORDS = 3;
const MEMBER_KEY_INTS = 2;

function writePose(words: Uint32Array, at: number, pose: Pose16): void {
  for (let k = 0; k < COEFFICIENTS; k++) {
    words[at + k] = coefficientWord(pose.position[k] ?? 0n, "track coefficient") >>> 0;
  }
  words[at + COEFFICIENTS] = pose.heading;
}

function heldEndWords(ends: ReadonlyArray<NetworkHeldEnd>): Uint32Array {
  const words = new Uint32Array(1 + ends.length * HELD_END_WORDS);
  words[0] = ends.length;
  ends.forEach((end, e) => {
    const at = 1 + e * HELD_END_WORDS;
    writePose(words, at, end.pose);
    words[at + POSE_WORDS] = checkNetworkWord(end.yPlates, "height") >>> 0;
    words[at + POSE_WORDS + 1] = checkNetworkId(end.instance, "instance");
  });
  return words;
}

function exceptOwner(except: number): number {
  return except === NO_EXCEPT ? 0 : checkNetworkId(except, "owner");
}

function hasExcept(except: number): number {
  return except === NO_EXCEPT ? 0 : 1;
}

const ID_OWNER = 0;
const ID_PIECE = 1;
const ID_INSTANCE = 2;
const ID_FRAME = 3;
const ID_HEIGHT = 4;
const ID_WORDS = 5;

interface EncodedMember {
  readonly ids: Int32Array;
  readonly words: Uint32Array;
  fits: boolean;
  ownerFrame: Pose16;
  placement: Pose16;
  ends: NetworkMember["ends"];
}

function fitsKernelWords(member: NetworkMember): boolean {
  if (!poseFitsNetworkWords(member.ownerFrame) || !poseFitsNetworkWords(member.placement)) {
    return false;
  }
  const { ends } = member;
  for (let e = 0; e < ends.length; e++) {
    const end = ends[e];
    if (end && !poseFitsNetworkWords(end.pose)) return false;
  }
  return true;
}

function memberWordCount(member: NetworkMember): number {
  return 2 * POSE_WORDS + 1 + member.ends.length * PIECE_END_WORDS;
}

function writeMemberIds(ids: Int32Array, member: NetworkMember): void {
  ids[ID_OWNER] = checkNetworkId(member.owner, "owner");
  ids[ID_PIECE] = checkNetworkId(member.piece, "piece");
  ids[ID_INSTANCE] = checkNetworkId(member.instance, "instance");
  ids[ID_FRAME] = checkNetworkId(member.frame, "frame");
  ids[ID_HEIGHT] = checkNetworkWord(member.yPlates, "height");
}

function idsMatch(ids: Int32Array, member: NetworkMember): boolean {
  return (
    ids[ID_OWNER] === (member.owner | 0) &&
    ids[ID_PIECE] === (member.piece | 0) &&
    ids[ID_INSTANCE] === (member.instance | 0) &&
    ids[ID_FRAME] === (member.frame | 0) &&
    ids[ID_HEIGHT] === (member.yPlates | 0)
  );
}

function writeMemberWords(words: Uint32Array, member: NetworkMember): void {
  const { ends } = member;
  writePose(words, 0, member.ownerFrame);
  writePose(words, POSE_WORDS, member.placement);
  words[2 * POSE_WORDS] = ends.length;
  for (let e = 0; e < ends.length; e++) {
    const end = ends[e];
    if (!end) continue;
    const at = 2 * POSE_WORDS + 1 + e * PIECE_END_WORDS;
    writePose(words, at, end.pose);
    words[at + POSE_WORDS] = checkNetworkWord(end.risePlates, "rise") >>> 0;
  }
}

function encodedMember(member: NetworkMember): EncodedMember {
  const fits = fitsKernelWords(member);
  const words = new Uint32Array(memberWordCount(member));
  if (fits) writeMemberWords(words, member);
  const ids = new Int32Array(ID_WORDS);
  writeMemberIds(ids, member);
  return {
    ids,
    words,
    fits,
    ownerFrame: member.ownerFrame,
    placement: member.placement,
    ends: member.ends,
  };
}

export class KernelTrackNetwork implements TrackNetworkIndex {
  private readonly slots = new IntKeyMap(MEMBER_KEY_INTS);
  private readonly slotKey = new Int32Array(MEMBER_KEY_INTS);
  private readonly slotOwners: number[] = [];
  private readonly slotPieces: number[] = [];
  private readonly registered: Array<NetworkMember | null> = [];
  private readonly encodings: Array<EncodedMember | null> = [];
  private readonly heldWords = new WeakMap<ReadonlyArray<NetworkHeldEnd>, Uint32Array>();

  constructor(private readonly kernel: LayoutKernel) {
    kernel.networkClear();
  }

  get current(): TrackNetworkIndex {
    return this;
  }

  get memberCount(): number {
    return this.kernel.networkMembers();
  }

  clear(): void {
    this.kernel.networkClear();
    this.slots.clear();
    this.slotOwners.length = 0;
    this.slotPieces.length = 0;
    this.registered.length = 0;
    this.encodings.length = 0;
  }

  accepts(member: NetworkMember): boolean {
    return this.encodedAt(this.slotOf(member.owner | 0, member.piece | 0), member).fits;
  }

  liveMembers(): ReadonlyArray<NetworkMember> {
    return this.registered.filter((member): member is NetworkMember => member !== null);
  }

  insert(member: NetworkMember): void {
    const slot = this.slotOf(member.owner | 0, member.piece | 0);
    const encoded = this.encodedAt(slot, member);
    if (!encoded.fits) {
      throw new RangeError(
        `track network member ${member.owner}:${member.piece} has a pose past the layout kernel's int32 words`,
      );
    }
    const { ids, words } = encoded;
    this.kernel.networkInsert(
      ids[ID_OWNER] ?? 0,
      ids[ID_PIECE] ?? 0,
      ids[ID_INSTANCE] ?? 0,
      ids[ID_FRAME] ?? 0,
      ids[ID_HEIGHT] ?? 0,
      words,
    );
    this.registered[slot] = member;
  }

  private slotOf(owner: number, piece: number): number {
    this.slotKey[0] = owner;
    this.slotKey[1] = piece;
    const known = this.slots.get(this.slotKey);
    if (known !== MISSING) return known;
    const slot = this.slotOwners.length;
    this.slots.set(this.slotKey, slot);
    this.slotOwners.push(owner);
    this.slotPieces.push(piece);
    this.registered.push(null);
    this.encodings.push(null);
    return slot;
  }

  private encodedAt(slot: number, member: NetworkMember): EncodedMember {
    const known = this.encodings[slot];
    if (!known || known.words.length !== memberWordCount(member)) {
      const made = encodedMember(member);
      this.encodings[slot] = made;
      return made;
    }
    if (
      known.ownerFrame !== member.ownerFrame ||
      known.placement !== member.placement ||
      known.ends !== member.ends
    ) {
      known.fits = fitsKernelWords(member);
      if (known.fits) writeMemberWords(known.words, member);
      known.ownerFrame = member.ownerFrame;
      known.placement = member.placement;
      known.ends = member.ends;
    }
    if (!idsMatch(known.ids, member)) writeMemberIds(known.ids, member);
    return known;
  }

  remove(owner: number, piece: number): void {
    this.kernel.networkRemove(owner, piece);
    this.slotKey[0] = owner;
    this.slotKey[1] = piece;
    const slot = this.slots.get(this.slotKey);
    if (slot !== MISSING) this.registered[slot] = null;
  }

  withdrawOwner(owner: number): number {
    const key = owner | 0;
    for (let slot = 0; slot < this.slotOwners.length; slot++) {
      if (this.slotOwners[slot] === key) this.registered[slot] = null;
    }
    return this.kernel.networkRemoveOwner(owner);
  }

  removeOwner(owner: number): number {
    const removed = this.withdrawOwner(owner);
    this.forgetOwner(owner | 0);
    return removed;
  }

  private forgetOwner(key: number): void {
    let kept = 0;
    for (let slot = 0; slot < this.slotOwners.length; slot++) {
      const slotOwner = this.slotOwners[slot] ?? 0;
      if (slotOwner === key) continue;
      this.slotOwners[kept] = slotOwner;
      this.slotPieces[kept] = this.slotPieces[slot] ?? 0;
      this.registered[kept] = this.registered[slot] ?? null;
      this.encodings[kept] = this.encodings[slot] ?? null;
      kept++;
    }
    if (kept === this.slotOwners.length) return;
    this.slotOwners.length = kept;
    this.slotPieces.length = kept;
    this.registered.length = kept;
    this.encodings.length = kept;
    this.slots.clear();
    for (let slot = 0; slot < kept; slot++) {
      this.slotKey[0] = this.slotOwners[slot] ?? 0;
      this.slotKey[1] = this.slotPieces[slot] ?? 0;
      this.slots.set(this.slotKey, slot);
    }
  }

  hold(ends: ReadonlyArray<NetworkHeldEnd>): void {
    let words = this.heldWords.get(ends);
    if (!words) {
      words = heldEndWords(ends);
      this.heldWords.set(ends, words);
    }
    this.kernel.networkHold(words);
  }

  propose(window: NetworkWindow, except: number, out: CandidatePoses): void {
    const count = this.kernel.networkPropose(
      window,
      window.turns,
      window.cells,
      exceptOwner(except),
      hasExcept(except),
    );
    const poses = this.kernel.outSignedWords();
    const first = this.kernel.outAt();
    for (let row = 0; row < count; row++) {
      const at = first + row * POSE_OUT_WORDS;
      out.add(poses[at] ?? 0, poses[at + 1] ?? 0, poses[at + 2] ?? 0, poses[at + 3] ?? 0);
    }
  }

  count(pose: LatticePose, except: number): number {
    return this.kernel.networkCount(pose, exceptOwner(except), hasExcept(except));
  }

  mates(pose: LatticePose, except: number, out: NetworkMates): void {
    out.clear();
    const count = this.kernel.networkMates(pose, exceptOwner(except), hasExcept(except));
    const rows = this.kernel.outSignedWords();
    const first = this.kernel.outAt();
    for (let row = 0; row < count; row++) {
      const at = first + row * MATE_OUT_WORDS;
      out.push(rows[at] ?? 0, rows[at + 1] ?? 0, rows[at + 2] ?? 0, rows[at + 3] ?? 0);
    }
  }

  joinsPart(
    pose: LatticePose,
    except: number,
    instance: number,
    partner: number,
    partnerInstance: number,
  ): boolean {
    return this.kernel.networkJoinsPart(
      pose,
      exceptOwner(except),
      hasExcept(except),
      instance,
      partner,
      partnerInstance,
    );
  }

  openEnds(): ReadonlyArray<NetworkEndRef> {
    const rows = this.kernel.networkOpenEnds();
    const open: NetworkEndRef[] = [];
    for (let at = 0; at < rows.length; at += END_OUT_WORDS) {
      open.push({ owner: rows[at] ?? 0, piece: rows[at + 1] ?? 0, end: rows[at + 2] ?? 0 });
    }
    return open;
  }

  joins(): number {
    return this.kernel.networkJoins();
  }

  partner(owner: number, piece: number, end: number): NetworkEndRef | null {
    const rows = this.kernel.networkPartner(owner >>> 0, piece >>> 0, end >>> 0);
    return rows.length < END_OUT_WORDS
      ? null
      : { owner: rows[0] ?? 0, piece: rows[1] ?? 0, end: rows[2] ?? 0 };
  }

  pointHolders(owner: number, piece: number, end: number): ReadonlyArray<NetworkEndRef> {
    const rows = this.kernel.networkPoint(owner >>> 0, piece >>> 0, end >>> 0);
    const holders: NetworkEndRef[] = [];
    for (let at = 0; at < rows.length; at += END_OUT_WORDS) {
      holders.push({ owner: rows[at] ?? 0, piece: rows[at + 1] ?? 0, end: rows[at + 2] ?? 0 });
    }
    return holders;
  }
}
