import {
  LinkBlockFinder,
  NO_END,
  NO_PLACEMENT,
  type TrackLinkTopology,
} from "./track-link-blocks.ts";
import { RAILS_POWERED, RAILS_UNKNOWN, RAILS_UNPOWERED } from "./track-power.ts";

export class MixedPowerLoops {
  constructor(
    readonly jointEnd: Int32Array,
    readonly placementStart: Int32Array,
    readonly placements: Int32Array,
  ) {}

  get count(): number {
    return this.jointEnd.length;
  }
}

export const NO_MIXED_POWER_LOOPS = new MixedPowerLoops(
  new Int32Array(0),
  new Int32Array(1),
  new Int32Array(0),
);

function mixedPowerLoops(
  jointEnd: Int32Array,
  placementStart: Int32Array,
  placements: Int32Array,
): MixedPowerLoops {
  return new MixedPowerLoops(jointEnd, placementStart, placements);
}

const NO_RAILS = new Uint8Array(0);

export class MixedPowerLoopFinder extends LinkBlockFinder {
  private rails: Uint8Array = NO_RAILS;
  private endPlacement: Int32Array = new Int32Array(0);

  find(graph: TrackLinkTopology, rails: Uint8Array): MixedPowerLoops {
    this.rails = rails;
    this.endPlacement = graph.endPlacement;
    this.searchBlocks(graph);
    this.rails = NO_RAILS;
    return this.sections(NO_MIXED_POWER_LOOPS, mixedPowerLoops);
  }

  protected prepare(): void {}

  protected closeBlock(first: number, last: number): void {
    let powered = false;
    let unpowered = false;
    for (let k = first; k < last; k++) {
      const placement = this.linkPlacement[this.linkStack[k] ?? 0] ?? NO_PLACEMENT;
      if (placement === NO_PLACEMENT) continue;
      const rails = this.rails[placement] ?? RAILS_UNKNOWN;
      if (rails === RAILS_POWERED) powered = true;
      else if (rails === RAILS_UNPOWERED) unpowered = true;
    }
    if (powered && unpowered) this.addSection(this.lowestChangeOfRails(first, last), first, last);
  }

  private railsAt(end: number): number {
    return this.rails[this.endPlacement[end] ?? NO_PLACEMENT] ?? RAILS_UNKNOWN;
  }

  private lowestChangeOfRails(first: number, last: number): number {
    let lowest = NO_END;
    for (let k = first; k < last; k++) {
      const link = this.linkStack[k] ?? 0;
      if (this.isRoute(link)) continue;
      const a = this.linkA[link] ?? 0;
      const b = this.linkB[link] ?? 0;
      if (this.railsAt(a) === this.railsAt(b)) continue;
      const lower = Math.min(a, b);
      if (lowest === NO_END || lower < lowest) lowest = lower;
    }
    return lowest;
  }
}
