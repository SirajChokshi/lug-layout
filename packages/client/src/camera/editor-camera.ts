import { roomRect, type LduRect } from "@brr/domain";
import { CAMERA_FOV_DEGREES, SCENE_BACKEND, type ISceneBackend, type WorldBox } from "@brr/render";
import type { SavedViewV1 } from "@brr/schema/world";
import { inject, injectable } from "inversify";
import type { IPlanService } from "../plan/plan-service.ts";
import { placementsBox } from "../plan/placements-box.ts";
import { PLAN_SERVICE } from "../tokens.ts";
import {
  ViewCamera,
  ZOOM_REQUEST_FLOATS,
  ZOOM_REQUEST_LOG_SCALE,
  ZOOM_REQUEST_NDC_X,
  ZOOM_REQUEST_NDC_Y,
  type CapturedView,
  type GroundDirection,
  type ViewMode,
} from "./view-camera.ts";

export {
  FOOTPRINT_FLOATS,
  ORBIT_REQUEST_DX_PX,
  ORBIT_REQUEST_DY_PX,
  ORBIT_REQUEST_FLOATS,
  PAN_REQUEST_FLOATS,
  PAN_REQUEST_FROM_NDC_X,
  PAN_REQUEST_FROM_NDC_Y,
  PAN_REQUEST_TO_NDC_X,
  PAN_REQUEST_TO_NDC_Y,
} from "./view-camera.ts";

export type { CapturedView, GroundDirection, ViewMode } from "./view-camera.ts";

export const PINCH_REQUEST_NDC_X = 0;
export const PINCH_REQUEST_NDC_Y = 1;
export const PINCH_REQUEST_SCALE_RATIO = 2;
export const PINCH_REQUEST_FLOATS = 3;
export type ScrollGesture = "zoom" | "pan";

export interface CameraSnapshot {
  readonly mode: ViewMode;
  readonly scroll: ScrollGesture;
  readonly scrollDetected: boolean;
}

export interface WheelInput {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly ndcX: number;
  readonly ndcY: number;
}

export interface IEditorCamera {
  subscribe(listener: () => void): () => void;
  snapshot(): CameraSnapshot;
  resize(widthPx: number, heightPx: number): void;
  setSafeArea(leftPx: number, topPx: number, rightPx: number, bottomPx: number): void;
  frame(nowMs: number): void;
  orbit(dxPx: number, dyPx: number): void;
  orbitRequest(request: Float64Array): void;
  pan(fromNdcX: number, fromNdcY: number, toNdcX: number, toNdcY: number): void;
  panRequest(request: Float64Array): void;
  panBy(dxPx: number, dyPx: number): void;
  groundDirection(rightPx: number, downPx: number): GroundDirection;
  wheel(input: WheelInput): void;
  pinch(scaleRatio: number, ndcX: number, ndcY: number): void;
  pinchRequest(request: Float64Array): void;
  zoomStep(steps: number): void;
  zoomBy(scaleRatio: number): void;
  setMode(mode: ViewMode): void;
  setScroll(scroll: ScrollGesture): void;
  focus(box: WorldBox): void;
  fitAll(): void;
  setFitsPlan(fitsPlan: boolean): void;
  lookAt(x: number, z: number, animate: boolean): void;
  follow(x: number, z: number): void;
  viewPlan(planId: string): void;
  viewFootprint(out: Float64Array): boolean;
  planLduPerPx(): number | null;
  target(): { readonly x: number; readonly z: number };
  savedView(): SavedViewV1;
  matchesView(view: SavedViewV1): boolean;
  copyView(out: SavedViewV1): void;
  restoreView(view: SavedViewV1 | null): void;
  captureView(): CapturedView;
  resumeView(view: CapturedView): void;
}

const DOM_DELTA_LINE = 1;
const DOM_DELTA_PAGE = 2;
const LINE_PX = 16;
const PAGE_PX = 800;
const WHEEL_ZOOM_PER_PX = 0.0015;
const PINCH_ZOOM_PER_PX = 0.01;
const ZOOM_STEP_LOG = 0.35;
const HOME_HALF_LDU = 640;

const HOME_BOX: WorldBox = {
  minX: -HOME_HALF_LDU,
  minY: 0,
  minZ: -HOME_HALF_LDU,
  maxX: HOME_HALF_LDU,
  maxY: 0,
  maxZ: HOME_HALF_LDU,
};

