import type { ImportProgressListener } from "@brr/import";

export interface ImportProgress {
  readonly resolved: number;
  readonly total: number;
}

export type ImportProgressWatcher = (progress: ImportProgress) => void;

export class ImportProgressRelay {
  private latest: ImportProgress | null = null;
  private watcher: ImportProgressWatcher | null = null;

  readonly report: ImportProgressListener = (resolved, total) => {
    this.latest = { resolved, total };
    this.watcher?.(this.latest);
  };

  watch(watcher: ImportProgressWatcher): void {
    this.watcher = watcher;
    if (this.latest !== null) watcher(this.latest);
  }
}

export class ImportFileTally {
  private readonly pieces: ImportProgress[] = [];

  constructor(private readonly show: ImportProgressWatcher) {}

  piece(): ImportProgressWatcher {
    const at = this.pieces.push({ resolved: 0, total: 0 }) - 1;
    return (progress) => {
      this.pieces[at] = progress;
      const sum = this.pieces.reduce(
        (all, piece) => ({
          resolved: all.resolved + piece.resolved,
          total: all.total + piece.total,
        }),
        { resolved: 0, total: 0 },
      );
      if (sum.total > 0) this.show(sum);
    };
  }
}
