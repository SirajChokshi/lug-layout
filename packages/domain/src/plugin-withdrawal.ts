import type { LatticePose } from "./connect/candidate-poses.ts";
import type { PluginMateFinder } from "./connect/mate-finder.ts";
import type { ModelConnectors } from "./connect/model-connectors.ts";

export interface Placed {
  readonly model: ModelConnectors;
  readonly pose: LatticePose;
}

export type WithdrawnPlacement = readonly [number, Placed];

function samePose(a: LatticePose, b: LatticePose): boolean {
  return a.x === b.x && a.z === b.z && a.yPlates === b.yPlates && a.rot === b.rot;
}

export class PluginWithdrawal {
  owed = false;
  count = 0;
  private readonly owners: number[] = [];
  private readonly placed: (Placed | null)[] = [];

  constructor(private readonly plugins: ReadonlyArray<PluginMateFinder>) {}

  withdraw(placements: ReadonlyArray<WithdrawnPlacement>, count: number): void {
    this.drop();
    if (this.plugins.length === 0) return;
    for (let k = 0; k < count; k++) {
      const entry = placements[k];
      if (!entry) continue;
      const { model, pose } = entry[1];
      for (let p = 0; p < this.plugins.length; p++)
        this.plugins[p]?.withdraw(model, pose, entry[0]);
    }
    for (let k = 0; k < count; k++) {
      const entry = placements[k];
      if (!entry) continue;
      this.owners[this.count] = entry[0];
      this.placed[this.count] = entry[1];
      this.count++;
    }
  }

  drop(): void {
    this.release(this.count);
    this.owed = false;
    this.count = 0;
  }

  forget(owner: number, model: ModelConnectors, pose: LatticePose): void {
    for (let k = 0; k < this.count; k++) {
      const placed = this.placed[k];
      if (this.owners[k] !== owner || !placed || placed.model !== model) continue;
      if (!samePose(placed.pose, pose)) continue;
      for (let j = k + 1; j < this.count; j++) {
        this.owners[j - 1] = this.owners[j] ?? 0;
        this.placed[j - 1] = this.placed[j] ?? null;
      }
      this.count--;
      this.placed[this.count] = null;
      this.owed = this.count > 0;
      return;
    }
  }

  restore(): void {
    if (!this.owed) return;
    const count = this.count;
    this.owed = false;
    this.count = 0;
    try {
      for (let k = 0; k < count; k++) {
        const placed = this.placed[k];
        if (!placed) continue;
        for (let p = 0; p < this.plugins.length; p++) {
          this.plugins[p]?.insert(placed.model, placed.pose, this.owners[k] ?? 0);
        }
      }
    } finally {
      this.release(count);
    }
  }

  private release(count: number): void {
    for (let k = 0; k < count; k++) this.placed[k] = null;
  }
}
