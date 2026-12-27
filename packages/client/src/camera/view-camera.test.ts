import { CAMERA_FOV_DEGREES } from "@brr/render";
import { describe, expect, it } from "vitest";
import {
  FOOTPRINT_FLOATS,
  ViewCamera,
  ZOOM_REQUEST_FLOATS,
  ZOOM_REQUEST_LOG_SCALE,
  type CameraTarget,
  type ViewMode,
} from "./view-camera.ts";

const WIDTH_PX = 1280;
const HEIGHT_PX = 720;
const SETTLED_MS = 5_000;
const LDU_TOLERANCE_DIGITS = 6;
const SLOW_FRAME_MS = 1_000;
const FRAME_MS = 16;
const MAX_SETTLING_FRAMES = 1_000;
const FOLLOW_START_MS = SETTLED_MS * 10;
const FOLLOW_TICKS = 30;
const FOLLOW_STEP_LDU = 8;

function settledCamera(mode: ViewMode): ViewCamera {
  const camera = new ViewCamera(CAMERA_FOV_DEGREES);
  camera.resize(WIDTH_PX, HEIGHT_PX);
  camera.step(0);
  camera.setMode(mode);
  camera.step(1);
  camera.step(SETTLED_MS);
  return camera;
}

function ground(camera: ViewCamera, ndcX: number, ndcY: number): readonly [number, number] {
  const out = new Float64Array(6);
  camera.rayThrough(ndcX, ndcY, out);
  const [originX = 0, originY = 0, originZ = 0, dirX = 0, dirY = 0, dirZ = 0] = out;
  expect(dirY).toBeLessThan(0);
  const t = -originY / dirY;
  return [originX + dirX * t, originZ + dirZ * t];
}

function unit(x: number, z: number): ReadonlyArray<number> {
  const length = Math.hypot(x, z);
  return [x / length, z / length];
}

function stepsUntilGlideSettled(camera: ViewCamera, startMs: number) {
  const view = (): string => JSON.stringify(camera.savedView());
  const start = view();
  let ms = startMs;
  let frames = 0;
  while (!camera.glideSettled() && frames < MAX_SETTLING_FRAMES) {
    ms += FRAME_MS;
    camera.step(ms);
    frames++;
  }
  const settled = view();
  camera.step(ms + SETTLED_MS);
  return {
    severalFrames: frames > 1,
    moved: settled !== start,
    glideSettled: camera.glideSettled(),
    stillAfterSettling: view() === settled,
  };
}

type WheelGlide = (camera: ViewCamera, request: Float64Array) => void;

const wheelAboutPoint: WheelGlide = (camera, request) =>
  camera.glideZoomAboutRequest(Float64Array.of(1_280, 96, -640), request);

const wheelAboutTarget: WheelGlide = (camera, request) => camera.glideZoomAtTargetRequest(request);

function glideHeard(mode: ViewMode, wheel: WheelGlide, logScale: number) {
  const camera = settledCamera(mode);
  let told = 0;
  camera.onGlideStart(() => {
    told++;
  });
  const request = new Float64Array(ZOOM_REQUEST_FLOATS);
  request[ZOOM_REQUEST_LOG_SCALE] = logScale;
  wheel(camera, request);
  return { told, gliding: !camera.glideSettled() };
}

function ray(camera: ViewCamera, ndcX: number, ndcY: number): ReadonlyArray<number> {
  const out = new Float64Array(6);
  camera.rayThrough(ndcX, ndcY, out);
  return [...out];
}

