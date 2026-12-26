import {
  LAID_TRACK_OWNER,
  LAYOUT_ASK,
  ABSENT,
  sameMember,
  type CandidatePoses,
  type KernelEndFit,
  type KernelModelAt,
  type KernelFitMiss,
  type KernelLadder,
  type KernelLaidPiece,
  type KernelZetaPose,
  type LatticePose,
  type LayoutCursor,
  type LayoutWords,
  type ModelConnectors,
  type NetworkAmongEnd,
  type NetworkAmongKernel,
  type NetworkEndRef,
  type NetworkEndsJoined,
  type NetworkMember,
  type SnapWindow,
} from "@brr/domain";
import { inject, injectable } from "inversify";
import { LAYOUT_CLOSURES, LAYOUT_LINK } from "../tokens.ts";
import type { LayoutClosureKernel } from "./layout-closure-kernel.ts";
import type { LayoutLink, LayoutTrackEngine } from "./layout-link.ts";

const ZETA_WORDS = 8;
const NO_REFS: NetworkRefs = { partner: () => null, pointHolders: () => [] };
const NONE_JOINED: NetworkEndsJoined = { partner: new Uint32Array(0), point: new Uint32Array(0) };
const NO_LAID: ReadonlyArray<KernelLaidPiece> = [];

export interface NetworkRefs {
  partner(owner: number, piece: number, end: number): NetworkEndRef | null;
  pointHolders(owner: number, piece: number, end: number): ReadonlyArray<NetworkEndRef>;
}

export interface ILaidTrack extends NetworkAmongKernel {
  trackEngine(): LayoutTrackEngine;
  trackStuddedRest(
    studlessTops: number,
    outline: Float64Array,
    studCells: Uint32Array,
    studs: number,
  ): boolean;
  trackLadder(ladder: KernelLadder): ReadonlyArray<KernelLaidPiece>;

  syncLaid(members: ReadonlyArray<NetworkMember>): void;
  withoutLaid<T>(pieces: ReadonlySet<number>, during: () => T): T;
  refs(ends: ReadonlyArray<NetworkEndRef>): NetworkRefs;
  trackEndFit(
    model: KernelModelAt,
    local: KernelZetaPose,
    localPlates: number,
    open: KernelZetaPose,
    openPlates: number,
    out: KernelEndFit,
  ): boolean;
  trackFitMiss(
    anchor: KernelZetaPose,
    entry: KernelZetaPose,
    straightStuds: number,
  ): KernelFitMiss | null;
}

export interface ITrackEndQueries {
  count(model: ModelConnectors, pose: LatticePose): number;
  propose(model: ModelConnectors, window: SnapWindow, out: CandidatePoses): void;
}

function pushZeta(words: LayoutWords, pose: KernelZetaPose): void {
  for (let k = 0; k < ZETA_WORDS; k++) words.push(Number(pose.position[k] ?? 0n));
  words.push(pose.heading);
}

function refOf(answer: LayoutCursor): NetworkEndRef | null {
  const owner = answer.next();
  const piece = answer.next();
  const end = answer.next();
  return owner === ABSENT && piece === ABSENT ? null : { owner, piece, end };
}

function endKey(owner: number, piece: number, end: number): string {
  return `${owner}:${piece}:${end}`;
}

@injectable()
export class LayoutLaidTrack implements ILaidTrack {
  private synced: ReadonlyArray<NetworkMember> = [];

  constructor(
    @inject(LAYOUT_LINK) private readonly link: LayoutLink,
    @inject(LAYOUT_CLOSURES) private readonly closures: LayoutClosureKernel,
  ) {}

  trackStuddedRest(
    studlessTops: number,
    outline: Float64Array,
    studCells: Uint32Array,
    studs: number,
  ): boolean {
    const cells = studCells.slice(0, 2 * studs);
    const key = `rest ${this.closures.synced(studlessTops)} ${outline.join(",")} ${cells.join(",")}`;
    const answer = this.link.engineAnswer(key, (ticket) => ({
      op: "studdedRest",
      ticket,
      tops: studlessTops,
      outline: outline.slice(),
      cells,
    }));
    return answer.kind === "studdedRest" && answer.rests;
  }

  trackLadder(ladder: KernelLadder): ReadonlyArray<KernelLaidPiece> {
    const key = `ladder ${JSON.stringify(ladder, (_name, value: unknown) => (typeof value === "bigint" ? `${value}n` : value))}`;
    const answer = this.link.engineAnswer(key, (ticket) => ({ op: "ladder", ticket, ladder }));
    return answer.kind === "ladder" ? answer.laid : NO_LAID;
  }

  trackEngine(): LayoutTrackEngine {
    const engine = this.link.trackEngine();
    engine.among = this;
    return engine;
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
    const previous = this.synced;
    let changed = previous.length !== members.length;
    for (let k = 0; !changed && k < members.length; k++) {
      const was = previous[k];
      const now = members[k];
      changed = !was || !now || !sameMember(was, now);
    }
    this.synced = members;
    this.link.syncLaid(members, changed);
  }

