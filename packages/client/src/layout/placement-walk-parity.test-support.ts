import type { LatticePose } from "@brr/domain";
import { PLATE_LDU, STUD_LDU } from "@brr/math";
import {
  SETTLED_AT_ONCE,
  placementChoice,
  type IPlacementSearch,
  type PlacementBody,
  type PlacementChoice,
  type PlacementWindow,
  type SearchStep,
} from "../connect/placement-search.ts";
import {
  PARITY_SCENES,
  TABLE_Y_PLATES,
  bodyNamed,
  neighboursOf,
  placedScene,
  type PlacedScene,
} from "./placement-check-parity.test-support.ts";
import { flushBeside, type Neighbour } from "./flush-oracle.test-support.ts";

export type Stepper = (search: IPlacementSearch, ticket: number, budget: number) => SearchStep;

export const WHOLE = -1;

export interface WalkAnswers {
  readonly scene: string;
  readonly walks: ReadonlyArray<unknown>;
  readonly flush?: ReadonlyArray<boolean>;
}

interface Aim {
  readonly held: string;
  readonly window: PlacementWindow;
  readonly moving: number | null;
  readonly withheld: ReadonlyArray<number>;
  readonly budgets: ReadonlyArray<number>;
  readonly edited: boolean;
}

const TURNS = 4;
const OFFSETS = [-60, -40, -20, 0, 20, 40, 60];
const LEVELS = 7;
const REACHES = [20, 33.5, 47.25, 60];
const WIDE_REACH = 150;
const AIMS_PER_HELD = 8;
const WIDE_AIMS = 2;
const CUT_BUDGETS = [0, 1, 2, 3, 5, 8, 13];
const MOST_CUTS = 6;
const TRACK_REACH = 47.25;
const TRACK_SITES: ReadonlyArray<readonly [held: string, x: number, z: number]> = [
  ["siding", 8640, 0],
  ["siding", 7680, 0],
];
const TRACK_OFFSETS = [-40, -20, 0, 20, 40];
const TRACK_TURNS = [0, 2];
const EDITED_ID = 9_999;
const EDITED_AT: LatticePose = { x: -9000, z: -9000, yPlates: 0, rot: 0 };
const WITH_TRACK_WORLD = { trackWorld: true };

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function choose<T>(random: () => number, from: ReadonlyArray<T>): T {
  const chosen = from[Math.floor(random() * from.length)];
  if (chosen === undefined) throw new Error("chose from nothing");
  return chosen;
}

function reachWindow(
  pose: LatticePose,
  reachLdu: number,
  turns: number,
  firstTurn: number,
): PlacementWindow {
  return {
    ...pose,
    cells: Math.ceil(reachLdu / STUD_LDU),
    plates: Math.floor(reachLdu / PLATE_LDU),
    turns,
    radiusLdu: reachLdu,
    firstTurn,
  };
}

function preciseWindow(pose: LatticePose): PlacementWindow {
  return { ...pose, cells: 0, plates: 0, turns: 1, radiusLdu: 0, firstTurn: 0 };
}

function budgetsOf(random: () => number): ReadonlyArray<number> {
  if (random() < 0.55) return [WHOLE];
  const cuts = 1 + Math.floor(random() * MOST_CUTS);
  return [...Array.from({ length: cuts }, () => choose(random, CUT_BUDGETS)), WHOLE];
}

function aimsOf(
  scene: (typeof PARITY_SCENES)[number],
  ids: ReadonlyArray<number>,
  random: () => number,
): Aim[] {
  const aims: Aim[] = [];
  const aim = (held: string, window: PlacementWindow, extra: Partial<Aim> = {}): void => {
    aims.push({
      held,
      window,
      moving: null,
      withheld: [],
      budgets: budgetsOf(random),
      edited: false,
      ...extra,
    });
  };
  for (const held of scene.held) {
    for (let k = 0; k < AIMS_PER_HELD; k++) {
      const anchor = choose(random, scene.placed).pose;
      const pose = {
        x: anchor.x + choose(random, OFFSETS),
        z: anchor.z + choose(random, OFFSETS),
        yPlates: Math.floor(random() * LEVELS),
        rot: Math.floor(random() * TURNS),
      };
      const reach = choose(random, REACHES);
      const roll = random();
      const who: Partial<Aim> =
        roll < 0.15
          ? { moving: choose(random, ids), withheld: [] }
          : roll < 0.25
            ? { withheld: [choose(random, ids), choose(random, ids)] }
            : {};
      const edited = random() < 0.08;
      aim(held, reachWindow(pose, reach, 1, 0), { ...who, edited });
      aim(held, reachWindow(pose, reach, TURNS, 1), who);
      aim(held, reachWindow(pose, reach, 1, 0), who);
      if (random() < 0.4) aim(held, reachWindow(pose, reach, TURNS, 0), who);
      if (random() < 0.2) aim(held, preciseWindow(pose), who);
    }
  }
  for (const [held, x, z] of TRACK_SITES) {
    if (!scene.held.includes(held)) continue;
    for (const dx of TRACK_OFFSETS) {
      for (const rot of TRACK_TURNS) {
        const pose = { x: x + dx, z, yPlates: 0, rot };
        aim(held, reachWindow(pose, TRACK_REACH, 1, 0));
        aim(held, reachWindow(pose, TRACK_REACH, TURNS, 1));
      }
    }
  }
  for (let k = 0; k < WIDE_AIMS; k++) {
    const held = choose(random, scene.held);
    const anchor = choose(random, scene.placed).pose;
    aim(held, reachWindow({ ...anchor, yPlates: 0 }, WIDE_REACH, TURNS, 0));
  }
  return aims;
}

