import { NO_ROW, roomRect, type LduRect, type PlanRegion } from "@brr/domain";
import { CAMERA_FOV_DEGREES, SCENE_BACKEND, type WorldBox } from "@brr/render";
import type { SavedViewV1 } from "@brr/schema/world";
import { inject, injectable } from "inversify";
import type { ITableGround } from "../ground/table-ground.ts";
import type { IPlanService } from "../plan/plan-service.ts";
import { placementBoxes, placementsBox } from "../plan/placements-box.ts";
import { PLAN_SERVICE, TABLE_GROUND, VIEW_PREFERENCES_STORE } from "../tokens.ts";
import type {
  IViewPreferencesStore,
  ScrollChoice,
  ScrollGesture,
} from "../view/view-preferences.ts";
import { BOX_FLOATS, boxFloats, unionBox, type FitBox } from "./projected-fit.ts";
import type { ScreenRect } from "./safe-insets.ts";
import {
  ViewCamera,
  storedPose,
  type CameraTarget,
  TWO_FINGER_SPREAD_RATIO,
  ZOOM_REQUEST_FLOATS,
  ZOOM_REQUEST_LOG_SCALE,
  ZOOM_REQUEST_NDC_X,
  ZOOM_REQUEST_NDC_Y,
  type CapturedView,
  type GroundDirection,
  type ViewMode,
} from "./view-camera.ts";

export { FOOTPRINT_FLOATS, FRAME_MARGIN } from "./view-camera.ts";

export type { CapturedView, GroundDirection, ViewMode } from "./view-camera.ts";
export type { ScrollChoice, ScrollGesture } from "../view/view-preferences.ts";

export interface CameraSnapshot {
  readonly mode: ViewMode;
  readonly scroll: ScrollChoice;
}

export interface WheelInput {
  readonly deltaX: number;
  readonly deltaY: number;
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly eventTimeMs: number;
  readonly ndcX: number;
  readonly ndcY: number;
}

export interface IEditorCamera {
  subscribe(listener: () => void): () => void;
  subscribeFraming(listener: () => void): () => void;
  snapshot(): CameraSnapshot;
  resize(widthPx: number, heightPx: number): void;
  setSafeArea(leftPx: number, topPx: number, rightPx: number, bottomPx: number): void;
  setFitAllOverlays(read: (() => ReadonlyArray<ScreenRect>) | null): void;
  frame(nowMs: number): void;
  glideSettled(): boolean;
  navigations(): number;
  swapsOnly(): boolean;
  onGlideStart(listener: (() => void) | null): void;
  orbit(dxPx: number, dyPx: number): void;
  pan(
    fromNdcX: number,
    fromNdcY: number,
    toNdcX: number,
    toNdcY: number,
    surface: Float64Array | null,
  ): void;
  panBy(dxPx: number, dyPx: number): void;
  groundDirection(rightPx: number, downPx: number): GroundDirection;
  groundDirectionInto(rightPx: number, downPx: number, out: Float64Array, at: number): void;
  wheel(input: WheelInput, anchor: Float64Array | null): void;
  pinch(scaleRatio: number, ndcX: number, ndcY: number, anchor: Float64Array | null): void;
  twoFingerMove(move: Float64Array): void;
  twoFingerMoveAbout(move: Float64Array, anchor: Float64Array, surface: Float64Array | null): void;
  orbitRequest(request: Float64Array): void;
  zoomStep(steps: number): void;
  zoomBy(scaleRatio: number): void;
  setMode(mode: ViewMode): void;
  setScroll(scroll: ScrollChoice): void;
  setReducedMotion(reduced: boolean): void;
  focus(box: WorldBox): void;
  frameFollowed(box: WorldBox): void;
  fitAll(): void;
  fitAllAtOnce(): void;
  setFitsPlan(fitsPlan: boolean): void;
  setHeld(held: boolean): void;
  isHeld(): boolean;
  lookAt(x: number, z: number, animate: boolean): void;
  showsGround(x: number, z: number): boolean;
  goTo(x: number, z: number, animate: boolean): void;
  setDistance(distanceLdu: number): void;
  follow(x: number, z: number): void;
  viewPlan(planId: string): void;
  viewFootprint(out: Float64Array): boolean;
  planLduPerPx(): number | null;
  target(): { readonly x: number; readonly z: number };
  savedView(): SavedViewV1;
  storedView(): SavedViewV1;
  matchesView(view: SavedViewV1): boolean;
  copyView(out: SavedViewV1): void;
  restoreView(view: SavedViewV1 | null): void;
  captureView(): CapturedView;
  resumeView(view: CapturedView): void;
  storeInstead(view: CapturedView | null): void;
  keepInView(x: number, y: number, z: number, share: number): void;
  placeView(view: SavedViewV1): void;
  placeChasedTrain(view: SavedViewV1, corners: Float64Array, length: number): void;
}

