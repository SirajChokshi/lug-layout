import {
  assetRemoved,
  type FetchPriority,
  type IPartBundleLoader,
  type PartMesh,
} from "@brr/catalog";
import type { BundleLod } from "@brr/schema/bundle";
import type { ISceneBackend, NeededMeshListener, PaletteLevel, PartMeshUpdate } from "@brr/render";
import type { MergedParts } from "./merged-parts.ts";
import type {
  MeshCounts,
  MeshProgress,
  RequestedMeshFailure,
  UndrawnPart,
  UndrawnReason,
} from "./mesh-progress.ts";

const FAR_LOD: BundleLod = "far";

const NOT_WANTED = 0;
const LOADING = 1;
const PENDING_FLUSH = 2;
const LOADED = 3;
const FAILED = 4;
const ABSENT = 5;
const PROVIDED = 6;
const HELD_STALL_MS = 250;
const NO_INDICES = new Uint32Array(0);

type HoldStep = 1 | -1;

export type MeshReadiness = "ready" | "loading" | "missing";

export type PartMeshProgress = Pick<
  MeshProgress,
  "detailedPartMeshes" | "farPartMeshes" | "undrawnParts" | "requestedMeshFailure"
>;

class LevelMeshes {
  status = new Uint8Array(0);
  holdCount = new Uint16Array(0);
  deliveredAtFailure = new Uint32Array(0);
  wanted = 0;
  loaded = 0;
  failed = 0;
  absent = 0;

  constructor(
    readonly level: PaletteLevel,
    readonly lod: BundleLod,
  ) {}

  ensure(size: number): void {
    if (size <= this.status.length) return;
    const capacity = Math.max(size, this.status.length * 2);
    const status = new Uint8Array(capacity);
    status.set(this.status);
    this.status = status;
    const holdCount = new Uint16Array(capacity);
    holdCount.set(this.holdCount);
    this.holdCount = holdCount;
    const deliveredAtFailure = new Uint32Array(capacity);
    deliveredAtFailure.set(this.deliveredAtFailure);
    this.deliveredAtFailure = deliveredAtFailure;
  }

  priorityOf(index: number): FetchPriority {
    return (this.holdCount[index] ?? 0) > 0 ? "high" : "low";
  }

  counts(): MeshCounts {
    return { wanted: this.wanted, loaded: this.loaded, failed: this.failed, absent: this.absent };
  }
}

export class PartMeshStream implements NeededMeshListener {
  private readonly files = new Map<number, string>();
  private readonly detailed: LevelMeshes;
  private readonly far = new LevelMeshes("far", FAR_LOD);
  private readonly detailedFetches = new Map<number, Promise<void>>();
  private farFiles: ReadonlyMap<string, string> | null = null;
  private pending: PartMeshUpdate[] = [];
  private undrawn: ReadonlyArray<UndrawnPart> = [];
  private heldLoadingCount = 0;
  private delivered = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private waiting = false;
  private readonly waitingRequests = new Set<number>();
  private readonly requested = new Set<number>();
  private readonly requestedFailed = new Set<number>();
  private readonly removed = new Set<number>();
  private resumedListeners: Array<() => void> = [];

  constructor(
    private readonly loader: IPartBundleLoader,
    private readonly backend: ISceneBackend,
    private readonly palette: MergedParts,
    lod: BundleLod,
    private readonly onProgress: (progress: PartMeshProgress) => void,
  ) {
    this.detailed = new LevelMeshes("detailed", lod);
  }

  register(index: number, file: string): void {
    if (!this.files.has(index)) {
      this.files.set(index, file);
      if (this.detailed.status[index] === undefined || this.detailed.status[index] === NOT_WANTED) {
        this.backend.expectMesh?.(index);
      }
    }
    this.ensure(index + 1);
  }

  provide(index: number): void {
    this.ensure(index + 1);
    if (this.detailed.status[index] === NOT_WANTED) {
      this.detailed.status[index] = PROVIDED;
      this.backend.settleMissingMesh?.(index);
    }
  }

  private ensure(size: number): void {
    this.detailed.ensure(size);
    this.far.ensure(size);
  }

  progress(): PartMeshProgress {
    return {
      detailedPartMeshes: this.detailed.counts(),
      farPartMeshes: this.far.counts(),
      undrawnParts: this.undrawn,
      requestedMeshFailure: this.requestedFailure(),
    };
  }

  private requestedFailure(): RequestedMeshFailure | null {
    if (this.requestedFailed.size === 0) return null;
    for (const index of this.requestedFailed) if (this.removed.has(index)) return "removed";
    return "unanswered";
  }

  setWaiting(waiting: boolean): void {
    this.waiting = waiting;
    if (waiting) return;
    const later = [...this.waitingRequests];
    this.waitingRequests.clear();
    this.request(later);
    const resumed = this.resumedListeners;
    this.resumedListeners = [];
    for (const listener of resumed) listener();
  }

