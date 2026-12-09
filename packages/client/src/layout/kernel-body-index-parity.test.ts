import { NearFootprints, type CellVolumes, type LatticePose, type OverlapHit } from "@brr/domain";
import { PLATE_LDU } from "@brr/math";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { describe, expect, it } from "vitest";
import { TsBodyIndex, type HeldCells, type IBodyIndex } from "../connect/body-index.ts";
import { KernelBodyIndex } from "./kernel-body-index.ts";
import { PosedCells } from "../connect/posed-cells.ts";
import { BARE_MATING, bareBody, cellVolumes } from "./boxed-volumes.test-support.ts";
import { between, pick, seeded, type Random } from "./kernel-parity.test-support.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

const SEEDS = [41, 42, 43, 44, 45, 46] as const;
const STEPS = 400;
const MODELS = 14;
const MAX_BOXES = 6;
const QUARTER_TURNS = 4;
const DIFFERENCES_SHOWN = 5;
const MIN_HITS = 400;
const MIN_RESTING = 100;
const MIN_TURNED_BY_TRACK = 6;
const MIN_PART_PAIRS = 90;
const MIN_PLACED_PARTS = 300;
const MIN_NEAR_FOOTPRINTS = 2000;
const COVER_STRIDE_LOW = 2;
const BARE_TABLE = (): boolean => false;
const TIMEOUT_MS = 300_000;
const NO_PLACEMENT = -1;
const NO_OVERLAP = -1;

function boxesModel(random: Random): CellVolumes {
  const boxes: number[] = [];
  for (let b = 0; b < between(random, 1, MAX_BOXES); b++) {
    const x0 = between(random, -40, 40) * 2;
    const z0 = between(random, -40, 40) * 2;
    const y0 = between(random, 0, 6) * 4;
    boxes.push(
      x0,
      y0,
      z0,
      x0 + between(random, 2, 30) * 2,
      y0 + between(random, 1, 8) * 4,
      z0 + between(random, 2, 30) * 2,
    );
  }
  return cellVolumes(boxes);
}

function freshHit(): OverlapHit {
  return {
    owner: 7,
    instance: 7,
    bottomLdu: 7,
    topLdu: 7,
    cellX: 7,
    cellZ: 7,
    candidateInstance: 7,
    candidateBottomLdu: 7,
    candidateTopLdu: 7,
  };
}

interface Side {
  readonly index: IBodyIndex;
  readonly posed: PosedCells;
}

class Twins {
  readonly differences: string[] = [];
  private readonly sides: readonly [Side, Side];

  constructor(oracle: IBodyIndex, kernel: IBodyIndex) {
    this.sides = [
      { index: oracle, posed: new PosedCells(0) },
      { index: kernel, posed: new PosedCells(0) },
    ];
  }

  each(run: (index: IBodyIndex) => void): void {
    for (const { index } of this.sides) run(index);
  }

  query(
    what: string,
    ask: (index: IBodyIndex, held: HeldCells) => unknown,
    local: CellVolumes,
    pose: LatticePose,
  ): void {
    const answers = this.sides.map(({ index, posed }) =>
      JSON.stringify(ask(index, { local, pose, posed: posed.place(local, pose) })),
    );
    if (answers[0] !== answers[1]) {
      this.differences.push(
        `${what} at ${JSON.stringify(pose)}: ${answers[1]} instead of ${answers[0]}`,
      );
    }
  }
}

function randomPose(random: Random): LatticePose {
  return {
    x: between(random, -12, 12) * (random() < 0.8 ? 20 : 10),
    z: between(random, -12, 12) * (random() < 0.8 ? 20 : 10),
    yPlates: between(random, -2, 5),
    rot: between(random, 0, QUARTER_TURNS - 1),
  };
}

