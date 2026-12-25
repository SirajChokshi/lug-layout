import { CANDIDATE_JOINS, CANDIDATE_WORDS } from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { expect, it, vi } from "vitest";
import { writeCandidateLatticePose } from "../connect/connector-snap.ts";
import { CONNECTOR_SNAP } from "../tokens.ts";
import {
  heldBesideALaidRun,
  twinLineYard,
  wideHalt,
} from "./held-model-track-join.test-support.ts";

const QUARTER_TURNS = 4;
const AWAY_STUDS = 200;
const SWEEP_STUDS = 3;
const SWEEP_PLATES = [0, 1];

const HELD_MODELS = [
  {
    model: "a user's my-wide-halt.ldr",
    item: wideHalt,
    straight: "ldraw:53401",
    rot: 0,
    crowded: false,
  },
  {
    model: "a user's my-twin-line-yard.ldr",
    item: twinLineYard,
    straight: "ldraw:74746",
    rot: 1,
    crowded: false,
  },
  {
    model: "palette 7936-1, a level crossing with road of its own,",
    item: async () => "omr:7936-1",
    straight: "ldraw:53401",
    rot: 0,
    crowded: false,
  },
  {
    model: "a user's my-wide-halt.ldr, turned,",
    item: wideHalt,
    straight: "ldraw:53401",
    rot: 3,
    crowded: false,
  },
  {
    model: "a user's my-wide-halt.ldr, at a laid point two ends already crowd,",
    item: wideHalt,
    straight: "ldraw:53401",
    rot: 0,
    crowded: true,
  },
] as const;

interface CursorPose {
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly rot: number;
}

function sweepAround(rot: number): ReadonlyArray<CursorPose> {
  const poses: CursorPose[] = [];
  for (let turn = 0; turn < QUARTER_TURNS; turn++) {
    for (const yPlates of SWEEP_PLATES) {
      for (let x = -SWEEP_STUDS; x <= SWEEP_STUDS; x++) {
        for (let z = -SWEEP_STUDS; z <= SWEEP_STUDS; z++) {
          poses.push({
            x: x * STUD_LDU,
            z: z * STUD_LDU,
            yPlates,
            rot: (rot + turn) % QUARTER_TURNS,
          });
        }
      }
    }
  }
  return poses;
}

it.for(HELD_MODELS)(
  "counts the joins of $model held at $rot quarter turns by a laid run through the editor's placement query: one at the join, none off it, raised or turned, and none anywhere else swept around it",
  { timeout: 240_000 },
  async (heldModel) => {
    const { rot, crowded } = heldModel;
    const { container, editor, placeable } = await heldBesideALaidRun(heldModel);
    const host = editor["query"]["host"];
    const snap = container.get(CONNECTOR_SNAP);
    const counts = { trackEnds: 0, trackJoins: 0 };
    const counted = (pose: CursorPose): number => {
      host.trackJoins(placeable, pose, counts);
      return counts.trackJoins;
    };
    const named = {
      away: counted({ x: AWAY_STUDS * STUD_LDU, z: AWAY_STUDS * STUD_LDU, yPlates: 0, rot }),
      atTheJoin: counted({ x: 0, z: 0, yPlates: 0, rot }),
      twoStudsOff: counted({ x: 0, z: -2 * STUD_LDU, yPlates: 0, rot }),
      aPlateUp: counted({ x: 0, z: 0, yPlates: 1, rot }),
      turnedAQuarter: counted({ x: 0, z: 0, yPlates: 0, rot: (rot + 1) % QUARTER_TURNS }),
    };
    const swept = sweepAround(rot).map(counted);
    const sweep = { poses: swept.length, joining: swept.filter((joins) => joins > 0).length };
    const connected = editor["connectedOf"](placeable);
    const snapCandidateJoinsAtTheJoin = (): number | null => {
      const aimed = vi.spyOn(snap, "aim");
      host.trackJoinPose(placeable, connected, { x: 0, z: -2 * STUD_LDU, yPlates: 0, rot }, 0, {
        connectorJoints: 0,
        trackJoins: 0,
      });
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
    const joinsThere = crowded ? 0 : 1;
    expect({
      layoutModule: editor.snapshot().engine.layout.state,
      ...named,
      sweep,
      snapCandidateJoinsAtTheJoin: snapCandidateJoinsAtTheJoin(),
    }).toEqual({
      layoutModule: "loaded",
      away: 0,
      atTheJoin: joinsThere,
      twoStudsOff: 0,
      aPlateUp: 0,
      turnedAQuarter: 0,
      sweep: { poses: sweep.poses, joining: joinsThere },
      snapCandidateJoinsAtTheJoin: joinsThere,
    });
  },
);
