import {
  PERSPECTIVE_VIEW,
  VIEW_AT_X,
  VIEW_AT_Y,
  VIEW_AT_Z,
  VIEW_EYE_X,
  VIEW_EYE_Y,
  VIEW_EYE_Z,
  VIEW_FLOATS,
  VIEW_PLAN_HALF_HEIGHT,
  type ISceneBackend,
  type WorldBox,
} from "@brr/render";
import type { SavedViewV1 } from "@brr/schema/world";
import { BOX_FLOATS, boxFloats, fitBoxes, unionBox } from "./projected-fit.ts";
import { STUD_LDU } from "@brr/math";
import { STAGE_BORDER_LDU } from "../ground/table-ground.ts";
import { PANEL_GAP_PX, type SafeInsets, type ScreenRect } from "./safe-insets.ts";

export type ViewMode = "orbit" | "plan";

const ORBIT_RADIANS_PER_PX = 0.005;
const MIN_PITCH = 0.12;
const MAX_ORBIT_PITCH = 1.5;
const PLAN_PITCH = Math.PI / 2 - 1e-6;
const NORTH_UP_YAW = Math.PI / 2;
const MIN_DISTANCE_LDU = 60;
const MAX_DISTANCE_LDU = 250_000;
const PLAN_EYE_HEIGHT_LDU = 40_000;
const INITIAL_DISTANCE_LDU = 2_600;
const INITIAL_YAW = NORTH_UP_YAW;
const INITIAL_PITCH = 0.75;
const READABLE_PITCH = 0.5;
export const FRAME_MARGIN = 1.12;
const TWEEN_MS = 420;
const ZOOM_GLIDE_TIME_CONSTANT_MS = 70;
const ZOOM_GLIDE_DONE = 1e-4;
const GRAZING_RAY_Y = -1e-3;
const MAX_GRAB_DISTANCE_FACTOR = 12;
const MIN_GRAB_SLOPE = 0.08;
const ZOOM_ANCHOR_REACH_FACTOR = 3;
const ZOOM_OUT_FIT_FACTOR = 4;
const SCROLL_PAN_MAX_SHARE = 0.25;
const FULL_TURN = Math.PI * 2;
const GROUND_Y_LDU = 0;
const MIN_SAFE_SHARE = 0.25;
const CHASE_CENTRING_STEPS = 24;
const CORNER_SIDES = [-1, -1, 1, -1, 1, 1, -1, 1] as const;
const CORNER_FLOATS = CORNER_SIDES.length;
export const FOOTPRINT_FLOATS = CORNER_FLOATS + 2;
const FOOTPRINT_KEY_FLOATS = 13;
const REACH_KEY_FLOATS = 9;
export const ZOOM_REQUEST_NDC_X = 0;
export const ZOOM_REQUEST_NDC_Y = 1;
export const ZOOM_REQUEST_LOG_SCALE = 2;
export const ZOOM_REQUEST_FLOATS = 3;
export const TWO_FINGER_FROM_NDC_X = 0;
export const TWO_FINGER_FROM_NDC_Y = 1;
export const TWO_FINGER_TO_NDC_X = 2;
export const TWO_FINGER_TO_NDC_Y = 3;
export const TWO_FINGER_SPREAD_RATIO = 4;
export const TWO_FINGER_FLOATS = 5;
export const ORBIT_REQUEST_DX_PX = 0;
export const ORBIT_REQUEST_DY_PX = 1;
export const ORBIT_REQUEST_FLOATS = 2;
const ZOOM_ANCHOR_X = 0;
const ZOOM_ANCHOR_Y = 1;
const ZOOM_ANCHOR_Z = 2;
const ZOOM_LOG_SCALE = 3;
const ZOOM_FLOATS = 4;
const SLIDE_RIGHT_PX = 0;
const SLIDE_DOWN_PX = 1;
const SLIDE_DEPTH = 2;
const SLIDE_FLOATS = 3;
const GROUND_POINT: Readonly<Float64Array> = new Float64Array([0, GROUND_Y_LDU, 0]);

export type CameraTarget = Pick<ISceneBackend, "setView">;

function intersects(a: ScreenRect, b: ScreenRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
}

function shortestTurn(from: number, to: number): number {
  const turn = (to - from) % FULL_TURN;
  if (turn > Math.PI) return turn - FULL_TURN;
  if (turn < -Math.PI) return turn + FULL_TURN;
  return turn;
}

class Pose {
  targetX = 0;
  targetY = 0;
  targetZ = 0;
  distance = INITIAL_DISTANCE_LDU;
  yaw = INITIAL_YAW;
  pitch = INITIAL_PITCH;

  copy(other: Pose): void {
    this.targetX = other.targetX;
    this.targetY = other.targetY;
    this.targetZ = other.targetZ;
    this.distance = other.distance;
    this.yaw = other.yaw;
    this.pitch = other.pitch;
  }
}

export interface GroundDirection {
  readonly x: number;
  readonly z: number;
}

export interface CapturedView {
  readonly mode: ViewMode;
  readonly pose: SavedViewV1;
  readonly orbitYaw: number;
  readonly orbitPitch: number;
  readonly orbitTargetY: number;
}

export function storedPose(view: CapturedView): SavedViewV1 {
  const { mode, pose, orbitYaw, orbitPitch, orbitTargetY } = view;
  if (mode !== "plan") return pose;
  return { ...pose, targetY: orbitTargetY, yaw: orbitYaw, pitch: orbitPitch };
}

function requireFiniteTarget(x: number, z: number): void {
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    throw new RangeError(`the view can't centre on ${x}, ${z}: it isn't a point on the ground`);
  }
}

export class ViewCamera {
  private readonly tanHalfFov: number;
  private readonly pose = new Pose();
  private readonly from = new Pose();
  private readonly to = new Pose();
  private readonly placeholder = new Pose();
  private readonly orbitAngles = new Pose();
  private readonly reach = new Pose();
  private readonly reachKey = new Float64Array(REACH_KEY_FLOATS).fill(Number.NaN);
  private reachLayout: Float64Array | null = null;
  private farthestLdu = MAX_DISTANCE_LDU;
  private mode: ViewMode = "orbit";
  private swapped = false;
  private navs = 0;
  private orthographic = false;
  private tweening = false;
  private motionReduced = false;
  private framing: Float64Array | null = null;
  private framingAll = false;
  private fittingBetweenOverlays = false;
  private readFitAllOverlays: (() => ReadonlyArray<ScreenRect>) | null = null;
  private tweenStartMs = Number.NaN;
  private landingYaw = Number.NaN;
  private lastStepMs = Number.NaN;
  private glideLog = 0;
  private glideStarted: (() => void) | null = null;
  private glideX = 0;
  private glideY = 0;
  private glideZ = 0;
  private widthPx = 1;
  private heightPx = 1;
  private safeLeftPx = 0;
  private safeTopPx = 0;
  private safeRightPx = 0;
  private safeBottomPx = 0;
  private readonly ray = new Float64Array(6);
  private readonly hit = new Float64Array(2);
  private readonly grabbed = new Float64Array(2);
  private readonly grab = new Float64Array(TWO_FINGER_FLOATS);
  private readonly footprintKey = new Float64Array(FOOTPRINT_KEY_FLOATS).fill(Number.NaN);
  private readonly lastFootprint = new Float64Array(FOOTPRINT_FLOATS);
  private readonly sentView = new Float64Array(VIEW_FLOATS).fill(Number.NaN);
  private readonly footprintNdc = new Float64Array(FOOTPRINT_FLOATS);
  private readonly ndc = new Float64Array(2);
  private readonly direction = new Float64Array(2);
  private readonly zoom = new Float64Array(ZOOM_FLOATS);
  private readonly slide = new Float64Array(SLIDE_FLOATS);

  constructor(fovYDegrees: number) {
    this.tanHalfFov = Math.tan((fovYDegrees * Math.PI) / 360);
  }