function wheelPixels(delta: number, deltaMode: number): number {
  if (deltaMode === DOM_DELTA_LINE) return delta * LINE_PX;
  if (deltaMode === DOM_DELTA_PAGE) return delta * PAGE_PX;
  return delta;
}

function looksLikeTrackpad(input: WheelInput): boolean {
  return (
    input.deltaMode === 0 &&
    input.deltaX !== 0 &&
    input.deltaY !== 0 &&
    !input.shiftKey &&
    !input.ctrlKey
  );
}

function flatBox(rect: LduRect): WorldBox {
  return { minX: rect.minX, minY: 0, minZ: rect.minZ, maxX: rect.maxX, maxY: 0, maxZ: rect.maxZ };
}

export function fitAllBox(plans: IPlanService, withActivePlan = false): WorldBox {
  const placed = placementsBox(plans.placements());
  const active = withActivePlan
    ? plans.plans().find((plan) => plan.id === plans.activePlanId())
    : undefined;
  if (active) return union([flatBox(roomRect(active)), ...(placed ? [placed] : [])]) ?? HOME_BOX;
  return placed ?? union(plans.plans().map((plan) => flatBox(roomRect(plan)))) ?? HOME_BOX;
}

function union(boxes: ReadonlyArray<WorldBox>): WorldBox | null {
  const first = boxes[0];
  if (!first) return null;
  let { minX, minY, minZ, maxX, maxY, maxZ } = first;
  for (const box of boxes) {
    minX = Math.min(minX, box.minX);
    minY = Math.min(minY, box.minY);
    minZ = Math.min(minZ, box.minZ);
    maxX = Math.max(maxX, box.maxX);
    maxY = Math.max(maxY, box.maxY);
    maxZ = Math.max(maxZ, box.maxZ);
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

@injectable()
export class EditorCamera implements IEditorCamera {
  private readonly listeners = new Set<() => void>();
  private readonly view = new ViewCamera(CAMERA_FOV_DEGREES);
  private readonly zoomRequest = new Float64Array(ZOOM_REQUEST_FLOATS);
  private readonly hit = new Float64Array(2);
  private state: CameraSnapshot = { mode: "orbit", scroll: "zoom", scrollDetected: false };
  private fitsPlan = false;

  constructor(
    @inject(SCENE_BACKEND) private readonly backend: ISceneBackend,
    @inject(PLAN_SERVICE) private readonly plans: IPlanService,
  ) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): CameraSnapshot {
    return this.state;
  }

  private update(patch: Partial<CameraSnapshot>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  resize(widthPx: number, heightPx: number): void {
    this.view.resize(widthPx, heightPx);
  }

  setSafeArea(leftPx: number, topPx: number, rightPx: number, bottomPx: number): void {
    this.view.setSafeArea(leftPx, topPx, rightPx, bottomPx);
  }

  frame(nowMs: number): void {
    this.view.step(nowMs);
    this.view.apply(this.backend);
  }

  orbit(dxPx: number, dyPx: number): void {
    this.view.orbit(dxPx, dyPx);
    this.view.apply(this.backend);
  }

  orbitRequest(request: Float64Array): void {
    this.view.orbitRequest(request);
    this.view.apply(this.backend);
  }

  pan(fromNdcX: number, fromNdcY: number, toNdcX: number, toNdcY: number): void {
    this.view.grabPan(fromNdcX, fromNdcY, toNdcX, toNdcY);
    this.view.apply(this.backend);
  }

  panRequest(request: Float64Array): void {
    this.view.grabPanRequest(request);
    this.view.apply(this.backend);
  }

  panBy(dxPx: number, dyPx: number): void {
    this.view.scrollPan(dxPx, dyPx);
    this.view.apply(this.backend);
  }

  groundDirection(rightPx: number, downPx: number): GroundDirection {
    return this.view.groundDirection(rightPx, downPx);
  }

  wheel(input: WheelInput): void {
    this.applyWheel(input);
    this.view.apply(this.backend);
  }

  private applyWheel(input: WheelInput): void {
    if (!this.state.scrollDetected && looksLikeTrackpad(input)) {
      this.update({ scroll: "pan", scrollDetected: true });
    }
    const dx = wheelPixels(input.deltaX, input.deltaMode);
    const dy = wheelPixels(input.deltaY, input.deltaMode);
    const request = this.zoomRequest;
    request[ZOOM_REQUEST_NDC_X] = input.ndcX;
    request[ZOOM_REQUEST_NDC_Y] = input.ndcY;
    if (input.ctrlKey) {
      request[ZOOM_REQUEST_LOG_SCALE] = dy * PINCH_ZOOM_PER_PX;
      this.view.zoomAtRequest(request);
      return;
    }
    if (this.state.scroll === "zoom" || input.deltaMode !== 0) {
      request[ZOOM_REQUEST_LOG_SCALE] = (dy === 0 ? dx : dy) * WHEEL_ZOOM_PER_PX;
      this.view.glideZoomAtRequest(request);
      return;
    }
    if (input.altKey) {
      this.view.orbit(-dx, -dy);
      return;
    }
    this.view.scrollPan(dx, dy);
  }

  pinch(scaleRatio: number, ndcX: number, ndcY: number): void {
    if (!(scaleRatio > 0)) return;
    this.view.zoomByRatioAt(ndcX, ndcY, scaleRatio);
    this.view.apply(this.backend);
  }

  pinchRequest(request: Float64Array): void {
    const scaleRatio = request[PINCH_REQUEST_SCALE_RATIO] ?? 0;
    if (!(scaleRatio > 0)) return;
    const zoom = this.zoomRequest;
    zoom[ZOOM_REQUEST_NDC_X] = request[PINCH_REQUEST_NDC_X] ?? 0;
    zoom[ZOOM_REQUEST_NDC_Y] = request[PINCH_REQUEST_NDC_Y] ?? 0;
    zoom[ZOOM_REQUEST_LOG_SCALE] = -Math.log(scaleRatio);
    this.view.zoomAtRequest(zoom);
    this.view.apply(this.backend);
  }

  zoomBy(scaleRatio: number): void {
    if (!(scaleRatio > 0)) return;
    this.view.zoomAtSafeCentre(-Math.log(scaleRatio));
    this.view.apply(this.backend);
  }

  zoomStep(steps: number): void {
    this.view.glideZoomAtSafeCentre(-steps * ZOOM_STEP_LOG);
  }

  setMode(mode: ViewMode): void {
    this.view.setMode(mode);
    this.update({ mode });
  }

  setScroll(scroll: ScrollGesture): void {
    this.update({ scroll, scrollDetected: true });
  }

  focus(box: WorldBox): void {
    this.view.frame(box);
  }

  fitAll(): void {
    this.view.frame(fitAllBox(this.plans, this.fitsPlan));
  }

  setFitsPlan(fitsPlan: boolean): void {
    this.fitsPlan = fitsPlan;
  }

  lookAt(x: number, z: number, animate: boolean): void {
    if (animate) this.view.centreOn(x, z);
    else this.view.jumpTo(x, z);
  }

  follow(x: number, z: number): void {
    this.view.follow(x, z);
  }

  viewPlan(planId: string): void {
    const plan = this.plans.plans().find((p) => p.id === planId);
    if (!plan) return;
    this.view.setMode("plan", flatBox(roomRect(plan)));
    if (this.state.mode !== "plan") this.update({ mode: "plan" });
  }

  viewFootprint(out: Float64Array): boolean {
    return this.view.footprint(out);
  }

  planLduPerPx(): number | null {
    return this.view.planLduPerPx();
  }

  target(): { readonly x: number; readonly z: number } {
    return { x: this.view.targetX(), z: this.view.targetZ() };
  }

  savedView(): SavedViewV1 {
    return this.view.savedView();
  }

  matchesView(view: SavedViewV1): boolean {
    return this.view.matchesView(view);
  }

  copyView(out: SavedViewV1): void {
    this.view.copyView(out);
  }

  restoreView(view: SavedViewV1 | null): void {
    this.view.restore(view);
    if (this.state.mode !== "orbit") this.update({ mode: "orbit" });
    this.view.apply(this.backend);
  }

  captureView(): CapturedView {
    return this.view.capture();
  }

  resumeView(view: CapturedView): void {
    this.view.resume(view);
    if (this.state.mode !== view.mode) this.update({ mode: view.mode });
  }
}
