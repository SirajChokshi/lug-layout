import {
  CandidatePoses,
  ENGAGEMENT_FLOATS,
  KernelSparseConnectorFinder,
  MateReport,
  ProposalProgress,
  REGION_FLOATS,
  REGION_MAX_X,
  REGION_MAX_Y,
  REGION_MAX_Z,
  REGION_MIN_X,
  REGION_MIN_Y,
  REGION_MIN_Z,
  SnapMating,
  SnapShapes,
  SparseConnectorFinder,
  type LatticePose,
  type ModelConnectors,
  type PartNamingFinder,
  type SnapWindow,
} from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { describe, expect, it } from "vitest";
import {
  QUARTER_TURNS,
  between,
  builtModel,
  freshPose,
  mateRows,
  nearby,
  officialTables,
  pick,
  proposed,
  seeded,
  singleModel,
} from "./kernel-parity.test-support.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

const SEEDS = [11, 12, 13, 14, 15, 16] as const;
const STEPS = 500;
const BUILT_MODELS = 14;
const QUERIES_PER_STEP = 10;
const PARITY_TIMEOUT_MS = 300_000;
const MIN_ENGAGED_ROWS = 2_000;
const MIN_JOINS = 50;
const MIN_PAUSES = 200;
const DIFFERENCES_SHOWN = 5;
const SLOT_BUDGETS = [1, 3, 17] as const;
const NO_BUDGET = Number.MAX_SAFE_INTEGER;
const SUBSET_REACH_SIXTEENTHS = 2_000;
const MIN_SUBSET_QUERIES = 300;
const SIXTEENTHS_PER_LDU = 16;
const PLATE_SIXTEENTHS = 128;

function aroundPose(pose: LatticePose, reach: number): Float64Array {
  const region = new Float64Array(REGION_FLOATS);
  region[REGION_MIN_X] = pose.x * SIXTEENTHS_PER_LDU - reach;
  region[REGION_MAX_X] = pose.x * SIXTEENTHS_PER_LDU + reach;
  region[REGION_MIN_Y] = pose.yPlates * PLATE_SIXTEENTHS - reach;
  region[REGION_MAX_Y] = pose.yPlates * PLATE_SIXTEENTHS + reach;
  region[REGION_MIN_Z] = pose.z * SIXTEENTHS_PER_LDU - reach;
  region[REGION_MAX_Z] = pose.z * SIXTEENTHS_PER_LDU + reach;
  return region;
}

interface Placed {
  readonly model: ModelConnectors;
  readonly pose: LatticePose;
}

function engagements(report: MateReport): number[] {
  return Array.from(report.engagement.subarray(0, report.count * ENGAGEMENT_FLOATS));
}

class Twins {
  private readonly report = new MateReport();
  private readonly candidates = new CandidatePoses();
  private readonly progress = new ProposalProgress();
  engagedRows = 0;
  joins = 0;
  pauses = 0;
  readonly differences: string[] = [];

  constructor(
    readonly oracle: PartNamingFinder,
    readonly kernel: PartNamingFinder,
  ) {}

  insert(model: ModelConnectors, pose: LatticePose, owner: number): void {
    this.oracle.insert(model, pose, owner);
    this.kernel.insert(model, pose, owner);
  }

  remove(model: ModelConnectors, pose: LatticePose, owner: number): void {
    this.oracle.remove(model, pose, owner);
    this.kernel.remove(model, pose, owner);
  }

  changed(): void {
    this.oracle.placedChanged();
    this.kernel.placedChanged();
  }

  clear(): void {
    this.oracle.clear();
    this.kernel.clear();
  }

  pin(models: ReadonlySet<ModelConnectors>): void {
    this.oracle.pinModels(models);
    this.kernel.pinModels(models);
  }

  query(model: ModelConnectors, pose: LatticePose, stranger: readonly [number, number]): void {
    this.compare("count", pose, this.oracle.count(model, pose), this.kernel.count(model, pose));
    const rows = this.matesOf(this.oracle, model, pose);
    this.compare("mates", pose, rows, this.matesOf(this.kernel, model, pose));
    this.engagedRows += rows.rows.length;
    const asked = new Set<string>();
    for (const row of [...rows.rows, [0, 0, 0, 0, 0, 0, 0, stranger[0], 0, stranger[1]]]) {
      const instance = row[8] ?? 0;
      const partner = row[7] ?? 0;
      const partnerInstance = row[9] ?? 0;
      const key = `${instance} ${partner} ${partnerInstance}`;
      if (asked.has(key)) continue;
      asked.add(key);
      const joined = this.oracle.joinsPart(model, pose, instance, partner, partnerInstance);
      if (joined) this.joins++;
      this.compare(
        `joinsPart ${key}`,
        pose,
        joined,
        this.kernel.joinsPart(model, pose, instance, partner, partnerInstance),
      );
    }
  }

  propose(model: ModelConnectors, window: SnapWindow, budget: number): void {
    this.compare(
      "propose",
      window,
      this.wholeOf(this.oracle, model, window),
      this.wholeOf(this.kernel, model, window),
    );
    this.compare(
      `proposeOnLattice in slots of ${budget}`,
      window,
      this.walkOf(this.oracle, model, window, budget),
      this.walkOf(this.kernel, model, window, budget),
    );
  }

