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
import { PlacedEntries, WalkGenerations } from "./placed-entries.ts";

export class SparseFinder implements PartNamingFinder {
  readonly namesPartnerParts = true;
  readonly proposesEveryPose = false;
  private finder: PartNamingFinder;
  private placed: PlacedEntries | null = new PlacedEntries();
  private readonly walks = new WalkGenerations();
  private kernelled = false;

  constructor(private readonly mating: SnapMating) {
    this.finder = new SparseConnectorFinder(mating);
  }

  get onKernel(): boolean {
    return this.kernelled;
  }

  useKernel(kernel: LayoutKernel): void {
    if (this.placed === null) return;
    const finder = new KernelSparseConnectorFinder(kernel, this.mating);
    this.placed.replay(finder);
    this.finder = finder;
    this.placed = null;
    this.walks.advance();
    this.kernelled = true;
  }

  withoutKernel(): void {
    this.placed = null;
  }

  insert(model: ModelConnectors, pose: LatticePose, owner: number): void {
    this.placed?.insert(model, pose, owner);
    this.finder.insert(model, pose, owner);
  }

  remove(model: ModelConnectors, pose: LatticePose, owner: number): void {
    this.placed?.remove(model, pose, owner);
    this.finder.remove(model, pose, owner);
  }

  withdraw(model: ModelConnectors, pose: LatticePose, owner: number): void {
    this.placed?.remove(model, pose, owner);
    this.finder.withdraw(model, pose, owner);
  }

  clear(): void {
    this.placed?.clear();
    this.finder.clear();
  }

  placedChanged(): void {
    this.finder.placedChanged();
  }

  reach(): number {
    return this.finder.reach();
  }

  pinModels(models: ReadonlySet<ModelConnectors>): void {
    this.placed?.pin(models);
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
    this.walks.restartStale(progress);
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