const DOM_DELTA_PIXEL = 0;
const DOM_DELTA_LINE = 1;
const DOM_DELTA_PAGE = 2;
const LINE_PX = 16;
const PAGE_PX = 800;
const WHEEL_GESTURE_GAP_MS = 300;
const WHEEL_GESTURE_GAP_FRAMES = 2;
const WHEEL_ZOOM_PER_PX = 0.0015;
const WHEEL_ORBIT_SCALE = 0.5;
const WHEEL_ORBIT_MAX_PX = 60;
const PINCH_ZOOM_PER_PX = 0.01;
const ZOOM_STEP_LOG = 0.35;
const SHOWN_MARGIN_SHARE = 0.15;
const ZOOM_OUT_FLOOR_STAGES = 2;

function wheelPixels(delta: number, deltaMode: number): number {
  if (deltaMode === DOM_DELTA_LINE) return delta * LINE_PX;
  if (deltaMode === DOM_DELTA_PAGE) return delta * PAGE_PX;
  return delta;
}

function clamped(value: number, limit: number): number {
  return Math.min(Math.max(value, -limit), limit);
}

function zoomOutFloorAround(box: FitBox, stage: WorldBox): WorldBox {
  const centreX = (box.minX + box.maxX) / 2;
  const centreZ = (box.minZ + box.maxZ) / 2;
  const half = ((stage.maxX - stage.minX) / 2) * ZOOM_OUT_FLOOR_STAGES;
  return {
    minX: centreX - half,
    minY: 0,
    minZ: centreZ - half,
    maxX: centreX + half,
    maxY: 0,
    maxZ: centreZ + half,
  };
}

function isDiagonal(input: WheelInput): boolean {
  return input.deltaX !== 0 && input.deltaY !== 0;
}

function isNotchSized(input: WheelInput): boolean {
  return Math.abs(input.deltaX) + Math.abs(input.deltaY) >= LINE_PX;
}

function flatBox(rect: LduRect): WorldBox {
  return { minX: rect.minX, minY: 0, minZ: rect.minZ, maxX: rect.maxX, maxY: 0, maxZ: rect.maxZ };
}

const CONTEXT_SPANS = 3;

export function boxInContext(box: WorldBox): WorldBox {
  const growX = ((box.maxX - box.minX) * (CONTEXT_SPANS - 1)) / 2;
  const growZ = ((box.maxZ - box.minZ) * (CONTEXT_SPANS - 1)) / 2;
  return {
    ...box,
    minX: box.minX - growX,
    maxX: box.maxX + growX,
    minZ: box.minZ - growZ,
    maxZ: box.maxZ + growZ,
  };
}

function withRoom(placed: Float64Array, plan: PlanRegion): Float64Array {
  const boxes = new Float64Array(placed.length + BOX_FLOATS);
  boxes.set(placed);
  boxes.set(boxFloats(flatBox(roomRect(plan))), placed.length);
  return boxes;
}

