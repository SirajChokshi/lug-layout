import type { BrickCompiler } from "./brick-compiler.ts";
import type { LdrawMirror } from "./ldraw-mirror.ts";
import {
  FETCH_CONCURRENCY,
  RECORDED_LOD,
  bundlePartId,
  libraryKey,
  type ImportJob,
  type PartConnectorSource,
} from "./model-import.ts";
import type { IPartRecords } from "./library-bake-store.ts";

const LOADS_AT_ONCE = 12;
const CHARACTERS_READ_AT_ONCE = 256 * 1024;
const IDENTITY_AT_ORIGIN = "0 0 0 1 0 0 0 1 0 0 0 1";
const INHERIT_COLOR = 16;
const NO_PART = "";

export type PrefetchJob = Omit<ImportJob, "text" | "fileName">;
export type PartReach = "packed" | "library";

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

function recordOptions(job: PrefetchJob): Parameters<IPartRecords["lookup"]>[1] {
  const { source, studPrimitives, unofficialAllowlist, primitives } = job;
  return { source, studPrimitives, unofficialAllowlist, primitives };
}

export async function openRecordIndexes(
  records: IPartRecords | null,
  connectors: PartConnectorSource,
  job: PrefetchJob,
  reach: PartReach,
): Promise<void> {
  await Promise.allSettled([
    records?.lookup([], recordOptions(job)),
    reach === "library" ? connectors.read(NO_PART) : null,
  ]);
}

export class RecordPrefetch {
  private readonly lane = new LoadLane();
  private readonly seen = new Set<string>();

  constructor(
    private readonly compiler: Pick<BrickCompiler, "readModel" | "bakeNeeds">,
    private readonly mirror: Pick<LdrawMirror, "probe">,
    private readonly records: IPartRecords | null,
    private readonly connectors: PartConnectorSource,
    private readonly job: PrefetchJob,
    private readonly turn: () => Promise<void>,
  ) {}

  async studs(): Promise<void> {
    const { source, studPrimitives, vehicles } = this.job;
    const [stud] = studPrimitives;
    if (stud === undefined) return;
    const request = {
      source: `1 ${INHERIT_COLOR} ${IDENTITY_AT_ORIGIN} ${stud}\n`,
      drawn: Uint8Array.of(1),
      studPrimitives,
      vehicles,
    };
    const files = new Map<string, string>();
    const absent = new Set<string>();
    const library = { key: libraryKey(source), files, absent };
    for (;;) {
      const needs = this.compiler.bakeNeeds(request, library);
      if (needs.status !== "need") return;
      const unknown = needs.paths.filter((path) => !files.has(path) && !absent.has(path));
      if (unknown.length === 0) return;
      const probed = await this.mirror.probe(unknown, FETCH_CONCURRENCY);
      for (const [path, text] of probed.found) files.set(path, text);
      for (const path of probed.absent) absent.add(path);
    }
  }

  async models(texts: ReadonlyArray<string>): Promise<void> {
    let ids: string[] = [];
    let read = 0;
    for (const text of texts) {
      if (read >= CHARACTERS_READ_AT_ONCE) {
        await this.parts(ids);
        await this.turn();
        ids = [];
        read = 0;
      }
      ids.push(...this.unseenParts(text));
      read += text.length;
    }
    await this.parts(ids);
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
    for (const id of ids) this.lane.add(() => this.connectors.read(id));
    const pinned = await records?.lookup(ids, recordOptions(job));
    for (const id of ids) {
      const part = pinned?.get(id);
      if (records !== null && part !== undefined) {
        if (!bundled.has(id) && job.lod === RECORDED_LOD) {
          this.lane.add(() => records.bytes(part.glb));
        }
        this.lane.add(() => records.bytes(part.record));
      }
    }
  }
}