  navigations(): number {
    return this.navs;
  }

  swapsOnly(): boolean {
    return this.swapped;
  }

  private navigated(): void {
    this.swapped = false;
    this.navs++;
  }

  targetX(): number {
    return this.pose.targetX;
  }

  targetZ(): number {
    return this.pose.targetZ;
  }

  resize(widthPx: number, heightPx: number): void {
    this.widthPx = Math.max(widthPx, 1);
    this.heightPx = Math.max(heightPx, 1);
  }

  setSafeArea(leftPx: number, topPx: number, rightPx: number, bottomPx: number): void {
    this.safeLeftPx = Math.max(leftPx, 0);
    this.safeTopPx = Math.max(topPx, 0);
    this.safeRightPx = Math.max(rightPx, 0);
    this.safeBottomPx = Math.max(bottomPx, 0);
    if (this.tweening && this.framing) {
      if (this.framingAll) this.aimAtFitAll(this.framing, this.to);
      else this.aimAt(this.framing, this.to);
    }
  }

  setFitAllOverlays(read: (() => ReadonlyArray<ScreenRect>) | null): void {
    this.readFitAllOverlays = read;
  }

  private get safeWidthShare(): number {
    return clamp(
      1 - (this.safeLeftPx + this.safeRightPx) / this.widthPx,
      this.fittingBetweenOverlays ? 0 : MIN_SAFE_SHARE,
      1,
    );
  }

  private get safeHeightShare(): number {
    return clamp(
      1 - (this.safeTopPx + this.safeBottomPx) / this.heightPx,
      this.fittingBetweenOverlays ? 0 : MIN_SAFE_SHARE,
      1,
    );
  }

  private get aspect(): number {
    return this.widthPx / this.heightPx;
  }

  private get halfHeight(): number {
    return this.pose.distance * this.tanHalfFov;
  }

  planLduPerPx(): number | null {
    return this.orthographic ? (2 * this.halfHeight) / this.heightPx : null;
  }

  orbit(dxPx: number, dyPx: number): void {
    if (this.mode === "plan") return;
    this.settle();
    this.pose.yaw += dxPx * ORBIT_RADIANS_PER_PX;
    this.pose.pitch = clamp(
      this.pose.pitch + dyPx * ORBIT_RADIANS_PER_PX,
      MIN_PITCH,
      MAX_ORBIT_PITCH,
    );
  }

  orbitRequest(request: Float64Array): void {
    if (this.mode === "plan") return;
    this.settle();
    this.pose.yaw += (request[ORBIT_REQUEST_DX_PX] ?? 0) * ORBIT_RADIANS_PER_PX;
    this.pose.pitch = Math.min(
      Math.max(
        this.pose.pitch + (request[ORBIT_REQUEST_DY_PX] ?? 0) * ORBIT_RADIANS_PER_PX,
        MIN_PITCH,
      ),
      MAX_ORBIT_PITCH,
    );
  }

  grabPan(
    fromNdcX: number,
    fromNdcY: number,
    toNdcX: number,
    toNdcY: number,
    surface: Float64Array | null = null,
  ): void {
    const grab = this.grab;
    grab[TWO_FINGER_FROM_NDC_X] = fromNdcX;
    grab[TWO_FINGER_FROM_NDC_Y] = fromNdcY;
    grab[TWO_FINGER_TO_NDC_X] = toNdcX;
    grab[TWO_FINGER_TO_NDC_Y] = toNdcY;
    this.grabPanMove(grab, surface);
  }

  grabPanMove(move: Float64Array, surface: Float64Array | null): void {
    this.settle();
    const plane = surface ?? GROUND_POINT;
    if (
      this.castGrab(move, TWO_FINGER_FROM_NDC_X, plane, this.grabbed) &&
      this.castGrab(move, TWO_FINGER_TO_NDC_X, plane, this.hit)
    ) {
      this.pose.targetX += (this.grabbed[0] ?? 0) - (this.hit[0] ?? 0);
      this.pose.targetZ += (this.grabbed[1] ?? 0) - (this.hit[1] ?? 0);
      return;
    }
    const fromNdcX = move[TWO_FINGER_FROM_NDC_X] ?? 0;
    const fromNdcY = move[TWO_FINGER_FROM_NDC_Y] ?? 0;
    const toNdcX = move[TWO_FINGER_TO_NDC_X] ?? 0;
    const toNdcY = move[TWO_FINGER_TO_NDC_Y] ?? 0;
    const slide = this.slide;
    slide[SLIDE_RIGHT_PX] = ((fromNdcX - toNdcX) * this.widthPx) / 2;
    slide[SLIDE_DOWN_PX] = ((toNdcY - fromNdcY) * this.heightPx) / 2;
    slide[SLIDE_DEPTH] = this.pose.distance;
    if (surface && !this.orthographic) this.depthInto(surface, slide);
    this.slideView();
  }

  private depthInto(point: Float64Array, slide: Float64Array): void {
    const { pose } = this;
    const cosPitch = Math.cos(pose.pitch);
    const ahead =
      pose.distance -
      ((point[0] ?? 0) - pose.targetX) * cosPitch * Math.cos(pose.yaw) -
      ((point[1] ?? 0) - pose.targetY) * Math.sin(pose.pitch) -
      ((point[2] ?? 0) - pose.targetZ) * cosPitch * Math.sin(pose.yaw);
    slide[SLIDE_DEPTH] = Math.min(Math.max(ahead, MIN_DISTANCE_LDU), pose.distance);
  }

  scrollPan(dxPx: number, dyPx: number): void {
    this.settle();
    const slide = this.slide;
    slide[SLIDE_RIGHT_PX] = dxPx;
    slide[SLIDE_DOWN_PX] = dyPx;
    slide[SLIDE_DEPTH] = this.pose.distance;
    this.slideView();
  }

  private slideView(): void {
    const slide = this.slide;
    const dxPx = slide[SLIDE_RIGHT_PX] ?? 0;
    const dyPx = slide[SLIDE_DOWN_PX] ?? 0;
    const lduPerPx = (2 * (slide[SLIDE_DEPTH] ?? 0) * this.tanHalfFov) / this.heightPx;
    const along = lduPerPx / Math.max(Math.sin(this.pose.pitch), Math.sin(MIN_PITCH));
    const sinYaw = Math.sin(this.pose.yaw);
    const cosYaw = Math.cos(this.pose.yaw);
    const moveX = sinYaw * dxPx * lduPerPx + cosYaw * dyPx * along;
    const moveZ = -cosYaw * dxPx * lduPerPx + sinYaw * dyPx * along;
    const length = Math.sqrt(moveX * moveX + moveZ * moveZ);
    const cap = this.pose.distance * SCROLL_PAN_MAX_SHARE;
    const scale = length > cap ? cap / length : 1;
    this.pose.targetX += moveX * scale;
    this.pose.targetZ += moveZ * scale;
  }

  groundDirection(rightPx: number, downPx: number): GroundDirection {
    this.groundDirectionInto(rightPx, downPx, this.direction, 0);
    return { x: this.direction[0] ?? 0, z: this.direction[1] ?? 0 };
  }

  groundDirectionInto(rightPx: number, downPx: number, out: Float64Array, at: number): void {
    const sinYaw = Math.sin(this.pose.yaw);
    const cosYaw = Math.cos(this.pose.yaw);
    out[at] = sinYaw * rightPx + cosYaw * downPx;
    out[at + 1] = -cosYaw * rightPx + sinYaw * downPx;
  }

  zoomAt(ndcX: number, ndcY: number, logScale: number): void {
    const ndc = this.ndc;
    ndc[0] = ndcX;
    ndc[1] = ndcY;
    this.zoom[ZOOM_LOG_SCALE] = logScale;
    this.zoomAtLogScale(ndc);
  }