describe.each<ViewMode>(["orbit", "plan"])("in the %s view", (mode) => {
  it("zooming at the cursor keeps the ground point under it fixed", () => {
    const camera = settledCamera(mode);
    const cursor = [0.62, -0.35] as const;
    const before = ground(camera, ...cursor);

    camera.zoomAt(...cursor, -0.8);
    const zoomedIn = ground(camera, ...cursor);
    camera.glideZoomAt(...cursor, 1.3);
    for (let ms = SETTLED_MS; ms <= SETTLED_MS * 2; ms += 16) camera.step(ms);
    const zoomedOut = ground(camera, ...cursor);

    for (const after of [zoomedIn, zoomedOut]) {
      expect(after[0]).toBeCloseTo(before[0], LDU_TOLERANCE_DIGITS);
      expect(after[1]).toBeCloseTo(before[1], LDU_TOLERANCE_DIGITS);
    }
    expect(ground(camera, 0, 0)).not.toEqual(ground(settledCamera(mode), 0, 0));
  });

  it.each([
    [0, 0],
    [140, -60],
    [-610, 90],
    [905, 30],
  ])(
    "a screen direction runs the way it does on the ground at the centre, orbited %d, %d",
    (dx, dy) => {
      const camera = settledCamera(mode);
      camera.orbit(dx, dy);
      camera.step(SETTLED_MS * 2);
      const centre = ground(camera, 0, 0);
      const toward = (ndcX: number, ndcY: number): ReadonlyArray<number> => {
        const [x, z] = ground(camera, ndcX, ndcY);
        return unit(x - centre[0], z - centre[1]);
      };
      const along = (rightPx: number, downPx: number): ReadonlyArray<number> => {
        const { x, z } = camera.groundDirection(rightPx, downPx);
        return unit(x, z);
      };

      for (const [screen, direction] of [
        [toward(0.1, 0), along(1, 0)],
        [toward(0, 0.1), along(0, -1)],
      ] as const) {
        expect(direction[0]).toBeCloseTo(screen[0] ?? 0, LDU_TOLERANCE_DIGITS);
        expect(direction[1]).toBeCloseTo(screen[1] ?? 0, LDU_TOLERANCE_DIGITS);
      }
    },
  );

  it("is glide-settled except from the start of a wheel glide or a framing tween until its last move, tells its listener the moment each starts, and the view holds once it is glide-settled again", () => {
    const camera = settledCamera(mode);
    let starts = 0;
    camera.onGlideStart(() => {
      starts++;
    });
    const idle = camera.glideSettled();
    camera.glideZoomAt(0.62, -0.35, 1.3);
    const glide = {
      gliding: !camera.glideSettled(),
      told: starts,
      ...stepsUntilGlideSettled(camera, SETTLED_MS),
    };
    camera.frame({ minX: 1_280, minY: 0, minZ: -6_400, maxX: 9_600, maxY: 480, maxZ: -2_560 });
    const tween = {
      gliding: !camera.glideSettled(),
      told: starts,
      ...stepsUntilGlideSettled(camera, SETTLED_MS * 4),
    };

    const movedUntilSettled = {
      gliding: true,
      severalFrames: true,
      moved: true,
      glideSettled: true,
      stillAfterSettling: true,
    };
    expect({ idle, glide, tween, told: starts }).toEqual({
      idle: true,
      glide: { ...movedUntilSettled, told: 1 },
      tween: { ...movedUntilSettled, told: 2 },
      told: 2,
    });
  });

  it("counts no follow tick as a glide: once a glide has landed, the target follows the train every frame while the camera stays glide-settled and its listener hears nothing more", () => {
    const camera = settledCamera(mode);
    let starts = 0;
    camera.onGlideStart(() => {
      starts++;
    });
    camera.glideZoomAt(0.62, -0.35, 1.3);
    stepsUntilGlideSettled(camera, SETTLED_MS);
    const landed = camera.savedView();
    const glideSettledEachTick: boolean[] = [];
    for (let tick = 1; tick <= FOLLOW_TICKS; tick++) {
      camera.follow(landed.targetX + tick * FOLLOW_STEP_LDU, landed.targetZ);
      camera.step(FOLLOW_START_MS + tick * FRAME_MS);
      glideSettledEachTick.push(camera.glideSettled());
    }
    const followed = camera.savedView();

    expect({
      glideSettledEachTick,
      targetMoved: followed.targetX !== landed.targetX,
      distanceHeld: followed.distance === landed.distance,
      told: starts,
    }).toEqual({
      glideSettledEachTick: Array.from({ length: FOLLOW_TICKS }, () => true),
      targetMoved: true,
      distanceHeld: true,
      told: 1,
    });
  });

  it("tells its listener the moment a wheel zoom about a picked point or about the view's target starts to glide, and nothing for a wheel move of no distance", () => {
    expect({
      aboutPoint: glideHeard(mode, wheelAboutPoint, 1.3),
      aboutTarget: glideHeard(mode, wheelAboutTarget, 1.3),
      aboutPointStill: glideHeard(mode, wheelAboutPoint, 0),
      aboutTargetStill: glideHeard(mode, wheelAboutTarget, 0),
    }).toEqual({
      aboutPoint: { told: 1, gliding: true },
      aboutTarget: { told: 1, gliding: true },
      aboutPointStill: { told: 0, gliding: false },
      aboutTargetStill: { told: 0, gliding: false },
    });
  });

  it("a wheel glide has landed by its second frame when each frame takes a second", () => {
    const cursor = [0.62, -0.35] as const;
    const instant = settledCamera(mode);
    instant.zoomAt(...cursor, 1.3);
    const glided = settledCamera(mode);

    glided.glideZoomAt(...cursor, 1.3);
    glided.step(SETTLED_MS + SLOW_FRAME_MS);
    glided.step(SETTLED_MS + 2 * SLOW_FRAME_MS);

    const [x, z] = ground(glided, 0, 0);
    const [instantX, instantZ] = ground(instant, 0, 0);
    expect(x).toBeCloseTo(instantX, LDU_TOLERANCE_DIGITS);
    expect(z).toBeCloseTo(instantZ, LDU_TOLERANCE_DIGITS);
  });

  it("dragging the ground carries the grabbed point with the cursor", () => {
    const camera = settledCamera(mode);
    const grabbed = ground(camera, -0.4, -0.2);

    camera.grabPan(-0.4, -0.2, 0.3, 0.25);

    const underCursor = ground(camera, 0.3, 0.25);
    expect(underCursor[0]).toBeCloseTo(grabbed[0], LDU_TOLERANCE_DIGITS);
    expect(underCursor[1]).toBeCloseTo(grabbed[1], LDU_TOLERANCE_DIGITS);
  });
});

it("the 2D plan looks straight down at true scale with +x to the right and +z down the screen", () => {
  const camera = settledCamera("plan");

  for (const [x, y] of [
    [0, 0],
    [-1, 1],
    [1, -1],
  ] as const) {
    const [, , , dirX, dirY, dirZ] = ray(camera, x, y);
    expect(dirX).toBeCloseTo(0, 5);
    expect(dirY).toBeCloseTo(-1, 9);
    expect(dirZ).toBeCloseTo(0, 5);
  }
  const centre = ground(camera, 0, 0);
  const right = ground(camera, 1, 0);
  const top = ground(camera, 0, 1);
  expect(right[0] - centre[0]).toBeGreaterThan(0);
  expect(right[1] - centre[1]).toBeCloseTo(0, 3);
  expect(top[1] - centre[1]).toBeLessThan(0);
  expect((right[0] - centre[0]) / (centre[1] - top[1])).toBeCloseTo(WIDTH_PX / HEIGHT_PX, 6);
});

it("leaving the 2D plan returns to the 3D angle and target height it was entered from", () => {
  const camera = settledCamera("orbit");
  camera.orbit(140, -60);
  camera.zoomByRatioAbout(Float64Array.of(120, 240, -80), 2);
  const before = ray(camera, 0, 0).slice(3);
  const entered = camera.savedView();
  expect(entered.targetY).toBeGreaterThan(0);

  camera.setMode("plan");
  camera.step(SETTLED_MS + 1);
  camera.step(SETTLED_MS * 2);
  expect(camera.savedView().targetY).toBe(0);
  const captured = camera.capture();
  camera.resume(captured);
  camera.step(SETTLED_MS * 2 + 1);
  camera.setMode("orbit");
  camera.step(SETTLED_MS * 2 + 2);
  camera.step(SETTLED_MS * 3);

  const after = ray(camera, 0, 0).slice(3);
  after.forEach((component, i) => expect(component).toBeCloseTo(before[i] ?? Number.NaN, 9));
  expect(camera.savedView().targetY).toBeCloseTo(entered.targetY, LDU_TOLERANCE_DIGITS);
});

