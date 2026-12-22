import { inject, injectable } from "inversify";
import type { IImportWorkerPool } from "../import/import-worker-pool.ts";
import { IMPORT_WORKER_POOL } from "../tokens.ts";
import type { ItemThumbnail } from "./thumbnail-scene.ts";

export interface IThumbnailRenderer {
  renderThumbnail(thumbnail: ItemThumbnail): Promise<string>;
}

@injectable()
export class WorkerThumbnails implements IThumbnailRenderer {
  constructor(@inject(IMPORT_WORKER_POOL) private readonly workers: IImportWorkerPool) {}

  renderThumbnail({ scene, colors }: ItemThumbnail): Promise<string> {
    return this.workers.thumbnail({ scene, colors }, [
      scene.mesh.buffer,
      scene.color.buffer,
      scene.matrices.buffer,
    ]);
  }
}