  withoutLaid<T>(pieces: ReadonlySet<number>, during: () => T): T {
    return this.link.withoutLaid(pieces, during);
  }

  networkAmong(ends: ReadonlyArray<NetworkAmongEnd>): NetworkEndsJoined {
    if (ends.length === 0) return NONE_JOINED;
    const words = this.link.request();
    words.push(ends.length);
    for (const end of ends) {
      pushZeta(words, end.pose);
      words.push(end.yPlates);
      words.push(end.frame);
    }
    const answer = this.link.ask(LAYOUT_ASK.networkAmong);
    const count = answer.next();
    const partner = new Uint32Array(count);
    for (let k = 0; k < count; k++) partner[k] = answer.next();
    const points = answer.next();
    const point = new Uint32Array(points);
    for (let k = 0; k < points; k++) point[k] = answer.next();
    return { partner, point };
  }

  refs(ends: ReadonlyArray<NetworkEndRef>): NetworkRefs {
    if (ends.length === 0) return NO_REFS;
    const words = this.link.request();
    words.push(ends.length);
    for (const { owner, piece, end } of ends) {
      words.push(owner);
      words.push(piece);
      words.push(end);
    }
    const answer = this.link.ask(LAYOUT_ASK.networkRefs);
    const partners = new Map<string, NetworkEndRef | null>();
    const holders = new Map<string, ReadonlyArray<NetworkEndRef>>();
    for (const { owner, piece, end } of ends) {
      const key = endKey(owner, piece, end);
      partners.set(key, refOf(answer));
      const count = answer.next();
      const held: NetworkEndRef[] = [];
      for (let k = 0; k < count; k++) {
        const ref = refOf(answer);
        if (ref) held.push(ref);
      }
      holders.set(key, held);
    }
    return {
      partner: (owner, piece, end) => partners.get(endKey(owner, piece, end)) ?? null,
      pointHolders: (owner, piece, end) => holders.get(endKey(owner, piece, end)) ?? [],
    };
  }

  trackEndFit(
    model: KernelModelAt,
    local: KernelZetaPose,
    localPlates: number,
    open: KernelZetaPose,
    openPlates: number,
    out: KernelEndFit,
  ): boolean {
    const words = this.link.request();
    words.push(model.x);
    words.push(model.z);
    words.push(model.plates);
    words.push(model.rot);
    pushZeta(words, local);
    words.push(localPlates);
    pushZeta(words, open);
    words.push(openPlates);
    const answer = this.link.ask(LAYOUT_ASK.trackEndFit);
    const found = answer.next() === 1;
    out.along = answer.next();
    out.aside = answer.next();
    out.rise = answer.next();
    out.turn = answer.next();
    out.quarter = answer.next();
    const flags = answer.next();
    out.skewed = (flags & 1) !== 0;
    out.fitted = (flags & 2) !== 0;
    out.fit.x = answer.next();
    out.fit.z = answer.next();
    out.fit.plates = answer.next();
    out.fit.rot = answer.next();
    return found;
  }

  trackFitMiss(
    anchor: KernelZetaPose,
    entry: KernelZetaPose,
    straightStuds: number,
  ): KernelFitMiss | null {
    const words = this.link.request();
    pushZeta(words, anchor);
    pushZeta(words, entry);
    words.push(straightStuds);
    const answer = this.link.ask(LAYOUT_ASK.trackFitMiss);
    const found = answer.next() === 1;
    const aside = answer.next();
    const along = answer.next();
    const nearer = answer.next() === 1;
    return found ? { aside, along, nearer } : null;
  }
}

@injectable()
export class LayoutTrackEnds implements ITrackEndQueries {
  constructor(@inject(LAYOUT_LINK) private readonly link: LayoutLink) {}

  count(model: ModelConnectors, pose: LatticePose): number {
    if (model.trackEndCount === 0) return 0;
    const words = this.link.request();
    words.push(this.link.modelId(model));
    words.pose(pose);
    return this.link.ask(LAYOUT_ASK.trackEndCount).next();
  }

  propose(model: ModelConnectors, window: SnapWindow, out: CandidatePoses): void {
    if (model.trackEndCount === 0) return;
    const words = this.link.request();
    words.push(this.link.modelId(model));
    words.pose(window);
    words.push(window.cells);
    words.push(window.plates);
    words.push(window.turns);
    const answer = this.link.ask(LAYOUT_ASK.trackEndPropose);
    const count = answer.next();
    for (let k = 0; k < count; k++) {
      const x = answer.next();
      const z = answer.next();
      const yPlates = answer.next();
      const rot = answer.next();
      const votes = answer.next();
      const before = out.count;
      out.add(x, z, yPlates, rot);
      if (out.count > before) out.setVotes(before, votes);
    }
  }
}
