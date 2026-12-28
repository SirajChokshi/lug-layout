import {
  allocationSession,
  type AllocationSession,
  type HeapAllocation,
  type SessionWindow,
  type SessionWindows,
} from "@brr/config/allocation";
import { CHUNK_LDU } from "@brr/math";
import { afterEach, expect, it, vi } from "vitest";
import {
  VIEW_AT_X,
  VIEW_AT_Z,
  VIEW_EYE_X,
  VIEW_EYE_Z,
  VIEW_FLOATS,
  VIEW_PLAN_HALF_HEIGHT,
  writePerspectiveView,
} from "../scene-backend.ts";
import { countedBackend } from "./counting-gpu.test-support.ts";
import { frameStats, stubRenderer } from "./drawn-frame.test-support.ts";
import { ThreeSceneBackend } from "./three-scene-backend.ts";

const CANVAS_WIDTH_PX = 640;
const CANVAS_HEIGHT_PX = 480;
const NEARER_HALF_HEIGHT_LDU = 2750.5;
const FARTHER_HALF_HEIGHT_LDU = 2810.25;
const EYE_HEIGHT_LDU = 900;
const ORBIT_STEPS = 360;
const WARM_CALLS = 40_000;
const WARM_WINDOWS = 16;
const SESSION: SessionWindows = { windowCalls: 1_000, budgetMs: 60_000, confirmCalls: 60_000 };
const FRAME_WINDOWS_TIMEOUT_MS = 5_000;
const CLOCK_READ_BYTES = 16;
const BOXING_CLOCK_STEP_MS = 1 / 16;
const BOXING_CLOCK_ORIGIN_MS = 1000 + BOXING_CLOCK_STEP_MS / 2;
const NOTHING_ALLOCATED: HeapAllocation = { young: 0, old: 0, collections: 0 };
const ONE_CLOCK_READ_A_FRAME: HeapAllocation = {
  young: CLOCK_READ_BYTES * SESSION.windowCalls,
  old: 0,
  collections: 0,
};

const LOOK_WITHOUT_SHADOWS = {
  plastic: true,
  gtao: false,
  outlines: true,
  bevel: true,
  shadows: false,
  oit: false,
} as const;

type Zoom = "zooming every frame" | "at a fixed zoom";

interface Orbit {
  readonly centreX: number;
  readonly centreZ: number;
  readonly radius: number;
}

const INSIDE_THE_ORIGIN_CHUNK: Orbit = {
  centreX: 1.5 * CHUNK_LDU + 0.25,
  centreZ: -1.5 * CHUNK_LDU - 0.75,
  radius: CHUNK_LDU / 4 + 0.5,
};
const OUTSIDE_THE_ORIGIN_CHUNK: Orbit = { centreX: 1234.5, centreZ: -987.25, radius: 2000 };

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(performance, "now");
});

function lookingAt(centreX: number, centreZ: number): Float64Array {
  return writePerspectiveView(
    new Float64Array(VIEW_FLOATS),
    centreX,
    EYE_HEIGHT_LDU,
    centreZ + 1,
    centreX,
    0,
    centreZ,
  );
}

function planFrames(zoom: Zoom): () => void {
  const backend = new ThreeSceneBackend();
  backend.resize(CANVAS_WIDTH_PX, CANVAS_HEIGHT_PX);
  const plan = lookingAt(INSIDE_THE_ORIGIN_CHUNK.centreX, INSIDE_THE_ORIGIN_CHUNK.centreZ);
  plan[VIEW_PLAN_HALF_HEIGHT] = NEARER_HALF_HEIGHT_LDU;
  backend.setView(plan);
  const renderer = stubRenderer();
  const shown: Float64Array = backend["view"];
  if (zoom === "at a fixed zoom") return () => backend["draw"](renderer);
  let farther = false;
  return () => {
    farther = !farther;
    shown[VIEW_PLAN_HALF_HEIGHT] = farther ? FARTHER_HALF_HEIGHT_LDU : NEARER_HALF_HEIGHT_LDU;
    backend["fitOrthographic"]();
    backend["draw"](renderer);
  };
}

function orbitRing({ centreX, centreZ, radius }: Orbit): Float64Array {
  const ring = new Float64Array(ORBIT_STEPS * 2);
  for (let step = 0; step < ORBIT_STEPS; step++) {
    const angle = (2 * Math.PI * step) / ORBIT_STEPS;
    ring[step * 2] = centreX + radius * Math.cos(angle);
    ring[step * 2 + 1] = centreZ + radius * Math.sin(angle);
  }
  return ring;
}

