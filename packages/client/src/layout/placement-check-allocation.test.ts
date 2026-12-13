import { allocationWindows } from "@brr/config/allocation";
import type { LatticePose } from "@brr/domain";
import { expect, it } from "vitest";
import { placementChoice } from "../connect/placement-search.ts";
import {
  TABLE_Y_PLATES,
  TECHNIC_AND_ROAD_SCENE,
  bodyNamed,
  placedScene,
} from "./placement-check-parity.test-support.ts";

const WINDOW_CALLS = 2_000;
const WARM_WINDOWS = 4;
const WINDOWS = 5;
const STUD = 20;
const ACROSS_STUDS = 23;
const LEVELS = 4;
const TURNS = 4;
const OVER_THE_PINS = { x: -200, z: 0 };
const ALLOCATION_TIMEOUT_MS = 300_000;

it(
  "checks a held Technic brick and a user's road layout at a new pose every call, over real Technic pins and road plates, the full answer and the verdict alike, allocating nothing through the layout module once warm",
  async () => {
    const scene = await placedScene(TECHNIC_AND_ROAD_SCENE);
    const technic = bodyNamed(scene, "technic brick");
    const roads = bodyNamed(scene, "road layout");
    const choice = placementChoice();
    const overlap = placementChoice().overlap;
    const pose: { -readonly [K in keyof LatticePose]: LatticePose[K] } = {
      x: 0,
      z: 0,
      yPlates: 0,
      rot: 0,
    };
    let step = 0;
    let accepted = 0;
    let blocked = 0;
    const windows = allocationWindows(
      () => {
        pose.x = OVER_THE_PINS.x + (step % ACROSS_STUDS) * STUD;
        pose.z = OVER_THE_PINS.z + (Math.floor(step / ACROSS_STUDS) % 3) * STUD;
        pose.yPlates = step % LEVELS;
        pose.rot = step % TURNS;
        scene.search.check(technic, pose, TABLE_Y_PLATES, choice);
        if (choice.accepted) accepted++;
        else if (choice.overlap.owner >= 0) blocked++;
        if (scene.search.accepts(roads, pose, TABLE_Y_PLATES, overlap)) accepted++;
        step++;
      },
      { windowCalls: WINDOW_CALLS, warmWindows: WARM_WINDOWS, windows: WINDOWS },
    );
    expect({ windows, acceptedSome: accepted > 0, blockedSome: blocked > 0 }).toEqual({
      windows: Array.from({ length: WINDOWS }, () => ({ young: 0, old: 0, collections: 0 })),
      acceptedSome: true,
      blockedSome: true,
    });
  },
  ALLOCATION_TIMEOUT_MS,
);
