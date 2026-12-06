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

const JOURNAL_INSERT = 0;
const JOURNAL_REMOVE = 1;
const JOURNAL_REMOVE_OWNER = 2;
const JOURNAL_WITHDRAW_OWNER = 3;
const JOURNAL_WORDS = 3;

interface Journal {
  readonly members: Array<NetworkMember | null>;
  readonly words: number[];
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
  private index: TrackNetworkIndex = new TrackNetwork();
  private journal: Journal | null = { members: [], words: [] };
  private kernelled = false;
  private held: ReadonlyArray<NetworkHeldEnd> = [];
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
    const journal = this.journal;
    if (journal === null) return;
    const next = new KernelTrackNetwork(kernel);
    for (let entry = 0; entry < journal.members.length; entry++) {
      const at = entry * JOURNAL_WORDS;
      const kind = journal.words[at];
      const owner = journal.words[at + 1] ?? 0;
      const member = journal.members[entry];
      if (kind === JOURNAL_INSERT && member) next.insert(member);
      else if (kind === JOURNAL_REMOVE) next.remove(owner, journal.words[at + 2] ?? 0);
      else if (kind === JOURNAL_REMOVE_OWNER) next.removeOwner(owner);
      else if (kind === JOURNAL_WITHDRAW_OWNER) next.withdrawOwner(owner);
    }
    this.index = next;
    this.journal = null;
    this.kernelled = true;
  }

  withoutKernel(): void {
    this.journal = null;
  }

  private journaled(
    kind: number,
    member: NetworkMember | null,
    owner: number,
    piece: number,
  ): void {
    const journal = this.journal;
    if (!journal) return;
    journal.members.push(member === null ? null : { ...member });
    journal.words.push(kind, owner, piece);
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
    this.laidSynced = [];
    const journal = this.journal;
    if (!journal) return;
    journal.members.length = 0;
    journal.words.length = 0;
  }

  insert(member: NetworkMember): void {
    const index = this.index;
    if (index instanceof KernelTrackNetwork && !index.accepts(member)) this.leaveKernel(index);
    this.index.insert(member);
    if (this.journal) this.journaled(JOURNAL_INSERT, member, 0, 0);
  }

  private leaveKernel(kernel: KernelTrackNetwork): void {
    const twin = new TrackNetwork();
    for (const member of kernel.liveMembers()) twin.insert(member);
    twin.hold(this.held);
    kernel.clear();
    this.index = twin;
    this.kernelled = false;
  }

  remove(owner: number, piece: number): void {
    this.index.remove(owner, piece);
    if (this.journal) this.journaled(JOURNAL_REMOVE, null, owner, piece);
  }

  removeOwner(owner: number): number {
    if (owner === LAID_TRACK_OWNER) this.laidSynced = [];
    const removed = this.index.removeOwner(owner);
    if (this.journal) this.journaled(JOURNAL_REMOVE_OWNER, null, owner, 0);
    return removed;
  }

  withdrawOwner(owner: number): number {
    const withdrawn = this.index.withdrawOwner(owner);
    if (this.journal) this.journaled(JOURNAL_WITHDRAW_OWNER, null, owner, 0);
    return withdrawn;
  }

  hold(ends: ReadonlyArray<NetworkHeldEnd>): void {
    this.held = ends;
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