  zoomByRatioAt(ndcX: number, ndcY: number, scaleRatio: number): void {
    const ndc = this.ndc;
    ndc[0] = ndcX;
    ndc[1] = ndcY;
    this.zoom[ZOOM_LOG_SCALE] = -Math.log(scaleRatio);
    this.zoomAtLogScale(ndc);
  }

  zoomByRatioAtMove(move: Float64Array): void {
    const ndc = this.ndc;
    ndc[0] = move[TWO_FINGER_TO_NDC_X] ?? 0;
    ndc[1] = move[TWO_FINGER_TO_NDC_Y] ?? 0;
    this.zoom[ZOOM_LOG_SCALE] = -Math.log(move[TWO_FINGER_SPREAD_RATIO] ?? 1);
    this.zoomAtLogScale(ndc);
  }

  zoomAtRequest(request: Float64Array): void {
    this.zoom[ZOOM_LOG_SCALE] = request[ZOOM_REQUEST_LOG_SCALE] ?? 0;
    this.zoomAtLogScale(request);
  }

  private zoomAtLogScale(ndc: Float64Array): void {
    this.settle();
    this.glideLog = 0;
    const zoom = this.zoom;
    const { pose } = this;
    if (this.anchorHit(ndc, this.hit)) {
      zoom[ZOOM_ANCHOR_X] = this.hit[0] ?? 0;
      zoom[ZOOM_ANCHOR_Y] = GROUND_Y_LDU;
      zoom[ZOOM_ANCHOR_Z] = this.hit[1] ?? 0;
    } else {
      zoom[ZOOM_ANCHOR_X] = pose.targetX;
      zoom[ZOOM_ANCHOR_Y] = pose.targetY;
      zoom[ZOOM_ANCHOR_Z] = pose.targetZ;
    }
    this.zoomAboutAnchor();
  }

  private get safeCentreNdcX(): number {
    return (this.safeLeftPx - this.safeRightPx) / this.widthPx;
  }

  private get safeCentreNdcY(): number {
    return (this.safeBottomPx - this.safeTopPx) / this.heightPx;
  }

  glideZoomAtSafeCentre(logScale: number): void {
    this.glideZoomAt(this.safeCentreNdcX, this.safeCentreNdcY, logScale);
  }

  zoomAtSafeCentre(logScale: number): void {
    this.zoomAt(this.safeCentreNdcX, this.safeCentreNdcY, logScale);
  }

  zoomAboutRequest(anchor: Float64Array, request: Float64Array): void {
    this.zoom[ZOOM_LOG_SCALE] = request[ZOOM_REQUEST_LOG_SCALE] ?? 0;
    this.zoomAboutGivenAnchor(anchor);
  }

  zoomByRatioAbout(anchor: Float64Array, scaleRatio: number): void {
    this.zoom[ZOOM_LOG_SCALE] = -Math.log(scaleRatio);
    this.zoomAboutGivenAnchor(anchor);
  }

  zoomByRatioAboutMove(anchor: Float64Array, move: Float64Array): void {
    this.zoom[ZOOM_LOG_SCALE] = -Math.log(move[TWO_FINGER_SPREAD_RATIO] ?? 1);
    this.zoomAboutGivenAnchor(anchor);
  }

  private zoomAboutGivenAnchor(anchor: Float64Array): void {
    const zoom = this.zoom;
    zoom[ZOOM_ANCHOR_X] = anchor[0] ?? 0;
    zoom[ZOOM_ANCHOR_Y] = anchor[1] ?? 0;
    zoom[ZOOM_ANCHOR_Z] = anchor[2] ?? 0;
    this.settle();
    this.glideLog = 0;
    this.zoomAboutAnchor();
  }

  glideZoomAboutRequest(anchor: Float64Array, request: Float64Array): void {
    this.settle();
    this.glideX = anchor[0] ?? 0;
    this.glideY = anchor[1] ?? 0;
    this.glideZ = anchor[2] ?? 0;
    this.glideLog += request[ZOOM_REQUEST_LOG_SCALE] ?? 0;
    this.tellGlideStarted();
  }

  zoomAtTargetRequest(request: Float64Array): void {
    this.zoom[ZOOM_LOG_SCALE] = request[ZOOM_REQUEST_LOG_SCALE] ?? 0;
    this.zoomAtTargetLogScale();
  }

  zoomByRatioAtTarget(scaleRatio: number): void {
    this.zoom[ZOOM_LOG_SCALE] = -Math.log(scaleRatio);
    this.zoomAtTargetLogScale();
  }

  private zoomAtTargetLogScale(): void {
    this.settle();
    this.glideLog = 0;
    const zoom = this.zoom;
    const { pose } = this;
    zoom[ZOOM_ANCHOR_X] = pose.targetX;
    zoom[ZOOM_ANCHOR_Y] = pose.targetY;
    zoom[ZOOM_ANCHOR_Z] = pose.targetZ;
    this.zoomAboutAnchor();
  }

  glideZoomAtTargetRequest(request: Float64Array): void {
    this.settle();
    const { pose } = this;
    this.glideX = pose.targetX;
    this.glideY = pose.targetY;
    this.glideZ = pose.targetZ;
    this.glideLog += request[ZOOM_REQUEST_LOG_SCALE] ?? 0;
    this.tellGlideStarted();
  }

  limitZoomOut(layout: Float64Array): void {
    if (!this.reachMoved(layout)) return;
    this.reach.copy(this.pose);
    this.aimAt(layout, this.reach);
    this.farthestLdu = Math.min(this.reach.distance * ZOOM_OUT_FIT_FACTOR, MAX_DISTANCE_LDU);
  }

  private anchorHit(ndc: Float64Array, out: Float64Array): boolean {
    if (!this.castGround(ndc, ZOOM_REQUEST_NDC_X, out)) return false;
    if (this.orthographic) return true;
    const ray = this.ray;
    const t = (GROUND_Y_LDU - (ray[1] ?? 0)) / (ray[4] ?? -1);
    return t <= this.pose.distance * ZOOM_ANCHOR_REACH_FACTOR;
  }

  glideZoomAt(ndcX: number, ndcY: number, logScale: number): void {
    const ndc = this.ndc;
    ndc[0] = ndcX;
    ndc[1] = ndcY;
    this.zoom[ZOOM_LOG_SCALE] = logScale;
    this.glideZoomAtLogScale(ndc);
  }

  glideZoomAtRequest(request: Float64Array): void {
    this.zoom[ZOOM_LOG_SCALE] = request[ZOOM_REQUEST_LOG_SCALE] ?? 0;
    this.glideZoomAtLogScale(request);
  }

  private glideZoomAtLogScale(ndc: Float64Array): void {
    this.settle();
    if (this.anchorHit(ndc, this.hit)) {
      this.glideX = this.hit[0] ?? 0;
      this.glideY = GROUND_Y_LDU;
      this.glideZ = this.hit[1] ?? 0;
    } else {
      this.glideX = this.pose.targetX;
      this.glideY = this.pose.targetY;
      this.glideZ = this.pose.targetZ;
    }
    this.glideLog += this.zoom[ZOOM_LOG_SCALE] ?? 0;
    this.tellGlideStarted();
  }

  private tellGlideStarted(): void {
    if (this.glideLog !== 0) this.glideStarted?.();
  }

  private zoomAboutAnchor(): boolean {
    const zoom = this.zoom;
    const anchorX = zoom[ZOOM_ANCHOR_X] ?? 0;
    const anchorY = zoom[ZOOM_ANCHOR_Y] ?? 0;
    const anchorZ = zoom[ZOOM_ANCHOR_Z] ?? 0;
    const { pose } = this;
    const before = pose.distance;
    const after = Math.min(
      Math.max(before * Math.exp(zoom[ZOOM_LOG_SCALE] ?? 0), MIN_DISTANCE_LDU),
      Math.max(before, this.farthestLdu),
    );
    const scale = after / before;
    pose.distance = after;
    pose.targetX = anchorX + (pose.targetX - anchorX) * scale;
    pose.targetY = anchorY + (pose.targetY - anchorY) * scale;
    pose.targetZ = anchorZ + (pose.targetZ - anchorZ) * scale;
    return after !== before;
  }

