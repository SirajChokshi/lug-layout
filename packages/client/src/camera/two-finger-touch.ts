import type { IEditorCamera } from "./editor-camera.ts";
import type { ScreenRect } from "./safe-insets.ts";
import {
  TWO_FINGER_FLOATS,
  TWO_FINGER_FROM_NDC_X,
  TWO_FINGER_FROM_NDC_Y,
  TWO_FINGER_SPREAD_RATIO,
  TWO_FINGER_TO_NDC_X,
  TWO_FINGER_TO_NDC_Y,
} from "./view-camera.ts";

const NO_FINGER = -1;
const FIRST_X = 0;
const FIRST_Y = 1;
const SECOND_X = 2;
const SECOND_Y = 3;
const FINGER_COORDINATES = 4;

export type TwoFingerCamera = Pick<IEditorCamera, "twoFingerMove">;

export interface PointerPosition {
  readonly pointerId: number;
  readonly clientX: number;
  readonly clientY: number;
}

export class TwoFingerTouch {
  private readonly at = new Float64Array(FINGER_COORDINATES);
  private readonly gesture = new Float64Array(TWO_FINGER_FLOATS);
  private firstId = NO_FINGER;
  private secondId = NO_FINGER;
  private left = 0;
  private top = 0;
  private width = 1;
  private height = 1;

  constructor(private readonly camera: TwoFingerCamera) {}

  get active(): boolean {
    return this.firstId !== NO_FINGER;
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
    this.at[FIRST_X] = firstX;
    this.at[FIRST_Y] = firstY;
    this.at[SECOND_X] = secondX;
    this.at[SECOND_Y] = secondY;
  }

  end(): void {
    this.firstId = NO_FINGER;
    this.secondId = NO_FINGER;
  }

  move(pointer: PointerPosition): void {
    if (!this.holds(pointer.pointerId)) return;
    const at = this.at;
    const firstX = at[FIRST_X] ?? 0;
    const firstY = at[FIRST_Y] ?? 0;
    const secondX = at[SECOND_X] ?? 0;
    const secondY = at[SECOND_Y] ?? 0;
    const xAt = pointer.pointerId === this.firstId ? FIRST_X : SECOND_X;
    at[xAt] = pointer.clientX;
    at[xAt + 1] = pointer.clientY;
    const nextFirstX = at[FIRST_X] ?? 0;
    const nextFirstY = at[FIRST_Y] ?? 0;
    const nextSecondX = at[SECOND_X] ?? 0;
    const nextSecondY = at[SECOND_Y] ?? 0;
    const gesture = this.gesture;
    gesture[TWO_FINGER_FROM_NDC_X] = (((firstX + secondX) / 2 - this.left) / this.width) * 2 - 1;
    gesture[TWO_FINGER_FROM_NDC_Y] = 1 - (((firstY + secondY) / 2 - this.top) / this.height) * 2;
    gesture[TWO_FINGER_TO_NDC_X] =
      (((nextFirstX + nextSecondX) / 2 - this.left) / this.width) * 2 - 1;
    gesture[TWO_FINGER_TO_NDC_Y] =
      1 - (((nextFirstY + nextSecondY) / 2 - this.top) / this.height) * 2;
    const spreadX = secondX - firstX;
    const spreadY = secondY - firstY;
    const nextSpreadX = nextSecondX - nextFirstX;
    const nextSpreadY = nextSecondY - nextFirstY;
    const spreadBefore = Math.sqrt(spreadX * spreadX + spreadY * spreadY);
    const spreadAfter = Math.sqrt(nextSpreadX * nextSpreadX + nextSpreadY * nextSpreadY);
    gesture[TWO_FINGER_SPREAD_RATIO] =
      spreadBefore > 0 && spreadAfter > 0 ? spreadAfter / spreadBefore : 0;
    this.camera.twoFingerMove(gesture);
  }
}
