import {
  LinkBlockFinder,
  NO_END,
  NO_LINK,
  room,
  type TrackLinkTopology,
} from "./track-link-blocks.ts";

export type ReversingTopology = TrackLinkTopology;

export class ReversingSections {
  constructor(
    readonly turningEnd: Int32Array,
    readonly placementStart: Int32Array,
    readonly placements: Int32Array,
  ) {}

  get count(): number {
    return this.turningEnd.length;
  }
}

export const NO_REVERSING_SECTIONS = new ReversingSections(
  new Int32Array(0),
  new Int32Array(1),
  new Int32Array(0),
);

function reversingSections(
  turningEnd: Int32Array,
  placementStart: Int32Array,
  placements: Int32Array,
): ReversingSections {
  return new ReversingSections(turningEnd, placementStart, placements);
}

export class ReversingSectionFinder extends LinkBlockFinder {
  private linkBlock = new Int32Array(0);
  private block = 0;
  private endBlock = new Int32Array(0);
  private colour = new Int32Array(0);
  private depth = new Int32Array(0);
  private treeLink = new Int32Array(0);
  private queue = new Int32Array(0);
  private turning = NO_END;

  find(graph: ReversingTopology): ReversingSections {
    this.searchBlocks(graph);
    return this.sections(NO_REVERSING_SECTIONS, reversingSections);
  }

  protected prepare(ends: number, links: number): void {
    this.linkBlock = room(this.linkBlock, links);
    this.linkBlock.fill(0, 0, links);
    this.endBlock = room(this.endBlock, ends);
    this.endBlock.fill(0, 0, ends);
    this.block = 0;
    this.colour = room(this.colour, ends);
    this.depth = room(this.depth, ends);
    this.treeLink = room(this.treeLink, ends);
    this.queue = room(this.queue, ends);
  }

  protected closeBlock(first: number, last: number): void {
    const block = ++this.block;
    let start = NO_END;
    for (let k = first; k < last; k++) {
      const link = this.linkStack[k] ?? 0;
      this.linkBlock[link] = block;
      const a = this.linkA[link] ?? 0;
      const b = this.linkB[link] ?? 0;
      const lower = Math.min(a, b);
      if (start === NO_END || lower < start) start = lower;
    }
    if (this.findTurning(block, start)) this.addSection(this.turning, first, last);
  }

  private findTurning(block: number, start: number): boolean {
    this.endBlock[start] = block;
    this.colour[start] = 0;
    this.depth[start] = 0;
    this.treeLink[start] = NO_LINK;
    this.queue[0] = start;
    let head = 0;
    let tail = 1;
    while (head < tail) {
      const end = this.queue[head++] ?? 0;
      const last = this.adjacencyStart[end + 1] ?? 0;
      for (let k = this.adjacencyStart[end] ?? 0; k < last; k++) {
        const link = this.adjacency[k] ?? 0;
        if (this.linkBlock[link] !== block || link === this.treeLink[end]) continue;
        const other = this.otherEnd(link, end);
        if (this.endBlock[other] !== block) {
          this.endBlock[other] = block;
          this.colour[other] = 1 - (this.colour[end] ?? 0);
          this.depth[other] = (this.depth[end] ?? 0) + 1;
          this.treeLink[other] = link;
          this.queue[tail++] = other;
        } else if (this.colour[other] === this.colour[end]) {
          this.turning = this.turningOnCycle(end, other, link);
          return true;
        }
      }
    }
    return false;
  }

  private turningOnCycle(a: number, b: number, closing: number): number {
    let turning = NO_END;
    let atA = a;
    let atB = b;
    let intoA = closing;
    let intoB = closing;
    while (atA !== atB) {
      const climbA = (this.depth[atA] ?? 0) >= (this.depth[atB] ?? 0);
      const at = climbA ? atA : atB;
      const into = climbA ? intoA : intoB;
      const up = this.treeLink[at] ?? NO_LINK;
      if (up === NO_LINK) return a;
      turning = this.lowerTurning(turning, at, into, up);
      if (climbA) {
        intoA = up;
        atA = this.otherEnd(up, at);
      } else {
        intoB = up;
        atB = this.otherEnd(up, at);
      }
    }
    turning = this.lowerTurning(turning, atA, intoA, intoB);
    return turning === NO_END ? a : turning;
  }

  private lowerTurning(turning: number, end: number, into: number, out: number): number {
    if (!this.isRoute(into) || !this.isRoute(out)) return turning;
    return turning === NO_END || end < turning ? end : turning;
  }
}
