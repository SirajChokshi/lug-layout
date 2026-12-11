import { allocationWindows } from "@brr/config/allocation";
import { afterEach, expect, it } from "vitest";
import {
  SETTLED_AT_ONCE,
  placementChoice,
  type PlacementWindow,
} from "../connect/placement-search.ts";
import {
  TABLE_Y_PLATES,
  TECHNIC_AND_ROAD_SCENE,
  bodyNamed,
  placedScene,
} from "./placement-check-parity.test-support.ts";

const WINDOW_CALLS = 1_000;
const WARM_WINDOWS = 4;
const WINDOWS = 5;
const STUD = 20;
const ACROSS_STUDS = 5;
const TURNS = 4;
const REACH_LDU = 47.25;
const PAUSES = 3;
const DEADLINE_PASSED = 0;
const WHOLE_CLOCK_MS = 1_000;
const HELD = ["technic brick", "siding", "road layout"] as const;
const SITES = [
  { x: 12000, z: 0, yPlates: 3 },
  { x: 8600, z: 0, yPlates: 0 },
  { x: 5000, z: 0, yPlates: 0 },
] as const;
const ALLOCATION_TIMEOUT_MS = 600_000;
const NOTHING = { young: 0, old: 0, collections: 0 };

type Window = { -readonly [K in keyof PlacementWindow]: PlacementWindow[K] };

afterEach(() => {
  Reflect.deleteProperty(performance, "now");
});

async function walksOverTheScene() {
  const scene = await placedScene(TECHNIC_AND_ROAD_SCENE, { trackWorld: true });
  const bodies = HELD.map((held) => bodyNamed(scene, held));
  const window: Window = {
    x: 0,
    z: 0,
    yPlates: 0,
    rot: 0,
    cells: Math.ceil(REACH_LDU / STUD),
    plates: Math.floor(REACH_LDU / 8),
    turns: 1,
    radiusLdu: REACH_LDU,
    firstTurn: 0,
  };
  let call = 0;
  const aimNext = () => {
    const held = call % HELD.length;
    const site = SITES[held] ?? SITES[0];
    window.x = site.x + (Math.floor(call / HELD.length) % ACROSS_STUDS) * STUD;
    window.z = site.z + (call % 2) * STUD;
    window.yPlates = site.yPlates;
    window.rot = call % TURNS;
    window.turns = call % 2 === 0 ? 1 : TURNS;
    window.firstTurn = call % 2 === 0 ? 0 : 1;
    call++;
    const body = bodies[held];
    if (!body) throw new Error(`no body for ${HELD[held] ?? held}`);
    return body;
  };
  return { search: scene.search, window, aimNext };
}

it(
  "aims the assist walk of a held Technic brick by real pins, a user's siding by laid track and a user's road layout at a new window every call, held turn and turn probe alike, allocating nothing once warm",
  async () => {
    const { search, window, aimNext } = await walksOverTheScene();
    const choice = placementChoice();
    let walking = 0;
    const windows = allocationWindows(
      () => {
        const body = aimNext();
        if (search.begin(body, window, TABLE_Y_PLATES, null, choice) !== SETTLED_AT_ONCE) {
          walking++;
        }
      },
      { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
    );
    expect({ windows, walkedSome: walking > 0 }).toEqual({
      windows: Array.from({ length: WINDOWS }, () => NOTHING),
      walkedSome: true,
    });
  },
  ALLOCATION_TIMEOUT_MS,
);

it(
  "advances those walks a few pauses at a time until each settles, the cover and the walk alike, allocating nothing once warm",
  async () => {
    const { search, window, aimNext } = await walksOverTheScene();
    const choice = placementChoice();
    let steps = 0;
    let moved = 0;
    const windows = allocationWindows(
      () => {
        const body = aimNext();
        const ticket = search.begin(body, window, TABLE_Y_PLATES, null, choice);
        if (ticket === SETTLED_AT_ONCE) return;
        while (search.step(ticket, PAUSES) === "running") steps++;
        if (choice.x !== window.x || choice.z !== window.z) moved++;
      },
      { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
    );
    expect({ windows, slicedSome: steps > 0, movedSome: moved > 0 }).toEqual({
      windows: Array.from({ length: WINDOWS }, () => NOTHING),
      slicedSome: true,
      movedSome: true,
    });
  },
  ALLOCATION_TIMEOUT_MS,
);

it(
  "advances those walks against a deadline already past, asking the host at every pause whether to stop, until each settles, allocating nothing once warm on a whole-number clock, since Node's performance.now() boxes each read",
  async () => {
    const { search, window, aimNext } = await walksOverTheScene();
    Object.defineProperty(performance, "now", { configurable: true, value: () => WHOLE_CLOCK_MS });
    const choice = placementChoice();
    let slices = 0;
    const windows = allocationWindows(
      () => {
        const body = aimNext();
        const ticket = search.begin(body, window, TABLE_Y_PLATES, null, choice);
        if (ticket === SETTLED_AT_ONCE) return;
        while (search.advance(ticket, DEADLINE_PASSED) === "running") slices++;
      },
      { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
    );
    expect({ windows, slicedSome: slices > 0 }).toEqual({
      windows: Array.from({ length: WINDOWS }, () => NOTHING),
      slicedSome: true,
    });
  },
  ALLOCATION_TIMEOUT_MS,
);
