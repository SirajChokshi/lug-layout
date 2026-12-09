import {
  ConnectionSolver,
  KernelLatticeStudFinder,
  KernelSparseConnectorFinder,
  LAYOUT_EXPORT_NAMES,
  LayoutKernel,
  TrackEndFinder,
  type LatticePose,
  type LayoutExports,
  type MateReport,
  type NearFootprints,
  type OverlapHit,
  type OwnerFilter,
  type OwnerSkip,
  type PartOverlaps,
  type PlacedPartVisitor,
} from "@brr/domain";
import { SIXTEENTHS_PER_LDU } from "@brr/math";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { readFile, writeFile } from "node:fs/promises";
import { expect } from "vitest";
import type { Placeable } from "../edit/placeable.ts";
import {
  TsBodyIndex,
  type HeldCells,
  type IBodyIndex,
  type SearchBody,
  type TableCellCovered,
} from "../connect/body-index.ts";
import { solverFinders } from "../connect/finders.ts";
import {
  PlacementSearch,
  placementChoice,
  type PlacementBody,
} from "../connect/placement-search.ts";
import { RestFaces } from "../connect/rest-faces.ts";
import { Editor } from "../edit/editor.ts";
import { HolePins } from "../edit/hole-pins.ts";
import { importUsersBricks, startAimedEditor } from "../edit/aimed-editor.test-support.ts";
import { loadCatalogItem } from "../catalog/catalog-item.test-support.ts";
import { KernelBodyIndex } from "./kernel-body-index.ts";
import { layoutExportsOf, layoutKernelOf } from "./layout-kernel-instance.ts";

const CASES = new URL("../../../test-fixtures/excuse-cases.json", import.meta.url);
const TERRAIN = new URL("../../../import/test-data/terrain-module.ldr", import.meta.url);
export const RECORDED_SEEDS: ReadonlyArray<number> = Array.from({ length: 24 }, (_, s) => s + 1);
const PLACED_PER_WORLD = 10;
const CHECKS_PER_WORLD = 120;
const WALKS_PER_WORLD = 40;
const NEIGHBOURS: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0],
  [20, 0, 0],
  [-20, 0, 0],
  [0, 0, 20],
  [0, 0, -20],
  [10, 0, 0],
  [0, 0, 10],
  [0, 1, 0],
  [0, -1, 0],
];
const KEEP_CELL_MISS_EVERY = 2_000;
const KEEP_CELL_HITS = 600;
const KEEP_HINT_EVERY = 100;
const KEEP_CLEAR_EVERY = 100;
const KEEP_UNCHANGED_NAME_EVERY = 20;
const KEEP_UNZONED_EVERY = 10;
const PREFIX = "brr_layout_volumes_";
const GENERATED_PER_SEED = 1;
const GENERATED_MODELS = 8;
const TECHNIC_WEIGHT = 3;
const NOT_FOUND = -1;
const STAGES_WORDS: ReadonlySet<string> = new Set([
  "brr_layout_volumes_load",
  "brr_layout_volumes_body",
  "brr_layout_volumes_item",
  "brr_layout_volumes_classes",
  "brr_layout_volumes_withhold",
  "brr_layout_volumes_first_overlap",
  "brr_layout_volumes_zones",
  "brr_layout_volumes_name_blocker",
]);
const STATELESS: ReadonlySet<string> = new Set([
  "brr_layout_volumes_resting_on",
  "brr_layout_volumes_standing_cell",
  "brr_layout_volumes_overlapping_parts",
  "brr_layout_volumes_placed_parts",
  "brr_layout_volumes_footprints_meeting",
]);

interface Recorded {
  readonly f: string;
  readonly a: ReadonlyArray<number>;
  w?: ReadonlyArray<number>;
  d?: ReadonlyArray<number>;
  e?: ReadonlyArray<number>;
}

class Recorder {
  readonly calls: Recorded[] = [];
  last: Recorded | null = null;

  forget(call: Recorded): void {
    if (this.calls.at(-1) === call) this.calls.pop();
  }
}

