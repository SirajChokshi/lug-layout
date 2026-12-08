import type { SavedViewV1 } from "@brr/schema/world";

export type PlayCameraMode = "free" | "follow" | "chase" | "cab";

export const PLAY_CAMERA_MODES: ReadonlyArray<PlayCameraMode> = ["free", "follow", "chase", "cab"];

export const FOLLOW_VIEW_SHARE = 0.6;
const CHASE_PITCH_RADIANS = 0.32;
const CHASE_LEAD_LENGTHS = 2.4;
const CHASE_TURN_SHARE = 0.12;
const CAB_EYE_HEIGHT_SHARE = 1.15;
const CAB_LOOK_AHEAD_LENGTHS = 1.6;
const FULL_TURN = Math.PI * 2;

export class TrainFraming {
  noseX = 0;
  noseY = 0;
  noseZ = 0;
  headingX = 1;
  headingZ = 0;
  leadLengthLdu = 0;
  leadHeightLdu = 0;
}

function shortestTurn(from: number, to: number): number {
  const turn = (to - from) % FULL_TURN;
  if (turn > Math.PI) return turn - FULL_TURN;
  if (turn < -Math.PI) return turn + FULL_TURN;
  return turn;
}

export class RidingCamera {
  private yaw = Number.NaN;
  readonly view: SavedViewV1 = {
    targetX: 0,
    targetY: 0,
    targetZ: 0,
    distance: 1,
    yaw: 0,
    pitch: 0,
  };

  reset(): void {
    this.yaw = Number.NaN;
  }

  chase(framing: TrainFraming): SavedViewV1 {
    const behind = Math.atan2(-framing.headingZ, -framing.headingX);
    this.yaw = Number.isNaN(this.yaw)
      ? behind
      : this.yaw + shortestTurn(this.yaw, behind) * CHASE_TURN_SHARE;
    const view = this.view;
    view.targetX = framing.noseX;
    view.targetY = framing.noseY;
    view.targetZ = framing.noseZ;
    view.distance = framing.leadLengthLdu * CHASE_LEAD_LENGTHS;
    view.yaw = this.yaw;
    view.pitch = CHASE_PITCH_RADIANS;
    return view;
  }

  cab(framing: TrainFraming): SavedViewV1 {
    const lookAhead = framing.leadLengthLdu * CAB_LOOK_AHEAD_LENGTHS;
    const eyeHeight = framing.leadHeightLdu * CAB_EYE_HEIGHT_SHARE;
    const view = this.view;
    view.targetX = framing.noseX + framing.headingX * lookAhead;
    view.targetY = framing.noseY;
    view.targetZ = framing.noseZ + framing.headingZ * lookAhead;
    view.distance = Math.hypot(lookAhead, eyeHeight);
    view.yaw = Math.atan2(-framing.headingZ, -framing.headingX);
    view.pitch = Math.atan2(eyeHeight, lookAhead);
    this.yaw = view.yaw;
    return view;
  }
}
