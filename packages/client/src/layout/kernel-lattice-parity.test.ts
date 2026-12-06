import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import {
  CandidatePoses,
  ConnectorTable,
  KernelLatticeStudFinder,
  LatticeStudFinder,
  LayoutKernel,
  MateReport,
  ModelConnectors,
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
  type LatticePose,
  type PlacementNamingFinder,
  type SnapWindow,
} from "@brr/domain";
import { Container } from "inversify";
import { describe, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { StudFinder } from "../connect/stud-finder.ts";
import { layoutExportsOf, layoutKernelOf } from "./layout-kernel-instance.ts";

const OFFICIAL_PARTS = [
  "ldraw:3001",
  "ldraw:3020",
  "ldraw:3021",
  "ldraw:3958",
  "ldraw:3795",
  "ldraw:3700",
  "ldraw:3701",
  "ldraw:32000",
  "ldraw:87079",
  "ldraw:6141",
  "ldraw:3747a",
  "ldraw:4282",
  "ldraw:3040b",
  "ldraw:15068",
  "ldraw:15535",
  "ldraw:2453",
  "ldraw:6215",
  "ldraw:4079",
  "ldraw:92438",
  "ldraw:69958",
] as const;
const SEEDS = [1, 2, 3, 4, 5, 6] as const;
const STEPS = 600;
const BUILT_MODELS = 14;
const MAX_INSTANCES = 5;
const HALF_STUD_LDU = 10;
const OFF_PHASE_LDU = 4;
const PLATE_LDU = 8;
const SPREAD_HALF_STUDS = 6;
const QUERY_REACH_STUDS = 4;
const STUD_LDU = 20;
const STACKING_PLATES = [-3, -1, 1, 3] as const;
const QUERY_REACH_PLATES = 4;
const QUERIES_PER_STEP = 12;
const QUARTER_TURNS = 4;
const PARITY_TIMEOUT_MS = 240_000;
const MIN_ENGAGED_ROWS = 4_000;
const DIFFERENCES_SHOWN = 5;
const MIN_STACKED_ROWS = 1_000;
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0] as const;
const SWITCH_SEEDS = [21, 22, 23, 24] as const;
const SWITCH_STEPS = 300;
const SWITCH_MIN_ENGAGED_ROWS = 1_000;
const TRANSIENT_WARMUP = 1_000;
const TRANSIENT_SUBSETS = 20_000;
const WINDOW_STEPS = 5;
const WINDOW_SIXTEENTHS = 640;
const PLATE_EDGE_SIXTEENTHS = -960;
const STEP_SIXTEENTHS = 320;
const ANY_HEIGHT_SIXTEENTHS = 1 << 20;
const PAST_REACH_LDU = 134_217_740;
const BRICK_ON_PLATE_MATES = 8;
const BRICK_ON_PLATE_PLATES = 3;

type Random = () => number;

