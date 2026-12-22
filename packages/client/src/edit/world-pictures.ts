import { PLATE_LDU, isRot90, rot90Cos, rot90Sin } from "@brr/math";
import { INSTANCE_MATRIX_FLOATS, type ChunkInstances, type StudInstances } from "@brr/render";
import {
  importRef,
  referencedImports,
  worldTrack,
  type ConsistRecordV1,
  type PlacementRecordV2,
  type TrackRecordV2,
  type WorldIndexEntry,
} from "@brr/schema/world";
import { laidPieceRef } from "../trains/rail-track.ts";
import type { AwayTrain, IRailYard, RailGhost } from "../trains/rail-yard.ts";
import { WORLD_REPOSITORY, type IWorldRepository } from "@brr/storage";
import { inject, injectable } from "inversify";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import type { IThumbnailRenderer } from "../catalog/worker-thumbnails.ts";
import type { ChunkPartInstances } from "../scene/placements.ts";
import { PLACEABLE_CATALOG, RAIL_YARD, THUMBNAIL_RENDERER, TRACK_WORLD } from "../tokens.ts";
import type { Placeable } from "./placeable.ts";
import type { ITrackWorld } from "./track-world.ts";
import type { TrackDrawing } from "./track-drawing.ts";

export interface IWorldPictures {
  picture(entry: WorldIndexEntry, isOpen: () => boolean): Promise<string | null>;
}

interface PosedPlaceable {
  readonly placement: PlacementRecordV2;
  readonly placeable: Placeable;
}

interface CachedPicture {
  readonly savedAt: number;
  readonly url: Promise<string | null>;
  readonly fromLiveRails: boolean;
  fallback: boolean;
}

interface Drawn {
  readonly url: string | null;
  readonly fallback: boolean;
}

interface StoredPicture {
  readonly savedAt: number;
  readonly url: string;
}

const PICTURE_PREFIX = "data:image/png;base64,";

function storedPicture(value: unknown): StoredPicture | null {
  if (typeof value !== "object" || value === null) return null;
  const savedAt: unknown = "savedAt" in value ? value.savedAt : null;
  const url: unknown = "url" in value ? value.url : null;
  return typeof savedAt === "number" && typeof url === "string" && url.startsWith(PICTURE_PREFIX)
    ? { savedAt, url }
    : null;
}

class InstanceSink {
  private parts: ChunkPartInstances[] = [];
  private studs: StudInstances[] = [];
  private offsets: Array<readonly [number, number, number, number, number]> = [];

  add(
    parts: ChunkPartInstances,
    studs: StudInstances,
    x: number,
    yLdu: number,
    z: number,
    rot: number,
  ): void {
    const turn = isRot90(rot) ? rot : 0;
    this.parts.push(parts);
    this.studs.push(studs);
    this.offsets.push([x, yLdu, z, rot90Cos(turn), rot90Sin(turn)]);
  }

  build(withStuds: boolean): ChunkInstances {
    let partCount = 0;
    let studCount = 0;
    for (let k = 0; k < this.parts.length; k++) {
      partCount += this.parts[k]?.count ?? 0;
      if (withStuds) studCount += this.studs[k]?.count ?? 0;
    }
    const partIndex = new Uint16Array(partCount);
    const colorIndex = new Uint16Array(partCount);
    const matrices = new Float32Array(partCount * INSTANCE_MATRIX_FLOATS);
    const primitiveIndex = new Uint8Array(studCount);
    const studColorIndex = new Uint16Array(studCount);
    const studMatrices = new Float32Array(studCount * INSTANCE_MATRIX_FLOATS);
    let partSlot = 0;
    let studSlot = 0;
    for (let k = 0; k < this.parts.length; k++) {
      const parts = this.parts[k];
      const studs = this.studs[k];
      const offset = this.offsets[k];
      if (!parts || !studs || !offset) continue;
      partIndex.set(parts.partIndex.subarray(0, parts.count), partSlot);
      colorIndex.set(parts.colorIndex.subarray(0, parts.count), partSlot);
      writePosed(
        parts.matrices,
        parts.count,
        matrices,
        partSlot,
        offset,
        parts.originX,
        parts.originZ,
      );
      partSlot += parts.count;
      if (!withStuds) continue;
      primitiveIndex.set(studs.primitiveIndex.subarray(0, studs.count), studSlot);
      studColorIndex.set(studs.colorIndex.subarray(0, studs.count), studSlot);
      writePosed(
        studs.matrices,
        studs.count,
        studMatrices,
        studSlot,
        offset,
        parts.originX,
        parts.originZ,
      );
      studSlot += studs.count;
    }
    return {
      originX: 0,
      originZ: 0,
      count: partCount,
      partIndex,
      colorIndex,
      matrices,
      studs: {
        count: studCount,
        primitiveIndex,
        colorIndex: studColorIndex,
        matrices: studMatrices,
      },
    };
  }