it("lands on the 3D angle when a scroll cuts short the turn out of the 2D plan", () => {
  const camera = settledCamera("orbit");
  camera.orbit(140, -60);
  const { yaw, pitch } = camera.savedView();
  camera.setMode("plan");
  camera.step(SETTLED_MS + 1);
  camera.step(SETTLED_MS * 2);

  camera.setMode("orbit");
  camera.step(SETTLED_MS * 2 + 1);
  camera.step(SETTLED_MS * 2 + 50);
  camera.zoomAt(0, 0, -0.1);
  camera.step(SETTLED_MS * 3);

  const landed = camera.savedView();
  expect(landed.pitch).toBeCloseTo(pitch, 9);
  expect(Math.cos(landed.yaw - yaw)).toBeCloseTo(1, 9);
});

it("panning or zooming the 2D plan to another spot puts that spot on the ground at the centre of the 3D view, straight away, after a capture and resume, and in the view stored with the world", () => {
  const moves: ReadonlyArray<(camera: ViewCamera) => void> = [
    (camera) => camera.grabPan(0, 0, 0.4, -0.3),
    (camera) => camera.scrollPan(240, 90),
    (camera) => camera.zoomAt(0.5, 0.4, -0.7),
  ];
  for (const move of moves) {
    const camera = settledCamera("orbit");
    camera.zoomByRatioAbout(Float64Array.of(120, 960, -80), 3);
    const raised = camera.savedView().targetY;
    camera.setMode("plan");
    camera.step(SETTLED_MS + 1);
    camera.step(SETTLED_MS * 2);
    move(camera);
    const centred = ground(camera, 0, 0);
    const stored = camera.storedView().targetY;
    const captured = camera.capture();
    const backIn3d = (startMs: number): readonly [number, number] => {
      camera.setMode("orbit");
      camera.step(startMs + 1);
      camera.step(startMs + SETTLED_MS);
      return ground(camera, 0, 0);
    };
    const direct = backIn3d(SETTLED_MS * 2);
    camera.resume(captured);
    camera.step(SETTLED_MS * 4 + 1);
    camera.step(SETTLED_MS * 5);
    const resumed = backIn3d(SETTLED_MS * 5);

    expect(raised).toBeGreaterThan(0);
    expect(stored).toBe(0);
    for (const centre of [direct, resumed]) {
      expect(centre[0]).toBeCloseTo(centred[0], 1);
      expect(centre[1]).toBeCloseTo(centred[1], 1);
    }
  }
});

function surfaceUnder(
  camera: ViewCamera,
  ndcX: number,
  ndcY: number,
  height: number,
): Float64Array {
  const [x = 0, y = 0, z = 0, dirX = 0, dirY = 0, dirZ = 0] = ray(camera, ndcX, ndcY);
  const t = (height - y) / dirY;
  return Float64Array.of(x + dirX * t, height, z + dirZ * t);
}

describe("dragging what stands above the ground in 3D", () => {
  const ROOF_LDU = 900;

  it("carries the grabbed point of a roof with the cursor, move after move", () => {
    const camera = settledCamera("orbit");
    const roof = surfaceUnder(camera, -0.3, -0.2, ROOF_LDU);
    const out = new Float64Array(2);
    let from: readonly [number, number] = [-0.3, -0.2];
    for (const to of [
      [-0.1, -0.1],
      [0.25, 0.1],
      [0.3, -0.5],
    ] as const) {
      camera.grabPan(from[0], from[1], to[0], to[1], roof);
      camera.ndcOf(roof[0] ?? 0, roof[1] ?? 0, roof[2] ?? 0, out);
      expect(out[0]).toBeCloseTo(to[0], LDU_TOLERANCE_DIGITS);
      expect(out[1]).toBeCloseTo(to[1], LDU_TOLERANCE_DIGITS);
      from = to;
    }
  });

  it.each([-120, -1, 1, 120, 600])(
    "stays steady on a wall grabbed %d LDU above the eye: a few pixels of drag never move the view by more than a tenth of its distance, and dragging down always brings it forward",
    (aboveEye) => {
      const camera = settledCamera("orbit");
      camera.orbit(0, -400);
      const { distance, targetX, targetY, targetZ, yaw, pitch } = camera.savedView();
      const eyeY = targetY + distance * Math.sin(pitch);
      const wall = Float64Array.of(targetX, eyeY + aboveEye, targetZ);
      const at = new Float64Array(2);
      camera.ndcOf(targetX, eyeY + aboveEye, targetZ, at);
      const stepNdc = 8 / HEIGHT_PX;
      camera.grabPan(at[0] ?? 0, at[1] ?? 0, at[0] ?? 0, (at[1] ?? 0) - stepNdc, wall);
      const after = camera.savedView();
      const forward =
        -(after.targetX - targetX) * Math.cos(yaw) - (after.targetZ - targetZ) * Math.sin(yaw);

      expect(forward).toBeGreaterThan(0);
      expect(forward).toBeLessThan(distance / 10);
    },
  );

  it("doesn't speed up the longer a wall above the eye is dragged up", () => {
    const camera = settledCamera("orbit");
    camera.orbit(0, -400);
    const { targetX, targetZ, distance } = camera.savedView();
    const wall = Float64Array.of(targetX, distance, targetZ);
    const steps: number[] = [];
    for (let step = 0; step < 40; step++) {
      const before = camera.savedView();
      camera.grabPan(0, 0.6, 0, 0.61, wall);
      const after = camera.savedView();
      steps.push(Math.hypot(after.targetX - before.targetX, after.targetZ - before.targetZ));
    }

    expect(Math.max(...steps)).toBeLessThan(distance / 10);
    expect(steps.at(-1)).toBeCloseTo(steps.at(-2) ?? Number.NaN, LDU_TOLERANCE_DIGITS);
  });
});

