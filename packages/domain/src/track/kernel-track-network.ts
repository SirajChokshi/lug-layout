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

function writePose(words: Uint32Array, at: number, pose: Pose16): void {
  for (let k = 0; k < COEFFICIENTS; k++) {
    words[at + k] = coefficientWord(pose.position[k] ?? 0n, "track coefficient") >>> 0;
  }
  words[at + COEFFICIENTS] = pose.heading;
}

function exceptOwner(except: number): number {
  return except === NO_EXCEPT ? 0 : checkNetworkId(except, "owner");
}

function hasExcept(except: number): number {
  return except === NO_EXCEPT ? 0 : 1;
}

export class KernelTrackNetwork implements TrackNetworkIndex {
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
    const words = new Uint32Array(2 * POSE_WORDS + 1 + member.ends.length * PIECE_END_WORDS);
    writePose(words, 0, member.ownerFrame);
    writePose(words, POSE_WORDS, member.placement);
    words[2 * POSE_WORDS] = member.ends.length;
    member.ends.forEach((end, e) => {
      const at = 2 * POSE_WORDS + 1 + e * PIECE_END_WORDS;
      writePose(words, at, end.pose);
      words[at + POSE_WORDS] = checkNetworkWord(end.risePlates, "rise") >>> 0;
    });
    this.kernel.networkInsert(
      checkNetworkId(member.owner, "owner"),
      checkNetworkId(member.piece, "piece"),
      checkNetworkId(member.instance, "instance"),
      checkNetworkId(member.frame, "frame"),
      checkNetworkWord(member.yPlates, "height"),
      words,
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
}
