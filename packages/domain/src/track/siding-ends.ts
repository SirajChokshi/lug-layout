import type { TrackGraph } from "./track-graph.ts";

export type SidingTopology = Pick<
  TrackGraph,
  "endPartner" | "edgeFromEnd" | "edgeToEnd" | "openEnds"
>;

const NO_END = -1;
const NO_LINK = -1;
const UNVISITED = 0;
const ROUTE = 0;
const JOIN = 1;
const LINK_KINDS = 2;

export class SidingEndFinder {
  private linkA = new Int32Array(0);
  private linkB = new Int32Array(0);
  private linkKind = new Uint8Array(0);
  private bridge = new Uint8Array(0);
  private adjacencyStart = new Int32Array(0);
  private adjacency = new Int32Array(0);
  private discovered = new Int32Array(0);
  private low = new Int32Array(0);
  private frameEnd = new Int32Array(0);
  private frameLink = new Int32Array(0);
  private frameNext = new Int32Array(0);
  private frames = 0;
  private visitOrder = UNVISITED;
  private reached = new Uint8Array(0);
  private queue = new Int32Array(0);

  find(graph: SidingTopology): Uint8Array {
    const ends = graph.endPartner.length;
    const links = this.collectLinks(graph);
    this.buildAdjacency(ends, links);
    this.markBridges(ends, links);
    this.reachFromCycles(ends, links);
    const sidings = new Uint8Array(ends);
    for (const end of graph.openEnds) {
      if (this.reached[end * LINK_KINDS + ROUTE] === 1) sidings[end] = 1;
    }
    return sidings;
  }

  private collectLinks(graph: SidingTopology): number {
    const routes = graph.edgeFromEnd.length >> 1;
    const ends = graph.endPartner.length;
    let joins = 0;
    for (let end = 0; end < ends; end++) {
      if ((graph.endPartner[end] ?? NO_END) > end) joins++;
    }
    const total = routes + joins;
    this.linkA = room(this.linkA, total);
    this.linkB = room(this.linkB, total);
    this.linkKind = roomBytes(this.linkKind, total);
    for (let route = 0; route < routes; route++) {
      this.linkA[route] = graph.edgeFromEnd[route << 1] ?? 0;
      this.linkB[route] = graph.edgeToEnd[route << 1] ?? 0;
      this.linkKind[route] = ROUTE;
    }
    let link = routes;
    for (let end = 0; end < ends; end++) {
      const partner = graph.endPartner[end] ?? NO_END;
      if (partner <= end) continue;
      this.linkA[link] = end;
      this.linkB[link] = partner;
      this.linkKind[link] = JOIN;
      link++;
    }
    return total;
  }

  private buildAdjacency(ends: number, links: number): void {
    const start = room(this.adjacencyStart, ends + 1);
    start.fill(0, 0, ends + 1);
    for (let link = 0; link < links; link++) {
      const a = this.linkA[link] ?? 0;
      const b = this.linkB[link] ?? 0;
      start[a + 1] = (start[a + 1] ?? 0) + 1;
      start[b + 1] = (start[b + 1] ?? 0) + 1;
    }
    for (let end = 0; end < ends; end++) start[end + 1] = (start[end + 1] ?? 0) + (start[end] ?? 0);
    const fill = Int32Array.from(start.subarray(0, ends));
    const adjacency = room(this.adjacency, 2 * links);
    for (let link = 0; link < links; link++) {
      const a = this.linkA[link] ?? 0;
      const b = this.linkB[link] ?? 0;
      adjacency[fill[a] ?? 0] = link;
      fill[a] = (fill[a] ?? 0) + 1;
      adjacency[fill[b] ?? 0] = link;
      fill[b] = (fill[b] ?? 0) + 1;
    }
    this.adjacencyStart = start;
    this.adjacency = adjacency;
  }