  whenResumed(listener: () => void): boolean {
    if (!this.waiting) return false;
    this.resumedListeners.push(listener);
    return true;
  }

  request(indices: Iterable<number>): void {
    let started = false;
    for (const index of indices) {
      this.requested.add(index);
      if (this.waiting) {
        this.waitingRequests.add(index);
        continue;
      }
      if (this.detailed.status[index] === FAILED) this.requestedFailed.add(index);
      this.forgetFailure(this.detailed, index);
      this.forgetFailure(this.far, index);
      if (this.want(this.detailed, index)) started = true;
      if ((this.far.holdCount[index] ?? 0) > 0 && this.want(this.far, index)) started = true;
    }
    if (started) this.onProgress(this.progress());
  }

  readiness(index: number): MeshReadiness {
    this.ensure(index + 1);
    if (this.detailed.status[index] === NOT_WANTED) this.want(this.detailed, index);
    switch (this.detailed.status[index]) {
      case LOADED:
      case PENDING_FLUSH:
      case PROVIDED:
        return "ready";
      case FAILED:
      case ABSENT:
        return "missing";
      default:
        return "loading";
    }
  }

  async whenLoaded(indices: ReadonlySet<number>): Promise<void> {
    let started = false;
    for (const index of indices) {
      this.waitingRequests.delete(index);
      if (this.want(this.detailed, index)) started = true;
    }
    if (started) this.onProgress(this.progress());
    await Promise.all([...indices].map((index) => this.detailedFetches.get(index)));
    this.flush();
  }

  async whenLoadedFirst(indices: ReadonlySet<number>): Promise<void> {
    const held = Uint32Array.from(indices);
    this.hold(held, NO_INDICES);
    try {
      this.retryEveryFailure();
      await this.whenLoaded(indices);
    } finally {
      this.release(held, NO_INDICES);
    }
  }

  failedPart(indices: ReadonlySet<number>): string | null {
    for (const index of indices) {
      if (this.detailed.status[index] === FAILED) return this.partName(index);
    }
    return null;
  }

  retryFailed(indices: ReadonlySet<number>): void {
    let retried = false;
    for (const index of indices) {
      if (this.forgetFailure(this.detailed, index)) retried = true;
    }
    if (retried) this.request(indices);
  }

  retryRequested(): void {
    this.request([...this.requested].filter((index) => this.failedAt(index)));
  }

  private failedAt(index: number): boolean {
    return this.detailed.status[index] === FAILED || this.far.status[index] === FAILED;
  }

  private retryEveryFailure(): void {
    const retried = new Set<number>();
    for (const meshes of [this.detailed, this.far]) {
      for (let index = 0; index < meshes.status.length; index++) {
        if (this.forgetFailure(meshes, index)) retried.add(index);
      }
    }
    this.request(retried);
  }

  private forgetFailure(meshes: LevelMeshes, index: number): boolean {
    if (meshes.status[index] !== FAILED) return false;
    meshes.status[index] = NOT_WANTED;
    meshes.wanted--;
    meshes.failed--;
    if (meshes === this.detailed) {
      this.backend.expectMesh?.(index);
      const retried = this.partName(index);
      this.undrawn = this.undrawn.filter(({ part }) => part !== retried);
    }
    return true;
  }

  useFarFiles(farFiles: ReadonlyMap<string, string>): void {
    this.farFiles = farFiles;
    let started = false;
    for (let index = 0; index < this.far.status.length; index++) {
      const held = (this.far.holdCount[index] ?? 0) > 0;
      if (held && this.want(this.far, index)) started = true;
    }
    if (started) this.onProgress(this.progress());
  }

  hold(detailedIndices: Uint32Array, farIndices: Uint32Array): void {
    this.step(detailedIndices, farIndices, 1);
  }

  release(detailedIndices: Uint32Array, farIndices: Uint32Array): void {
    this.step(detailedIndices, farIndices, -1);
  }

  private step(detailedIndices: Uint32Array, farIndices: Uint32Array, step: HoldStep): void {
    let started = false;
    for (let i = 0; i < detailedIndices.length; i++) {
      if (this.stepHold(this.detailed, detailedIndices[i] ?? 0, step)) started = true;
    }
    for (let i = 0; i < farIndices.length; i++) {
      if (this.stepHold(this.far, farIndices[i] ?? 0, step)) started = true;
    }
    if (started) this.onProgress(this.progress());
  }

  private stepHold(meshes: LevelMeshes, index: number, step: HoldStep): boolean {
    this.ensure(index + 1);
    const held = meshes.holdCount[index] ?? 0;
    if (step < 0 && held === 0) return false;
    meshes.holdCount[index] = held + step;
    if (held !== 0 && held + step !== 0) return false;
    if (meshes.status[index] === LOADING) {
      this.heldLoadingCount += step;
      const file = this.fileOf(meshes, index);
      if (file !== undefined) {
        this.loader.setPartMeshPriority(meshes.lod, file, meshes.priorityOf(index));
      }
      if (this.heldLoadingCount === 0) this.scheduleFlush(false);
      return false;
    }
    return step > 0 && this.want(meshes, index);
  }

