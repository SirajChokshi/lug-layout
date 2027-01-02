import { SCENE_BACKEND, type ChunkTier, type FrameStats, type ISceneBackend } from "@brr/render";
import { inject, injectable } from "inversify";
import type { IEditorCamera } from "../camera/editor-camera.ts";
import type { IScaleBar } from "../camera/scale-bar.ts";
import {
  BUILDER_COLOURS,
  EDITOR_CAMERA,
  PLAN_TRACK_HEIGHTS,
  SCALE_BAR,
  WORLD_SESSION,
} from "../tokens.ts";
import type { IBuilderColours } from "../contributors/builder-colours.ts";
import type { IPlanTrackHeights } from "./plan-track-heights.ts";
import type { IWorldSession } from "./world-session.ts";

export interface EditorStats {
  readonly fps: number;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly renderOriginChunkX: number;
  readonly renderOriginChunkZ: number;
  readonly rebases: number;
  readonly nearChunks: number;
  readonly midChunks: number;
  readonly farChunks: number;
  readonly nearestStudPitchPx: number;
}

export interface FrameMeasurement {
  readonly frames: number;
  readonly medianFrameMs: number;
  readonly p95FrameMs: number;
  readonly medianCpuSubmitMs: number;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly nearChunks: number;
  readonly midChunks: number;
  readonly farChunks: number;
  readonly nearestStudPitchPx: number;
}

export interface FrameTimes {
  readonly startMs: number;
  readonly submittedMs: number;
  readonly presentedMs: number;
}

export interface FrameLoopView {
  readonly tier: ChunkTier | null;
  readonly measuring: boolean;
  readonly measurement: FrameMeasurement | null;
  readonly coldStartMs: number | null;
}

export interface FrameScreen {
  readonly pixelRatio: number;
}

export interface IEditorFrameLoop {
  view(): FrameLoopView;
  subscribe(listener: () => void): () => void;
  stats(): EditorStats | null;
  subscribeStats(listener: () => void): () => void;
  renderedFrames(): number;
  frameOwed(): boolean;
  resizePending(): boolean;
  subscribeFrames(listener: (completed: boolean) => void): () => void;
  publishStats(): void;
  forceTier(tier: ChunkTier | null): void;
  cycleTier(): void;
  start(
    canvas: HTMLCanvasElement,
    screen: FrameScreen,
    reportFailure: (error: unknown) => void,
  ): void;
  measureFrames(): void;
  timeNextFrame(onPresented: (frame: FrameTimes) => void): void;
  setFrameWork(work: FrameWork | null): void;
  setBeforeRender(work: (() => void) | null): void;
  holdRender(hold: (() => boolean) | null, holdTimed?: () => boolean): void;
}

export type FrameWork = (startMs: number) => void;

const STATS_INTERVAL_MS = 500;
export const RENDER_HOLD_MS = 120;
const MEASURE_WARMUP_FRAMES = 5;
const MEASURED_FRAMES = 60;
const TIER_CYCLE: ReadonlyArray<ChunkTier | null> = [null, "near", "mid", "far"];
const UNSET_CSS_PX = -1;

function callListener(listener: () => void): void {
  listener();
}

function callFrameStart(listener: (completed: boolean) => void): void {
  listener(false);
}

function callFrameEnd(listener: (completed: boolean) => void): void {
  listener(true);
}

function quantileOfSorted(sorted: Float64Array, fraction: number): number {
  return sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)] ?? Number.NaN;
}

@injectable()
export class EditorFrameLoop implements IEditorFrameLoop {
  private readonly listeners = new Set<() => void>();
  private readonly statsListeners = new Set<() => void>();
  private readonly completedFrameListeners = new Set<(completed: boolean) => void>();
  private latestStats: EditorStats | null = null;
  private state: FrameLoopView = {
    tier: null,
    measuring: false,
    measurement: null,
    coldStartMs: null,
  };
  private readonly frameStats: FrameStats = {
    drawCalls: 0,
    triangles: 0,
    nearChunks: 0,
    midChunks: 0,
    farChunks: 0,
    nearestStudPitchPx: 0,
    renderOriginChunkX: 0,
    renderOriginChunkZ: 0,
    rebaseCount: 0,
  };
  private canvas: HTMLCanvasElement | null = null;
  private cssWidth = UNSET_CSS_PX;
  private cssHeight = UNSET_CSS_PX;
  private screen: FrameScreen | null = null;
  private pixelRatio = 0;
  private reportFailure: ((error: unknown) => void) | null = null;
  private stopped = false;
  private firstFrame = false;
  private onPresented: ((frame: FrameTimes) => void) | null = null;
  private frameWork: FrameWork | null = null;
  private beforeRender: (() => void) | null = null;
  private measureIndex = -1;
  private readonly measuredFrameMs = new Float64Array(MEASURED_FRAMES);
  private readonly measuredCpuMs = new Float64Array(MEASURED_FRAMES);
  private framesSinceStats = 0;
  private statsSinceMs = 0;
  private rendered = 0;
  private awaitingGpu = false;

