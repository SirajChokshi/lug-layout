import {
  KernelSparseConnectorFinder,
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
import { layoutEngineMissing } from "../layout/layout-engine-missing.ts";

export class SparseFinder implements PartNamingFinder {
  readonly namesPartnerParts = true;
  readonly proposesEveryPose = false;
  private installed: KernelSparseConnectorFinder | null = null;

  constructor(private readonly mating: SnapMating) {}

  useKernel(kernel: LayoutKernel): void {
    this.installed = new KernelSparseConnectorFinder(kernel, this.mating);
  }

  private get finder(): KernelSparseConnectorFinder {
    return this.installed ?? layoutEngineMissing();
  }

  insert(model: ModelConnectors, pose: LatticePose, owner: number): void {
    this.finder.insert(model, pose, owner);
  }

  remove(model: ModelConnectors, pose: LatticePose, owner: number): void {
    this.finder.remove(model, pose, owner);
  }

  withdraw(model: ModelConnectors, pose: LatticePose, owner: number): void {
    this.finder.withdraw(model, pose, owner);
  }

  clear(): void {
    this.installed?.clear();
  }

  placedChanged(): void {
    this.installed?.placedChanged();
  }

  reach(): number {
    return this.finder.reach();
  }

  pinModels(models: ReadonlySet<ModelConnectors>): void {
    this.installed?.pinModels(models);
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