  private fileOf(meshes: LevelMeshes, index: number): string | undefined {
    if (meshes === this.detailed) return this.files.get(index);
    const id = this.palette.parts[index]?.id;
    return id === undefined ? undefined : this.farFiles?.get(id);
  }

  private want(meshes: LevelMeshes, index: number): boolean {
    if (meshes === this.far && this.farFiles === null) return false;
    this.ensure(index + 1);
    if (meshes.deliveredAtFailure[index] !== this.delivered) this.forgetFailure(meshes, index);
    const status = meshes.status[index];
    if (status === PROVIDED) {
      meshes.status[index] = LOADED;
      meshes.wanted++;
      meshes.loaded++;
      return true;
    }
    if (status !== NOT_WANTED) return false;
    meshes.wanted++;
    const file = this.fileOf(meshes, index);
    if (file === undefined) {
      meshes.status[index] = ABSENT;
      meshes.absent++;
      if (meshes === this.detailed) this.backend.settleMissingMesh?.(index);
      this.leaveUndrawn(meshes, index, "absent");
      return true;
    }
    meshes.status[index] = LOADING;
    if ((meshes.holdCount[index] ?? 0) > 0) this.heldLoadingCount++;
    const fetch = this.fetch(meshes, index, file);
    if (meshes === this.detailed) this.detailedFetches.set(index, fetch);
    return true;
  }

  private async fetch(meshes: LevelMeshes, index: number, file: string): Promise<void> {
    let mesh: PartMesh;
    try {
      mesh = await this.loader.loadPartMesh(meshes.lod, file, meshes.priorityOf(index));
    } catch (error) {
      if (meshes === this.detailed) {
        if (assetRemoved(error)) this.removed.add(index);
        else this.removed.delete(index);
      }
      this.fail(meshes, index);
      return;
    }
    const shape = this.palette.parts[index];
    if (!shape) {
      this.fail(meshes, index);
      return;
    }
    this.delivered++;
    const part = { ...shape, mesh };
    if (meshes === this.detailed) this.palette.replace(index, part);
    const heldFinished = this.finishHeldLoading(meshes, index);
    meshes.status[index] = PENDING_FLUSH;
    this.pending.push({ index, level: meshes.level, part });
    this.scheduleFlush(heldFinished);
  }

  private finishHeldLoading(meshes: LevelMeshes, index: number): boolean {
    if ((meshes.holdCount[index] ?? 0) === 0) return false;
    this.heldLoadingCount--;
    return true;
  }

  private fail(meshes: LevelMeshes, index: number): void {
    const heldFinished = this.finishHeldLoading(meshes, index);
    meshes.status[index] = FAILED;
    meshes.deliveredAtFailure[index] = this.delivered;
    meshes.failed++;
    if (meshes === this.detailed) {
      if (this.requested.has(index)) this.requestedFailed.add(index);
      this.backend.settleMissingMesh?.(index);
    }
    this.leaveUndrawn(meshes, index, "failed");
    this.onProgress(this.progress());
    this.scheduleFlush(heldFinished);
  }

  private leaveUndrawn(meshes: LevelMeshes, index: number, reason: UndrawnReason): void {
    if (meshes !== this.detailed) return;
    this.undrawn = [...this.undrawn, { part: this.partName(index), reason }];
  }

  private partName(index: number): string {
    return this.palette.parts[index]?.id ?? `palette slot ${index}`;
  }

  private scheduleFlush(heldFinished: boolean): void {
    if (this.pending.length === 0) return;
    if (this.heldLoadingCount === 0) {
      if (this.flushTimer !== null) clearTimeout(this.flushTimer);
      this.flushTimer = setTimeout(this.flush, 0);
      return;
    }
    if (this.flushTimer !== null) {
      if (!heldFinished) return;
      clearTimeout(this.flushTimer);
    }
    this.flushTimer = setTimeout(this.flush, HELD_STALL_MS);
  }

  private readonly flush = (): void => {
    if (this.flushTimer !== null) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (this.pending.length === 0) return;
    const updates = this.pending;
    this.pending = [];
    for (let i = 0; i < updates.length; i++) {
      const update = updates[i];
      if (!update) continue;
      const meshes = update.level === "far" ? this.far : this.detailed;
      meshes.status[update.index] = LOADED;
      meshes.loaded++;
      if (meshes === this.detailed) this.requestedFailed.delete(update.index);
    }
    this.backend.setPartMeshes(updates);
    this.onProgress(this.progress());
  };
}