describe.each<ViewMode>(["orbit", "plan"])("a view captured in the %s view", (mode) => {
  it("comes back exactly, the very same pose, after zooming, panning, orbiting more than a turn and a mode change, and the plan still leaves for the 3D angle it was entered from", () => {
    const camera = settledCamera("orbit");
    camera.orbit(140, -60);
    const entered = ray(camera, 0, 0).slice(3);
    camera.setMode(mode);
    camera.step(SETTLED_MS + 1);
    camera.step(SETTLED_MS * 2);
    const captured = camera.capture();
    const before = [ray(camera, 0, 0), ray(camera, 0.6, -0.4)];

    camera.setMode(mode === "plan" ? "orbit" : "plan");
    camera.step(SETTLED_MS * 2 + 1);
    camera.step(SETTLED_MS * 3);
    camera.zoomAt(0.3, 0.2, -1.1);
    camera.grabPan(0, 0, 0.4, -0.3);
    camera.orbit(-1400, 80);
    camera.resume(captured);
    camera.step(SETTLED_MS * 3 + 1);
    camera.step(SETTLED_MS * 4);
    const after = [ray(camera, 0, 0), ray(camera, 0.6, -0.4)];
    const resumedView = camera.savedView();
    camera.setMode("orbit");
    camera.step(SETTLED_MS * 4 + 1);
    camera.step(SETTLED_MS * 5);
    const left = ray(camera, 0, 0).slice(3);

    expect(resumedView).toEqual(captured.pose);
    after.flat().forEach((value, i) => expect(value).toBeCloseTo(before.flat()[i] ?? NaN, 6));
    left.forEach((component, i) => expect(component).toBeCloseTo(entered[i] ?? NaN, 9));
  });
});

describe.each<ViewMode>(["orbit", "plan"])("in the %s view, a point's screen position", (mode) => {
  it.each([
    [0, 0],
    [0.7, -0.4],
    [-0.55, 0.3],
  ])("is where the ray through it lands, at %d, %d", (ndcX, ndcY) => {
    const camera = settledCamera(mode);
    camera.orbit(90, -30);
    camera.step(SETTLED_MS * 2);
    const [x, z] = ground(camera, ndcX, ndcY);
    const out = new Float64Array(2);

    expect(camera.ndcOf(x, 0, z, out)).toBe(true);
    expect(out[0]).toBeCloseTo(ndcX, 9);
    expect(out[1]).toBeCloseTo(ndcY, 9);
  });

  it("holds still while a point stays in the middle of the uncovered area, and centres it there once it leaves", () => {
    const camera = settledCamera(mode);
    camera.setSafeArea(0, 0, 320, 0);
    const resting = camera.savedView();
    const [insideX, insideZ] = ground(camera, -0.25, 0.1);
    camera.keepInView(insideX, 0, insideZ, 0.6);
    camera.step(SETTLED_MS * 2);
    const held = camera.savedView();
    const [outsideX, outsideZ] = ground(camera, -0.9, -0.85);
    camera.keepInView(outsideX, 0, outsideZ, 0.6);
    camera.step(SETTLED_MS * 2 + 1);
    camera.step(SETTLED_MS * 3);
    const out = new Float64Array(2);
    camera.ndcOf(outsideX, 0, outsideZ, out);

    expect(held).toEqual(resting);
    expect(out[0]).toBeCloseTo(-320 / WIDTH_PX, 6);
    expect(out[1]).toBeCloseTo(0, 6);
  });

  it("centres a point high above the ground where it is, not where it stands over the ground", () => {
    const camera = settledCamera(mode);
    const height = 480;
    const out = new Float64Array(2);
    const [x, z] = ground(camera, 0.9, 0.85);
    camera.keepInView(x, height, z, 0.6);
    camera.step(SETTLED_MS * 2 + 1);
    camera.step(SETTLED_MS * 3);
    camera.ndcOf(x, height, z, out);

    expect(out[0]).toBeCloseTo(0, 5);
    expect(out[1]).toBeCloseTo(0, 5);
  });
});

it("framing a layout in the 2D plan shows all of it, filling the tighter axis", () => {
  const camera = settledCamera("plan");
  const box = { minX: 1_280, minY: 0, minZ: -6_400, maxX: 9_600, maxY: 480, maxZ: -2_560 };

  camera.frame(box);
  camera.step(SETTLED_MS + 1);
  camera.step(SETTLED_MS * 2);

  const [left, top] = ground(camera, -1, 1);
  const [right, bottom] = ground(camera, 1, -1);
  expect(left).toBeLessThanOrEqual(box.minX);
  expect(right).toBeGreaterThanOrEqual(box.maxX);
  expect(top).toBeLessThanOrEqual(box.minZ);
  expect(bottom).toBeGreaterThanOrEqual(box.maxZ);
  const fill = Math.max(
    (box.maxX - box.minX) / (right - left),
    (box.maxZ - box.minZ) / (bottom - top),
  );
  expect(fill).toBeGreaterThan(0.85);
});

describe("after framing a tall model in 3D, so the orbit pivot is off the ground", () => {
  const tallBox = { minX: -320, minY: 0, minZ: -480, maxX: 640, maxY: 1_680, maxZ: 320 };

  function framedOnTallBox(): ViewCamera {
    const camera = settledCamera("orbit");
    camera.setSafeArea(420, 60, 380, 80);
    camera.frame(tallBox);
    camera.step(SETTLED_MS + 1);
    camera.step(SETTLED_MS * 2);
    return camera;
  }

  it("dragging the ground still carries the grabbed ground point with the cursor", () => {
    const camera = framedOnTallBox();
    const grabbed = ground(camera, -0.3, -0.4);

    camera.grabPan(-0.3, -0.4, 0.35, -0.1);

    const underCursor = ground(camera, 0.35, -0.1);
    expect(underCursor[0]).toBeCloseTo(grabbed[0], LDU_TOLERANCE_DIGITS);
    expect(underCursor[1]).toBeCloseTo(grabbed[1], LDU_TOLERANCE_DIGITS);
  });

  it("zooming at the cursor still keeps the ground point under it", () => {
    const camera = framedOnTallBox();
    const before = ground(camera, 0.5, -0.6);

    camera.zoomAt(0.5, -0.6, -0.7);

    const after = ground(camera, 0.5, -0.6);
    expect(after[0]).toBeCloseTo(before[0], LDU_TOLERANCE_DIGITS);
    expect(after[1]).toBeCloseTo(before[1], LDU_TOLERANCE_DIGITS);
  });

  it("centring on a ground point puts it at the centre of the uncovered area", () => {
    const camera = framedOnTallBox();
    const point = ground(camera, 0.6, -0.5);

    camera.centreOn(...point);
    camera.step(SETTLED_MS * 3);
    camera.step(SETTLED_MS * 4);

    const safeCentre = ground(camera, (420 - 380) / WIDTH_PX, (80 - 60) / HEIGHT_PX);
    expect(safeCentre[0]).toBeCloseTo(point[0], 3);
    expect(safeCentre[1]).toBeCloseTo(point[1], 3);
  });
});