function recordingExports(exports: LayoutExports, recorder: Recorder): LayoutExports {
  let wordsAt = 0;
  let words = 0;
  let floatsAt = 0;
  let floats = 0;
  const wrapped: Record<string, unknown> = { ...exports };
  wrapped["brr_layout_words"] = (length: number): number => {
    wordsAt = exports.brr_layout_words(length);
    words = length;
    return wordsAt;
  };
  wrapped["brr_layout_floats"] = (length: number): number => {
    floatsAt = exports.brr_layout_floats(length);
    floats = length;
    return floatsAt;
  };
  for (const name of LAYOUT_EXPORT_NAMES) {
    if (!name.startsWith("brr_layout_volumes_") || STATELESS.has(name)) continue;
    const call = exports[name];
    wrapped[name] = (...args: number[]): number => {
      const recorded: Recorded = { f: name.slice(PREFIX.length), a: args };
      if (STAGES_WORDS.has(name)) {
        recorded.w = Array.from(new Uint32Array(exports.memory.buffer, wordsAt >>> 0, words));
      }
      if (name === "brr_layout_volumes_zones") {
        recorded.d = Array.from(new Float64Array(exports.memory.buffer, floatsAt >>> 0, floats));
      }
      const result = call(...args);
      recorder.calls.push(recorded);
      recorder.last = recorded;
      return result;
    };
  }
  return wrapped as unknown as LayoutExports;
}

function freshHit(from: OverlapHit): OverlapHit {
  return { ...from };
}

function hitWords(hit: OverlapHit): number[] {
  return [
    hit.owner,
    hit.instance,
    hit.bottomLdu * SIXTEENTHS_PER_LDU,
    hit.topLdu * SIXTEENTHS_PER_LDU,
    hit.cellX,
    hit.cellZ,
    hit.candidateInstance,
    hit.candidateBottomLdu * SIXTEENTHS_PER_LDU,
    hit.candidateTopLdu * SIXTEENTHS_PER_LDU,
  ];
}

function unplaced(hit: OverlapHit): number[] {
  return hitWords({ ...hit, cellX: 0, cellZ: 0 });
}

function copyHit(from: OverlapHit, to: OverlapHit): void {
  Object.assign(to, from);
}

class DualBodyIndex implements IBodyIndex {
  readonly differences: string[] = [];
  readonly counts = new Map<string, number>();
  private cellMisses = 0;
  private cellHits = 0;
  private hints = 0;
  private clears = 0;
  private unchangedNames = 0;
  private unzoned = 0;

  constructor(
    private readonly oracle: TsBodyIndex,
    private readonly kernel: KernelBodyIndex,
    private readonly recorder: Recorder | null,
  ) {}

  private count(what: string): void {
    this.counts.set(what, (this.counts.get(what) ?? 0) + 1);
  }

  private expect(
    what: string,
    oracle: ReadonlyArray<number>,
    kernel: ReadonlyArray<number>,
    kept = true,
  ): void {
    this.count(what);
    const call = this.recorder?.last ?? null;
    if (call) call.e = oracle;
    if (JSON.stringify(oracle) !== JSON.stringify(kernel)) {
      this.differences.push(`${what} ${JSON.stringify(call?.a)}: ${kernel} instead of ${oracle}`);
    }
    if (call && !kept) this.recorder?.forget(call);
  }

  add(placement: number, body: SearchBody, pose: LatticePose, item: string): void {
    this.oracle.add(placement, body, pose, item);
    this.kernel.add(placement, body, pose, item);
  }

  remove(placement: number): void {
    this.oracle.remove(placement);
    this.kernel.remove(placement);
  }

  clear(): void {
    this.oracle.clear();
    this.kernel.clear();
  }

  withhold(placements: ReadonlySet<number>): void {
    this.oracle.withhold(placements);
    this.kernel.withhold(placements);
  }

