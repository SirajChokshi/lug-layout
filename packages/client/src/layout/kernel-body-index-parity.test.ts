import {
  NearFootprints,
  type CellVolumes,
  type LatticePose,
  type OverlapHit,
  type PairExcuse,
} from "@brr/domain";
import { PLATE_LDU } from "@brr/math";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { describe, expect, it } from "vitest";
import {
  TsBodyIndex,
  type HeldCells,
  type IBodyIndex,
  type ZoneCovers,
} from "../connect/body-index.ts";
import { KernelBodyIndex } from "../connect/kernel-body-index.ts";
import { PosedCells } from "../connect/posed-cells.ts";
import { cellVolumes } from "./boxed-volumes.test-support.ts";
import { between, pick, seeded, type Random } from "./kernel-parity.test-support.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

const SEEDS = [41, 42, 43, 44, 45, 46] as const;
const STEPS = 400;
const MODELS = 14;
const MAX_BOXES = 6;
const QUARTER_TURNS = 4;
const DIFFERENCES_SHOWN = 5;
const MIN_HITS = 600;
const MIN_DEFERRED = 300;
const MIN_EXCUSED = 150;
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

class Zones implements ZoneCovers {
  readonly deferred: number[] = [];

  constructor(private readonly rects: Int32Array) {}

  covers(owner: number, cellX: number, cellZ: number): boolean {
    for (let at = 0; at < this.rects.length; at += 5) {
      if (
        this.rects[at] === owner &&
        cellX >= (this.rects[at + 1] ?? 0) &&
        cellX < (this.rects[at + 3] ?? 0) &&
        cellZ >= (this.rects[at + 2] ?? 0) &&
        cellZ < (this.rects[at + 4] ?? 0)
      ) {
        return true;
      }
    }
    return false;
  }

  exempts(owner: number, cellX: number, cellZ: number, heldCell: number): boolean {
    if (!this.covers(owner, cellX, cellZ)) return false;
    this.defer(owner, cellX, cellZ, heldCell);
    return true;
  }

  coverRects(): Int32Array {
    return this.rects;
  }

  defer(owner: number, cellX: number, cellZ: number, heldCell: number): void {
    for (let at = 0; at < this.deferred.length; at += 4) {
      if (
        this.deferred[at] === owner &&
        this.deferred[at + 1] === cellX &&
        this.deferred[at + 2] === cellZ
      ) {
        return;
      }
    }
    this.deferred.push(owner, cellX, cellZ, heldCell);
  }
}

class Excuse implements PairExcuse {
  readonly calls: string[] = [];

  excuses(
    owner: number,
    heldInstance: number,
    placedInstance: number,
    region: Float64Array,
  ): boolean {
    this.calls.push([owner, heldInstance, placedInstance, ...region].join(","));
    return (
      (owner +
        heldInstance * 3 +
        placedInstance * 5 +
        Math.round((region[4] ?? 0) - (region[1] ?? 0))) %
        3 ===
      0
    );
  }
}

interface Side {
  readonly index: IBodyIndex;
  readonly posed: PosedCells;
}

class Twins {
  readonly differences: string[] = [];
  hits = 0;
  deferred = 0;
  excused = 0;
  resting = 0;
  private readonly sides: readonly [Side, Side];

  constructor(oracle: IBodyIndex, kernel: IBodyIndex) {
    this.sides = [
      { index: oracle, posed: new PosedCells(0) },
      { index: kernel, posed: new PosedCells(0) },
    ];
  }