describe.each<ViewMode>(["orbit", "plan"])("framing in the %s view", (mode) => {
  const box = { minX: -320, minY: 0, minZ: -480, maxX: 640, maxY: 480, maxZ: 320 };
  const panels = [420, 60, 380, 80] as const;
  const grownHud = [420, 60, 380, 140] as const;

  function framedWith(insets: readonly [number, number, number, number]) {
    const camera = settledCamera(mode);
    camera.setSafeArea(...insets);
    camera.frame(box);
    camera.step(SETTLED_MS + 1);
    camera.step(SETTLED_MS * 2);
    return camera.savedView();
  }

  it("lands centred in the uncovered area as it is when it ends, though a panel changed as it glided, and a finished frame stays put", () => {
    const camera = settledCamera(mode);
    camera.setSafeArea(...panels);
    camera.frame(box);
    camera.step(SETTLED_MS + 1);
    camera.step(SETTLED_MS + 50);
    camera.setSafeArea(...grownHud);
    camera.step(SETTLED_MS * 2);
    const landed = camera.savedView();
    camera.setSafeArea(...panels);
    camera.step(SETTLED_MS * 3);

    expect(landed).toEqual(framedWith(grownHud));
    expect(landed).not.toEqual(framedWith(panels));
    expect(camera.savedView()).toEqual(landed);
  });
});

describe.each<ViewMode>(["orbit", "plan"])(
  "Fit all beside a floating overlay in the %s view",
  (mode) => {
    const layoutBox = { minX: -2_400, minY: 0, minZ: -1_600, maxX: 2_400, maxY: 320, maxZ: 1_600 };
    const layoutBoxes = Float64Array.of(
      layoutBox.minX,
      layoutBox.minY,
      layoutBox.minZ,
      layoutBox.maxX,
      layoutBox.maxY,
      layoutBox.maxZ,
    );

    function screenBounds(camera: ViewCamera) {
      const out = new Float64Array(2);
      const points = [layoutBox.minX, layoutBox.maxX].flatMap((x) =>
        [layoutBox.minY, layoutBox.maxY].flatMap((y) =>
          [layoutBox.minZ, layoutBox.maxZ].map((z) => {
            camera.ndcOf(x, y, z, out);
            return {
              x: ((1 + (out[0] ?? 0)) * WIDTH_PX) / 2,
              y: ((1 - (out[1] ?? 0)) * HEIGHT_PX) / 2,
            };
          }),
        ),
      );
      return {
        left: Math.min(...points.map((p) => p.x)),
        top: Math.min(...points.map((p) => p.y)),
        right: Math.max(...points.map((p) => p.x)),
        bottom: Math.max(...points.map((p) => p.y)),
      };
    }

    it("keeps the layout clear of an overlay covering its corner", () => {
      const camera = settledCamera(mode);
      camera.setSafeArea(200, 60, 200, 40);
      camera.fitAllAtOnce(layoutBoxes);
      const before = screenBounds(camera);
      const overlay = {
        left: before.right - 120,
        top: 68,
        right: WIDTH_PX - 208,
        bottom: before.top + 80,
      };
      camera.setFitAllOverlays(() => [overlay]);

      camera.fitAll(layoutBoxes);
      camera.step(SETTLED_MS + 1);
      camera.step(SETTLED_MS + 50);
      camera.setSafeArea(200, 60, 200, 40);
      camera.step(SETTLED_MS * 2);
      const after = screenBounds(camera);

      const clear =
        after.right <= overlay.left ||
        after.left >= overlay.right ||
        after.bottom <= overlay.top ||
        after.top >= overlay.bottom;
      expect(clear).toBe(true);
      expect(after.left).toBeGreaterThanOrEqual(200);
      expect(after.right).toBeLessThanOrEqual(WIDTH_PX - 200);
      expect(after.top).toBeGreaterThanOrEqual(60);
      expect(after.bottom).toBeLessThanOrEqual(HEIGHT_PX - 40);

      const reference = settledCamera(mode);
      reference.setSafeArea(200, 60, 200, 40);
      reference.frame(layoutBox);
      reference.step(SETTLED_MS + 1);
      reference.step(SETTLED_MS * 2);
      camera.frame(layoutBox);
      camera.step(SETTLED_MS * 2 + 1);
      camera.step(SETTLED_MS * 3);
      expect(camera.savedView()).toEqual(reference.savedView());

      camera.setFitAllOverlays(() => [{ left: 210, top: 62, right: 220, bottom: 64 }]);
      camera.fitAllAtOnce(layoutBoxes);
      const unchanged = screenBounds(camera);
      expect(unchanged.left).toBeCloseTo(before.left, 6);
      expect(unchanged.top).toBeCloseTo(before.top, 6);
      expect(unchanged.right).toBeCloseTo(before.right, 6);
      expect(unchanged.bottom).toBeCloseTo(before.bottom, 6);
    });
  },
);