  partCount(): number {
    let total = 0;
    for (const parts of this.parts) total += parts.count;
    return total;
  }
}

const STUDS_UP_TO_PARTS = 4_000;

function writePosed(
  source: Float32Array,
  count: number,
  target: Float32Array,
  firstSlot: number,
  [x, yLdu, z, cos, sin]: readonly [number, number, number, number, number],
  originX: number,
  originZ: number,
): void {
  for (let i = 0; i < count; i++) {
    const s = i * INSTANCE_MATRIX_FLOATS;
    const t = (firstSlot + i) * INSTANCE_MATRIX_FLOATS;
    const localX = (source[s + 3] ?? 0) + originX;
    const localZ = (source[s + 11] ?? 0) + originZ;
    for (let col = 0; col < 3; col++) {
      const row0 = source[s + col] ?? 0;
      const row2 = source[s + 8 + col] ?? 0;
      target[t + col] = cos * row0 + sin * row2;
      target[t + 4 + col] = source[s + 4 + col] ?? 0;
      target[t + 8 + col] = -sin * row0 + cos * row2;
    }
    target[t + 3] = cos * localX + sin * localZ + x;
    target[t + 7] = (source[s + 7] ?? 0) + yLdu;
    target[t + 11] = -sin * localX + cos * localZ + z;
  }
}

