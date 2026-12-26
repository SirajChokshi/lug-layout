import {
  CANDIDATE_WORDS,
  CONNECTOR_WORDS,
  LAYOUT_ASK,
  SCREEN_FLOATS,
  type ConnectorKernel,
  type HeldBody,
  type SnapAim,
  type SnapOverAim,
} from "@brr/domain";
import { inject, injectable } from "inversify";
import { LAYOUT_LINK } from "../tokens.ts";
import type { LayoutLink } from "./layout-link.ts";

export interface ConnectorSource {
  readonly kernel: ConnectorKernel | null;
}

@injectable()
export class LayoutConnectorKernel implements ConnectorKernel, ConnectorSource {
  private words = new Int32Array(CONNECTOR_WORDS);
  private candidateWords = new Int32Array(CANDIDATE_WORDS);
  private heldWords: Int32Array | null = null;
  private heldLattice = -1;

  constructor(@inject(LAYOUT_LINK) private readonly link: LayoutLink) {}

  get kernel(): ConnectorKernel | null {
    return this.link.status.state === "loaded" ? this : null;
  }

  kind(name: string): number | null {
    return this.link.kinds[name] ?? null;
  }

  lattice(name: string): number | null {
    return this.link.lattices[name] ?? null;
  }

  connectorWords(count: number): Int32Array {
    if (this.words.length < count * CONNECTOR_WORDS) {
      this.words = new Int32Array(count * CONNECTOR_WORDS);
    }
    return this.words;
  }

  place(placement: number, count: number): void {
    const words = this.words.slice(0, count * CONNECTOR_WORDS);
    this.link.connectors({ op: "place", placement, words });
  }

  clearConnectors(): void {
    this.heldWords = null;
    this.link.connectors({ op: "clear" });
  }

  hold(lattice: number, count: number): void {
    const held = this.heldWords;
    const length = count * CONNECTOR_WORDS;
    if (held !== null && lattice === this.heldLattice && held.length === length) {
      let same = true;
      for (let k = 0; same && k < length; k++) same = held[k] === this.words[k];
      if (same) return;
    }
    const words = this.words.slice(0, length);
    this.heldWords = words;
    this.heldLattice = lattice;
    this.link.connectors({ op: "hold", lattice, words });
  }

  snap(aim: SnapAim): number {
    const words = this.link.request();
    words.push(aim.xSixteenths);
    words.push(aim.zSixteenths);
    words.push(aim.heightSixteenths);
    words.push(aim.heading);
    words.push(aim.anchor);
    words.push(aim.reachSixteenths);
    words.push(aim.behindSixteenths);
    words.push(aim.riseSixteenths);
    words.push(aim.targetPlacement);
    words.push(aim.target);
    const screen = aim.screen;
    words.push(screen === null ? 0 : 1);
    if (screen !== null) {
      for (let k = 0; k < SCREEN_FLOATS; k++) words.push(screen[k] ?? 0);
    }
    return this.readCandidates(this.link.ask(LAYOUT_ASK.snap));
  }

  private readCandidates(answer: ReturnType<LayoutLink["ask"]>): number {
    const count = answer.next();
    const length = answer.next();
    if (this.candidateWords.length < length) this.candidateWords = new Int32Array(length);
    for (let k = 0; k < length; k++) this.candidateWords[k] = answer.next();
    this.candidateWords.fill(0, length);
    return count;
  }

  trackSnapOver(aim: SnapOverAim, body: HeldBody): number {
    const words = this.link.request();
    words.push(aim.xSixteenths);
    words.push(aim.zSixteenths);
    words.push(aim.heightSixteenths);
    words.push(aim.heading);
    words.push(aim.anchor);
    words.push(body.points.length);
    for (let k = 0; k < body.points.length; k++) words.push(body.points[k] ?? 0);
    words.push(body.lengths.length);
    for (let k = 0; k < body.lengths.length; k++) words.push(body.lengths[k] ?? 0);
    return this.readCandidates(this.link.ask(LAYOUT_ASK.trackSnapOver));
  }

  candidates(): Int32Array {
    return this.candidateWords;
  }

  snapJoins(
    xSixteenths: number,
    zSixteenths: number,
    heightSixteenths: number,
    heading: number,
  ): number {
    const words = this.link.request();
    words.push(xSixteenths);
    words.push(zSixteenths);
    words.push(heightSixteenths);
    words.push(heading);
    return this.link.ask(LAYOUT_ASK.snapJoins).next();
  }
}