  private markBridges(ends: number, links: number): void {
    this.bridge = roomBytes(this.bridge, links);
    this.bridge.fill(0, 0, links);
    this.discovered = room(this.discovered, ends);
    this.discovered.fill(UNVISITED, 0, ends);
    this.low = room(this.low, ends);
    this.frameEnd = room(this.frameEnd, ends);
    this.frameLink = room(this.frameLink, ends);
    this.frameNext = room(this.frameNext, ends);
    this.visitOrder = UNVISITED;
    for (let root = 0; root < ends; root++) {
      if (this.discovered[root] === UNVISITED) this.bridgesFrom(root);
    }
  }

  private bridgesFrom(root: number): void {
    this.frames = 0;
    this.enter(root, NO_LINK);
    while (this.frames > 0) {
      const top = this.frames - 1;
      const end = this.frameEnd[top] ?? 0;
      const next = this.frameNext[top] ?? 0;
      if (next < (this.adjacencyStart[end + 1] ?? 0)) {
        this.frameNext[top] = next + 1;
        const link = this.adjacency[next] ?? 0;
        if (link === this.frameLink[top]) continue;
        const other = this.otherEnd(link, end);
        const seen = this.discovered[other] ?? UNVISITED;
        if (seen === UNVISITED) this.enter(other, link);
        else this.low[end] = Math.min(this.low[end] ?? 0, seen);
        continue;
      }
      this.frames = top;
      if (top === 0) return;
      const parent = this.frameEnd[top - 1] ?? 0;
      this.low[parent] = Math.min(this.low[parent] ?? 0, this.low[end] ?? 0);
      if ((this.low[end] ?? 0) > (this.discovered[parent] ?? 0)) {
        this.bridge[this.frameLink[top] ?? 0] = 1;
      }
    }
  }

  private enter(end: number, link: number): void {
    const order = ++this.visitOrder;
    this.discovered[end] = order;
    this.low[end] = order;
    const frame = this.frames++;
    this.frameEnd[frame] = end;
    this.frameLink[frame] = link;
    this.frameNext[frame] = this.adjacencyStart[end] ?? 0;
  }

  private reachFromCycles(ends: number, links: number): void {
    this.reached = roomBytes(this.reached, ends * LINK_KINDS);
    this.reached.fill(0, 0, ends * LINK_KINDS);
    this.queue = room(this.queue, ends * LINK_KINDS);
    let tail = 0;
    const arrive = (end: number, kind: number): void => {
      const state = end * LINK_KINDS + kind;
      if (this.reached[state] === 1) return;
      this.reached[state] = 1;
      this.queue[tail++] = state;
    };
    for (let link = 0; link < links; link++) {
      if (this.bridge[link] === 1) continue;
      const kind = this.linkKind[link] ?? ROUTE;
      arrive(this.linkA[link] ?? 0, kind);
      arrive(this.linkB[link] ?? 0, kind);
    }
    for (let head = 0; head < tail; head++) {
      const state = this.queue[head] ?? 0;
      const end = Math.floor(state / LINK_KINDS);
      const onward = state % LINK_KINDS === ROUTE ? JOIN : ROUTE;
      const last = this.adjacencyStart[end + 1] ?? 0;
      for (let k = this.adjacencyStart[end] ?? 0; k < last; k++) {
        const link = this.adjacency[k] ?? 0;
        if (this.linkKind[link] !== onward) continue;
        arrive(this.otherEnd(link, end), onward);
      }
    }
  }

  private otherEnd(link: number, end: number): number {
    const a = this.linkA[link] ?? 0;
    return a === end ? (this.linkB[link] ?? 0) : a;
  }
}

function room(array: Int32Array<ArrayBuffer>, length: number): Int32Array<ArrayBuffer> {
  return array.length >= length ? array : new Int32Array(Math.max(length, array.length * 2));
}

function roomBytes(array: Uint8Array<ArrayBuffer>, length: number): Uint8Array<ArrayBuffer> {
  return array.length >= length ? array : new Uint8Array(Math.max(length, array.length * 2));
}