it.each<ViewMode>(["orbit", "plan"])(
  "Fit all keeps the table around a small layout clear of the side panels in the %s view",
  (mode) => {
    const camera = settledCamera(mode);
    camera.setSafeArea(248, 60, 296, 40);
    camera.setFitAllOverlays(() => []);
    camera.fitAllAtOnce(Float64Array.of(0, 0, 0, 640, 24, 320));
    const out = new Float64Array(2);

    for (const x of [-160, 800]) {
      for (const z of [-160, 480]) {
        expect(camera.ndcOf(x, 0, z, out)).toBe(true);
        const screenX = ((1 + (out[0] ?? Number.NaN)) * WIDTH_PX) / 2;
        const screenY = ((1 - (out[1] ?? Number.NaN)) * HEIGHT_PX) / 2;
        expect(screenX).toBeGreaterThanOrEqual(248);
        expect(screenX).toBeLessThanOrEqual(WIDTH_PX - 296);
        expect(screenY).toBeGreaterThanOrEqual(60);
        expect(screenY).toBeLessThanOrEqual(HEIGHT_PX - 40);
      }
    }
  },
);

it("refuses a target that isn't a finite ground point, leaving the view where it was", () => {
  const camera = settledCamera("orbit");
  camera.jumpTo(320, 160);
  const before = { x: camera.targetX(), z: camera.targetZ() };

  expect(() => camera.centreOn(Number.NaN, Number.NaN)).toThrow(RangeError);
  expect(() => camera.jumpTo(0, Number.POSITIVE_INFINITY)).toThrow(RangeError);
  camera.step(SETTLED_MS * 2);

  expect({ x: camera.targetX(), z: camera.targetZ() }).toEqual(before);
});

it("the view footprint stays a finite quad around the target even with the horizon in view", () => {
  const camera = settledCamera("orbit");
  camera.orbit(0, -1_000);
  const footprint = new Float64Array(FOOTPRINT_FLOATS);

  camera.footprint(footprint);

  expect(footprint.every(Number.isFinite)).toBe(true);
  const targetX = footprint[FOOTPRINT_FLOATS - 2] ?? Number.NaN;
  const targetZ = footprint[FOOTPRINT_FLOATS - 1] ?? Number.NaN;
  const corners = FOOTPRINT_FLOATS / 2 - 1;
  for (let i = 0; i < corners; i++) {
    const ax = footprint[2 * i] ?? 0;
    const az = footprint[2 * i + 1] ?? 0;
    const bx = footprint[(2 * i + 2) % (2 * corners)] ?? 0;
    const bz = footprint[(2 * i + 3) % (2 * corners)] ?? 0;
    expect((bx - ax) * (targetZ - az) - (bz - az) * (targetX - ax)).toBeLessThan(0);
  }
});

it("the view footprint outlines the ground the panels leave uncovered, not the whole canvas", () => {
  const camera = settledCamera("plan");
  const [left, top, right, bottom] = [420, 60, 380, 80];
  camera.setSafeArea(left, top, right, bottom);
  const footprint = new Float64Array(FOOTPRINT_FLOATS);

  camera.footprint(footprint);

  const corners = [
    ground(camera, -1 + (2 * left) / WIDTH_PX, -1 + (2 * bottom) / HEIGHT_PX),
    ground(camera, 1 - (2 * right) / WIDTH_PX, -1 + (2 * bottom) / HEIGHT_PX),
    ground(camera, 1 - (2 * right) / WIDTH_PX, 1 - (2 * top) / HEIGHT_PX),
    ground(camera, -1 + (2 * left) / WIDTH_PX, 1 - (2 * top) / HEIGHT_PX),
  ];
  corners.forEach(([x, z], i) => {
    expect(footprint[2 * i]).toBeCloseTo(x, 6);
    expect(footprint[2 * i + 1]).toBeCloseTo(z, 6);
  });
});

it("the plan view still looks straight down, north up, after a distance is entered", () => {
  const camera = settledCamera("plan");
  const before = camera.savedView();

  camera.setDistance(2500);

  const { yaw, pitch, targetY, distance } = camera.savedView();
  expect({ yaw, pitch, targetY, distance }).toEqual({
    yaw: before.yaw,
    pitch: before.pitch,
    targetY: before.targetY,
    distance: 2500,
  });
});

function dot(a: ReadonlyArray<number>, b: ReadonlyArray<number>): number {
  return a.reduce((sum, v, i) => sum + v * (b[i] ?? 0), 0);
}

function projector(
  camera: ViewCamera,
): (x: number, y: number, z: number) => readonly [number, number] {
  const [eyeX = 0, eyeY = 0, eyeZ = 0, ...forward] = ray(camera, 0, 0);
  const perUnit = (ndcX: number, ndcY: number): ReadonlyArray<number> => {
    const direction = ray(camera, ndcX, ndcY).slice(3);
    const ahead = dot(direction, forward);
    return direction.map((d, i) => d / ahead - (forward[i] ?? 0));
  };
  const across = perUnit(1, 0);
  const along = perUnit(0, 1);
  return (x, y, z) => {
    const v = [x - eyeX, y - eyeY, z - eyeZ];
    const depth = dot(v, forward);
    return [
      dot(v, across) / dot(across, across) / depth,
      dot(v, along) / dot(along, along) / depth,
    ];
  };
}

const STREET_ROW = { minX: -980, minY: 0, minZ: -320, maxX: 980, maxY: 840, maxZ: 320 };
const ROAD_IN_FRONT = { minX: -960, minY: 0, minZ: 320, maxX: 960, maxY: 8, maxZ: 960 };
const PARK_ASIDE = { minX: 1_400, minY: 0, minZ: 1_600, maxX: 2_040, maxY: 160, maxZ: 2_240 };
const FIT_REACH = 1 / 1.12;
const NDC_DIGITS = 6;

function boxes(...each: ReadonlyArray<typeof STREET_ROW>): Float64Array {
  return Float64Array.from(
    each.flatMap((box) => [box.minX, box.minY, box.minZ, box.maxX, box.maxY, box.maxZ]),
  );
}