function orbitFrames(orbit: Orbit, pan = false): () => void {
  const backend = new ThreeSceneBackend();
  backend.resize(CANVAS_WIDTH_PX, CANVAS_HEIGHT_PX);
  backend["renderer"] = stubRenderer();
  const view = lookingAt(orbit.centreX, orbit.centreZ);
  backend.setView(view);
  const ring = orbitRing(orbit);
  const stats = frameStats();
  let step = 0;
  return () => {
    step = step + 1 === ORBIT_STEPS ? 0 : step + 1;
    view[VIEW_EYE_X] = ring[step * 2] ?? 0;
    view[VIEW_EYE_Z] = ring[step * 2 + 1] ?? 0;
    if (pan) {
      view[VIEW_AT_X] = ring[step * 2] ?? 0;
      view[VIEW_AT_Z] = (ring[step * 2 + 1] ?? 0) - 1;
    }
    backend.setView(view);
    backend.renderFrame(stats);
  };
}

async function restingView() {
  const { backend, taken } = await countedBackend(LOOK_WITHOUT_SHADOWS);
  backend.setView(lookingAt(INSIDE_THE_ORIGIN_CHUNK.centreX, INSIDE_THE_ORIGIN_CHUNK.centreZ));
  backend.renderFrame(frameStats());
  taken();
  return {
    taken,
    restFrame: () => {
      backend.prepareAtRest();
    },
  };
}

function useBoxingClock(): void {
  let reads = 0;
  Object.defineProperty(performance, "now", {
    configurable: true,
    value: () => {
      reads++;
      return BOXING_CLOCK_ORIGIN_MS + reads * BOXING_CLOCK_STEP_MS;
    },
  });
}

function frameWindow(session: AllocationSession): SessionWindow {
  const stop = session.startAllocationWindow();
  for (let frame = 0; frame < SESSION.windowCalls; frame++) session.call();
  return stop();
}

function windowsUntilConfirmed(frames: () => void): ReadonlyArray<SessionWindow> {
  const session = allocationSession(frames, SESSION);
  while (session.calls < WARM_CALLS) session.call();
  for (let warm = 0; warm < WARM_WINDOWS; warm++) frameWindow(session);
  const windows: SessionWindow[] = [];
  do windows.push(frameWindow(session));
  while (!windows.at(-1)?.confirmed);
  return windows;
}

function everyWindowAndConfirmation(windows: ReadonlyArray<SessionWindow>) {
  return {
    windows: windows.map(({ young, old, collections }) => ({ young, old, collections })),
    confirmed: windows.at(-1)?.confirmed,
  };
}

function everyWindowReading(windows: number, reading: HeapAllocation) {
  return { windows: Array.from({ length: windows }, () => reading), confirmed: true };
}

it.each<Zoom>(["zooming every frame", "at a fixed zoom"])(
  "draws the 2D plan without allocating a byte, young or old, in any window of frames %s until the reading is confirmed, even when V8 inlines nothing",
  (zoom) => {
    const windows = windowsUntilConfirmed(planFrames(zoom));

    expect(everyWindowAndConfirmation(windows)).toEqual(
      everyWindowReading(windows.length, NOTHING_ALLOCATED),
    );
  },
  FRAME_WINDOWS_TIMEOUT_MS,
);

it(
  "orbits the 3D view with shadows off, its eye at fractional LDU inside the render origin's chunk, without allocating a byte, young or old, in any window of frames until the reading is confirmed, even when V8 inlines nothing",
  () => {
    const windows = windowsUntilConfirmed(orbitFrames(INSIDE_THE_ORIGIN_CHUNK));

    expect(everyWindowAndConfirmation(windows)).toEqual(
      everyWindowReading(windows.length, NOTHING_ALLOCATED),
    );
  },
  FRAME_WINDOWS_TIMEOUT_MS,
);

it(
  "pans the 3D view with shadows off, its target outside the render origin's chunk, building only the 16 B of each frame's one clock read stamping the camera's move (performance.now()'s double return, boxed with inlining off), in every window until the reading is confirmed",
  () => {
    useBoxingClock();
    const windows = windowsUntilConfirmed(orbitFrames(OUTSIDE_THE_ORIGIN_CHUNK, true));

    expect(everyWindowAndConfirmation(windows)).toEqual(
      everyWindowReading(windows.length, ONE_CLOCK_READ_A_FRAME),
    );
  },
  FRAME_WINDOWS_TIMEOUT_MS,
);

it(
  "rests in the 3D view, the 2D plan prepared, without allocating a byte, young or old, in any window of frames until the reading is confirmed, even when V8 inlines nothing",
  async () => {
    const { taken, restFrame } = await restingView();
    const windows = windowsUntilConfirmed(restFrame);

    expect({
      planPrepared: taken().draws > 0,
      windows: everyWindowAndConfirmation(windows),
    }).toEqual({
      planPrepared: true,
      windows: everyWindowReading(windows.length, NOTHING_ALLOCATED),
    });
  },
  FRAME_WINDOWS_TIMEOUT_MS,
);