@injectable()
export class WorldPictures implements IWorldPictures {
  private readonly cache = new Map<string, CachedPicture>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    @inject(WORLD_REPOSITORY) private readonly repository: Pick<
      IWorldRepository,
      "read" | "picture" | "putPicture"
    >,
    @inject(PLACEABLE_CATALOG)
    private readonly catalog: Pick<
      IPlaceableCatalog,
      "resolveRef" | "load" | "ensurePieces" | "instancesThumbnail" | "playModel"
    >,
    @inject(TRACK_WORLD) private readonly track: Pick<
      ITrackWorld,
      "drawing" | "requestPieceMeshes" | "detachedDrawing" | "playRails"
    >,
    @inject(RAIL_YARD) private readonly rails: Pick<IRailYard, "standElsewhere" | "standingGhosts">,
    @inject(THUMBNAIL_RENDERER) private readonly renderer: IThumbnailRenderer,
  ) {}

  picture(entry: WorldIndexEntry, isOpen: () => boolean): Promise<string | null> {
    const cached = this.cache.get(entry.id);
    const open = isOpen();
    if (cached?.savedAt === entry.savedAt && (!open || cached.fromLiveRails || !cached.fallback)) {
      return cached.url;
    }
    const liveTrains = open ? this.rails.standingGhosts() : null;
    const drawn = this.queue
      .then(() => this.draw(entry, liveTrains))
      .catch((): Drawn => ({ url: null, fallback: true }));
    const url = drawn.then((picture) => picture.url);
    const pending: CachedPicture = {
      savedAt: entry.savedAt,
      url,
      fromLiveRails: liveTrains !== null,
      fallback: true,
    };
    this.queue = url;
    this.cache.set(entry.id, pending);
    void drawn.then((picture) => {
      if (this.cache.get(entry.id) !== pending) return;
      if (picture.url === null && picture.fallback) this.cache.delete(entry.id);
      else pending.fallback = picture.fallback;
    });
    return url;
  }

  private async draw(
    { id, savedAt }: WorldIndexEntry,
    liveTrains: ReadonlyArray<RailGhost> | null,
  ): Promise<Drawn> {
    const kept = storedPicture(await this.repository.picture(id).catch(() => null));
    if (kept?.savedAt === savedAt) return { url: kept.url, fallback: false };
    const stale: Drawn = { url: kept?.url ?? null, fallback: true };
    const stored = await this.repository.read(id);
    if (!stored.ok) return stale;
    const { manifest, shards } = stored.value;
    const placements = shards.flatMap((shard) => shard.placements);
    const track = worldTrack(shards);
    const consists = manifest.consists ?? [];
    const missing = [...referencedImports(shards, consists)].some(
      (sha256) => this.catalog.resolveRef(importRef(sha256), 0) === null,
    );
    const carriedTrains = consists.some((consist) => consist.track.on === "model");
    const trainsUnknown = carriedTrains && liveTrains === null;
    if (missing || (trainsUnknown && kept !== null)) return stale;
    await this.catalog.ensurePieces([
      ...placements,
      ...consists.flatMap((consist) => [consist, ...(consist.coupled ?? [])]),
    ]);
    const posed = await this.pose(placements);
    const trains = liveTrains ?? (await this.trains(track, consists));
    const drawing = this.track.drawing();
    if (track.length > 0) this.track.requestPieceMeshes();
    const trackInstances =
      drawing !== null && track.length > 0 ? drawing.recordInstances(track) : null;
    const sink = new InstanceSink();
    for (const { placement, placeable } of posed) {
      sink.add(
        placeable.parts,
        placeable.studs,
        placement.x,
        placement.yPlates * PLATE_LDU,
        placement.z,
        placement.rot,
      );
    }
    if (trackInstances !== null) sink.add(trackInstances, trackInstances.studs, 0, 0, 0, 0);
    for (const { instances, x, z } of trains) sink.add(instances, instances.studs, x, 0, z, 0);
    if (sink.partCount() === 0) return { url: null, fallback: false };
    const instances = sink.build(sink.partCount() <= STUDS_UP_TO_PARTS);
    const thumbnail = await this.catalog.instancesThumbnail(instances, false);
    const url = await this.renderer.renderThumbnail(thumbnail);
    if (trainsUnknown) return { url, fallback: true };
    await this.repository.putPicture(id, { savedAt, url }).catch(() => undefined);
    return { url, fallback: false };
  }

  private async trains(
    track: ReadonlyArray<TrackRecordV2>,
    consists: ReadonlyArray<ConsistRecordV1>,
  ): Promise<ReadonlyArray<RailGhost>> {
    if (consists.length === 0) return [];
    const away = this.track.detachedDrawing(track);
    const live = this.track.playRails().track;
    if (away === null || live === null) return [];
    const trains: AwayTrain[] = [];
    for (const record of consists) {
      const train = await this.train(away, record);
      if (train !== null) trains.push(train);
    }
    return this.rails.standElsewhere({ ...away.playTrack(), railHeads: live.railHeads }, trains);
  }

  private async train(away: TrackDrawing, record: ConsistRecordV1): Promise<AwayTrain | null> {
    if (record.track.on !== "track") return null;
    const piece = laidPieceRef(away.playTrack().pieces, {
      ...record.track,
      ref: away.movedPieceId(record.track.ref) ?? record.track.ref,
    });
    if (piece === null) return null;
    const vehicles = [
      { ref: record.ref, color: record.color, reversed: record.leadReversed === true },
      ...(record.coupled ?? []),
    ];
    const members: AwayTrain["members"][number][] = [];
    for (const { ref, color, reversed } of vehicles) {
      const target = this.catalog.resolveRef(ref, color);
      if (target === null) return null;
      const model = this.catalog.playModel(await this.catalog.load(target.refId));
      if (model === null) return null;
      members.push({ model, reversed });
    }
    return {
      members,
      anchor: {
        track: piece,
        route: record.route,
        reversed: record.reversed,
        offsetLdu: record.offsetLdu,
      },
    };
  }

  private async pose(placements: ReadonlyArray<PlacementRecordV2>): Promise<PosedPlaceable[]> {
    const loads = new Map<number, Promise<Placeable>>();
    const posed = await Promise.all(
      placements.map(async (placement) => {
        const target = this.catalog.resolveRef(placement.ref, placement.color);
        if (target === null) return [];
        let load = loads.get(target.refId);
        if (!load) {
          load = this.catalog.load(target.refId);
          loads.set(target.refId, load);
        }
        return [{ placement, placeable: await load }];
      }),
    );
    return posed.flat();
  }
}
