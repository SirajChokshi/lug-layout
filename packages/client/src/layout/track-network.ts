import {
  KernelTrackNetwork,
  LAID_TRACK_OWNER,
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
import { layoutEngineMissing } from "./layout-engine-missing.ts";

export interface ITrackNetwork extends TrackNetworkIndex {
  readonly laidVersion: number;
  useKernel(kernel: LayoutKernel): void;
  syncLaid(members: ReadonlyArray<NetworkMember>): void;
  onLaidChange(changed: () => void): void;
}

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
  private installed: KernelTrackNetwork | null = null;
  private laid = 0;
  private readonly laidListeners: Array<() => void> = [];
  private laidSynced: ReadonlyArray<NetworkMember> = [];

  private get index(): KernelTrackNetwork {
    return this.installed ?? layoutEngineMissing();
  }

  get current(): TrackNetworkIndex {
    return this.index;
  }

  get memberCount(): number {
    return this.index.memberCount;
  }

  get laidVersion(): number {
    return this.laid;
  }

  useKernel(kernel: LayoutKernel): void {
    this.installed ??= new KernelTrackNetwork(kernel);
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
    this.installed?.clear();
    this.laidSynced = [];
  }

  insert(member: NetworkMember): void {
    this.index.insert(member);
  }

  remove(owner: number, piece: number): void {
    this.index.remove(owner, piece);
  }

  removeOwner(owner: number): number {
    if (owner === LAID_TRACK_OWNER) this.laidSynced = [];
    return this.index.removeOwner(owner);
  }

  withdrawOwner(owner: number): number {
    return this.index.withdrawOwner(owner);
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