  oracleHit(local: CellVolumes, pose: LatticePose, moving: number): OverlapHit | null {
    const [oracle] = this.sides;
    const out = freshHit();
    const held = { local, pose, posed: oracle.posed.place(local, pose) };
    const none = new Zones(new Int32Array(0));
    const at = oracle.index.firstOverlapFrom(
      held,
      { moving, withheld: new Set(), zones: none },
      out,
    );
    return at === NO_OVERLAP ? null : out;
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

function randomRects(random: Random, owners: ReadonlyArray<number>): Int32Array {
  const rects: number[] = [];
  for (let r = 0; r < between(random, 0, 4) && owners.length > 0; r++) {
    const x0 = between(random, -10, 8);
    const z0 = between(random, -10, 8);
    rects.push(
      pick(random, owners),
      x0,
      z0,
      x0 + between(random, 1, 6),
      z0 + between(random, 1, 6),
    );
  }
  return Int32Array.from(rects);
}

describe("the brick-layout volume index against the TypeScript volume index", () => {
  it(
    "finds the same first overlaps, deferrals, collected owners, excused pairs, overlapping and placed parts, footprints near a window, resting owners and standing verdicts over random worlds of boxed models",
    async () => {
      const kernel = await layoutKernelOf(
        new WebAssembly.Module(await engineModuleBytes("layout")),
      );
      const differences: string[] = [];
      let hits = 0;
      let deferred = 0;
      let excused = 0;
      let resting = 0;
      let turnedByTrack = 0;
      let partPairs = 0;
      let placedParts = 0;
      let nearFootprints = 0;
      for (const seed of SEEDS) {
        const random = seeded(seed);
        const models = Array.from({ length: MODELS }, () => boxesModel(random));
        const twins = new Twins(new TsBodyIndex(), new KernelBodyIndex(kernel));
        const placed = new Map<number, { local: CellVolumes; pose: LatticePose }>();
        let nextOwner = 1;
        for (let step = 0; step < STEPS; step++) {
          const roll = random();
          const owners = [...placed.keys()];
          if (roll < 0.4 || owners.length === 0) {
            const local = pick(random, models);
            const pose = randomPose(random);
            const owner = nextOwner++;
            twins.each((index) => index.add(owner, local, pose));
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
          const seen = twins.oracleHit(local, pose, moving);
          const rects = Int32Array.from([
            ...randomRects(random, owners),
            ...(seen && random() < 0.7
              ? [
                  seen.owner,
                  seen.cellX - between(random, 0, 2),
                  seen.cellZ - between(random, 0, 2),
                  seen.cellX + between(random, 1, 3),
                  seen.cellZ + between(random, 1, 3),
                ]
              : []),
          ]);
          const hints = Int32Array.from({ length: 4 }, () => between(random, -1, local.count));
          twins.query(
            "firstOverlapFrom",
            (index, held) => {
              const zones = new Zones(rects);
              const out = freshHit();
              const at = index.firstOverlapFrom(held, { moving, withheld, zones }, out);
              if (at !== NO_OVERLAP) hits++;
              deferred += zones.deferred.length / 8;
              return { at, out, deferred: zones.deferred };
            },
            local,
            pose,
          );
          twins.query(
            "firstOverlapAtHints",
            (index, held) => {
              const zones = new Zones(rects);
              const out = freshHit();
              const at = index.firstOverlapAtHints(held, hints, { moving, withheld, zones }, out);
              return { at, out, deferred: zones.deferred };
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
              const collected: number[] = [];
              const first = freshHit();
              const found = index.firstOverlapAt(
                held,
                cellX,
                cellZ,
                heldCell,
                (owner) => {
                  collected.push(owner);
                  return owner % 2 === 0;
                },
                first,
              );
              const excuse = new Excuse();
              const one = freshHit();
              const unexcused = index.firstUnexcusedOverlap(
                held,
                cellX,
                cellZ,
                heldCell,
                target,
                excuse,
                one,
              );
              const except = freshHit();
              const unexcusedExcept = index.firstUnexcusedOverlapExcept(
                held,
                cellX,
                cellZ,
                heldCell,
                (owner) => owner === moving,
                excuse,
                except,
              );
              excused += excuse.calls.length / 2;
              return {
                found,
                first,
                collected,
                unexcused,
                one,
                unexcusedExcept,
                except,
                calls: excuse.calls,
              };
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
      expect(deferred).toBeGreaterThan(MIN_DEFERRED);
      expect(excused).toBeGreaterThan(MIN_EXCUSED);
      expect(resting).toBeGreaterThan(MIN_RESTING);
      expect(turnedByTrack).toBeGreaterThan(MIN_TURNED_BY_TRACK);
      expect(partPairs).toBeGreaterThan(MIN_PART_PAIRS);
      expect(placedParts).toBeGreaterThan(MIN_PLACED_PARTS);
      expect(nearFootprints).toBeGreaterThan(MIN_NEAR_FOOTPRINTS);
    },
    TIMEOUT_MS,
  );
});
