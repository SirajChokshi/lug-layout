import type { LatticePose, MateFinder, ModelConnectors, ProposalProgress } from "@brr/domain";

const NO_PROPOSAL_SLOT = -1;

interface Entry {
  readonly model: ModelConnectors;
  readonly pose: LatticePose;
  readonly owner: number;
}

function samePose(a: LatticePose, b: LatticePose): boolean {
  return a.x === b.x && a.z === b.z && a.yPlates === b.yPlates && a.rot === b.rot;
}

export class PlacedEntries {
  private readonly entries = new Map<number, Entry>();
  private readonly byOwner = new Map<number, number[]>();
  private pinned: ReadonlySet<ModelConnectors> = new Set();
  private next = 0;

  insert(model: ModelConnectors, pose: LatticePose, owner: number): void {
    const key = this.next++;
    this.entries.set(key, {
      model,
      pose: { x: pose.x, z: pose.z, yPlates: pose.yPlates, rot: pose.rot },
      owner,
    });
    const keys = this.byOwner.get(owner);
    if (keys) keys.push(key);
    else this.byOwner.set(owner, [key]);
  }

  remove(model: ModelConnectors, pose: LatticePose, owner: number): void {
    const keys = this.byOwner.get(owner);
    if (!keys) return;
    const at = keys.findIndex((key) => {
      const entry = this.entries.get(key);
      return entry !== undefined && entry.model === model && samePose(entry.pose, pose);
    });
    if (at < 0) return;
    const [key] = keys.splice(at, 1);
    if (key !== undefined) this.entries.delete(key);
    if (keys.length === 0) this.byOwner.delete(owner);
  }

  clear(): void {
    this.entries.clear();
    this.byOwner.clear();
  }

  pin(models: ReadonlySet<ModelConnectors>): void {
    this.pinned = models;
  }

  replay(into: MateFinder): void {
    for (const { model, pose, owner } of this.entries.values()) into.insert(model, pose, owner);
    into.pinModels(this.pinned);
    into.placedChanged();
  }
}

export class WalkGenerations {
  private generation = 0;
  private readonly walked = new WeakMap<ProposalProgress, number>();

  advance(): void {
    this.generation++;
  }

  restartStale(progress: ProposalProgress): void {
    if (progress.resumed && this.walked.get(progress) !== this.generation) {
      progress.turn = 0;
      progress.cell = 0;
      progress.slot = NO_PROPOSAL_SLOT;
      progress.resumed = false;
    }
    this.walked.set(progress, this.generation);
  }
}