  firstOverlapAtHints(
    held: HeldCells,
    hints: ArrayLike<number>,
    moving: number,
    out: OverlapHit,
  ): number {
    const a = freshHit(out);
    const b = freshHit(out);
    const at = this.oracle.firstOverlapAtHints(held, hints, moving, a);
    const kernelAt = this.kernel.firstOverlapAtHints(held, hints, moving, b);
    this.expect(
      "first overlap at hints",
      at === NOT_FOUND ? [at] : [at, ...hitWords(a)],
      kernelAt === NOT_FOUND ? [kernelAt] : [kernelAt, ...hitWords(b)],
      this.hints++ % KEEP_HINT_EVERY === 0,
    );
    copyHit(a, out);
    return at;
  }

  firstOverlapAt(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    moving: number,
    out: OverlapHit,
  ): boolean {
    const a = freshHit(out);
    const b = freshHit(out);
    const found = this.oracle.firstOverlapAt(held, cellX, cellZ, heldCell, moving, a);
    const kernelFound = this.kernel.firstOverlapAt(held, cellX, cellZ, heldCell, moving, b);
    const kept = found
      ? this.cellHits++ < KEEP_CELL_HITS
      : this.cellMisses++ % KEEP_CELL_MISS_EVERY === 0;
    this.expect(
      "first overlap at a cell",
      found ? [1, ...unplaced(a)] : [0],
      kernelFound ? [1, ...unplaced(b)] : [0],
      kept,
    );
    copyHit(a, out);
    return found;
  }

  collectZones(report: MateReport, body: SearchBody, pose: LatticePose): number {
    const zones = this.oracle.collectZones(report, body, pose);
    if (zones > 0) this.count("zoned");
    this.expect(
      "collect zones",
      [zones],
      [this.kernel.collectZones(report, body, pose)],
      zones > 0 || this.unzoned++ % KEEP_UNZONED_EVERY === 0,
    );
    return zones;
  }

  clearZones(): void {
    this.oracle.clearZones();
    this.kernel.clearZones();
  }

  firstZonedOverlap(body: SearchBody, pose: LatticePose, moving: number, out: OverlapHit): number {
    const a = freshHit(out);
    const b = freshHit(out);
    const at = this.oracle.firstZonedOverlap(body, pose, moving, a);
    const kernelAt = this.kernel.firstZonedOverlap(body, pose, moving, b);
    this.expect(
      "first zoned overlap",
      at === NOT_FOUND ? [at] : [at, ...hitWords(a)],
      kernelAt === NOT_FOUND ? [kernelAt] : [kernelAt, ...hitWords(b)],
    );
    copyHit(a, out);
    return at;
  }

  nameBlocker(
    body: SearchBody,
    pose: LatticePose,
    heldCell: number,
    moving: number,
    out: OverlapHit,
  ): void {
    const a = freshHit(out);
    const b = freshHit(out);
    this.oracle.nameBlocker(body, pose, heldCell, moving, a);
    this.kernel.nameBlocker(body, pose, heldCell, moving, b);
    const changed = a.owner !== out.owner;
    this.expect(
      "name blocker",
      [0, ...hitWords(a)],
      [0, ...hitWords(b)],
      changed || this.unchangedNames++ % KEEP_UNCHANGED_NAME_EVERY === 0,
    );
    if (changed) this.count("named an earlier blocker");
    copyHit(a, out);
  }

  pushesIn(body: SearchBody, pose: LatticePose, moving: number, out: OverlapHit): boolean {
    const a = freshHit(out);
    const b = freshHit(out);
    const pushed = this.oracle.pushesIn(body, pose, moving, a);
    const kernelPushed = this.kernel.pushesIn(body, pose, moving, b);
    this.expect(
      "pushes in",
      pushed ? [1, ...hitWords(a)] : [0],
      kernelPushed ? [1, ...hitWords(b)] : [0],
      pushed || this.clears++ % KEEP_CLEAR_EVERY === 0,
    );
    if (pushed) this.count("pushed in");
    copyHit(a, out);
    return pushed;
  }

  restingOn(held: HeldCells, moving: number): number[] {
    return this.oracle.restingOn(held, moving);
  }

  restingOnInto(held: HeldCells, moving: number, out: number[]): number {
    return this.oracle.restingOnInto(held, moving, out);
  }