describe("the brick-layout volume index against the TypeScript volume index", () => {
  it(
    "finds the same first overlaps, overlapping and placed parts, footprints near a window, resting owners and standing verdicts over random worlds of boxed models",
    async () => {
      const kernel = await layoutKernelOf(
        new WebAssembly.Module(await engineModuleBytes("layout")),
      );
      const differences: string[] = [];
      let hits = 0;
      let resting = 0;
      let turnedByTrack = 0;
      let partPairs = 0;
      let placedParts = 0;
      let nearFootprints = 0;
      for (const seed of SEEDS) {
        const random = seeded(seed);
        const models = Array.from({ length: MODELS }, () => boxesModel(random));
        const twins = new Twins(
          new TsBodyIndex(BARE_MATING),
          new KernelBodyIndex(kernel, BARE_MATING),
        );
        const bodies = models.map(bareBody);
        const placed = new Map<number, { local: CellVolumes; pose: LatticePose }>();
        let nextOwner = 1;
        for (let step = 0; step < STEPS; step++) {
          const roll = random();
          const owners = [...placed.keys()];
          if (roll < 0.4 || owners.length === 0) {
            const model = between(random, 0, models.length - 1);
            const local = models[model] ?? models[0];
            const body = bodies[model] ?? bodies[0];
            if (!local || !body) throw new Error("no boxed model to place");
            const pose = randomPose(random);
            const owner = nextOwner++;
            twins.each((index) => index.add(owner, body, pose, `boxes ${model}`));
            placed.set(owner, { local, pose });
            continue;
          }
          if (roll < 0.5) {
            const owner = pick(random, owners);
            twins.each((index) => index.remove(owner));
            placed.delete(owner);
            continue;
          }
          if (roll < 0.505) {
            twins.each((index) => index.clear());
            placed.clear();
            continue;
          }
          const local = pick(random, models);
          const pose = randomPose(random);
          const moving = random() < 0.3 ? pick(random, owners) : NO_PLACEMENT;
          const withheld = new Set(owners.filter(() => random() < 0.1));
          twins.each((index) => index.withhold(withheld));
          const hints = Int32Array.from({ length: 4 }, () => between(random, -1, local.count));
          twins.query(
            "firstOverlapAtHints",
            (index, held) => {
              const out = freshHit();
              const at = index.firstOverlapAtHints(held, hints, moving, out);
              if (at !== NO_OVERLAP) hits += 1 / 2;
              return { at, out };
            },
            local,
            pose,
          );
          const heldCell = between(random, 0, local.count - 1);
          const target = pick(random, owners);
          twins.query(
            "cell scans",
            (index, held) => {
              const posed = held.posed;
              const cellX = posed.cellX[heldCell] ?? 0;
              const cellZ = posed.cellZ[heldCell] ?? 0;
              const first = freshHit();
              const found = index.firstOverlapAt(held, cellX, cellZ, heldCell, moving, first);
              if (found) hits += 1 / 2;
              return found ? { found, first } : { found };
            },
            local,
            pose,
          );
          twins.query(
            "part scans",
            (index, held) => {
              const posed = held.posed;
              const cellX = posed.cellX[heldCell] ?? 0;
              const cellZ = posed.cellZ[heldCell] ?? 0;
              const asked: number[] = [];
              const ignore = (owner: number): boolean => {
                asked.push(owner);
                return owner === moving || owner % 3 === 0;
              };
              const pairs: number[] = [];
              index.overlappingParts(held, cellX, cellZ, heldCell, ignore, {
                add: (owner, heldInstance, placedInstance) =>
                  pairs.push(owner, heldInstance, placedInstance),
              });
              const parts: number[] = [];
              index.placedPartsAt(cellX, cellZ, heldCell, ignore, {
                part: (owner, placedInstance) => parts.push(owner, placedInstance),
              });
              partPairs += pairs.length / 3 / 2;
              placedParts += parts.length / 2 / 2;
              return { asked, pairs, parts };
            },
            local,
            pose,
          );
          const windowX0 = between(random, -14, 10);
          const windowZ0 = between(random, -14, 10);
          const windowX1 = windowX0 + between(random, -1, 12);
          const windowZ1 = windowZ0 + between(random, -1, 12);
          twins.query(
            "footprintsMeeting",
            (index) => {
              const near = new NearFootprints();
              index.footprintsMeeting(
                windowX0,
                windowZ0,
                windowX1,
                windowZ1,
                (owner) => owner === moving || withheld.has(owner),
                near,
              );
              nearFootprints += near.count / 2;
              return [
                near.cellX0.subarray(0, near.count),
                near.cellZ0.subarray(0, near.count),
                near.cellX1.subarray(0, near.count),
                near.cellZ1.subarray(0, near.count),
              ].map((column) => Array.from(column));
            },
            local,
            pose,
          );
          twins.query(
            "restingOn",
            (index, held) => {
              const under = index.restingOn(held, moving);
              resting += under.length / 2;
              return under;
            },
            local,
            pose,
          );
          const standing = placed.get(target);
          if (standing) {
            const table = between(random, -2, 6) * PLATE_LDU;
            const stride = COVER_STRIDE_LOW + (step % 2);
            const covered = (cellX: number, cellZ: number): boolean =>
              Math.abs(cellX + 2 * cellZ + seed) % stride === 0;
            twins.query(
              "standsOnTable",
              (index, held) => index.standsOnTable(held, target, table, BARE_TABLE),
              standing.local,
              standing.pose,
            );
            twins.query(
              "standsOnTable over laid track",
              (index, held) => {
                const over = index.standsOnTable(held, target, table, covered);
                if (!over && index.standsOnTable(held, target, table, BARE_TABLE)) {
                  turnedByTrack += 1 / 2;
                }
                return over;
              },
              standing.local,
              standing.pose,
            );
          }
        }
        differences.push(...twins.differences.map((difference) => `seed ${seed}: ${difference}`));
      }
      expect(differences.slice(0, DIFFERENCES_SHOWN)).toEqual([]);
      expect(hits).toBeGreaterThan(MIN_HITS);
      expect(resting).toBeGreaterThan(MIN_RESTING);
      expect(turnedByTrack).toBeGreaterThan(MIN_TURNED_BY_TRACK);
      expect(partPairs).toBeGreaterThan(MIN_PART_PAIRS);
      expect(placedParts).toBeGreaterThan(MIN_PLACED_PARTS);
      expect(nearFootprints).toBeGreaterThan(MIN_NEAR_FOOTPRINTS);
    },
    TIMEOUT_MS,
  );
});