  savedView(): SavedViewV1 {
    const { targetX, targetY, targetZ, distance, yaw, pitch } = this.pose;
    return { targetX, targetY, targetZ, distance, yaw, pitch };
  }

  storedView(): SavedViewV1 {
    const view = this.savedView();
    if (this.mode !== "plan") return view;
    const orbit = this.orbitAngles;
    return { ...view, targetY: this.orbitHeightAt(view), yaw: orbit.yaw, pitch: orbit.pitch };
  }

  private orbitHeightAt({ targetX, targetZ }: SavedViewV1): number {
    const orbit = this.orbitAngles;
    const stayed = targetX === orbit.targetX && targetZ === orbit.targetZ;
    return stayed ? orbit.targetY : GROUND_Y_LDU;
  }

  matchesView(view: SavedViewV1): boolean {
    const pose = this.pose;
    return (
      pose.targetX === view.targetX &&
      pose.targetY === view.targetY &&
      pose.targetZ === view.targetZ &&
      pose.distance === view.distance &&
      pose.yaw === view.yaw &&
      pose.pitch === view.pitch
    );
  }

  placeholderView(): SavedViewV1 {
    const placeholder = this.placeholder;
    return {
      targetX: placeholder.targetX,
      targetY: placeholder.targetY,
      targetZ: placeholder.targetZ,
      distance: placeholder.distance,
      yaw: placeholder.yaw,
      pitch: placeholder.pitch,
    };
  }

  isPlaceholderView(view: SavedViewV1): boolean {
    const placeholder = this.placeholder;
    return (
      placeholder.targetX === view.targetX &&
      placeholder.targetY === view.targetY &&
      placeholder.targetZ === view.targetZ &&
      placeholder.distance === view.distance &&
      placeholder.yaw === view.yaw &&
      placeholder.pitch === view.pitch
    );
  }

  copyView(out: SavedViewV1): void {
    const pose = this.pose;
    out.targetX = pose.targetX;
    out.targetY = pose.targetY;
    out.targetZ = pose.targetZ;
    out.distance = pose.distance;
    out.yaw = pose.yaw;
    out.pitch = pose.pitch;
  }

  capture(): CapturedView {
    const settled = this.tweening ? this.to : this.pose;
    const { targetX, targetY, targetZ, distance, yaw, pitch } = settled;
    const orbit = this.mode === "plan" ? this.orbitAngles : settled;
    return {
      mode: this.mode,
      pose: { targetX, targetY, targetZ, distance, yaw, pitch },
      orbitYaw: orbit.yaw,
      orbitPitch: orbit.pitch,
      orbitTargetY: this.mode === "plan" ? this.orbitHeightAt(settled) : targetY,
    };
  }

  resume(view: CapturedView): void {
    this.settle();
    const { pose } = view;
    this.to.targetX = pose.targetX;
    this.to.targetY = pose.targetY;
    this.to.targetZ = pose.targetZ;
    this.to.distance = pose.distance;
    this.to.yaw = pose.yaw;
    this.to.pitch = pose.pitch;
    this.orbitAngles.yaw = view.orbitYaw;
    this.orbitAngles.pitch = view.orbitPitch;
    this.orbitAngles.targetX = pose.targetX;
    this.orbitAngles.targetY = view.orbitTargetY;
    this.orbitAngles.targetZ = pose.targetZ;
    if (view.mode === "orbit") this.orthographic = false;
    this.mode = view.mode;
    this.startTween();
    this.landingYaw = pose.yaw;
  }

  restore(view: SavedViewV1 | null): void {
    this.navigated();
    this.tweening = false;
    this.tweenStartMs = Number.NaN;
    this.glideLog = 0;
    const from = view ?? new Pose();
    this.pose.targetX = from.targetX;
    this.pose.targetY = from.targetY;
    this.pose.targetZ = from.targetZ;
    this.pose.distance = from.distance;
    this.pose.yaw = from.yaw;
    this.pose.pitch = from.pitch;
    if (this.mode !== "plan") {
      this.orthographic = false;
      return;
    }
    this.orbitAngles.copy(this.pose);
    this.orthographic = true;
    this.lookStraightDown();
  }

  private lookStraightDown(): void {
    this.pose.yaw = NORTH_UP_YAW;
    this.pose.pitch = PLAN_PITCH;
    this.pose.targetY = 0;
  }

  place(view: SavedViewV1): void {
    this.navigated();
    this.tweening = false;
    this.tweenStartMs = Number.NaN;
    this.framing = null;
    this.glideLog = 0;
    this.pose.targetX = view.targetX;
    this.pose.targetY = view.targetY;
    this.pose.targetZ = view.targetZ;
    this.pose.distance = clamp(view.distance, MIN_DISTANCE_LDU, MAX_DISTANCE_LDU);
    this.pose.yaw = view.yaw;
    this.pose.pitch = view.pitch;
  }

  placeInSafeArea(view: SavedViewV1): void {
    this.place(view);
    this.offsetToSafeCentre(this.pose);
  }

