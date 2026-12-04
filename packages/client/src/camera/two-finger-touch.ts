import {
  ORBIT_REQUEST_DX_PX,
  ORBIT_REQUEST_DY_PX,
  ORBIT_REQUEST_FLOATS,
  PAN_REQUEST_FLOATS,
  PAN_REQUEST_FROM_NDC_X,
  PAN_REQUEST_FROM_NDC_Y,
  PAN_REQUEST_TO_NDC_X,
  PAN_REQUEST_TO_NDC_Y,
  PINCH_REQUEST_FLOATS,
  PINCH_REQUEST_NDC_X,
  PINCH_REQUEST_NDC_Y,
  PINCH_REQUEST_SCALE_RATIO,
  type IEditorCamera,
} from "./editor-camera.ts";
import type { ScreenRect } from "./safe-insets.ts";

const NO_FINGER = -1;
const DECIDE_AFTER_PX = 4;
const FROM = 0;
const TO = 4;
const START = 8;
const FIRST_X = 0;
const FIRST_Y = 1;
const SECOND_X = 2;
const SECOND_Y = 3;
const SLOTS = 12;

export type TwoFingerGesture = "pinch" | "twist" | "pan" | "tilt";

export type TwoFingerCamera = Pick<IEditorCamera, "panRequest" | "pinchRequest" | "orbitRequest">;

export interface PointerPosition {
  readonly pointerId: number;
  readonly clientX: number;
  readonly clientY: number;
}

function sharedMotion(first: number, second: number): number {
  if (first > 0 && second > 0) return Math.min(first, second);
  if (first < 0 && second < 0) return Math.max(first, second);
  return 0;
}

function length(dx: number, dy: number): number {
  return Math.sqrt(dx * dx + dy * dy);
}

export class TwoFingerTouch {
  private readonly at = new Float64Array(SLOTS);
  private readonly panRequest = new Float64Array(PAN_REQUEST_FLOATS);
  private readonly pinchRequest = new Float64Array(PINCH_REQUEST_FLOATS);
  private readonly orbitRequest = new Float64Array(ORBIT_REQUEST_FLOATS);
  private firstId = NO_FINGER;
  private secondId = NO_FINGER;
  private left = 0;
  private top = 0;
  private width = 1;
  private height = 1;
  private locked: TwoFingerGesture | null = null;
  private deciding = false;

  constructor(private readonly camera: TwoFingerCamera) {}

  get active(): boolean {
    return this.firstId !== NO_FINGER;
  }

  get gesture(): TwoFingerGesture | null {
    return this.locked;
  }

  holds(pointerId: number): boolean {
    return this.active && (pointerId === this.firstId || pointerId === this.secondId);
  }

  otherFinger(pointerId: number): number {
    return pointerId === this.firstId ? this.secondId : this.firstId;
  }

  begin(
    view: ScreenRect,
    firstId: number,
    firstX: number,
    firstY: number,
    secondId: number,
    secondX: number,
    secondY: number,
  ): void {
    this.left = view.left;
    this.top = view.top;
    this.width = view.right - view.left;
    this.height = view.bottom - view.top;
    this.firstId = firstId;
    this.secondId = secondId;
    this.locked = null;
    this.deciding = false;
    this.at[TO + FIRST_X] = firstX;
    this.at[TO + FIRST_Y] = firstY;
    this.at[TO + SECOND_X] = secondX;
    this.at[TO + SECOND_Y] = secondY;
    this.at.copyWithin(START, TO, TO + SECOND_Y + 1);
  }

  end(): void {
    this.firstId = NO_FINGER;
    this.secondId = NO_FINGER;
    this.locked = null;
    this.deciding = false;
  }

  move(pointer: PointerPosition): boolean {
    if (!this.holds(pointer.pointerId)) return false;
    const at = this.at;
    at.copyWithin(FROM, TO, TO + SECOND_Y + 1);
    const xAt = TO + (pointer.pointerId === this.firstId ? FIRST_X : SECOND_X);
    at[xAt] = pointer.clientX;
    at[xAt + 1] = pointer.clientY;
    if (this.locked !== null) {
      this.apply(this.locked);
      return false;
    }
    if (this.deciding) return false;
    const startAt = START + xAt - TO;
    const travelX = pointer.clientX - (at[startAt] ?? 0);
    const travelY = pointer.clientY - (at[startAt + 1] ?? 0);
    if (travelX * travelX + travelY * travelY <= DECIDE_AFTER_PX * DECIDE_AFTER_PX) return false;
    this.deciding = true;
    return true;
  }

  decide(plan: boolean): TwoFingerGesture | null {
    if (!this.active || !this.deciding || this.locked !== null) return null;
    const gesture = this.gestureSinceStart(plan);
    this.locked = gesture;
    this.at.copyWithin(FROM, START, START + SECOND_Y + 1);
    this.apply(gesture);
    return gesture;
  }

  private value(slot: number): number {
    return this.at[slot] ?? 0;
  }

