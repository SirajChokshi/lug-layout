import {
  KernelSparseConnectorFinder,
  SparseConnectorFinder,
  type CandidatePoses,
  type LatticePose,
  type LayoutKernel,
  type MateReport,
  type ModelConnectors,
  type PartNamingFinder,
  type ProposalProgress,
  type SnapMating,
  type SnapWindow,
} from "@brr/domain";

export class SparseFinder implements PartNamingFinder {
  readonly namesPartnerParts = true;
  readonly proposesEveryPose = false;
  private finder: PartNamingFinder;
  private stamped = false;
  private kernelled = false;

  constructor(private readonly mating: SnapMating) {
    this.finder = new SparseConnectorFinder(mating);
  }

  get onKernel(): boolean {
    return this.kernelled;
  }

  useKernel(kernel: LayoutKernel): boolean {
    if (this.stamped) return false;
    this.finder = new KernelSparseConnectorFinder(kernel, this.mating);
    this.kernelled = true;
    return true;
  }

  insert(model: ModelConnectors, pose: LatticePose, owner: number): void {
    this.stamped = true;
    this.finder.insert(model, pose, owner);
  }

  remove(model: ModelConnectors, pose: LatticePose, owner: number): void {
    this.finder.remove(model, pose, owner);
  }

  clear(): void {
    this.finder.clear();
  }

  placedChanged(): void {
    this.finder.placedChanged();
  }

  pinModels(models: ReadonlySet<ModelConnectors>): void {
    this.finder.pinModels(models);
  }

  propose(model: ModelConnectors, window: SnapWindow, out: CandidatePoses): void {
    this.finder.propose(model, window, out);
  }

  proposeOnLattice(
    model: ModelConnectors,
    window: SnapWindow,
    out: CandidatePoses,
    progress: ProposalProgress,
    slotBudget: number,
  ): boolean {
    return this.finder.proposeOnLattice(model, window, out, progress, slotBudget);
  }

  count(model: ModelConnectors, pose: LatticePose): number {
    return this.finder.count(model, pose);
  }

  mates(model: ModelConnectors, pose: LatticePose, out: MateReport): void {
    this.finder.mates(model, pose, out);
  }

  joinsPart(
    model: ModelConnectors,
    pose: LatticePose,
    instance: number,
    partner: number,
    partnerInstance: number,
  ): boolean {
    return this.finder.joinsPart(model, pose, instance, partner, partnerInstance);
  }
}