  standsOnTable(
    held: HeldCells,
    standing: number,
    tableLdu: number,
    covered: TableCellCovered,
  ): boolean {
    return this.oracle.standsOnTable(held, standing, tableLdu, covered);
  }

  overlappingParts(
    held: HeldCells,
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    out: PartOverlaps,
  ): void {
    this.oracle.overlappingParts(held, cellX, cellZ, heldCell, ignore, out);
  }

  placedPartsAt(
    cellX: number,
    cellZ: number,
    heldCell: number,
    ignore: OwnerFilter,
    out: PlacedPartVisitor,
  ): void {
    this.oracle.placedPartsAt(cellX, cellZ, heldCell, ignore, out);
  }

  footprintsMeeting(
    cellX0: number,
    cellZ0: number,
    cellX1: number,
    cellZ1: number,
    skip: OwnerSkip,
    out: NearFootprints,
  ): void {
    this.oracle.footprintsMeeting(cellX0, cellZ0, cellX1, cellZ1, skip, out);
  }
}

type Random = () => number;

function seeded(seed: number): Random {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function between(random: Random, low: number, high: number): number {
  return low + Math.floor(random() * (high - low + 1));
}

function pick<T>(random: Random, items: ReadonlyArray<T>): T {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error("nothing to pick");
  return item;
}

const QUARTER_TURNS = [
  "1 0 0 0 1 0 0 0 1",
  "0 0 1 0 1 0 -1 0 0",
  "-1 0 0 0 1 0 0 0 -1",
  "0 0 -1 0 1 0 1 0 0",
];

const USERS_MODELS: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
  ["my-technic-brick", ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3700.dat"]],
  ["my-pin", ["1 0 0 -14 10 0 0 -1 0 1 0 1 0 0 2780.dat"]],
  [
    "my-pinned-brick",
    ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3700.dat", "1 0 0 -14 10 0 0 -1 0 1 0 1 0 0 2780.dat"],
  ],
  [
    "my-axle-through-bricks",
    [
      "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3700.dat",
      "1 4 0 -24 20 1 0 0 0 1 0 0 0 1 3700.dat",
      "1 4 0 -24 40 1 0 0 0 1 0 0 0 1 3700.dat",
      "1 0 0 -14 20 0 0 -1 0 1 0 1 0 0 3705.dat",
    ],
  ],
  ["my-axle", ["1 0 0 -14 20 0 0 -1 0 1 0 1 0 0 3705.dat"]],
  ["my-jumper", ["1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3794b.dat"]],
  [
    "my-jumper-on-plate",
    ["1 15 0 -16 0 1 0 0 0 1 0 0 0 1 3794b.dat", "1 1 0 -8 0 1 0 0 0 1 0 0 0 1 3023.dat"],
  ],
  [
    "my-two-plates",
    ["1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3023.dat", "1 4 0 -16 0 1 0 0 0 1 0 0 0 1 3023.dat"],
  ],
  ["my-brick", ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat"]],
  ["my-side-stud", ["1 14 0 -24 0 1 0 0 0 1 0 0 0 1 87087.dat"]],
  ["my-headlight", ["1 14 0 -24 0 1 0 0 0 1 0 0 0 1 4070.dat"]],
  ["my-tile", ["1 7 0 -8 0 1 0 0 0 1 0 0 0 1 3069b.dat"]],
  ["my-round-plate", ["1 2 10 -8 10 1 0 0 0 1 0 0 0 1 6141.dat"]],
  ["my-long-technic-brick", ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3701.dat"]],
  ["my-small-technic-brick", ["1 4 0 -24 0 1 0 0 0 1 0 0 0 1 6541.dat"]],
  ["my-half-pin", ["1 0 0 -14 10 0 0 -1 0 1 0 1 0 0 4274.dat"]],
  ["my-centre-stud-plate", ["1 15 0 -8 0 1 0 0 0 1 0 0 0 1 87580.dat"]],
];

const GENERATED_PARTS: ReadonlyArray<readonly [string, number]> = [
  ["3001.dat", 24],
  ["3004.dat", 24],
  ["3023.dat", 8],
  ["3022.dat", 8],
  ["3794b.dat", 8],
  ["3700.dat", 24],
  ["87087.dat", 24],
  ["3069b.dat", 8],
  ["4070.dat", 24],
];

function generatedModel(random: Random): string[] {
  const lines: string[] = [];
  let y = 0;
  for (let p = 0; p < between(random, 3, 7); p++) {
    const [part, height] = pick(random, GENERATED_PARTS);
    const x = between(random, -2, 2) * (random() < 0.7 ? 20 : 10);
    const z = between(random, -2, 2) * (random() < 0.7 ? 20 : 10);
    const turn = pick(random, QUARTER_TURNS);
    if (random() < 0.6) y -= height;
    lines.push(`1 ${between(random, 0, 15)} ${x} ${y} ${z} ${turn} ${part}`);
  }
  return lines;
}

interface Item {
  readonly name: string;
  readonly body: PlacementBody;
}

async function bodyOf(editor: Editor, item: string): Promise<PlacementBody> {
  const placeable: Placeable = await loadCatalogItem(editor["catalog"], item);
  await editor["connectorTables"].load(placeable);
  return editor["connectedOf"](placeable);
}

function freshSearch(editor: Editor, bodies: IBodyIndex): PlacementSearch {
  const kept = editor["search"];
  if (!(kept instanceof PlacementSearch)) throw new Error("the placement search is another class");
  const mating = kept["mating"];
  const network = editor["trackNetwork"];
  const holes = kept["holes"];
  if (!(holes instanceof HolePins)) throw new Error("the hole world is another class");
  const kernel = editor["layoutKernel"].kernel;
  if (kernel === null) throw new Error("the editor started without its layout module");
  const rests = new RestFaces();
  rests.useKernel(kernel);
  return new PlacementSearch(
    new ConnectionSolver(
      solverFinders(
        new KernelLatticeStudFinder(kernel, mating),
        new KernelSparseConnectorFinder(kernel, mating),
        new TrackEndFinder(network),
      ),
    ),
    mating,
    new HolePins(
      holes["session"],
      holes["catalog"],
      holes["loader"],
      holes["library"],
      holes["shapes"],
      holes["kernels"],
    ),
    bodies,
    rests,
    network,
  );
}

function randomPose(random: Random, around: LatticePose | null): LatticePose {
  if (around && random() < 0.7) {
    return {
      x: around.x + between(random, -3, 3) * (random() < 0.85 ? 20 : 10),
      z: around.z + between(random, -3, 3) * (random() < 0.85 ? 20 : 10),
      yPlates: Math.max(0, around.yPlates + between(random, -3, 4)),
      rot: between(random, 0, 3),
    };
  }
  return {
    x: between(random, -4, 4) * 20,
    z: between(random, -4, 4) * 20,
    yPlates: between(random, 0, 9),
    rot: between(random, 0, 3),
  };
}

export interface ExcuseRun {
  readonly differences: ReadonlyArray<string>;
  readonly counts: ReadonlyMap<string, number>;
}

async function excuseWorlds(
  seeds: ReadonlyArray<number>,
  recorder: Recorder | null,
): Promise<ExcuseRun> {
  const { editor } = await startAimedEditor();
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  const items: Item[] = [];
  for (const [name, lines] of USERS_MODELS) {
    const item = await importUsersBricks(editor, `${name}.ldr`, lines);
    items.push({ name, body: await bodyOf(editor, item) });
  }
  for (const seed of seeds.slice(0, GENERATED_MODELS)) {
    const random = seeded(seed * 7919);
    for (let g = 0; g < GENERATED_PER_SEED; g++) {
      const name = `my-generated-${seed}-${g}`;
      const item = await importUsersBricks(editor, `${name}.ldr`, generatedModel(random));
      items.push({ name, body: await bodyOf(editor, item) });
    }
  }
  const terrain = await readFile(TERRAIN);
  expect(await editor.importModelFile({ name: "terrain-module.ldr", bytes: terrain })).toBe(true);
  await expect
    .poll(() => editor.snapshot().modelImport?.item ?? null, { timeout: 120_000 })
    .not.toBeNull();
  const terrainItem = editor.snapshot().modelImport?.item;
  if (!terrainItem) throw new Error("terrain-module.ldr didn't import");
  items.push({ name: "terrain-module", body: await bodyOf(editor, terrainItem) });
  items.push({ name: "baseplate-3811", body: await bodyOf(editor, "ldraw:3811@2") });
  const weighted = items.flatMap((item) =>
    Array.from({ length: item.body.technic.count > 0 ? TECHNIC_WEIGHT : 1 }, () => item),
  );

  const module = new WebAssembly.Module(await engineModuleBytes("layout"));
  const kernel = recorder
    ? new LayoutKernel(
        recordingExports(layoutExportsOf(await WebAssembly.instantiate(module, {})), recorder),
      )
    : await layoutKernelOf(module);
  const mating = (editor["search"] as PlacementSearch)["mating"];
  const dual = new DualBodyIndex(
    new TsBodyIndex(mating),
    new KernelBodyIndex(kernel, mating),
    recorder,
  );
  const search = freshSearch(editor, dual);
  const choice = placementChoice();
  for (const seed of seeds) {
    const random = seeded(seed);
    search.clear();
    const placed: Array<{ readonly id: number; readonly pose: LatticePose }> = [];
    let nextId = 1;
    for (let p = 0; p < PLACED_PER_WORLD; p++) {
      const item = pick(random, weighted);
      const around = placed.length > 0 ? pick(random, placed).pose : null;
      const pose = randomPose(random, around);
      const id = nextId++;
      search.add(id, item.body, pose, item.name);
      placed.push({ id, pose });
    }
    for (let c = 0; c < CHECKS_PER_WORLD; c++) {
      const item = pick(random, weighted);
      const around = pick(random, placed).pose;
      const pose = randomPose(random, around);
      const roll = random();
      if (roll < 0.1) {
        const target = pick(random, placed);
        search.overlapOf(target.id);
      } else if (roll < 0.2) {
        const withheld = new Set(placed.filter(() => random() < 0.2).map(({ id }) => id));
        search.withdrawn(withheld, () => search.check(item.body, pose, 0, choice));
      } else {
        search.check(item.body, pose, 0, choice);
      }
    }
    for (let w = 0; w < WALKS_PER_WORLD; w++) {
      const item = pick(random, weighted);
      const around = pick(random, placed).pose;
      const pose = randomPose(random, around);
      const moving = random() < 0.3 ? pick(random, placed).id : null;
      search.search(
        item.body,
        { ...pose, cells: 2, plates: 3, turns: 4, radiusLdu: 60, firstTurn: 0 },
        0,
        moving,
        choice,
      );
      if (!choice.accepted || choice.votes === 0) continue;
      const mated = { x: choice.x, z: choice.z, yPlates: choice.yPlates, rot: choice.rot };
      for (const [dx, dy, dz] of NEIGHBOURS) {
        const near = { ...mated, x: mated.x + dx, z: mated.z + dz, yPlates: mated.yPlates + dy };
        if (near.yPlates >= 0) search.check(pick(random, weighted).body, near, 0, choice);
        if (near.yPlates >= 0) search.check(item.body, near, 0, choice);
      }
      if (random() < 0.6) {
        const id = nextId++;
        search.add(id, item.body, mated, item.name);
        placed.push({ id, pose: mated });
        search.overlapOf(id);
      }
    }
    const removed = pick(random, placed);
    search.remove(removed.id);
  }
  return { differences: dual.differences, counts: dual.counts };
}

export function compareExcuses(seeds: ReadonlyArray<number>): Promise<ExcuseRun> {
  return excuseWorlds(seeds, null);
}

export async function recordExcuseCases(seeds: ReadonlyArray<number>): Promise<ExcuseRun> {
  const recorder = new Recorder();
  const run = await excuseWorlds(seeds, recorder);
  await writeFile(CASES, `${JSON.stringify({ calls: recorder.calls })}\n`);
  return run;
}
