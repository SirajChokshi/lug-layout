import { ZETA16_COEFFICIENT_COUNT, type Pose16 } from "@brr/math";
import type { CandidatePoses, LatticePose } from "../connect/candidate-poses.ts";
import type { LayoutKernel } from "../layout-kernel.ts";
import {
  checkNetworkId,
  checkNetworkWord,
  coefficientWord,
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
const NO_EXCEPT_WORDS = [0, 0] as const;

function writePose(words: Uint32Array, at: number, pose: Pose16): void {
  for (let k = 0; k < COEFFICIENTS; k++) {
    words[at + k] = coefficientWord(pose.position[k] ?? 0n, "track coefficient") >>> 0;
  }
  words[at + COEFFICIENTS] = pose.heading;
}

function exceptWords(except: number): readonly [owner: number, has: number] {
  return except === NO_EXCEPT ? NO_EXCEPT_WORDS : [checkNetworkId(except, "owner"), 1];
}

export class KernelTrackNetwork implements TrackNetworkIndex {
  private insertWords = new Uint32Array(2 * POSE_WORDS + 1 + 2 * PIECE_END_WORDS);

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
  }

  insert(member: NetworkMember): void {
    const { ends } = member;
    const length = 2 * POSE_WORDS + 1 + ends.length * PIECE_END_WORDS;
    if (this.insertWords.length < length) {
      this.insertWords = new Uint32Array(Math.max(length, 2 * this.insertWords.length));
    }
    const words = this.insertWords;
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
    this.kernel.networkInsert(
      checkNetworkId(member.owner, "owner"),
      checkNetworkId(member.piece, "piece"),
      checkNetworkId(member.instance, "instance"),
      checkNetworkId(member.frame, "frame"),
      checkNetworkWord(member.yPlates, "height"),
      words,
      length,
    );
  }

  remove(owner: number, piece: number): void {
    this.kernel.networkRemove(owner, piece);
  }

  removeOwner(owner: number): number {
    return this.kernel.networkRemoveOwner(owner);
  }

  hold(ends: ReadonlyArray<NetworkHeldEnd>): void {
    const words = new Uint32Array(1 + ends.length * HELD_END_WORDS);
    words[0] = ends.length;
    ends.forEach((end, e) => {
      const at = 1 + e * HELD_END_WORDS;
      writePose(words, at, end.pose);
      words[at + POSE_WORDS] = checkNetworkWord(end.yPlates, "height") >>> 0;
      words[at + POSE_WORDS + 1] = checkNetworkId(end.instance, "instance");
    });
    this.kernel.networkHold(words);
  }

  propose(window: NetworkWindow, except: number, out: CandidatePoses): void {
    const [owner, has] = exceptWords(except);
    const poses = this.kernel.networkPropose(window, window.turns, window.cells, owner, has);
    for (let at = 0; at < poses.length; at += POSE_OUT_WORDS) {
      out.add(poses[at] ?? 0, poses[at + 1] ?? 0, poses[at + 2] ?? 0, poses[at + 3] ?? 0);
    }
  }

  count(pose: LatticePose, except: number): number {
    const [owner, has] = exceptWords(except);
    return this.kernel.networkCount(pose, owner, has);
  }

  mates(pose: LatticePose, except: number, out: NetworkMates): void {
    out.clear();
    const [owner, has] = exceptWords(except);
    const rows = this.kernel.networkMates(pose, owner, has);
    for (let at = 0; at < rows.length; at += MATE_OUT_WORDS) {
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
    const [owner, has] = exceptWords(except);
    return this.kernel.networkJoinsPart(pose, owner, has, instance, partner, partnerInstance);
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
