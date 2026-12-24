import type { BrickCompiler } from "./brick-compiler.ts";
import {
  RECORDED_LOD,
  bundlePartId,
  type ImportJob,
  type PartConnectorSource,
} from "./model-import.ts";
import type { IPartRecords } from "./library-bake-store.ts";

const LOADS_AT_ONCE = 12;

export type PrefetchJob = Omit<ImportJob, "text" | "fileName">;

type Load = () => Promise<unknown>;

class LoadLane {
  private readonly waiting: Load[] = [];
  private running = 0;

  add(load: Load): void {
    this.waiting.push(load);
    if (this.running < LOADS_AT_ONCE) void this.work();
  }

  private async work(): Promise<void> {
    this.running++;
    for (let load = this.waiting.shift(); load !== undefined; load = this.waiting.shift()) {
      await load().catch(() => undefined);
    }
    this.running--;
  }
}

export class RecordPrefetch {
  private readonly lane = new LoadLane();
  private readonly seen = new Set<string>();

  constructor(
    private readonly compiler: Pick<BrickCompiler, "readModel">,
    private readonly records: IPartRecords | null,
    private readonly connectors: PartConnectorSource,
    private readonly job: PrefetchJob,
    private readonly turn: () => Promise<void>,
  ) {}

  async models(texts: ReadonlyArray<string>): Promise<void> {
    for (const text of texts) {
      await this.turn();
      await this.parts(this.unseenParts(text));
    }
  }

  private unseenParts(text: string): string[] {
    const { parts, inlineParts } = this.compiler.readModel(text);
    const officialOf = new Map(inlineParts.map(({ inline, official }) => [inline, official]));
    const ids = new Set(parts.map((key) => bundlePartId(officialOf.get(key) ?? key)));
    const unseen = [...ids].filter((id) => !this.seen.has(id));
    for (const id of unseen) this.seen.add(id);
    return unseen;
  }

  private async parts(ids: ReadonlyArray<string>): Promise<void> {
    const { job, records } = this;
    const bundled = new Set(job.bundlePartIds);
    const pinned = await records?.lookup(ids, {
      source: job.source,
      studPrimitives: job.studPrimitives,
      unofficialAllowlist: job.unofficialAllowlist,
      primitives: job.primitives,
    });
    for (const id of ids) {
      const part = pinned?.get(id);
      if (records !== null && part !== undefined) {
        if (!bundled.has(id) && job.lod === RECORDED_LOD) {
          this.lane.add(() => records.bytes(part.glb));
        }
        this.lane.add(() => records.bytes(part.record));
      }
      this.lane.add(() => this.connectors.read(id));
    }
  }
}