  constructor(
    @inject(SCENE_BACKEND)
    private readonly backend: Pick<
      ISceneBackend,
      | "resize"
      | "forceTier"
      | "needsFrame"
      | "renderFrame"
      | "waitForGpu"
      | "needsFrameAfterMerging"
      | "prepareAtRest"
    >,
    @inject(EDITOR_CAMERA) private readonly camera: Pick<IEditorCamera, "frame" | "resize">,
    @inject(WORLD_SESSION) private readonly session: Pick<IWorldSession, "pollCamera">,
    @inject(SCALE_BAR) private readonly scaleBar: Pick<IScaleBar, "refresh">,
    @inject(PLAN_TRACK_HEIGHTS) private readonly trackHeights: Pick<IPlanTrackHeights, "refresh">,
    @inject(BUILDER_COLOURS) private readonly builderColours: Pick<IBuilderColours, "refresh">,
  ) {}

  view(): FrameLoopView {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  stats(): EditorStats | null {
    return this.latestStats;
  }

  subscribeStats(listener: () => void): () => void {
    this.statsListeners.add(listener);
    return () => this.statsListeners.delete(listener);
  }

  renderedFrames(): number {
    return this.rendered;
  }

  frameOwed(): boolean {
    return this.awaitingGpu || this.awaitsGpu() || this.backend.needsFrame();
  }

  resizePending(): boolean {
    const canvas = this.canvas;
    return (
      canvas !== null &&
      (canvas.clientWidth !== this.cssWidth ||
        canvas.clientHeight !== this.cssHeight ||
        this.screen?.pixelRatio !== this.pixelRatio)
    );
  }

  subscribeFrames(listener: (completed: boolean) => void): () => void {
    this.completedFrameListeners.add(listener);
    return () => {
      this.completedFrameListeners.delete(listener);
    };
  }

  publishStats(): void {
    const stats = this.frameStats;
    this.latestStats = {
      fps: this.latestStats?.fps ?? 0,
      drawCalls: stats.drawCalls,
      triangles: stats.triangles,
      renderOriginChunkX: stats.renderOriginChunkX,
      renderOriginChunkZ: stats.renderOriginChunkZ,
      rebases: stats.rebaseCount,
      nearChunks: stats.nearChunks,
      midChunks: stats.midChunks,
      farChunks: stats.farChunks,
      nearestStudPitchPx: stats.nearestStudPitchPx,
    };
    this.statsListeners.forEach(callListener);
  }

  private needsFrame(): boolean {
    return this.backend.needsFrameAfterMerging?.() ?? this.backend.needsFrame();
  }

  private awaitsGpu(): boolean {
    return this.onPresented !== null || this.measureIndex >= 0 || this.firstFrame;
  }

  private update(patch: Partial<FrameLoopView>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  forceTier(tier: ChunkTier | null): void {
    this.backend.forceTier(tier);
    this.update({ tier, measurement: null });
  }

  cycleTier(): void {
    const next = TIER_CYCLE[(TIER_CYCLE.indexOf(this.state.tier) + 1) % TIER_CYCLE.length] ?? null;
    this.forceTier(next);
  }

  start(
    canvas: HTMLCanvasElement,
    screen: FrameScreen,
    reportFailure: (error: unknown) => void,
  ): void {
    this.canvas = canvas;
    this.screen = screen;
    this.reportFailure = reportFailure;
    this.firstFrame = true;
    this.statsSinceMs = Math.trunc(performance.now());
    this.resizeToCanvas();
    this.camera.frame(performance.now());
    requestAnimationFrame(this.step);
  }

  measureFrames(): void {
    if (this.measureIndex >= 0 || this.stopped) return;
    this.measureIndex = 0;
    this.update({ measuring: true });
  }

  timeNextFrame(onPresented: (frame: FrameTimes) => void): void {
    this.onPresented = onPresented;
  }

  setFrameWork(work: FrameWork | null): void {
    this.frameWork = work;
  }

  private renderHold: (() => boolean) | null = null;
  private timedRenderHold: (() => boolean) | null = null;
  private heldSince = -1;

  holdRender(hold: (() => boolean) | null, holdTimed?: () => boolean): void {
    this.renderHold = hold;
    this.timedRenderHold = holdTimed ?? null;
  }

  private holdingRender(now: number): boolean {
    if (this.renderHold?.() !== true) {
      this.heldSince = -1;
      return false;
    }
    if (this.heldSince < 0) this.heldSince = now;
    return now - this.heldSince < RENDER_HOLD_MS;
  }

  setBeforeRender(work: (() => void) | null): void {
    this.beforeRender = work;
  }

  private runBeforeRender(): void {
    try {
      this.beforeRender?.();
    } catch (error) {
      queueMicrotask(() => {
        throw error;
      });
    }
  }

  private readonly step = (): void => {
    try {
      if (this.completedFrameListeners.size > 0)
        this.completedFrameListeners.forEach(callFrameStart);
      this.resizeToCanvas();
      const startMs = performance.now();
      this.camera.frame(startMs);
      this.scaleBar.refresh();
      this.trackHeights.refresh();
      this.builderColours.refresh();
      this.session.pollCamera();
      this.runBeforeRender();
      const onPresented = this.onPresented;
      const heldTimed =
        !this.firstFrame && this.measureIndex < 0 && this.timedRenderHold?.() === true;
      const awaitsGpu = !heldTimed && this.awaitsGpu();
      if (awaitsGpu || (!heldTimed && this.needsFrame() && !this.holdingRender(startMs))) {
        this.backend.renderFrame(this.frameStats);
        this.rendered++;
      } else if (!heldTimed) {
        this.backend.prepareAtRest?.();
      }
      this.frameWork?.(startMs);
      if (awaitsGpu) {
        this.awaitingGpu = true;
        void this.finishAwaitedFrame(startMs, onPresented);
        return;
      }
      this.tallyStats(startMs);
      requestAnimationFrame(this.step);
      if (this.completedFrameListeners.size > 0) this.completedFrameListeners.forEach(callFrameEnd);
    } catch (error) {
      this.fail(error);
    }
  };

  private async finishAwaitedFrame(
    startMs: number,
    onPresented: ((frame: FrameTimes) => void) | null,
  ): Promise<void> {
    try {
      if (onPresented !== null) {
        this.onPresented = null;
        const submittedMs = performance.now();
        await this.backend.waitForGpu();
        onPresented({ startMs, submittedMs, presentedMs: performance.now() });
      } else if (this.measureIndex >= 0) {
        const submittedMs = performance.now();
        await this.backend.waitForGpu();
        this.recordMeasuredFrame(startMs, submittedMs, performance.now());
      }
      if (this.firstFrame) {
        this.firstFrame = false;
        await this.backend.waitForGpu();
        this.update({ coldStartMs: performance.now() });
      }
      this.tallyStats(startMs);
      this.awaitingGpu = false;
      requestAnimationFrame(this.step);
      if (this.completedFrameListeners.size > 0) this.completedFrameListeners.forEach(callFrameEnd);
    } catch (error) {
      this.fail(error);
    }
  }

  private fail(error: unknown): void {
    this.stopped = true;
    this.reportFailure?.(error);
  }

  private resizeToCanvas(): void {
    const { canvas, screen } = this;
    if (!canvas || !screen) return;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    const { pixelRatio } = screen;
    if (width === this.cssWidth && height === this.cssHeight && pixelRatio === this.pixelRatio) {
      return;
    }
    this.cssWidth = width;
    this.cssHeight = height;
    this.pixelRatio = pixelRatio;
    this.backend.resize(width, height, pixelRatio);
    this.camera.resize(width, height);
  }

  private tallyStats(startMs: number): void {
    this.framesSinceStats++;
    const nowMs = Math.trunc(startMs);
    const elapsedMs = nowMs - this.statsSinceMs;
    if (elapsedMs < STATS_INTERVAL_MS) return;
    const stats = this.frameStats;
    this.latestStats = {
      fps: (this.framesSinceStats * 1000) / elapsedMs,
      drawCalls: stats.drawCalls,
      triangles: stats.triangles,
      renderOriginChunkX: stats.renderOriginChunkX,
      renderOriginChunkZ: stats.renderOriginChunkZ,
      rebases: stats.rebaseCount,
      nearChunks: stats.nearChunks,
      midChunks: stats.midChunks,
      farChunks: stats.farChunks,
      nearestStudPitchPx: stats.nearestStudPitchPx,
    };
    this.statsListeners.forEach(callListener);
    this.framesSinceStats = 0;
    this.statsSinceMs = nowMs;
  }

  private recordMeasuredFrame(startMs: number, submittedMs: number, presentedMs: number): void {
    const index = this.measureIndex - MEASURE_WARMUP_FRAMES;
    this.measureIndex++;
    if (index < 0) return;
    this.measuredFrameMs[index] = presentedMs - startMs;
    this.measuredCpuMs[index] = submittedMs - startMs;
    if (index < MEASURED_FRAMES - 1) return;
    this.measureIndex = -1;
    const frames = this.measuredFrameMs.toSorted();
    const cpu = this.measuredCpuMs.toSorted();
    const stats = this.frameStats;
    this.update({
      measuring: false,
      measurement: {
        frames: MEASURED_FRAMES,
        medianFrameMs: quantileOfSorted(frames, 0.5),
        p95FrameMs: quantileOfSorted(frames, 0.95),
        medianCpuSubmitMs: quantileOfSorted(cpu, 0.5),
        drawCalls: stats.drawCalls,
        triangles: stats.triangles,
        nearChunks: stats.nearChunks,
        midChunks: stats.midChunks,
        farChunks: stats.farChunks,
        nearestStudPitchPx: stats.nearestStudPitchPx,
      },
    });
  }
}