function withTables(placed: Float64Array, plans: IPlanService): Float64Array {
  const tables = plans.plans().flatMap((plan) => plans.regionView(plan.id).tables);
  if (tables.length === 0) return placed;
  const boxes = new Float64Array(placed.length + tables.length * BOX_FLOATS);
  boxes.set(placed);
  tables.forEach((table, index) => {
    boxes.set(boxFloats(flatBox(table.surface)), placed.length + index * BOX_FLOATS);
  });
  return boxes;
}

export function fitAllBox(plans: IPlanService, emptyWorld: WorldBox): WorldBox {
  return (
    placementsBox(plans.placements()) ??
    union(plans.plans().map((plan) => flatBox(roomRect(plan)))) ??
    emptyWorld
  );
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
  private readonly framingListeners = new Set<() => void>();
  private readonly view = new ViewCamera(CAMERA_FOV_DEGREES);
  private readonly zoomRequest = new Float64Array(ZOOM_REQUEST_FLOATS);
  private state: CameraSnapshot;
  private fitsPlan = false;
  private emptyWorld: WorldBox | null = null;
  private opening: SavedViewV1 | null = null;
  private openingWorld: WorldBox | null = null;
  private zoomOutLayout: Float64Array = new Float64Array(0);
  private zoomOutPlansVersion = Number.NaN;
  private zoomOutFitsPlan = false;
  private zoomOutEmptyWorld: WorldBox | null = null;
  private wheelGesture: ScrollGesture = "pan";
  private wheelGestureLastMs = Number.NEGATIVE_INFINITY;
  private framesSinceWheel = Number.POSITIVE_INFINITY;
  private held = false;
  private storedInstead: CapturedView | null = null;

  constructor(
    @inject(SCENE_BACKEND) private readonly backend: CameraTarget,
    @inject(PLAN_SERVICE) private readonly plans: IPlanService,
    @inject(TABLE_GROUND) private readonly ground: Pick<ITableGround, "emptyWorldStage">,
    @inject(VIEW_PREFERENCES_STORE) private readonly preferences: IViewPreferencesStore,
  ) {
    this.state = { mode: "orbit", scroll: preferences.load().scroll ?? "auto" };
    this.opening = this.view.savedView();
    this.frameOpening(this.opening, this.emptyWorldBox());
  }

  private emptyWorldBox(): WorldBox {
    const stage = this.ground.emptyWorldStage();
    const known = this.emptyWorld;
    if (
      known !== null &&
      known.minX === stage.minX &&
      known.minZ === stage.minZ &&
      known.maxX === stage.maxX &&
      known.maxZ === stage.maxZ
    ) {
      return known;
    }
    this.emptyWorld = flatBox(stage);
    return this.emptyWorld;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribeFraming(listener: () => void): () => void {
    this.framingListeners.add(listener);
    return () => this.framingListeners.delete(listener);
  }

  private framed(): void {
    for (const listener of this.framingListeners) listener();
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
    this.keepOpening(true);
  }

  setSafeArea(leftPx: number, topPx: number, rightPx: number, bottomPx: number): void {
    this.view.setSafeArea(leftPx, topPx, rightPx, bottomPx);
    this.keepOpening(true);
  }

  setFitAllOverlays(read: (() => ReadonlyArray<ScreenRect>) | null): void {
    this.view.setFitAllOverlays(read);
  }

  frame(nowMs: number): void {
    this.keepOpening(false);
    this.framesSinceWheel += 1;
    this.view.step(nowMs);
    this.view.apply(this.backend);
  }

  glideSettled(): boolean {
    return this.view.glideSettled();
  }

  navigations(): number {
    return this.view.navigations();
  }

  swapsOnly(): boolean {
    return this.view.swapsOnly();
  }

  onGlideStart(listener: (() => void) | null): void {
    this.view.onGlideStart(listener);
  }

  orbit(dxPx: number, dyPx: number): void {
    this.view.orbit(dxPx, dyPx);
    this.view.apply(this.backend);
  }

  pan(
    fromNdcX: number,
    fromNdcY: number,
    toNdcX: number,
    toNdcY: number,
    surface: Float64Array | null,
  ): void {
    this.view.grabPan(fromNdcX, fromNdcY, toNdcX, toNdcY, surface);
    this.view.apply(this.backend);
  }

  panBy(dxPx: number, dyPx: number): void {
    this.view.scrollPan(dxPx, dyPx);
    this.view.apply(this.backend);
  }

  groundDirection(rightPx: number, downPx: number): GroundDirection {
    return this.view.groundDirection(rightPx, downPx);
  }

  groundDirectionInto(rightPx: number, downPx: number, out: Float64Array, at: number): void {
    this.view.groundDirectionInto(rightPx, downPx, out, at);
  }

  wheel(input: WheelInput, anchor: Float64Array | null): void {
    this.applyWheel(input, anchor);
    this.view.apply(this.backend);
  }

  private applyWheel(input: WheelInput, anchor: Float64Array | null): void {
    const dx = wheelPixels(input.deltaX, input.deltaMode);
    const dy = wheelPixels(input.deltaY, input.deltaMode);
    if (input.altKey && !input.ctrlKey) {
      this.view.orbit(
        clamped(-dx * WHEEL_ORBIT_SCALE, WHEEL_ORBIT_MAX_PX),
        clamped(-dy * WHEEL_ORBIT_SCALE, WHEEL_ORBIT_MAX_PX),
      );
      return;
    }
    const request = this.zoomRequest;
    request[ZOOM_REQUEST_NDC_X] = input.ndcX;
    request[ZOOM_REQUEST_NDC_Y] = input.ndcY;
    if (input.ctrlKey) {
      request[ZOOM_REQUEST_LOG_SCALE] = Math.min(
        Math.max(dy * PINCH_ZOOM_PER_PX, -ZOOM_STEP_LOG),
        ZOOM_STEP_LOG,
      );
      this.zoomToward(anchor, false);
      return;
    }
    if (!input.shiftKey && this.scrollGesture(input) === "zoom") {
      request[ZOOM_REQUEST_LOG_SCALE] = (dy === 0 ? dx : dy) * WHEEL_ZOOM_PER_PX;
      this.zoomToward(anchor, true);
      return;
    }
    this.view.scrollPan(dx, dy);
  }

  private zoomToward(anchor: Float64Array | null, glide: boolean): void {
    this.limitZoomOut();
    const request = this.zoomRequest;
    if (this.state.mode === "plan") {
      if (glide) this.view.glideZoomAtRequest(request);
      else this.view.zoomAtRequest(request);
      return;
    }
    if (!anchor) {
      if (glide) this.view.glideZoomAtTargetRequest(request);
      else this.view.zoomAtTargetRequest(request);
      return;
    }
    if (glide) this.view.glideZoomAboutRequest(anchor, request);
    else this.view.zoomAboutRequest(anchor, request);
  }

  private limitZoomOut(): void {
    const plansVersion = this.plans.version();
    const emptyWorld = this.emptyWorldBox();
    if (
      plansVersion !== this.zoomOutPlansVersion ||
      this.fitsPlan !== this.zoomOutFitsPlan ||
      emptyWorld !== this.zoomOutEmptyWorld
    ) {
      this.zoomOutLayout = this.zoomOutBoxes();
      this.zoomOutPlansVersion = plansVersion;
      this.zoomOutFitsPlan = this.fitsPlan;
      this.zoomOutEmptyWorld = emptyWorld;
    }
    this.view.limitZoomOut(this.zoomOutLayout);
  }

  private zoomOutBoxes(): Float64Array {
    const fitted = this.layoutBoxes();
    const boxes = fitted.length > 0 ? fitted : boxFloats(this.fitAllBox());
    const withFloor = new Float64Array(boxes.length + BOX_FLOATS);
    withFloor.set(boxes);
    withFloor.set(
      boxFloats(zoomOutFloorAround(unionBox(boxes), this.emptyWorldBox())),
      boxes.length,
    );
    return withFloor;
  }

  private scrollGesture(input: WheelInput): ScrollGesture {
    if (input.deltaMode !== DOM_DELTA_PIXEL) return "zoom";
    if (this.state.scroll !== "auto") return this.state.scroll;
    const eventTimeMs = input.eventTimeMs > 0 ? input.eventTimeMs : performance.now();
    const paused =
      eventTimeMs - this.wheelGestureLastMs > WHEEL_GESTURE_GAP_MS &&
      this.framesSinceWheel > WHEEL_GESTURE_GAP_FRAMES;
    this.wheelGestureLastMs = eventTimeMs;
    this.framesSinceWheel = 0;
    if (isDiagonal(input)) this.wheelGesture = "pan";
    else if (paused) this.wheelGesture = isNotchSized(input) ? "zoom" : "pan";
    return this.wheelGesture;
  }

  pinch(scaleRatio: number, ndcX: number, ndcY: number, anchor: Float64Array | null): void {
    if (!(scaleRatio > 0)) return;
    this.limitZoomOut();
    if (this.state.mode === "plan") this.view.zoomByRatioAt(ndcX, ndcY, scaleRatio);
    else if (anchor) this.view.zoomByRatioAbout(anchor, scaleRatio);
    else this.view.zoomByRatioAtTarget(scaleRatio);
    this.view.apply(this.backend);
  }

  twoFingerMove(move: Float64Array): void {
    if (!this.panWithFingers(move, null)) return;
    this.view.zoomByRatioAtMove(move);
    this.view.apply(this.backend);
  }

  twoFingerMoveAbout(move: Float64Array, anchor: Float64Array, surface: Float64Array | null): void {
    if (!this.panWithFingers(move, surface)) return;
    if (this.state.mode === "plan") this.view.zoomByRatioAtMove(move);
    else this.view.zoomByRatioAboutMove(anchor, move);
    this.view.apply(this.backend);
  }

  private panWithFingers(move: Float64Array, surface: Float64Array | null): boolean {
    this.view.grabPanMove(move, surface);
    this.view.apply(this.backend);
    const spreads = (move[TWO_FINGER_SPREAD_RATIO] ?? 0) > 0;
    if (spreads) this.limitZoomOut();
    return spreads;
  }

  orbitRequest(request: Float64Array): void {
    this.view.orbitRequest(request);
    this.view.apply(this.backend);
  }

  zoomBy(scaleRatio: number): void {
    if (!(scaleRatio > 0)) return;
    this.limitZoomOut();
    this.view.zoomAtSafeCentre(-Math.log(scaleRatio));
    this.view.apply(this.backend);
  }

  zoomStep(steps: number): void {
    this.limitZoomOut();
    this.view.glideZoomAtSafeCentre(-steps * ZOOM_STEP_LOG);
  }

  setMode(mode: ViewMode): void {
    this.view.setMode(mode);
    this.update({ mode });
  }

  setScroll(scroll: ScrollChoice): void {
    this.update({ scroll });
    this.preferences.save({ scroll });
  }

  setReducedMotion(reduced: boolean): void {
    this.view.reduceMotion(reduced);
  }

  focus(box: WorldBox): void {
    this.view.frame(box);
    this.framed();
  }

  frameFollowed(box: WorldBox): void {
    this.view.frame(box);
  }

  fitAll(): void {
    this.view.fitAll(this.fitAllBoxes());
  }

  fitAllAtOnce(): void {
    this.view.fitAllAtOnce(this.fitAllBoxes());
  }

  private fitAllBoxes(): Float64Array {
    const plans = this.plans;
    const active = this.activePlanToFit();
    const boxes = active
      ? withRoom(
          placementBoxes(plans.placements(), (row) => plans.contains(active.id, row)),
          active,
        )
      : withTables(placementBoxes(plans.placements()), plans);
    return boxes.length > 0 ? boxes : boxFloats(this.fitAllBox());
  }

  private activePlanToFit(): PlanRegion | undefined {
    if (!this.fitsPlan) return undefined;
    const activeId = this.plans.activePlanId();
    return this.plans.plans().find((plan) => plan.id === activeId);
  }

  private layoutBoxes(): Float64Array {
    const placed = placementBoxes(this.plans.placements());
    const active = this.activePlanToFit();
    return active ? withRoom(placed, active) : withTables(placed, this.plans);
  }

  private fitAllBox(): WorldBox {
    return fitAllBox(this.plans, this.emptyWorldBox());
  }

  setFitsPlan(fitsPlan: boolean): void {
    this.fitsPlan = fitsPlan;
  }

  setHeld(held: boolean): void {
    this.held = held;
  }

  isHeld(): boolean {
    return this.held;
  }

  lookAt(x: number, z: number, animate: boolean): void {
    if (animate) this.view.centreOn(x, z);
    else this.view.jumpTo(x, z);
  }

  showsGround(x: number, z: number): boolean {
    return this.view.showsGround(x, z, SHOWN_MARGIN_SHARE);
  }

  goTo(x: number, z: number, animate: boolean): void {
    this.lookAt(x, z, animate);
    this.framed();
  }

  setDistance(distanceLdu: number): void {
    this.opening = null;
    this.view.setDistance(distanceLdu);
    this.view.apply(this.backend);
    this.framed();
  }

  follow(x: number, z: number): void {
    this.view.glideAfter(x, z);
  }

  viewPlan(planId: string): void {
    const plan = this.plans.plans().find((p) => p.id === planId);
    if (!plan) return;
    this.view.setMode("plan", flatBox(roomRect(plan)));
    if (this.state.mode !== "plan") this.update({ mode: "plan" });
    this.framed();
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

  storedView(): SavedViewV1 {
    if (this.stillOpening()) return this.view.placeholderView();
    return this.storedInstead ? storedPose(this.storedInstead) : this.view.storedView();
  }

  storeInstead(view: CapturedView | null): void {
    this.storedInstead = view;
  }

  matchesView(view: SavedViewV1): boolean {
    return this.view.matchesView(view);
  }

  copyView(out: SavedViewV1): void {
    this.view.copyView(out);
  }

  restoreView(view: SavedViewV1 | null): void {
    const opensEmpty =
      (view === null || this.view.isPlaceholderView(view)) &&
      this.layoutBoxes().length === 0 &&
      this.plans.plans().length === 0;
    this.opening = null;
    this.view.restore(opensEmpty ? null : view);
    if (opensEmpty) {
      this.opening = this.view.savedView();
      this.frameOpening(this.opening, this.emptyWorldBox());
    }
    this.view.apply(this.backend);
  }

  private stillOpening(): boolean {
    const opening = this.opening;
    return (
      opening !== null &&
      this.view.matchesView(opening) &&
      this.state.mode === "orbit" &&
      this.plans.placements().first() === NO_ROW &&
      this.plans.plans().length === 0
    );
  }

  private keepOpening(viewportMoved: boolean): void {
    const opening = this.opening;
    if (opening === null) return;
    if (!this.stillOpening()) {
      this.opening = null;
      return;
    }
    const emptyWorld = this.emptyWorldBox();
    if (!viewportMoved && emptyWorld === this.openingWorld) return;
    this.frameOpening(opening, emptyWorld);
  }

  private frameOpening(opening: SavedViewV1, emptyWorld: WorldBox): void {
    this.view.restore(null);
    this.view.frameAtOnce(emptyWorld);
    this.view.copyView(opening);
    this.openingWorld = emptyWorld;
  }

  captureView(): CapturedView {
    return this.view.capture();
  }

  resumeView(view: CapturedView): void {
    this.view.resume(view);
    if (this.state.mode !== view.mode) this.update({ mode: view.mode });
  }

  keepInView(x: number, y: number, z: number, share: number): void {
    this.view.keepInView(x, y, z, share);
  }

  placeView(view: SavedViewV1): void {
    if (this.state.mode !== "orbit") return;
    this.view.place(view);
  }

  placeChasedTrain(view: SavedViewV1, corners: Float64Array, length: number): void {
    if (this.state.mode !== "orbit") return;
    this.view.placeChasedTrain(view, corners, length);
  }
}