  private compare(what: string, at: LatticePose, oracle: unknown, kernel: unknown): void {
    const expected = JSON.stringify(oracle);
    const found = JSON.stringify(kernel);
    if (expected !== found) {
      this.differences.push(`${what} at ${JSON.stringify(at)}: ${found} instead of ${expected}`);
    }
  }

  private matesOf(finder: PartNamingFinder, model: ModelConnectors, pose: LatticePose) {
    this.report.clear();
    finder.mates(model, pose, this.report);
    return { rows: mateRows(this.report), engaged: engagements(this.report) };
  }

  private wholeOf(finder: PartNamingFinder, model: ModelConnectors, window: SnapWindow) {
    this.candidates.clear();
    finder.propose(model, window, this.candidates);
    return proposed(this.candidates);
  }

  private walkOf(
    finder: PartNamingFinder,
    model: ModelConnectors,
    window: SnapWindow,
    budget: number,
  ) {
    this.candidates.clear();
    this.progress.restart();
    const slices: number[][] = [];
    while (!finder.proposeOnLattice(model, window, this.candidates, this.progress, budget)) {
      slices.push([this.progress.turn, this.progress.cell, this.candidates.count]);
      if (finder === this.oracle) this.pauses++;
    }
    return { poses: proposed(this.candidates), slices };
  }
}

describe("the brick-layout sparse finder against the TypeScript sparse connector finder", () => {
  it(
    "counts, reports the same mates and engagements, joins the same parts and proposes the same poses, whole or in slices, over random edits of official parts and models built from them and transient subsets of them",
    async () => {
      const kernel = await layoutKernelOf(
        new WebAssembly.Module(await engineModuleBytes("layout")),
      );
      let engaged = 0;
      let joins = 0;
      let pauses = 0;
      let subsetQueries = 0;
      const differences: string[] = [];
      for (const seed of SEEDS) {
        const random = seeded(seed);
        const shapes = new SnapShapes();
        const mating = new SnapMating(shapes);
        const tables = await officialTables(shapes);
        const models = [
          ...tables.map((table) => singleModel(table, mating)),
          ...Array.from({ length: BUILT_MODELS }, () => builtModel(random, tables, mating)),
        ];
        const twins = new Twins(
          new SparseConnectorFinder(mating),
          new KernelSparseConnectorFinder(kernel, mating),
        );
        const placed = new Map<number, Placed>();
        let nextOwner = 1;
        for (let step = 0; step < STEPS; step++) {
          const roll = random();
          const owners = [...placed.keys()];
          if (roll < 0.4 || owners.length === 0) {
            const reused = owners.length > 0 && random() < 0.25;
            const pose = reused
              ? (placed.get(pick(random, owners))?.pose ?? freshPose(random))
              : freshPose(random);
            const model = pick(random, models);
            twins.insert(model, pose, nextOwner);
            placed.set(nextOwner++, { model, pose });
            if (random() < 0.5) twins.changed();
          } else if (roll < 0.52) {
            const owner = pick(random, owners);
            const gone = placed.get(owner);
            if (gone) twins.remove(gone.model, gone.pose, owner);
            placed.delete(owner);
          } else if (roll < 0.53) {
            twins.clear();
            placed.clear();
          } else if (roll < 0.56) {
            twins.pin(
              new Set(Array.from({ length: between(random, 0, 4) }, () => pick(random, models))),
            );
          } else {
            for (let q = 0; q < QUERIES_PER_STEP; q++) {
              const owner = pick(random, owners);
              const around = placed.get(owner)?.pose ?? freshPose(random);
              const whole = pick(random, models);
              const pose = nearby(random, around);
              const subset = random() < 0.3;
              const model = subset
                ? whole.reaching(
                    mating.shapes,
                    pose,
                    aroundPose(pose, between(random, 0, SUBSET_REACH_SIXTEENTHS)),
                  )
                : whole;
              if (subset && model.transient) subsetQueries++;
              twins.query(model, pose, [owner, between(random, 0, 4)]);
            }
            const around = placed.get(pick(random, owners))?.pose ?? freshPose(random);
            twins.propose(
              pick(random, models),
              {
                ...nearby(random, around),
                cells: between(random, 0, 2),
                plates: between(random, 0, 3),
                turns: between(random, 1, QUARTER_TURNS),
              },
              random() < 0.2 ? NO_BUDGET : pick(random, SLOT_BUDGETS),
            );
          }
        }
        engaged += twins.engagedRows;
        joins += twins.joins;
        pauses += twins.pauses;
        differences.push(...twins.differences.map((difference) => `seed ${seed}: ${difference}`));
      }
      expect(differences.slice(0, DIFFERENCES_SHOWN)).toEqual([]);
      expect(engaged).toBeGreaterThan(MIN_ENGAGED_ROWS);
      expect(joins).toBeGreaterThan(MIN_JOINS);
      expect(pauses).toBeGreaterThan(MIN_PAUSES);
      expect(subsetQueries).toBeGreaterThan(MIN_SUBSET_QUERIES);
    },
    PARITY_TIMEOUT_MS,
  );
});
