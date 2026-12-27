import type { LatticePose } from "../connect/candidate-poses.ts";
import { placementChoice, type KernelSearchWorld, type WorldBody } from "./kernel-search-world.ts";

export class KernelLifts {
  readonly lifted: number[] = [];
  readonly overlap = placementChoice().overlap;
  private readonly withdrawn = new Set<number>();

  constructor(
    private readonly search: Pick<KernelSearchWorld, "accepts" | "blockers" | "withdrawn">,
    private readonly ownerTops: ReadonlyMap<number, number>,
  ) {}

  stands(
    body: WorldBody,
    pose: LatticePose,
    tableYPlates: number,
    liftableTopLdu: number,
    withheld: ReadonlySet<number>,
  ): boolean {
    const { lifted, withdrawn } = this;
    lifted.length = 0;
    withdrawn.clear();
    withheld.forEach((owner) => withdrawn.add(owner));
    const lift = (): boolean | null => this.lift(body, pose, tableYPlates, liftableTopLdu);
    for (;;) {
      const stands = withdrawn.size === 0 ? lift() : this.search.withdrawn(withdrawn, lift);
      if (stands !== null) return stands;
      lifted.forEach((owner) => withdrawn.add(owner));
    }
  }

  private lift(
    body: WorldBody,
    pose: LatticePose,
    tableYPlates: number,
    liftableTopLdu: number,
  ): boolean | null {
    const { lifted, overlap } = this;
    const liftable = (owner: number): boolean =>
      (this.ownerTops.get(owner) ?? Number.POSITIVE_INFINITY) <= liftableTopLdu;
    if (this.search.accepts(body, pose, tableYPlates, overlap)) return true;
    if (!liftable(overlap.owner)) return false;
    const found = this.search.blockers(body, pose, tableYPlates);
    if (found.count === 0) lifted.push(overlap.owner);
    for (let k = 0; k < found.count; k++) {
      const owner = found.ownerAt(k);
      if (!liftable(owner)) {
        found.hitAt(k, overlap);
        return false;
      }
      lifted.push(owner);
    }
    return found.standsWithout ? true : null;
  }
}