it.each([
  { name: "a tall street row behind a flat road", layout: [STREET_ROW, ROAD_IN_FRONT], turn: 0 },
  {
    name: "an L of a street and a park off to one side, turned",
    layout: [STREET_ROW, ROAD_IN_FRONT, PARK_ASIDE],
    turn: -230,
  },
])(
  "3D Fit all centres $name in the uncovered area and fills it as drawn, not as its bounding box, at the angle the view had",
  ({ layout, turn }) => {
    const camera = settledCamera("orbit");
    const [left, top, right, bottom] = [280, 68, 328, 82];
    camera.setSafeArea(left, top, right, bottom);
    camera.orbit(turn, 40);
    const angle = camera.savedView();

    camera.frameBoxes(boxes(...layout));
    camera.step(SETTLED_MS + 1);
    camera.step(SETTLED_MS * 2);

    const project = projector(camera);
    const safe = {
      left: -1 + (2 * left) / WIDTH_PX,
      right: 1 - (2 * right) / WIDTH_PX,
      bottom: -1 + (2 * bottom) / HEIGHT_PX,
      top: 1 - (2 * top) / HEIGHT_PX,
    };
    const drawn = { left: Infinity, right: -Infinity, bottom: Infinity, top: -Infinity };
    for (const box of layout) {
      for (const x of [box.minX, box.maxX]) {
        for (const y of [box.minY, box.maxY]) {
          for (const z of [box.minZ, box.maxZ]) {
            const [ndcX, ndcY] = project(x, y, z);
            drawn.left = Math.min(drawn.left, ndcX);
            drawn.right = Math.max(drawn.right, ndcX);
            drawn.bottom = Math.min(drawn.bottom, ndcY);
            drawn.top = Math.max(drawn.top, ndcY);
          }
        }
      }
    }
    const view = camera.savedView();
    const across = (drawn.right - drawn.left) / (safe.right - safe.left);
    const upDown = (drawn.top - drawn.bottom) / (safe.top - safe.bottom);

    expect([view.yaw, view.pitch]).toEqual([angle.yaw, angle.pitch]);
    expect(drawn.left - safe.left).toBeCloseTo(safe.right - drawn.right, NDC_DIGITS);
    expect(drawn.bottom - safe.bottom).toBeCloseTo(safe.top - drawn.top, NDC_DIGITS);
    expect(Math.max(across, upDown)).toBeCloseTo(FIT_REACH, NDC_DIGITS);
  },
);

it("starts north up in 3D: up the screen is -z on the ground, right is +x", () => {
  const camera = settledCamera("orbit");

  const centre = ground(camera, 0, 0);
  const up = ground(camera, 0, 0.5);
  const right = ground(camera, 0.5, 0);

  expect(up[0]).toBeCloseTo(centre[0], 6);
  expect(up[1]).toBeLessThan(centre[1]);
  expect(right[0]).toBeGreaterThan(centre[0]);
  expect(right[1]).toBeCloseTo(centre[1], 6);
});

it("recomputes the view footprint only when the view has changed", () => {
  const camera = settledCamera("orbit");
  const first = new Float64Array(FOOTPRINT_FLOATS);
  const again = new Float64Array(FOOTPRINT_FLOATS);

  expect(camera.footprint(first)).toBe(true);
  expect(camera.footprint(again)).toBe(false);
  expect([...again]).toEqual([...first]);

  camera.orbit(30, 0);
  expect(camera.footprint(again)).toBe(true);
  expect([...again]).not.toEqual([...first]);
  camera.setSafeArea(200, 0, 0, 0);
  expect(camera.footprint(again)).toBe(true);
  expect(camera.footprint(again)).toBe(false);
});

describe.each([
  [900, 0, 0, 0],
  [0, 0, 900, 0],
  [0, 330, 0, 0],
  [800, 0, 100, 360],
])(
  "3D Fit all with panels on one side (left %i, top %i, right %i, bottom %i)",
  (left, top, right, bottom) => {
    it("keeps every corner of varied boxes inside the uncovered area from varied angles", () => {
      let seed = left * 7 + top * 13 + right * 17 + bottom * 19 + 1;
      const random = (): number => {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        return seed / 2_147_483_648;
      };
      const safe = {
        left: -1 + (2 * left) / WIDTH_PX,
        right: 1 - (2 * right) / WIDTH_PX,
        bottom: -1 + (2 * bottom) / HEIGHT_PX,
        top: 1 - (2 * top) / HEIGHT_PX,
      };
      for (let fit = 0; fit < 40; fit++) {
        const camera = settledCamera("orbit");
        camera.setSafeArea(left, top, right, bottom);
        camera.orbit((random() - 0.5) * 1_200, (random() - 0.5) * 400);
        const [sizeX, sizeY, sizeZ] = [
          50 + random() * 5_000,
          8 + random() * 3_000,
          50 + random() * 5_000,
        ];
        const [centreX, centreZ] = [(random() - 0.5) * 20_000, (random() - 0.5) * 20_000];
        const box = {
          minX: centreX - sizeX / 2,
          minY: 0,
          minZ: centreZ - sizeZ / 2,
          maxX: centreX + sizeX / 2,
          maxY: sizeY,
          maxZ: centreZ + sizeZ / 2,
        };

        camera.frame(box);
        camera.step(SETTLED_MS + 1);
        camera.step(SETTLED_MS * 2);

        const project = projector(camera);
        let fill = 0;
        for (const x of [box.minX, box.maxX]) {
          for (const y of [box.minY, box.maxY]) {
            for (const z of [box.minZ, box.maxZ]) {
              const [ndcX, ndcY] = project(x, y, z);
              fill = Math.max(
                fill,
                Math.abs(ndcX - (safe.left + safe.right) / 2) / ((safe.right - safe.left) / 2),
                Math.abs(ndcY - (safe.bottom + safe.top) / 2) / ((safe.top - safe.bottom) / 2),
              );
            }
          }
        }
        expect(fill).toBeLessThanOrEqual(1);
        expect(fill).toBeGreaterThan(0.85);
      }
    });
  },
);

