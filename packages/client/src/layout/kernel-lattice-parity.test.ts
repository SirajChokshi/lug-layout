import {
  CandidatePoses,
  KernelLatticeStudFinder,
  LatticeStudFinder,
  MateReport,
  ProposalProgress,
  SnapMating,
  SnapShapes,
  type LatticePose,
  type ModelConnectors,
  type PlacementNamingFinder,
  type SnapWindow,
} from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { describe, expect, it } from "vitest";
import {
  QUARTER_TURNS,
  type Random,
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
import { StudFinder } from "../connect/stud-finder.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

const SEEDS = [1, 2, 3, 4, 5, 6] as const;
const STEPS = 600;
const BUILT_MODELS = 14;
const QUERIES_PER_STEP = 12;
const PARITY_TIMEOUT_MS = 240_000;
const MIN_ENGAGED_ROWS = 4_000;
const DIFFERENCES_SHOWN = 5;
const MIN_STACKED_ROWS = 1_000;
const SWITCH_SEEDS = [21, 22, 23, 24] as const;
const SWITCH_STEPS = 300;
const SWITCH_MIN_ENGAGED_ROWS = 1_000;

interface Placed {
  readonly model: ModelConnectors;
  readonly pose: LatticePose;
}

class Twins {
  private readonly report = new MateReport();
  private readonly candidates = new CandidatePoses();
  private readonly progress = new ProposalProgress();
  engagedRows = 0;
  stackedRows = 0;
  readonly differences: string[] = [];

  constructor(
    readonly oracle: PlacementNamingFinder,
    readonly kernel: PlacementNamingFinder,
  ) {}

  insert(model: ModelConnectors, pose: LatticePose, owner: number): void {
    this.oracle.insert(model, pose, owner);
    this.kernel.insert(model, pose, owner);
    this.oracle.placedChanged();
    this.kernel.placedChanged();
  }

  remove(model: ModelConnectors, pose: LatticePose, owner: number): void {
    this.oracle.remove(model, pose, owner);
    this.kernel.remove(model, pose, owner);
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

  query(model: ModelConnectors, pose: LatticePose, stacked: ReadonlySet<number>): void {
    this.compare("count", pose, this.oracle.count(model, pose), this.kernel.count(model, pose));
    const rows = this.matesOf(this.oracle, model, pose);
    this.compare("mates", pose, rows, this.matesOf(this.kernel, model, pose));
    this.engagedRows += rows.length;
    for (const row of rows) if (stacked.has(row[7] ?? -1)) this.stackedRows++;
  }

  propose(model: ModelConnectors, window: SnapWindow): void {
    this.compare(
      "propose",
      window,
      this.proposalsOf(this.oracle, model, window),
      this.proposalsOf(this.kernel, model, window),
    );
  }

  private compare(what: string, at: LatticePose, oracle: unknown, kernel: unknown): void {
    const expected = JSON.stringify(oracle);
    const found = JSON.stringify(kernel);
    if (expected !== found) {
      this.differences.push(`${what} at ${JSON.stringify(at)}: ${found} instead of ${expected}`);
    }
  }

  private matesOf(finder: PlacementNamingFinder, model: ModelConnectors, pose: LatticePose) {
    this.report.clear();
    finder.mates(model, pose, this.report);
    return mateRows(this.report);
  }

  private proposalsOf(finder: PlacementNamingFinder, model: ModelConnectors, window: SnapWindow) {
    this.candidates.clear();
    this.progress.restart();
    finder.proposeOnLattice(model, window, this.candidates, this.progress, Number.MAX_SAFE_INTEGER);
    return proposed(this.candidates);
  }
}

function stackedOwners(placed: ReadonlyMap<number, Placed>): Set<number> {
  const byPose = new Map<string, number[]>();
  for (const [owner, { pose }] of placed) {
    const key = `${pose.x},${pose.z},${pose.yPlates},${pose.rot}`;
    byPose.set(key, [...(byPose.get(key) ?? []), owner]);
  }
  return new Set([...byPose.values()].filter((owners) => owners.length > 1).flat());
}

class Edits {
  private readonly placed = new Map<number, Placed>();
  private nextOwner = 1;

  constructor(
    private readonly random: Random,
    public twins: Twins,
    private readonly models: ReadonlyArray<ModelConnectors>,
  ) {}

  reopenInto(finder: PlacementNamingFinder): void {
    for (const [owner, { model, pose }] of this.placed) finder.insert(model, pose, owner);
  }

  step(): void {
    const { random, twins, models, placed } = this;
    const roll = random();
    const owners = [...placed.keys()];
    if (roll < 0.4 || owners.length === 0) {
      const reused = owners.length > 0 && random() < 0.25;
      const pose = reused
        ? (placed.get(pick(random, owners))?.pose ?? freshPose(random))
        : freshPose(random);
      const model = pick(random, models);
      twins.insert(model, pose, this.nextOwner);
      placed.set(this.nextOwner++, { model, pose });
    } else if (roll < 0.55) {
      const owner = pick(random, owners);
      const gone = placed.get(owner);
      if (gone) twins.remove(gone.model, gone.pose, owner);
      placed.delete(owner);
    } else if (roll < 0.56) {
      twins.clear();
      placed.clear();
    } else if (roll < 0.58) {
      twins.pin(new Set(Array.from({ length: between(random, 0, 4) }, () => pick(random, models))));
    } else {
      const stackedNow = stackedOwners(placed);
      for (let q = 0; q < QUERIES_PER_STEP; q++) {
        const around = placed.get(pick(random, owners))?.pose ?? freshPose(random);
        twins.query(pick(random, models), nearby(random, around), stackedNow);
      }
      twins.propose(pick(random, models), this.window());
    }
  }

  window(): SnapWindow {
    const { random, placed } = this;
    const owners = [...placed.keys()];
    const around = placed.get(pick(random, owners))?.pose ?? freshPose(random);
    return {
      ...nearby(random, around),
      cells: between(random, 0, 2),
      plates: between(random, 0, 3),
      turns: between(random, 1, QUARTER_TURNS),
    };
  }
}

describe("the brick-layout stud lattice against the TypeScript lattice finder", () => {
  it(
    "counts, names the same mates and owners, and proposes the same poses over random edits of official parts and models built from them",
    async () => {
      const kernel = await layoutKernelOf(
        new WebAssembly.Module(await engineModuleBytes("layout")),
      );
      let engaged = 0;
      let stacked = 0;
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
          new LatticeStudFinder(mating),
          new KernelLatticeStudFinder(kernel, mating),
        );
        const edits = new Edits(random, twins, models);
        for (let step = 0; step < STEPS; step++) edits.step();
        engaged += twins.engagedRows;
        stacked += twins.stackedRows;
        differences.push(...twins.differences.map((difference) => `seed ${seed}: ${difference}`));
      }
      expect(differences.slice(0, DIFFERENCES_SHOWN)).toEqual([]);
      expect(engaged).toBeGreaterThan(MIN_ENGAGED_ROWS);
      expect(stacked).toBeGreaterThan(MIN_STACKED_ROWS);
    },
    PARITY_TIMEOUT_MS,
  );
  it(
    "switches a StudFinder with models placed and pinned to the layout module halfway through random edits, replaying what it holds, and answers as the TypeScript lattice before and as one reopened from what is placed after",
    async () => {
      const kernel = await layoutKernelOf(
        new WebAssembly.Module(await engineModuleBytes("layout")),
      );
      const differences: string[] = [];
      let afterRows = 0;
      for (const seed of SWITCH_SEEDS) {
        const random = seeded(seed);
        const shapes = new SnapShapes();
        const mating = new SnapMating(shapes);
        const tables = await officialTables(shapes);
        const models = [
          ...tables.map((table) => singleModel(table, mating)),
          ...Array.from({ length: BUILT_MODELS }, () => builtModel(random, tables, mating)),
        ];
        const switching = new StudFinder(mating);
        const before = new Twins(new LatticeStudFinder(mating), switching);
        const edits = new Edits(random, before, models);
        for (let step = 0; step < SWITCH_STEPS; step++) edits.step();
        const reopened = new LatticeStudFinder(mating);
        edits.reopenInto(reopened);
        switching.useKernel(kernel);
        if (!switching.onKernel) differences.push(`seed ${seed}: the finder stayed on TypeScript`);
        const after = new Twins(reopened, switching);
        edits.twins = after;
        for (let step = 0; step < SWITCH_STEPS; step++) edits.step();
        for (const [half, twins] of [
          ["before", before],
          ["after", after],
        ] as const) {
          differences.push(
            ...twins.differences.map((difference) => `seed ${seed}, ${half}: ${difference}`),
          );
        }
        afterRows += after.engagedRows;
      }
      expect(differences.slice(0, DIFFERENCES_SHOWN)).toEqual([]);
      expect(afterRows).toBeGreaterThan(SWITCH_MIN_ENGAGED_ROWS);
    },
    PARITY_TIMEOUT_MS,
  );
});