  private gestureSinceStart(plan: boolean): TwoFingerGesture {
    const startSpreadX = this.value(START + SECOND_X) - this.value(START + FIRST_X);
    const startSpreadY = this.value(START + SECOND_Y) - this.value(START + FIRST_Y);
    const spreadX = this.value(TO + SECOND_X) - this.value(TO + FIRST_X);
    const spreadY = this.value(TO + SECOND_Y) - this.value(TO + FIRST_Y);
    const startSpread = length(startSpreadX, startSpreadY);
    const pinch = Math.abs(length(spreadX, spreadY) - startSpread);
    const pan = sharedMotion(
      this.value(TO + FIRST_X) - this.value(START + FIRST_X),
      this.value(TO + SECOND_X) - this.value(START + SECOND_X),
    );
    const tilt = sharedMotion(
      this.value(TO + FIRST_Y) - this.value(START + FIRST_Y),
      this.value(TO + SECOND_Y) - this.value(START + SECOND_Y),
    );
    if (plan) return pinch >= length(pan, tilt) ? "pinch" : "pan";
    const turn = Math.atan2(
      startSpreadX * spreadY - startSpreadY * spreadX,
      startSpreadX * spreadX + startSpreadY * spreadY,
    );
    const twist = Math.abs(turn) * startSpread;
    const largest = Math.max(pinch, twist, Math.abs(pan), Math.abs(tilt));
    if (pinch === largest) return "pinch";
    if (twist === largest) return "twist";
    return Math.abs(pan) === largest ? "pan" : "tilt";
  }

  private apply(gesture: TwoFingerGesture): void {
    const at = this.at;
    const fromFirstX = at[FROM + FIRST_X] ?? 0;
    const fromFirstY = at[FROM + FIRST_Y] ?? 0;
    const fromSecondX = at[FROM + SECOND_X] ?? 0;
    const fromSecondY = at[FROM + SECOND_Y] ?? 0;
    const toFirstX = at[TO + FIRST_X] ?? 0;
    const toFirstY = at[TO + FIRST_Y] ?? 0;
    const toSecondX = at[TO + SECOND_X] ?? 0;
    const toSecondY = at[TO + SECOND_Y] ?? 0;
    const fromMidX = (fromFirstX + fromSecondX) / 2;
    const fromMidY = (fromFirstY + fromSecondY) / 2;
    const toMidX = (toFirstX + toSecondX) / 2;
    const toMidY = (toFirstY + toSecondY) / 2;
    const fromSpreadX = fromSecondX - fromFirstX;
    const fromSpreadY = fromSecondY - fromFirstY;
    const toSpreadX = toSecondX - toFirstX;
    const toSpreadY = toSecondY - toFirstY;
    switch (gesture) {
      case "pinch":
      case "pan": {
        const pan = this.panRequest;
        pan[PAN_REQUEST_FROM_NDC_X] = ((fromMidX - this.left) / this.width) * 2 - 1;
        pan[PAN_REQUEST_FROM_NDC_Y] = 1 - ((fromMidY - this.top) / this.height) * 2;
        pan[PAN_REQUEST_TO_NDC_X] = ((toMidX - this.left) / this.width) * 2 - 1;
        pan[PAN_REQUEST_TO_NDC_Y] = 1 - ((toMidY - this.top) / this.height) * 2;
        this.camera.panRequest(pan);
        if (gesture === "pan") return;
        const before = Math.sqrt(fromSpreadX * fromSpreadX + fromSpreadY * fromSpreadY);
        const after = Math.sqrt(toSpreadX * toSpreadX + toSpreadY * toSpreadY);
        if (!(before > 0 && after > 0)) return;
        const pinch = this.pinchRequest;
        pinch[PINCH_REQUEST_NDC_X] = pan[PAN_REQUEST_TO_NDC_X] ?? 0;
        pinch[PINCH_REQUEST_NDC_Y] = pan[PAN_REQUEST_TO_NDC_Y] ?? 0;
        pinch[PINCH_REQUEST_SCALE_RATIO] = after / before;
        this.camera.pinchRequest(pinch);
        return;
      }
      case "twist": {
        const turn = Math.atan2(
          fromSpreadX * toSpreadY - fromSpreadY * toSpreadX,
          fromSpreadX * toSpreadX + fromSpreadY * toSpreadY,
        );
        const spread = Math.sqrt(fromSpreadX * fromSpreadX + fromSpreadY * fromSpreadY);
        const orbit = this.orbitRequest;
        orbit[ORBIT_REQUEST_DX_PX] = (-turn * spread) / 2;
        orbit[ORBIT_REQUEST_DY_PX] = 0;
        this.camera.orbitRequest(orbit);
        return;
      }
      case "tilt": {
        const orbit = this.orbitRequest;
        orbit[ORBIT_REQUEST_DX_PX] = 0;
        orbit[ORBIT_REQUEST_DY_PX] = toMidY - fromMidY;
        this.camera.orbitRequest(orbit);
        return;
      }
      default: {
        const unhandled: never = gesture;
        throw new Error(`unhandled two-finger gesture ${String(unhandled)}`);
      }
    }
  }
}