function choiceWords(choice: PlacementChoice): ReadonlyArray<unknown> {
  const { overlap } = choice;
  return [
    choice.accepted,
    choice.x,
    choice.z,
    choice.yPlates,
    choice.rot,
    choice.votes,
    choice.walked,
    choice.footing,
    choice.footedBy,
    overlap.owner,
    overlap.instance,
    overlap.bottomLdu,
    overlap.topLdu,
    overlap.cellX,
    overlap.cellZ,
    overlap.candidateInstance,
    overlap.candidateBottomLdu,
    overlap.candidateTopLdu,
  ];
}

function walkAim(
  placed: PlacedScene,
  aim: Aim,
  editedBody: PlacementBody,
  out: PlacementChoice,
  stepper: Stepper,
  neighbours: ReadonlyArray<Neighbour>,
): [unknown, boolean] {
  const { search } = placed;
  const body = bodyNamed(placed, aim.held);
  const during = <T>(run: () => T): T =>
    aim.withheld.length === 0 ? run() : search.withdrawn(new Set(aim.withheld), run);
  const ticket = during(() => search.begin(body, aim.window, TABLE_Y_PLATES, aim.moving, out));
  const begun = [ticket === SETTLED_AT_ONCE, choiceWords(out)];
  const steps: unknown[] = [];
  if (ticket !== SETTLED_AT_ONCE) {
    let step: SearchStep = "running";
    for (let k = 0; step === "running"; k++) {
      if (aim.edited && k === 1) search.add(EDITED_ID, editedBody, EDITED_AT, "edited");
      const budget = aim.budgets[Math.min(k, aim.budgets.length - 1)] ?? WHOLE;
      step = during(() => stepper(search, ticket, budget));
      steps.push([budget, step, choiceWords(out)]);
    }
  }
  const around = search.has(EDITED_ID)
    ? [...neighbours, { body: editedBody, pose: EDITED_AT }]
    : neighbours;
  const flush = flushBeside(
    body,
    { x: out.x, z: out.z, yPlates: out.yPlates, rot: out.rot },
    around,
  );
  if (search.has(EDITED_ID)) search.remove(EDITED_ID);
  return [
    [aim.held, aim.window, aim.moving, aim.withheld, aim.budgets, aim.edited, begun, steps],
    flush,
  ];
}

async function sceneWalks(
  scene: (typeof PARITY_SCENES)[number],
  stepper: Stepper,
): Promise<WalkAnswers> {
  const placed = await placedScene(scene, WITH_TRACK_WORLD);
  const random = seeded(scene.seed + 100);
  const editedBody = bodyNamed(placed, scene.held[0] ?? "");
  const out = placementChoice();
  const walks = aimsOf(scene, placed.ids, random).map((aim) =>
    walkAim(
      placed,
      aim,
      editedBody,
      out,
      stepper,
      neighboursOf(scene, placed, [aim.moving, ...aim.withheld]),
    ),
  );
  return {
    scene: scene.name,
    walks: walks.map(([walk]) => walk),
    flush: walks.map(([, flush]) => flush),
  };
}

export async function walkAnswers(stepper: Stepper): Promise<WalkAnswers[]> {
  const answers: WalkAnswers[] = [];
  for (const scene of PARITY_SCENES) answers.push(await sceneWalks(scene, stepper));
  return answers;
}

export function walksText(answers: ReadonlyArray<WalkAnswers>): string {
  return JSON.stringify(
    answers.map(({ scene, walks }) => ({ scene, walks })),
    null,
    1,
  );
}