function seeded(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

function between(random: Random, low: number, high: number): number {
  return low + Math.floor(random() * (high - low + 1));
}

function pick<T>(random: Random, items: ReadonlyArray<T>): T {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error("picked from an empty list");
  return item;
}

async function officialTables(shapes: SnapShapes): Promise<ConnectorTable[]> {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  const loader = container.get(PART_BUNDLE_LOADER);
  return Promise.all(
    OFFICIAL_PARTS.map(async (part) => {
      const connectors = await loader.loadPartConnectors("standard", part);
      if (!connectors) throw new Error(`the bundle ships no connectors for ${part}`);
      return ConnectorTable.fromColumns(connectors, shapes, part);
    }),
  );
}

function turnMatrix(turn: number, flipped: boolean): number[] {
  const cos = [1, 0, -1, 0][turn] ?? 1;
  const sin = [0, 1, 0, -1][turn] ?? 0;
  const flip = flipped ? -1 : 1;
  return [cos, 0, sin * flip, 0, 0, flip, 0, 0, -sin, 0, cos * flip, 0];
}

function translationStep(random: Random): number {
  return random() < 0.1 ? OFF_PHASE_LDU : HALF_STUD_LDU;
}

function builtModel(random: Random, tables: ConnectorTable[], mating: SnapMating): ModelConnectors {
  const count = between(random, 2, MAX_INSTANCES);
  const partIndex: number[] = [];
  const matrices: number[] = [];
  for (let i = 0; i < count; i++) {
    partIndex.push(between(random, 0, tables.length - 1));
    const matrix = turnMatrix(between(random, 0, QUARTER_TURNS - 1), random() < 0.15);
    matrix[3] = translationStep(random) * between(random, -SPREAD_HALF_STUDS, SPREAD_HALF_STUDS);
    matrix[7] = PLATE_LDU * between(random, -3, 3);
    matrix[11] = translationStep(random) * between(random, -SPREAD_HALF_STUDS, SPREAD_HALF_STUDS);
    matrices.push(...matrix);
  }
  return ModelConnectors.fromParts(
    tables,
    { count, partIndex, matrices: Float64Array.from(matrices) },
    mating,
  );
}

function officialTable(tables: ReadonlyArray<ConnectorTable>, part: string): ConnectorTable {
  const table = tables[OFFICIAL_PARTS.findIndex((official) => official === part)];
  if (!table) throw new Error(`${part} is not in the official parts`);
  return table;
}

function singleModel(table: ConnectorTable, mating: SnapMating): ModelConnectors {
  return ModelConnectors.fromParts(
    [table],
    { count: 1, partIndex: [0], matrices: Float64Array.from(IDENTITY) },
    mating,
  );
}

function mateRows(report: MateReport): number[][] {
  const rows: number[][] = [];
  for (let r = 0; r < report.count; r++) {
    rows.push([
      report.connector[r] ?? 0,
      report.shape[r] ?? 0,
      report.gender[r] ?? 0,
      report.partnerShape[r] ?? 0,
      report.partnerGender[r] ?? 0,
      report.sourceMask[r] ?? 0,
      report.status[r] ?? 0,
      report.partner[r] ?? 0,
      report.instance[r] ?? 0,
      report.partnerInstance[r] ?? 0,
    ]);
  }
  return rows;
}

function proposed(out: CandidatePoses): number[][] {
  const rows: number[][] = [];
  for (let k = 0; k < out.count; k++) {
    rows.push([out.x[k] ?? 0, out.z[k] ?? 0, out.yPlates[k] ?? 0, out.rot[k] ?? 0]);
  }
  return rows;
}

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
    this.compare("reach", pose, this.oracle.reach(), this.kernel.reach());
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

function reach(random: Random): number {
  return random() < 0.8
    ? STUD_LDU * between(random, -QUERY_REACH_STUDS, QUERY_REACH_STUDS)
    : HALF_STUD_LDU * between(random, -2 * QUERY_REACH_STUDS, 2 * QUERY_REACH_STUDS);
}

function rise(random: Random): number {
  return random() < 0.7
    ? pick(random, STACKING_PLATES)
    : between(random, -QUERY_REACH_PLATES, QUERY_REACH_PLATES);
}

function nearby(random: Random, around: LatticePose): LatticePose {
  return {
    x: around.x + reach(random),
    z: around.z + reach(random),
    yPlates: around.yPlates + rise(random),
    rot: between(random, 0, QUARTER_TURNS - 1),
  };
}

function freshPose(random: Random): LatticePose {
  return {
    x: HALF_STUD_LDU * between(random, -40, 40),
    z: HALF_STUD_LDU * between(random, -40, 40),
    yPlates: between(random, -6, 6),
    rot: between(random, 0, QUARTER_TURNS - 1),
  };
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
  it(
    "counts 20,000 transient reaching() subsets as the TypeScript lattice does, through one slot of the layout module, without growing its memory",
    async () => {
      const exports = layoutExportsOf(
        await WebAssembly.instantiate(
          new WebAssembly.Module(await engineModuleBytes("layout")),
          {},
        ),
      );
      const shapes = new SnapShapes();
      const mating = new SnapMating(shapes);
      const tables = await officialTables(shapes);
      const plate = singleModel(officialTable(tables, "ldraw:3958"), mating);
      const oracle = new LatticeStudFinder(mating);
      const kernelled = new KernelLatticeStudFinder(new LayoutKernel(exports), mating);
      const base: LatticePose = { x: 0, z: 0, yPlates: 0, rot: 0 };
      const onTop: LatticePose = { x: 0, z: 0, yPlates: 1, rot: 0 };
      for (const finder of [oracle, kernelled]) {
        finder.insert(plate, base, 1);
        finder.placedChanged();
      }
      const region = new Float64Array(REGION_FLOATS);
      region[REGION_MIN_Y] = -ANY_HEIGHT_SIXTEENTHS;
      region[REGION_MAX_Y] = ANY_HEIGHT_SIXTEENTHS;
      let transient = 0;
      let mated = 0;
      let differences = 0;
      const countSubset = (k: number): void => {
        const step = k % (WINDOW_STEPS * WINDOW_STEPS);
        region[REGION_MIN_X] = PLATE_EDGE_SIXTEENTHS + (step % WINDOW_STEPS) * STEP_SIXTEENTHS;
        region[REGION_MIN_Z] =
          PLATE_EDGE_SIXTEENTHS + Math.floor(step / WINDOW_STEPS) * STEP_SIXTEENTHS;
        region[REGION_MAX_X] = (region[REGION_MIN_X] ?? 0) + WINDOW_SIXTEENTHS;
        region[REGION_MAX_Z] = (region[REGION_MIN_Z] ?? 0) + WINDOW_SIXTEENTHS;
        const subset = plate.reaching(shapes, onTop, region);
        const expected = oracle.count(subset, onTop);
        transient += Number(subset.transient);
        mated += Number(expected > 0);
        differences += Number(kernelled.count(subset, onTop) !== expected);
      };
      for (let k = 0; k < TRANSIENT_WARMUP; k++) countSubset(k);
      const warm = exports.memory.buffer.byteLength;
      for (let k = 0; k < TRANSIENT_SUBSETS; k++) countSubset(k);

      expect({
        memory: exports.memory.buffer.byteLength,
        differences,
        transient,
        mated,
      }).toEqual({
        memory: warm,
        differences: 0,
        transient: TRANSIENT_WARMUP + TRANSIENT_SUBSETS,
        mated: TRANSIENT_WARMUP + TRANSIENT_SUBSETS,
      });
    },
    PARITY_TIMEOUT_MS,
  );
  it("refuses a pose past the layout module's reach instead of answering it wrongly, where the TypeScript lattice still finds the mates", async () => {
    const kernel = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
    const shapes = new SnapShapes();
    const mating = new SnapMating(shapes);
    const tables = await officialTables(shapes);
    const plate = singleModel(officialTable(tables, "ldraw:3958"), mating);
    const brick = singleModel(officialTable(tables, "ldraw:3001"), mating);
    const placed: LatticePose = { x: PAST_REACH_LDU, z: 0, yPlates: 0, rot: 0 };
    const onTop: LatticePose = { x: PAST_REACH_LDU, z: 0, yPlates: BRICK_ON_PLATE_PLATES, rot: 0 };
    const oracle = new LatticeStudFinder(mating);
    oracle.insert(plate, placed, 1);
    oracle.placedChanged();
    const kernelled = new KernelLatticeStudFinder(kernel, mating);
    const refusal = `pose ${PAST_REACH_LDU}, 0 or its height is past the stud lattice's reach`;

    expect(oracle.count(brick, onTop)).toBe(BRICK_ON_PLATE_MATES);
    expect(() => kernelled.insert(plate, placed, 1)).toThrow(refusal);
    expect(() => kernelled.count(brick, onTop)).toThrow(refusal);
  });
});