it("sends the view to its target only when the eye, target or projection changes", () => {
  const sent: Array<ReadonlyArray<number | undefined>> = [];
  const target: CameraTarget = {
    setView: (view) => {
      sent.push([...view]);
    },
  };
  const camera = settledCamera("orbit");
  const sends: number[] = [];
  const applyAndCount = (): void => {
    camera.apply(target);
    sends.push(sent.length);
  };

  applyAndCount();
  applyAndCount();
  camera.orbit(20, 0);
  applyAndCount();
  camera.setMode("plan");
  camera.step(SETTLED_MS + 1);
  camera.step(SETTLED_MS * 2);
  applyAndCount();
  applyAndCount();
  camera.zoomAtSafeCentre(-0.5);
  applyAndCount();

  const beforeZoom = sent.at(-2) ?? [];
  const afterZoom = sent.at(-1) ?? [];
  expect({
    sends,
    zoomKeepsEyeAndTarget: beforeZoom.slice(0, 6).join() === afterZoom.slice(0, 6).join(),
    zoomChangesHalfHeight: beforeZoom[6] !== afterZoom[6],
  }).toEqual({
    sends: [1, 1, 2, 3, 3, 4],
    zoomKeepsEyeAndTarget: true,
    zoomChangesHalfHeight: true,
  });
});

it.each<ViewMode>(["orbit", "plan"])(
  "opening a saved view from the %s view keeps that view, and leaving the plan returns to the saved 3D angle",
  (mode) => {
    const camera = settledCamera(mode);
    const saved = {
      targetX: 400,
      targetY: 96,
      targetZ: -200,
      distance: 1800,
      yaw: 0.7,
      pitch: 0.45,
    };
    const expected = settledCamera("orbit");
    expected.restore(saved);
    camera.restore(saved);
    camera.step(SETTLED_MS * 2);

    expect(camera.capture().mode).toBe(mode);
    const stored = camera.storedView();
    expect(stored.yaw).toBeCloseTo(expected.savedView().yaw, 9);
    expect(stored.pitch).toBeCloseTo(expected.savedView().pitch, 9);
    expect(stored.targetY).toBe(expected.savedView().targetY);
    camera.setMode("orbit");
    camera.step(SETTLED_MS * 2 + 1);
    camera.step(SETTLED_MS * 3);
    expect(camera.savedView().yaw).toBeCloseTo(expected.savedView().yaw, 9);
    expect(camera.savedView().pitch).toBeCloseTo(expected.savedView().pitch, 9);
  },
);

it("places a chased train's nose at the centre of the uncovered view, and leaves a plain placed view centred on the whole canvas", () => {
  const chase = {
    targetX: 120,
    targetY: 24,
    targetZ: -80,
    distance: 900,
    yaw: 0.6,
    pitch: 0.32,
  };
  const safe = { left: 40, top: 70, right: 320, bottom: 30 };
  const centreX = (safe.left - safe.right) / WIDTH_PX;
  const centreY = (safe.bottom - safe.top) / HEIGHT_PX;
  const noseAt = (camera: ViewCamera): readonly [number, number] => {
    const out = new Float64Array(2);
    camera.ndcOf(chase.targetX, chase.targetY, chase.targetZ, out);
    return [out[0] ?? Number.NaN, out[1] ?? Number.NaN];
  };
  const chased = settledCamera("orbit");
  chased.setSafeArea(safe.left, safe.top, safe.right, safe.bottom);
  chased.placeInSafeArea(chase);
  const plain = settledCamera("orbit");
  plain.setSafeArea(safe.left, safe.top, safe.right, safe.bottom);
  plain.place(chase);
  const [chasedX, chasedY] = noseAt(chased);
  const [plainX, plainY] = noseAt(plain);

  expect(chasedX).toBeCloseTo(centreX, LDU_TOLERANCE_DIGITS);
  expect(chasedY).toBeCloseTo(centreY, LDU_TOLERANCE_DIGITS);
  expect(plainX).toBeCloseTo(0, LDU_TOLERANCE_DIGITS);
  expect(plainY).toBeCloseTo(0, LDU_TOLERANCE_DIGITS);
  expect(chased.savedView().distance).toBeCloseTo(chase.distance, LDU_TOLERANCE_DIGITS);
});

it("keeps every corner of a long chased train in the uncovered view from behind, across window and panel sizes", () => {
  const camera = settledCamera("orbit");
  const out = new Float64Array(2);
  const corners = Float64Array.of(
    900,
    0,
    -60,
    900,
    0,
    60,
    900,
    160,
    -60,
    900,
    160,
    60,
    -300,
    0,
    200,
    -300,
    120,
    320,
    -1800,
    40,
    -100,
    -1800,
    180,
    100,
  );
  const layouts = [
    { width: 1280, height: 800, left: 0, top: 68, right: 304, bottom: 112 },
    { width: 900, height: 1000, left: 120, top: 68, right: 304, bottom: 140 },
    { width: 1600, height: 900, left: 0, top: 68, right: 0, bottom: 112 },
  ];
  for (const layout of layouts) {
    camera.resize(layout.width, layout.height);
    camera.setSafeArea(layout.left, layout.top, layout.right, layout.bottom);
    for (const yaw of [Math.PI, Math.PI - 0.4, 0.3]) {
      const chase = { targetX: 900, targetY: 0, targetZ: 0, distance: 1700, yaw, pitch: 0.32 };
      camera.placeChasedTrain(chase, corners, corners.length);
      const saved = camera.savedView();
      expect(saved.yaw).toBe(yaw);
      expect(saved.pitch).toBe(chase.pitch);
      const xs: number[] = [];
      const ys: number[] = [];
      for (let i = 0; i < corners.length; i += 3) {
        expect(camera.ndcOf(corners[i] ?? 0, corners[i + 1] ?? 0, corners[i + 2] ?? 0, out)).toBe(
          true,
        );
        const x = ((1 + (out[0] ?? Number.NaN)) / 2) * layout.width;
        const y = ((1 - (out[1] ?? Number.NaN)) / 2) * layout.height;
        expect(x).toBeGreaterThanOrEqual(layout.left);
        expect(x).toBeLessThanOrEqual(layout.width - layout.right);
        expect(y).toBeGreaterThanOrEqual(layout.top);
        expect(y).toBeLessThanOrEqual(layout.height - layout.bottom);
        xs.push(x);
        ys.push(y);
      }
      expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(
        (layout.left + layout.width - layout.right) / 2,
        3,
      );
      expect((Math.min(...ys) + Math.max(...ys)) / 2).toBeCloseTo(
        (layout.top + layout.height - layout.bottom) / 2,
        3,
      );
    }
  }
});
