import type { LatticePose } from "../connect/candidate-poses.ts";
import { placementChoice, type KernelSearchWorld, type WorldBody } from "./kernel-search-world.ts";
import { IdList } from "./layout-words.ts";

export class KernelLifts {
  readonly lifted = new IdList();
  readonly overlap = placementChoice().overlap;
  private readonly withdrawn = new Set<number>();
  private body: WorldBody | null = null;
  private pose: LatticePose | null = null;
  private tableYPlates = 0;
  private liftableTopLdu = 0;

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
    lifted.count = 0;
    this.body = body;
    this.pose = pose;
    this.tableYPlates = tableYPlates;
    this.liftableTopLdu = liftableTopLdu;
    try {
      let stands = withheld.size === 0 ? this.lift() : this.search.withdrawn(withheld, this.lift);
      while (stands === null) {
        if (withdrawn.size > 0) withdrawn.clear();
        withheld.forEach(this.withdraw);
        for (let k = 0; k < lifted.count; k++) withdrawn.add(lifted.at(k));
        stands = this.search.withdrawn(withdrawn, this.lift);
      }
      return stands;
    } finally {
      this.body = null;
      this.pose = null;
    }
  }

  private readonly withdraw = (owner: number): void => {
    this.withdrawn.add(owner);
  };

  private liftable(owner: number): boolean {
    return (this.ownerTops.get(owner) ?? Number.POSITIVE_INFINITY) <= this.liftableTopLdu;
  }

  private readonly lift = (): boolean | null => {
    const { lifted, overlap, body, pose, tableYPlates } = this;
    if (body === null || pose === null) throw new Error("no lift is being asked");
    if (this.search.accepts(body, pose, tableYPlates, overlap)) return true;
    if (!this.liftable(overlap.owner)) return false;
    const found = this.search.blockers(body, pose, tableYPlates);
    if (found.count === 0) lifted.push(overlap.owner);
    for (let k = 0; k < found.count; k++) {
      const owner = found.ownerAt(k);
      if (!this.liftable(owner)) {
        found.hitAt(k, overlap);
        return false;
      }
      lifted.push(owner);
    }
    return found.standsWithout ? true : null;
  };
}