  placeChasedTrain(view: SavedViewV1, corners: Float64Array, length: number): void {
    this.place(view);
    const pose = this.pose;
    const left = -1 + (2 * this.safeLeftPx) / this.widthPx;
    const right = 1 - (2 * this.safeRightPx) / this.widthPx;
    const bottom = -1 + (2 * this.safeBottomPx) / this.heightPx;
    const top = 1 - (2 * this.safeTopPx) / this.heightPx;
    if (length === 0 || left >= right || bottom >= top) {
      this.offsetToSafeCentre(pose);
      return;
    }
    const tanX = this.tanHalfFov * this.aspect;
    const tanY = this.tanHalfFov;
    const centreX = (left + right) / 2;
    const centreY = (bottom + top) / 2;
    const reachX = (right - left) / 2 / FRAME_MARGIN;
    const reachY = (top - bottom) / 2 / FRAME_MARGIN;
    const leftSlope = (centreX - reachX) * tanX;
    const rightSlope = (centreX + reachX) * tanX;
    const bottomSlope = (centreY - reachY) * tanY;
    const topSlope = (centreY + reachY) * tanY;
    const cosPitch = Math.cos(pose.pitch);
    const sinPitch = Math.sin(pose.pitch);
    const cosYaw = Math.cos(pose.yaw);
    const sinYaw = Math.sin(pose.yaw);
    const forwardX = -cosPitch * cosYaw;
    const forwardY = -sinPitch;
    const forwardZ = -cosPitch * sinYaw;
    const upX = -sinPitch * cosYaw;
    const upY = cosPitch;
    const upZ = -sinPitch * sinYaw;

    let rightmost = Number.NEGATIVE_INFINITY;
    let leftmost = Number.POSITIVE_INFINITY;
    let topmost = Number.NEGATIVE_INFINITY;
    let bottommost = Number.POSITIVE_INFINITY;
    let nearest = Number.POSITIVE_INFINITY;
    let farthest = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < length; i += 3) {
      const x = corners[i] ?? 0;
      const y = corners[i + 1] ?? 0;
      const z = corners[i + 2] ?? 0;
      const across = sinYaw * x - cosYaw * z;
      const along = upX * x + upY * y + upZ * z;
      const ahead = forwardX * x + forwardY * y + forwardZ * z;
      rightmost = Math.max(rightmost, across - rightSlope * ahead);
      leftmost = Math.min(leftmost, across - leftSlope * ahead);
      topmost = Math.max(topmost, along - topSlope * ahead);
      bottommost = Math.min(bottommost, along - bottomSlope * ahead);
      nearest = Math.min(nearest, ahead);
      farthest = Math.max(farthest, ahead);
    }
    const centreAhead = (nearest + farthest) / 2;
    const fittedAhead = Math.min(
      (leftmost - rightmost) / (rightSlope - leftSlope),
      (bottommost - topmost) / (topSlope - bottomSlope),
      nearest - MIN_DISTANCE_LDU,
      centreAhead - pose.distance,
    );
    pose.distance = clamp(centreAhead - fittedAhead, MIN_DISTANCE_LDU, MAX_DISTANCE_LDU);
    const eyeAhead = centreAhead - pose.distance;
    let acrossLow = rightmost + rightSlope * eyeAhead;
    let acrossHigh = leftmost + leftSlope * eyeAhead;
    let alongLow = topmost + topSlope * eyeAhead;
    let alongHigh = bottommost + bottomSlope * eyeAhead;
    for (let step = 0; step < CHASE_CENTRING_STEPS; step++) {
      const acrossMiddle = (acrossLow + acrossHigh) / 2;
      const alongMiddle = (alongLow + alongHigh) / 2;
      let acrossMin = Number.POSITIVE_INFINITY;
      let acrossMax = Number.NEGATIVE_INFINITY;
      let alongMin = Number.POSITIVE_INFINITY;
      let alongMax = Number.NEGATIVE_INFINITY;
      for (let i = 0; i < length; i += 3) {
        const x = corners[i] ?? 0;
        const y = corners[i + 1] ?? 0;
        const z = corners[i + 2] ?? 0;
        const depth = forwardX * x + forwardY * y + forwardZ * z - eyeAhead;
        const across = (sinYaw * x - cosYaw * z - acrossMiddle) / depth;
        const along = (upX * x + upY * y + upZ * z - alongMiddle) / depth;
        acrossMin = Math.min(acrossMin, across);
        acrossMax = Math.max(acrossMax, across);
        alongMin = Math.min(alongMin, along);
        alongMax = Math.max(alongMax, along);
      }
      if (acrossMin + acrossMax > 2 * centreX * tanX) acrossLow = acrossMiddle;
      else acrossHigh = acrossMiddle;
      if (alongMin + alongMax > 2 * centreY * tanY) alongLow = alongMiddle;
      else alongHigh = alongMiddle;
    }
    const eyeAcross = (acrossLow + acrossHigh) / 2;
    const eyeAlong = (alongLow + alongHigh) / 2;
    pose.targetX = sinYaw * eyeAcross + upX * eyeAlong + forwardX * centreAhead;
    pose.targetY = upY * eyeAlong + forwardY * centreAhead;
    pose.targetZ = -cosYaw * eyeAcross + upZ * eyeAlong + forwardZ * centreAhead;
  }

  ndcOf(x: number, y: number, z: number, out: Float64Array): boolean {
    const { pose } = this;
    const cosPitch = Math.cos(pose.pitch);
    const sinPitch = Math.sin(pose.pitch);
    const cosYaw = Math.cos(pose.yaw);
    const sinYaw = Math.sin(pose.yaw);
    const eyeDistance = this.orthographic ? PLAN_EYE_HEIGHT_LDU : pose.distance;
    const dx = x - (pose.targetX + cosPitch * cosYaw * eyeDistance);
    const dy = y - (pose.targetY + sinPitch * eyeDistance);
    const dz = z - (pose.targetZ + cosPitch * sinYaw * eyeDistance);
    const ahead = -cosPitch * cosYaw * dx - sinPitch * dy - cosPitch * sinYaw * dz;
    const across = sinYaw * dx - cosYaw * dz;
    const along = -sinPitch * cosYaw * dx + cosPitch * dy - sinPitch * sinYaw * dz;
    const aspect = this.widthPx / this.heightPx;
    if (this.orthographic) {
      const halfHeight = pose.distance * this.tanHalfFov;
      out[0] = across / (halfHeight * aspect);
      out[1] = along / halfHeight;
      return true;
    }
    if (ahead <= 0) return false;
    out[0] = across / ahead / (this.tanHalfFov * aspect);
    out[1] = along / ahead / this.tanHalfFov;
    return true;
  }

  keepInView(x: number, y: number, z: number, share: number): void {
    if (this.tweening) return;
    const left = -1 + (2 * this.safeLeftPx) / this.widthPx;
    const right = 1 - (2 * this.safeRightPx) / this.widthPx;
    const bottom = -1 + (2 * this.safeBottomPx) / this.heightPx;
    const top = 1 - (2 * this.safeTopPx) / this.heightPx;
    const inView =
      this.ndcOf(x, y, z, this.ndc) &&
      Math.abs((this.ndc[0] ?? 0) - (left + right) / 2) <= ((right - left) / 2) * share &&
      Math.abs((this.ndc[1] ?? 0) - (bottom + top) / 2) <= ((top - bottom) / 2) * share;
    if (!inView) this.glideTo(x, this.mode === "plan" ? GROUND_Y_LDU : y, z);
  }

  jumpTo(x: number, z: number): void {
    requireFiniteTarget(x, z);
    this.settle();
    this.glideLog = 0;
    this.pose.targetX = x;
    this.pose.targetY = GROUND_Y_LDU;
    this.pose.targetZ = z;
    this.offsetToSafeCentre(this.pose);
  }

  follow(x: number, z: number): void {
    this.navigated();
    const pose = this.tweening ? this.to : this.pose;
    pose.targetX = x;
    pose.targetY = GROUND_Y_LDU;
    pose.targetZ = z;
    this.offsetToSafeCentre(pose);
  }

  frame(box: WorldBox): void {
    this.frameBoxes(boxFloats(box));
  }

  setDistance(distanceLdu: number): void {
    this.tweening = false;
    this.framing = null;
    this.glideLog = 0;
    this.pose.copy(this.placeholder);
    this.pose.distance = clamp(distanceLdu, MIN_DISTANCE_LDU, MAX_DISTANCE_LDU);
    if (this.mode === "plan") this.lookStraightDown();
    this.to.copy(this.pose);
  }

  frameAtOnce(box: WorldBox): void {
    this.tweening = false;
    this.framing = null;
    this.glideLog = 0;
    this.aimAt(boxFloats(box), this.pose);
    this.to.copy(this.pose);
  }

  fitAll(boxes: Float64Array): void {
    if (boxes.length < BOX_FLOATS) return;
    if (!this.tweening) this.to.copy(this.pose);
    const orbit = this.mode === "plan" ? this.orbitAngles : this.to;
    if (orbit.pitch < READABLE_PITCH) orbit.pitch = INITIAL_PITCH;
    if (this.mode === "plan") this.orbitAngles.targetY = 0;
    this.aimAtFitAll(boxes, this.to);
    this.startTween();
    this.framing = boxes;
    this.framingAll = true;
  }

  fitAllAtOnce(boxes: Float64Array): void {
    if (boxes.length < BOX_FLOATS) return;
    this.fitAll(boxes);
    this.land();
  }

  frameBoxes(boxes: Float64Array): void {
    if (boxes.length < BOX_FLOATS) return;
    if (!this.tweening) this.to.copy(this.pose);
    this.aimAt(boxes, this.to);
    this.startTween();
    this.framing = boxes;
  }

  glideAfter(x: number, z: number): void {
    requireFiniteTarget(x, z);
    if (this.tweening) {
      this.follow(x, z);
      this.framing = null;
    } else this.centreOn(x, z);
  }

  centreOn(x: number, z: number): void {
    this.glideTo(x, GROUND_Y_LDU, z);
  }

  private glideTo(x: number, y: number, z: number): void {
    requireFiniteTarget(x, z);
    if (!this.tweening) this.to.copy(this.pose);
    this.to.targetX = x;
    this.to.targetY = y;
    this.to.targetZ = z;
    this.offsetToSafeCentre(this.to);
    this.startTween();
  }

  setMode(mode: ViewMode, box: WorldBox | null = null): void {
    if (mode === this.mode && box === null) return;
    if (!this.tweening) this.to.copy(this.pose);
    if (mode === "plan") {
      if (this.mode === "orbit") this.orbitAngles.copy(this.to);
      this.to.yaw = NORTH_UP_YAW;
      this.to.pitch = PLAN_PITCH;
      this.to.targetY = 0;
    } else {
      this.orthographic = false;
      this.to.yaw = this.orbitAngles.yaw;
      this.to.pitch = this.orbitAngles.pitch;
      if (this.mode === "plan") this.to.targetY = this.orbitHeightAt(this.to);
    }
    this.mode = mode;
    const boxes = box ? boxFloats(box) : null;
    if (boxes) this.aimAt(boxes, this.to);
    if (boxes) {
      this.startTween();
      this.framing = boxes;
      return;
    }
    this.beginTween();
    this.swapped = true;
  }

  private aimAt(boxes: Float64Array, out: Pose): void {
    if (this.mode === "plan") this.framePlan(unionBox(boxes), out);
    else this.fitProjected(boxes, out);
  }

  private screenBounds(boxes: Float64Array, pose: Pose): ScreenRect {
    const plan = this.mode === "plan";
    const cosPitch = Math.cos(pose.pitch);
    const sinPitch = Math.sin(pose.pitch);
    const cosYaw = Math.cos(pose.yaw);
    const sinYaw = Math.sin(pose.yaw);
    let left = Number.POSITIVE_INFINITY;
    let top = Number.POSITIVE_INFINITY;
    let right = Number.NEGATIVE_INFINITY;
    let bottom = Number.NEGATIVE_INFINITY;
    for (let box = 0; box < boxes.length; box += BOX_FLOATS) {
      for (let corner = 0; corner < 8; corner++) {
        const dx = (boxes[box + (corner & 1 ? 3 : 0)] ?? 0) - pose.targetX;
        const dy = (boxes[box + (corner & 2 ? 4 : 1)] ?? 0) - pose.targetY;
        const dz = (boxes[box + (corner & 4 ? 5 : 2)] ?? 0) - pose.targetZ;
        const across = dx * sinYaw - dz * cosYaw;
        const along = -dx * sinPitch * cosYaw + dy * cosPitch - dz * sinPitch * sinYaw;
        const depth = plan
          ? pose.distance
          : pose.distance - dx * cosPitch * cosYaw - dy * sinPitch - dz * cosPitch * sinYaw;
        const halfHeight = depth * this.tanHalfFov;
        const x = (this.widthPx / 2) * (1 + across / (halfHeight * this.aspect));
        const y = (this.heightPx / 2) * (1 - along / halfHeight);
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      }
    }
    return { left, top, right, bottom };
  }

  private aimAtFitAll(boxes: Float64Array, out: Pose): void {
    this.aimAt(boxes, out);
    if (this.readFitAllOverlays === null) return;
    const overlays = this.readFitAllOverlays().filter(
      (overlay) => overlay.right > overlay.left && overlay.bottom > overlay.top,
    );
    const union = unionBox(boxes);
    const tableY = Math.min(0, union.minY);
    const withTable = new Float64Array(boxes.length + BOX_FLOATS);
    withTable.set(boxes);
    withTable.set(
      [
        Math.floor(union.minX / STUD_LDU) * STUD_LDU - STAGE_BORDER_LDU,
        tableY,
        Math.floor(union.minZ / STUD_LDU) * STUD_LDU - STAGE_BORDER_LDU,
        Math.ceil(union.maxX / STUD_LDU) * STUD_LDU + STAGE_BORDER_LDU,
        tableY,
        Math.ceil(union.maxZ / STUD_LDU) * STUD_LDU + STAGE_BORDER_LDU,
      ],
      boxes.length,
    );
    const original: SafeInsets = {
      left: this.safeLeftPx,
      top: this.safeTopPx,
      right: this.safeRightPx,
      bottom: this.safeBottomPx,
    };
    const outside = (pose: Pose): boolean => {
      const bounds = this.screenBounds(withTable, pose);
      return (
        bounds.left < original.left - 0.5 ||
        bounds.top < original.top - 0.5 ||
        bounds.right > this.widthPx - original.right + 0.5 ||
        bounds.bottom > this.heightPx - original.bottom + 0.5
      );
    };
    const blocking = (pose: Pose): ScreenRect | undefined => {
      const bounds = this.screenBounds(withTable, pose);
      return overlays.find((overlay) => intersects(bounds, overlay));
    };
    if (!outside(out) && !blocking(out)) return;

    const withWholeTable = new Pose();
    withWholeTable.copy(out);
    this.aimAt(withTable, withWholeTable);
    const first = blocking(withWholeTable);
    if (!first) {
      out.copy(withWholeTable);
      return;
    }

    const found: Pose[] = [];
    const visited = new Set<string>();
    const search = (insets: SafeInsets, overlay: ScreenRect): void => {
      const cuts: ReadonlyArray<SafeInsets> = [
        { ...insets, top: Math.max(insets.top, overlay.bottom + PANEL_GAP_PX) },
        {
          ...insets,
          right: Math.max(insets.right, this.widthPx - overlay.left + PANEL_GAP_PX),
        },
        {
          ...insets,
          bottom: Math.max(insets.bottom, this.heightPx - overlay.top + PANEL_GAP_PX),
        },
        { ...insets, left: Math.max(insets.left, overlay.right + PANEL_GAP_PX) },
      ];
      for (const cut of cuts) {
        const width = this.widthPx - cut.left - cut.right;
        const height = this.heightPx - cut.top - cut.bottom;
        if (width <= 0 || height <= 0) continue;
        const key = `${cut.left},${cut.top},${cut.right},${cut.bottom}`;
        if (visited.has(key)) continue;
        visited.add(key);
        this.safeLeftPx = cut.left;
        this.safeTopPx = cut.top;
        this.safeRightPx = cut.right;
        this.safeBottomPx = cut.bottom;
        const candidate = new Pose();
        candidate.copy(out);
        this.aimAt(withTable, candidate);
        const next = blocking(candidate);
        if (next) search(cut, next);
        else if (!outside(candidate)) found.push(candidate);
      }
    };
    try {
      this.fittingBetweenOverlays = true;
      search(original, first);
    } finally {
      this.fittingBetweenOverlays = false;
      this.safeLeftPx = original.left;
      this.safeTopPx = original.top;
      this.safeRightPx = original.right;
      this.safeBottomPx = original.bottom;
    }
    const best = found.reduce<Pose | null>(
      (chosen, candidate) =>
        chosen === null || candidate.distance < chosen.distance ? candidate : chosen,
      null,
    );
    if (best) out.copy(best);
    else if (outside(out)) out.copy(withWholeTable);
  }

  private framePlan(box: WorldBox, out: Pose): void {
    const width = box.maxX - box.minX;
    const depth = box.maxZ - box.minZ;
    out.targetX = (box.minX + box.maxX) / 2;
    out.targetY = 0;
    out.targetZ = (box.minZ + box.maxZ) / 2;
    const halfHeight =
      Math.max(depth / 2 / this.safeHeightShare, width / 2 / this.aspect / this.safeWidthShare) *
      FRAME_MARGIN;
    out.distance = clamp(halfHeight / this.tanHalfFov, MIN_DISTANCE_LDU, MAX_DISTANCE_LDU);
    this.offsetToSafeCentre(out);
  }

  private fitProjected(boxes: Float64Array, out: Pose): void {
    fitBoxes(
      boxes,
      {
        yaw: out.yaw,
        pitch: out.pitch,
        tanX: this.tanHalfFov * this.aspect,
        tanY: this.tanHalfFov,
        centreNdcX: this.safeCentreNdcX,
        centreNdcY: this.safeCentreNdcY,
        reachNdcX: this.safeWidthShare / FRAME_MARGIN,
        reachNdcY: this.safeHeightShare / FRAME_MARGIN,
        minDistance: MIN_DISTANCE_LDU,
        maxDistance: MAX_DISTANCE_LDU,
      },
      out,
    );
  }

  private offsetToSafeCentre(out: Pose): void {
    const lduPerPx = (2 * out.distance * this.tanHalfFov) / this.heightPx;
    const rightPx = ((this.safeLeftPx - this.safeRightPx) / 2) * lduPerPx;
    const downPx = ((this.safeTopPx - this.safeBottomPx) / 2) * lduPerPx;
    const sinPitch = Math.sin(out.pitch);
    const cosYaw = Math.cos(out.yaw);
    const sinYaw = Math.sin(out.yaw);
    out.targetX -= sinYaw * rightPx + sinPitch * cosYaw * downPx;
    out.targetY -= -Math.cos(out.pitch) * downPx;
    out.targetZ -= -cosYaw * rightPx + sinPitch * sinYaw * downPx;
  }

  private startTween(): void {
    this.navigated();
    this.beginTween();
  }

  private beginTween(): void {
    this.landingYaw = Number.NaN;
    this.framing = null;
    this.framingAll = false;
    this.glideLog = 0;
    this.from.copy(this.pose);
    this.to.yaw = this.from.yaw + shortestTurn(this.from.yaw, this.to.yaw);
    this.tweening = true;
    this.tweenStartMs = Number.NaN;
    this.glideStarted?.();
  }

  private settle(): void {
    this.navigated();
    if (!this.tweening) return;
    this.tweening = false;
    this.landingYaw = Number.NaN;
    this.pose.yaw = this.to.yaw;
    this.pose.pitch = this.to.pitch;
    if (this.mode === "plan") this.orthographic = true;
  }

  step(nowMs: number): void {
    const dt = Number.isNaN(this.lastStepMs) ? 0 : Math.max(nowMs - this.lastStepMs, 0);
    this.lastStepMs = nowMs;
    if (this.tweening) this.stepTween(nowMs);
    if (this.glideLog !== 0) this.stepGlide(dt);
  }

  glideSettled(): boolean {
    return !this.tweening && this.glideLog === 0;
  }

  reduceMotion(reduced: boolean): void {
    this.motionReduced = reduced;
  }

  onGlideStart(listener: (() => void) | null): void {
    this.glideStarted = listener;
  }

  private stepTween(nowMs: number): void {
    if (Number.isNaN(this.tweenStartMs)) this.tweenStartMs = nowMs;
    const t = this.motionReduced ? 1 : clamp((nowMs - this.tweenStartMs) / TWEEN_MS, 0, 1);
    const k = easeInOutCubic(t);
    const { from, to, pose } = this;
    pose.targetX = from.targetX + (to.targetX - from.targetX) * k;
    pose.targetY = from.targetY + (to.targetY - from.targetY) * k;
    pose.targetZ = from.targetZ + (to.targetZ - from.targetZ) * k;
    pose.distance = from.distance * (to.distance / from.distance) ** k;
    pose.yaw = from.yaw + (to.yaw - from.yaw) * k;
    pose.pitch = from.pitch + (to.pitch - from.pitch) * k;
    if (t < 1) return;
    this.land();
  }

  private land(): void {
    this.tweening = false;
    this.pose.copy(this.to);
    if (!Number.isNaN(this.landingYaw)) this.pose.yaw = this.landingYaw;
    this.landingYaw = Number.NaN;
    if (this.mode === "plan") this.orthographic = true;
  }

  private stepGlide(dtMs: number): void {
    if (dtMs <= 0) return;
    const share = 1 - Math.exp(-dtMs / ZOOM_GLIDE_TIME_CONSTANT_MS);
    let part = this.glideLog * share;
    if (Math.abs(this.glideLog - part) < ZOOM_GLIDE_DONE) part = this.glideLog;
    const zoom = this.zoom;
    zoom[ZOOM_ANCHOR_X] = this.glideX;
    zoom[ZOOM_ANCHOR_Y] = this.glideY;
    zoom[ZOOM_ANCHOR_Z] = this.glideZ;
    zoom[ZOOM_LOG_SCALE] = part;
    const moved = this.zoomAboutAnchor();
    this.glideLog = moved ? this.glideLog - part : 0;
  }

  showsGround(x: number, z: number, marginShare: number): boolean {
    const { pose } = this;
    const cosPitch = Math.cos(pose.pitch);
    const sinPitch = Math.sin(pose.pitch);
    const cosYaw = Math.cos(pose.yaw);
    const sinYaw = Math.sin(pose.yaw);
    const eyeDistance = this.orthographic ? PLAN_EYE_HEIGHT_LDU : pose.distance;
    const dx = x - (pose.targetX + eyeDistance * cosPitch * cosYaw);
    const dy = GROUND_Y_LDU - (pose.targetY + eyeDistance * sinPitch);
    const dz = z - (pose.targetZ + eyeDistance * cosPitch * sinYaw);
    const ahead = -dx * cosPitch * cosYaw - dy * sinPitch - dz * cosPitch * sinYaw;
    const across = dx * sinYaw - dz * cosYaw;
    const along = -dx * sinPitch * cosYaw + dy * cosPitch - dz * sinPitch * sinYaw;
    if (!this.orthographic && ahead <= 0) return false;
    const halfX = this.orthographic
      ? this.halfHeight * this.aspect
      : ahead * this.tanHalfFov * this.aspect;
    const halfY = this.orthographic ? this.halfHeight : ahead * this.tanHalfFov;
    const ndcX = across / halfX;
    const ndcY = along / halfY;
    const left = -1 + (2 * this.safeLeftPx) / this.widthPx + marginShare;
    const right = 1 - (2 * this.safeRightPx) / this.widthPx - marginShare;
    const bottom = -1 + (2 * this.safeBottomPx) / this.heightPx + marginShare;
    const top = 1 - (2 * this.safeTopPx) / this.heightPx - marginShare;
    return ndcX >= left && ndcX <= right && ndcY >= bottom && ndcY <= top;
  }

  rayThrough(ndcX: number, ndcY: number, out: Float64Array): void {
    this.ndc[0] = ndcX;
    this.ndc[1] = ndcY;
    this.castRay(this.ndc, 0, out);
  }

  private castRay(ndc: Float64Array, index: number, out: Float64Array): void {
    const ndcX = ndc[index] ?? 0;
    const ndcY = ndc[index + 1] ?? 0;
    const { pose } = this;
    const cosPitch = Math.cos(pose.pitch);
    const sinPitch = Math.sin(pose.pitch);
    const cosYaw = Math.cos(pose.yaw);
    const sinYaw = Math.sin(pose.yaw);
    const forwardX = -cosPitch * cosYaw;
    const forwardY = -sinPitch;
    const forwardZ = -cosPitch * sinYaw;
    const rightX = sinYaw;
    const rightZ = -cosYaw;
    const upX = -sinPitch * cosYaw;
    const upY = cosPitch;
    const upZ = -sinPitch * sinYaw;
    if (this.orthographic) {
      const eyeX = pose.targetX - forwardX * PLAN_EYE_HEIGHT_LDU;
      const eyeY = pose.targetY - forwardY * PLAN_EYE_HEIGHT_LDU;
      const eyeZ = pose.targetZ - forwardZ * PLAN_EYE_HEIGHT_LDU;
      const halfHeight = pose.distance * this.tanHalfFov;
      const across = ndcX * halfHeight * (this.widthPx / this.heightPx);
      const along = ndcY * halfHeight;
      out[0] = eyeX + rightX * across + upX * along;
      out[1] = eyeY + upY * along;
      out[2] = eyeZ + rightZ * across + upZ * along;
      out[3] = forwardX;
      out[4] = forwardY;
      out[5] = forwardZ;
      return;
    }
    const eyeX = pose.targetX - forwardX * pose.distance;
    const eyeY = pose.targetY - forwardY * pose.distance;
    const eyeZ = pose.targetZ - forwardZ * pose.distance;
    const across = ndcX * this.tanHalfFov * (this.widthPx / this.heightPx);
    const along = ndcY * this.tanHalfFov;
    const dirX = forwardX + rightX * across + upX * along;
    const dirY = forwardY + upY * along;
    const dirZ = forwardZ + rightZ * across + upZ * along;
    const length = Math.sqrt(dirX * dirX + dirY * dirY + dirZ * dirZ);
    out[0] = eyeX;
    out[1] = eyeY;
    out[2] = eyeZ;
    out[3] = dirX / length;
    out[4] = dirY / length;
    out[5] = dirZ / length;
  }

  private castGrab(
    ndc: Float64Array,
    index: number,
    plane: Readonly<Float64Array>,
    out: Float64Array,
  ): boolean {
    const ray = this.ray;
    this.castRay(ndc, index, ray);
    const dirY = ray[4] ?? 0;
    if (dirY > -MIN_GRAB_SLOPE) return false;
    const t = ((plane[1] ?? 0) - (ray[1] ?? 0)) / dirY;
    if (t <= 0) return false;
    out[0] = (ray[0] ?? 0) + (ray[3] ?? 0) * t;
    out[1] = (ray[2] ?? 0) + (ray[5] ?? 0) * t;
    return true;
  }

  private castGround(ndc: Float64Array, index: number, out: Float64Array): boolean {
    const ray = this.ray;
    this.castRay(ndc, index, ray);
    const dirY = ray[4] ?? 0;
    if (dirY > GRAZING_RAY_Y) return false;
    const t = (GROUND_Y_LDU - (ray[1] ?? 0)) / dirY;
    if (!this.orthographic && t > this.pose.distance * MAX_GRAB_DISTANCE_FACTOR) return false;
    out[0] = (ray[0] ?? 0) + (ray[3] ?? 0) * t;
    out[1] = (ray[2] ?? 0) + (ray[5] ?? 0) * t;
    return true;
  }

  footprint(out: Float64Array): boolean {
    if (!this.footprintMoved()) {
      out.set(this.lastFootprint);
      return false;
    }
    const ndc = this.footprintNdc;
    const left = -1 + (2 * this.safeLeftPx) / this.widthPx;
    const right = 1 - (2 * this.safeRightPx) / this.widthPx;
    const bottom = -1 + (2 * this.safeBottomPx) / this.heightPx;
    const top = 1 - (2 * this.safeTopPx) / this.heightPx;
    for (let corner = 0; corner < CORNER_FLOATS; corner += 2) {
      ndc[corner] = (CORNER_SIDES[corner] ?? 0) < 0 ? left : right;
      ndc[corner + 1] = (CORNER_SIDES[corner + 1] ?? 0) < 0 ? bottom : top;
    }
    ndc[CORNER_FLOATS] = (left + right) / 2;
    ndc[CORNER_FLOATS + 1] = (bottom + top) / 2;
    for (let point = 0; point < FOOTPRINT_FLOATS; point += 2) {
      if (!this.castGround(ndc, point, this.hit)) this.castHorizon(ndc, point, this.hit);
      out[point] = this.hit[0] ?? 0;
      out[point + 1] = this.hit[1] ?? 0;
      this.lastFootprint[point] = out[point] ?? 0;
      this.lastFootprint[point + 1] = out[point + 1] ?? 0;
    }
    return true;
  }

  private reachMoved(layout: Float64Array): boolean {
    const key = this.reachKey;
    const { pose } = this;
    const plan = this.mode === "plan" ? 1 : 0;
    if (
      layout === this.reachLayout &&
      key[0] === plan &&
      key[1] === pose.yaw &&
      key[2] === pose.pitch &&
      key[3] === this.widthPx &&
      key[4] === this.heightPx &&
      key[5] === this.safeLeftPx &&
      key[6] === this.safeTopPx &&
      key[7] === this.safeRightPx &&
      key[8] === this.safeBottomPx
    ) {
      return false;
    }
    this.reachLayout = layout;
    key[0] = plan;
    key[1] = pose.yaw;
    key[2] = pose.pitch;
    key[3] = this.widthPx;
    key[4] = this.heightPx;
    key[5] = this.safeLeftPx;
    key[6] = this.safeTopPx;
    key[7] = this.safeRightPx;
    key[8] = this.safeBottomPx;
    return true;
  }

  private footprintMoved(): boolean {
    const key = this.footprintKey;
    const { pose } = this;
    let moved = false;
    moved = this.keep(key, 0, pose.targetX) || moved;
    moved = this.keep(key, 1, pose.targetY) || moved;
    moved = this.keep(key, 2, pose.targetZ) || moved;
    moved = this.keep(key, 3, pose.distance) || moved;
    moved = this.keep(key, 4, pose.yaw) || moved;
    moved = this.keep(key, 5, pose.pitch) || moved;
    moved = this.keep(key, 6, this.orthographic ? 1 : 0) || moved;
    moved = this.keep(key, 7, this.widthPx) || moved;
    moved = this.keep(key, 8, this.heightPx) || moved;
    moved = this.keep(key, 9, this.safeLeftPx) || moved;
    moved = this.keep(key, 10, this.safeTopPx) || moved;
    moved = this.keep(key, 11, this.safeRightPx) || moved;
    return this.keep(key, 12, this.safeBottomPx) || moved;
  }

  private keep(key: Float64Array, index: number, value: number): boolean {
    if (key[index] === value) return false;
    key[index] = value;
    return true;
  }

  private castHorizon(ndc: Float64Array, index: number, out: Float64Array): void {
    const ray = this.ray;
    this.castRay(ndc, index, ray);
    const dirX = ray[3] ?? 0;
    const dirZ = ray[5] ?? 0;
    const reach =
      (this.pose.distance * MAX_GRAB_DISTANCE_FACTOR) /
      Math.max(Math.sqrt(dirX * dirX + dirZ * dirZ), 1e-9);
    out[0] = (ray[0] ?? 0) + dirX * reach;
    out[1] = (ray[2] ?? 0) + dirZ * reach;
  }

  apply(backend: CameraTarget): void {
    const { pose } = this;
    const cosPitch = Math.cos(pose.pitch);
    const sinPitch = Math.sin(pose.pitch);
    const horizontal = this.orthographic
      ? PLAN_EYE_HEIGHT_LDU * cosPitch
      : pose.distance * cosPitch;
    const rise = this.orthographic ? PLAN_EYE_HEIGHT_LDU * sinPitch : pose.distance * sinPitch;
    const eyeX = pose.targetX + horizontal * Math.cos(pose.yaw);
    const eyeY = pose.targetY + rise;
    const eyeZ = pose.targetZ + horizontal * Math.sin(pose.yaw);
    const sent = this.sentView;
    const plan = this.orthographic;
    const planHalfHeight = pose.distance * this.tanHalfFov;
    if (
      sent[VIEW_EYE_X] === eyeX &&
      sent[VIEW_EYE_Y] === eyeY &&
      sent[VIEW_EYE_Z] === eyeZ &&
      sent[VIEW_AT_X] === pose.targetX &&
      sent[VIEW_AT_Y] === pose.targetY &&
      sent[VIEW_AT_Z] === pose.targetZ &&
      (plan
        ? sent[VIEW_PLAN_HALF_HEIGHT] === planHalfHeight
        : sent[VIEW_PLAN_HALF_HEIGHT] === PERSPECTIVE_VIEW)
    ) {
      return;
    }
    sent[VIEW_EYE_X] = eyeX;
    sent[VIEW_EYE_Y] = eyeY;
    sent[VIEW_EYE_Z] = eyeZ;
    sent[VIEW_AT_X] = pose.targetX;
    sent[VIEW_AT_Y] = pose.targetY;
    sent[VIEW_AT_Z] = pose.targetZ;
    if (plan) sent[VIEW_PLAN_HALF_HEIGHT] = planHalfHeight;
    else sent[VIEW_PLAN_HALF_HEIGHT] = PERSPECTIVE_VIEW;
    backend.setView(sent);
  }
}
