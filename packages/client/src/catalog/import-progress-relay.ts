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
