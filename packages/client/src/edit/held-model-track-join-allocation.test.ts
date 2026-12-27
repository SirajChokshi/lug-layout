import { CANDIDATE_JOINS, CANDIDATE_WORDS } from "@brr/domain";
import { measureSteady } from "@brr/config/allocation";
import { STUD_LDU } from "@brr/math";
import { expect, it, vi } from "vitest";
import { writeCandidateLatticePose } from "../connect/connector-snap.ts";
import { CONNECTOR_SNAP } from "../tokens.ts";
import {
  heldBesideALaidRun,
  twinLineYard,
  wideHalt,
} from "./held-model-track-join.test-support.ts";

const SWEEP_STEPS = 24;
const WINDOW_SWEEPS = 40;
const JOINING_WINDOW_SWEEPS = 160;
const WARM_WINDOWS = 60;
const MAX_WINDOWS = 400;
const MEASURING_BUDGET_MS = 120_000;
const AWAY_STUDS = 200;
const TWO_STUDS_LDU = 2 * STUD_LDU;

const HELD_MODELS = [
  {
    model: "a user's my-wide-halt.ldr",
    item: wideHalt,
    straight: "ldraw:53401",
    rot: 0,
    run: "a laid run",
    crowded: false,
  },
  {
    model: "a user's my-twin-line-yard.ldr",
    item: twinLineYard,
    straight: "ldraw:74746",
    rot: 1,
    run: "a laid run",
    crowded: false,
  },
  {
    model: "palette 7936-1, a level crossing with road of its own,",
    item: async () => "omr:7936-1",
    straight: "ldraw:53401",
    rot: 0,
    run: "a laid run",
    crowded: false,
  },
  {
    model: "a user's my-wide-halt.ldr",
    item: wideHalt,
    straight: "ldraw:53401",
    rot: 0,
    run: "a run whose first straight is doubled",
    crowded: true,
  },
] as const;

function steadyBytesPerFrame(frame: () => void, windowSweeps = WINDOW_SWEEPS) {
  return measureSteady(frame, {
    windowCalls: windowSweeps * (SWEEP_STEPS + 1),
    warmWindows: WARM_WINDOWS,
    maxWindows: MAX_WINDOWS,
    budgetMs: MEASURING_BUDGET_MS,
  });
}

it.each(HELD_MODELS)(
  "asks $model held at $rot quarter turns beside $run for its joins held away, at the join and two studs off, drawing it onto the exact join only where that end is alone, and builds nothing in either generation per assist frame once its windows read steady and hold, with the layout module loaded and inlining off",
  async (heldModel) => {
    const { rot, crowded } = heldModel;
    const { container, editor, placeable } = await heldBesideALaidRun(heldModel);
    const host = editor["query"]["host"];
    const connected = editor["connectedOf"](placeable);
    const counts = { trackEnds: 0, trackJoins: 0 };
    const kept = { connectorJoints: 0, trackJoins: 0 };
    const held = { x: 0, z: 0, yPlates: 0, rot };
    const assistJoinFrame = () => {
      host.trackJoins(placeable, held, counts);
      kept.trackJoins = counts.trackJoins;
      return counts.trackJoins < counts.trackEnds
        ? host.trackJoinPose(placeable, connected, held, held.yPlates, kept)
        : null;
    };
    const heldAt = (x: number, z: number) => {
      held.x = x;
      held.z = z;
      const joined = assistJoinFrame();
      return { trackJoins: counts.trackJoins, joinedAt: joined && { x: joined.x, z: joined.z } };
    };
    let step = 0;
    const sweepingAway = (): void => {
      held.x = (AWAY_STUDS + (step % 5) - 2) * STUD_LDU;
      held.z = (AWAY_STUDS + (step % 3) - 1) * STUD_LDU;
      assistJoinFrame();
      step = step === SWEEP_STEPS ? 0 : step + 1;
    };
    const heldStill = (x: number, z: number) => (): void => {
      held.x = x;
      held.z = z;
      assistJoinFrame();
    };
    const snap = container.get(CONNECTOR_SNAP);
    const snapCandidateJoinsAtTheJoin = (): number | null => {
      const aimed = vi.spyOn(snap, "aim");
      heldAt(0, -TWO_STUDS_LDU);
      const found = aimed.mock.results.at(-1)?.value ?? 0;
      aimed.mockRestore();
      const words = snap.candidates();
      const spot = { x: 0, z: 0, yPlates: 0, rot: 0 };
      for (let i = 0; i < found; i++) {
        if (!writeCandidateLatticePose(words, i, spot)) continue;
        if (spot.x === 0 && spot.z === 0 && spot.yPlates === 0 && spot.rot === rot) {
          return words[i * CANDIDATE_WORDS + CANDIDATE_JOINS] ?? null;
        }
      }
      return null;
    };

    expect({
      layoutModule: editor.snapshot().engine.layout.state,
      away: heldAt(AWAY_STUDS * STUD_LDU, AWAY_STUDS * STUD_LDU),
      atTheJoin: heldAt(0, 0),
      twoStudsOff: heldAt(0, -TWO_STUDS_LDU),
      snapCandidateJoinsAtTheJoin: snapCandidateJoinsAtTheJoin(),
    }).toEqual({
      layoutModule: "loaded",
      away: { trackJoins: 0, joinedAt: null },
      atTheJoin: { trackJoins: crowded ? 0 : 1, joinedAt: null },
      twoStudsOff: { trackJoins: 0, joinedAt: crowded ? null : { x: 0, z: 0 } },
      snapCandidateJoinsAtTheJoin: crowded ? 0 : 1,
    });
    expect({
      away: steadyBytesPerFrame(sweepingAway),
      atTheJoin: steadyBytesPerFrame(heldStill(0, 0)),
      twoStudsOff: steadyBytesPerFrame(heldStill(0, -TWO_STUDS_LDU), JOINING_WINDOW_SWEEPS),
    }).toEqual({
      away: { young: 0, old: 0 },
      atTheJoin: { young: 0, old: 0 },
      twoStudsOff: { young: 0, old: 0 },
    });
  },
  240_000,
);
