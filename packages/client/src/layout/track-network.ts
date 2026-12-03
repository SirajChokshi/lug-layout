import {
  KernelTrackNetwork,
  LAID_TRACK_OWNER,
  TrackNetwork,
  type CandidatePoses,
  type LatticePose,
  type LayoutKernel,
  type NetworkEndRef,
  type NetworkHeldEnd,
  type NetworkMates,
  type NetworkMember,
  type NetworkWindow,
  type TrackNetworkIndex,
} from "@brr/domain";
import { pose16Equals } from "@brr/math";
import { injectable } from "inversify";

export interface ITrackNetwork extends TrackNetworkIndex {
  readonly onKernel: boolean;
  readonly laidVersion: number;
  useKernel(kernel: LayoutKernel): void;
  withoutKernel(): void;
  syncLaid(members: ReadonlyArray<NetworkMember>): void;
  onLaidChange(changed: () => void): void;
}

type Recorded = Map<number, Map<number, NetworkMember>>;

function sameMember(a: NetworkMember, b: NetworkMember): boolean {
  return (
    a.owner === b.owner &&
    a.piece === b.piece &&
    a.instance === b.instance &&
    a.frame === b.frame &&
    a.yPlates === b.yPlates &&
    a.ends.length === b.ends.length &&
    pose16Equals(a.ownerFrame, b.ownerFrame) &&
    pose16Equals(a.placement, b.placement) &&
    a.ends.every((end, k) => {
      const other = b.ends[k];
      return (
        other !== undefined &&
        end.risePlates === other.risePlates &&
        (end.pose === other.pose || pose16Equals(end.pose, other.pose))
      );
    })
  );
}

@injectable()
export class TrackNetworkService implements ITrackNetwork {
  private index: TrackNetworkIndex = new TrackNetwork();
  private recorded: Recorded | null = new Map();
  private kernelled = false;
  private laid = 0;
  private readonly laidListeners: Array<() => void> = [];
  private laidSynced: ReadonlyArray<NetworkMember> = [];

  get current(): TrackNetworkIndex {
    return this.index;
  }

  get memberCount(): number {
    return this.index.memberCount;
  }

  get onKernel(): boolean {
    return this.kernelled;
  }

  get laidVersion(): number {
    return this.laid;
  }

  useKernel(kernel: LayoutKernel): void {
    const recorded = this.recorded;
    if (recorded === null) return;
    const next = new KernelTrackNetwork(kernel);
    for (const pieces of recorded.values())
      for (const member of pieces.values()) next.insert(member);
    this.index = next;
    this.recorded = null;
    this.kernelled = true;
  }

  withoutKernel(): void {
    this.recorded = null;
  }

  onLaidChange(changed: () => void): void {
    this.laidListeners.push(changed);
  }

  syncLaid(members: ReadonlyArray<NetworkMember>): void {
    members.forEach((member, k) => {
      if (member.owner !== LAID_TRACK_OWNER) {
        throw new RangeError(`laid track member ${member.owner}:${member.piece} isn't laid`);
      }
      if (member.piece !== k) {
        throw new RangeError(`laid track member ${member.piece} is listed at ${k}`);
      }
    });
    const previous = this.laidSynced;
    let changed = false;
    for (let k = 0; k < Math.max(previous.length, members.length); k++) {
      const was = previous[k];
      const now = members[k];
      if (was && now && sameMember(was, now)) continue;
      if (was) this.remove(was.owner, was.piece);
      if (now) this.insert(now);
      changed = true;
    }
    this.laidSynced = members;
    if (!changed) return;
    this.laid++;
    for (const listener of this.laidListeners) listener();
  }

  clear(): void {
    this.index.clear();
    this.recorded?.clear();
    this.laidSynced = [];
  }

  insert(member: NetworkMember): void {
    this.index.insert(member);
    const recorded = this.recorded;
    if (!recorded) return;
    let pieces = recorded.get(member.owner);
    if (!pieces) {
      pieces = new Map();
      recorded.set(member.owner, pieces);
    }
    pieces.set(member.piece, member);
  }

  remove(owner: number, piece: number): void {
    this.index.remove(owner, piece);
    const pieces = this.recorded?.get(owner);
    pieces?.delete(piece);
    if (pieces?.size === 0) this.recorded?.delete(owner);
  }

  removeOwner(owner: number): number {
    this.recorded?.delete(owner);
    if (owner === LAID_TRACK_OWNER) this.laidSynced = [];
    return this.index.removeOwner(owner);
  }

  hold(ends: ReadonlyArray<NetworkHeldEnd>): void {
    this.index.hold(ends);
  }

  propose(window: NetworkWindow, except: number, out: CandidatePoses): void {
    this.index.propose(window, except, out);
  }

  count(pose: LatticePose, except: number): number {
    return this.index.count(pose, except);
  }

  mates(pose: LatticePose, except: number, out: NetworkMates): void {
    this.index.mates(pose, except, out);
  }

  joinsPart(
    pose: LatticePose,
    except: number,
    instance: number,
    partner: number,
    partnerInstance: number,
  ): boolean {
    return this.index.joinsPart(pose, except, instance, partner, partnerInstance);
  }

  openEnds(): ReadonlyArray<NetworkEndRef> {
    return this.index.openEnds();
  }

  joins(): number {
    return this.index.joins();
  }

  partner(owner: number, piece: number, end: number): NetworkEndRef | null {
    return this.index.partner(owner, piece, end);
  }

  pointHolders(owner: number, piece: number, end: number): ReadonlyArray<NetworkEndRef> {
    return this.index.pointHolders(owner, piece, end);
  }
}
