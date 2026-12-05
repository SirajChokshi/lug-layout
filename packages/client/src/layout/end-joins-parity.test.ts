import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import {
  HELD_END_WORDS,
  NO_END,
  OPEN_END_WORDS,
  type EndJoinWords,
  type LayoutKernel,
  type TrackEnd,
} from "@brr/domain";
import {
  attachPose16,
  composePose16,
  pose16,
  posesJoin16,
  STUD_LDU,
  ZETA16_COEFFICIENT_COUNT,
  zeta16,
  type Pose16,
} from "@brr/math";
import { SCENE_BACKEND, type LookSettings } from "@brr/render";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { latticeFrame } from "../connect/model-track-ends.ts";
import { catalogPieceOf, chainedPoses } from "../connect/track-instances.test-support.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";
import type { TrackDrawing } from "../edit/track-drawing.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { lcg, RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLACEABLE_CATALOG, TRACK_WORLD } from "../tokens.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

const SEED = 20_261_204;
const RANDOM_CASES = 2_000;
const SPAN_STUDS = 3;
const MAX_OPEN_ENDS = 8;
const MAX_HELD_ENDS = 6;
const OFF_LATTICE_SHARE = 0.3;
const FACING_SHARE = 0.5;
const MOVING_SHARE = 0.2;
const REAL_POWER = 0;
const QUARTER_POWER = ZETA16_COEFFICIENT_COUNT / 2;
const HALF_TURN = 8;
const GRID_STUDS = 12;
const RISES = [0, 1, 2] as const;
const STRAIGHT = "ldraw:74746";
const RUN_STRAIGHTS = 3;
const TEST_DATA = new URL("../../../import/test-data/", import.meta.url);
const USERS_YARDS = ["my-wagon-in-a-crane-yard.ldr", "my-twin-line-yard.ldr"] as const;
const NO_PLACEMENTS: ReadonlySet<number> = new Set();
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};

interface HeldEnd {
  readonly pose: Pose16;
  readonly yPlates: number;
}

interface LaidEnd extends HeldEnd {
  readonly owner: number;
}

interface Comparison {
  readonly queries: number;
  readonly joinedQueries: number;
  readonly mismatches: ReadonlyArray<string>;
}

async function kernel(): Promise<LayoutKernel> {
  return layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
}

function typescriptJoins(
  open: ReadonlyArray<LaidEnd>,
  held: ReadonlyArray<HeldEnd>,
  xLdu: number,
  zLdu: number,
  risePlates: number,
  moving: ReadonlySet<number>,
): number[] {
  const frame = latticeFrame(xLdu, zLdu, 0);
  if (!frame) return [];
  const joined: number[] = [];
  for (const end of held) {
    const placed = composePose16(frame, end.pose);
    const plates = end.yPlates + risePlates;
    open.forEach((laid, index) => {
      if (laid.yPlates !== plates || !posesJoin16(laid.pose, placed)) return;
      if (moving.has(laid.owner) || joined.includes(index)) return;
      joined.push(index);
    });
  }
  return joined.toSorted((a, b) => a - b);
}

function writeEnd(words: Int32Array, at: number, end: HeldEnd): void {
  end.pose.position.forEach((coefficient, power) => {
    words[at + power] = Number(coefficient);
  });
  words[at + ZETA16_COEFFICIENT_COUNT] = end.pose.heading;
  words[at + ZETA16_COEFFICIENT_COUNT + 1] = end.yPlates;
}

function staged(
  open: ReadonlyArray<LaidEnd>,
  held: ReadonlyArray<HeldEnd>,
  moving: ReadonlySet<number>,
): EndJoinWords {
  const openWords = new Int32Array(open.length * OPEN_END_WORDS);
  open.forEach((end, index) => {
    writeEnd(openWords, index * OPEN_END_WORDS, end);
    openWords[index * OPEN_END_WORDS + HELD_END_WORDS] = end.owner;
  });
  const heldWords = new Int32Array(held.length * HELD_END_WORDS);
  held.forEach((end, index) => writeEnd(heldWords, index * HELD_END_WORDS, end));
  return {
    open: openWords,
    openCount: open.length,
    held: heldWords,
    heldCount: held.length,
    moving: Int32Array.from(moving),
    movingCount: moving.size,
    joined: new Int32Array(open.length),
  };
}

function kernelJoins(
  layout: LayoutKernel,
  stage: EndJoinWords,
  xLdu: number,
  zLdu: number,
  risePlates: number,
): number[] {
  const count = layout.endJoins(stage, xLdu, zLdu, risePlates);
  return Array.from(stage.joined.subarray(0, count));
}

function randomCase(next: () => number) {
  const whole = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
  const position = () => {
    const offLattice = next() < OFF_LATTICE_SHARE;
    return zeta16(
      Array.from({ length: ZETA16_COEFFICIENT_COUNT }, (_, power) =>
        offLattice || power === REAL_POWER || power === QUARTER_POWER
          ? BigInt(whole(-SPAN_STUDS, SPAN_STUDS))
          : 0n,
      ),
    );
  };
  const open: LaidEnd[] = Array.from({ length: whole(0, MAX_OPEN_ENDS) }, () => ({
    pose: pose16(position(), whole(0, 15)),
    yPlates: whole(0, 3),
    owner: whole(NO_END, 4),
  }));
  const xStuds = whole(-SPAN_STUDS, SPAN_STUDS);
  const zStuds = whole(-SPAN_STUDS, SPAN_STUDS);
  const risePlates = whole(0, 2);
  const held: HeldEnd[] = Array.from({ length: whole(1, MAX_HELD_ENDS) }, () => {
    const target = open[whole(0, open.length - 1)];
    if (!target || next() >= FACING_SHARE) {
      return { pose: pose16(position(), whole(0, 15)), yPlates: whole(0, 3) };
    }
    const meets = target.pose.position.map((coefficient, power) => {
      if (power === REAL_POWER) return coefficient - BigInt(xStuds);
      if (power === QUARTER_POWER) return coefficient - BigInt(zStuds);
      return coefficient;
    });
    return {
      pose: pose16(zeta16(meets), target.pose.heading + HALF_TURN),
      yPlates: target.yPlates - risePlates,
    };
  });
  const moving = new Set(open.filter(() => next() < MOVING_SHARE).map((end) => end.owner));
  return { open, held, moving, xLdu: xStuds * STUD_LDU, zLdu: zStuds * STUD_LDU, risePlates };
}

async function yardWithItsLaidRun(file: string) {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(new RecordingBackend());
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(container.get(PART_BUNDLE_LOADER)));
  const editor = container.get(EDITOR);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  const bytes = new Uint8Array(await readFile(new URL(file, TEST_DATA)));
  expect(await editor.importModelFile({ name: file, bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  const placeable = container
    .get(PLACEABLE_CATALOG)
    .placeables()
    .find((candidate) => candidate?.id === item);
  const trackWorld = container.get(TRACK_WORLD);
  const drawing = trackWorld.drawing();
  const track = placeable ? trackWorld.modelTrack(placeable) : null;
  const end = track?.openEnds[0];
  if (!drawing || !track || !end) throw new Error(`${file} has no open end`);
  const bundle = await container
    .get(PART_BUNDLE_LOADER)
    .load("standard", (part) => part.role === "track");
  const entry = catalogPieceOf(bundle, STRAIGHT).connectors[0]?.pose;
  if (!entry) throw new Error(`${STRAIGHT} has no entry connector`);
  const run = chainedPoses(
    bundle,
    attachPose16(entry, end.pose),
    Array.from({ length: RUN_STRAIGHTS }, () => STRAIGHT),
  );
  for (const [partId, placement] of run) {
    const catalogIndex = bundle.trackCatalog.pieces.indexOf(catalogPieceOf(bundle, partId));
    drawing.applyTrack(
      drawing.arrangementChange(drawing.arrangementOfPiece(catalogIndex), placement, end.yPlates),
    );
  }
  return { drawing, held: track.openEnds };
}

function laidOpenEnds(drawing: TrackDrawing): { open: LaidEnd[]; indices: number[] } {
  const inner = drawing as unknown as {
    readonly ends: ReadonlyArray<Pose16 | undefined>;
    readonly endPlates: ReadonlyArray<number>;
    readonly endOwners: ReadonlyArray<number>;
  };
  const open: LaidEnd[] = [];
  const indices: number[] = [];
  inner.ends.forEach((pose, index) => {
    if (!pose) return;
    open.push({
      pose,
      yPlates: inner.endPlates[index] ?? 0,
      owner: inner.endOwners[index] ?? NO_END,
    });
    indices.push(index);
  });
  return { open, indices };
}

function compareOnTheYard(
  layout: LayoutKernel,
  drawing: TrackDrawing,
  held: ReadonlyArray<TrackEnd>,
  moving: ReadonlySet<number>,
): Comparison {
  const { open, indices } = laidOpenEnds(drawing);
  const stage = staged(open, held, moving);
  const mismatches: string[] = [];
  let queries = 0;
  let joinedQueries = 0;
  for (let xStuds = -GRID_STUDS; xStuds <= GRID_STUDS; xStuds++) {
    for (let zStuds = -GRID_STUDS; zStuds <= GRID_STUDS; zStuds++) {
      for (const rise of RISES) {
        const frame = latticeFrame(xStuds * STUD_LDU, zStuds * STUD_LDU, 0);
        if (!frame) throw new Error("a whole-stud shift has no lattice frame");
        const placed = held.map((end) => ({
          ...end,
          pose: composePose16(frame, end.pose),
          yPlates: end.yPlates + rise,
        }));
        const typescript = drawing.openEndsJoining(placed, moving);
        const wasm = kernelJoins(layout, stage, xStuds * STUD_LDU, zStuds * STUD_LDU, rise).map(
          (packed) => indices[packed] ?? NO_END,
        );
        queries++;
        if (typescript.length > 0) joinedQueries++;
        if (JSON.stringify(wasm) !== JSON.stringify(typescript)) {
          mismatches.push(`${xStuds},${zStuds}+${rise}: ${typescript} vs ${wasm}`);
        }
      }
    }
  }
  return { queries, joinedQueries, mismatches };
}

describe("the layout module's end joins against the TypeScript path", () => {
  it("joins exactly the open ends the TypeScript rule joins, on seeded random held and open ends with lattice and off-lattice coefficients", async () => {
    const layout = await kernel();
    const next = lcg(SEED);
    let joinedCases = 0;
    const mismatches: string[] = [];
    for (let trial = 0; trial < RANDOM_CASES; trial++) {
      const { open, held, moving, xLdu, zLdu, risePlates } = randomCase(next);
      const typescript = typescriptJoins(open, held, xLdu, zLdu, risePlates, moving);
      const wasm = kernelJoins(layout, staged(open, held, moving), xLdu, zLdu, risePlates);
      if (typescript.length > 0) joinedCases++;
      if (JSON.stringify(wasm) !== JSON.stringify(typescript)) {
        mismatches.push(`case ${trial}: ${typescript} vs ${wasm}`);
      }
    }

    expect({ mismatches, someCasesJoin: joinedCases > RANDOM_CASES / 4 }).toEqual({
      mismatches: [],
      someCasesJoin: true,
    });
  });

  it.each(USERS_YARDS)(
    "joins %s's own track ends to the run laid on its open end exactly as TrackDrawing.openEndsJoining does, over every whole-stud shift and rise in the grid, with and without the run's owner moving",
    async (file) => {
      const layout = await kernel();
      const { drawing, held } = await yardWithItsLaidRun(file);
      const owners = new Set(laidOpenEnds(drawing).open.map((end) => end.owner));

      const still = compareOnTheYard(layout, drawing, held, NO_PLACEMENTS);
      const runMoving = compareOnTheYard(layout, drawing, held, owners);

      expect({
        stillMismatches: still.mismatches,
        movingMismatches: runMoving.mismatches,
        queries: still.queries,
        joinsSomewhere: still.joinedQueries > 0,
        noneWhileMoving: runMoving.joinedQueries,
      }).toEqual({
        stillMismatches: [],
        movingMismatches: [],
        queries: (2 * GRID_STUDS + 1) ** 2 * RISES.length,
        joinsSomewhere: true,
        noneWhileMoving: 0,
      });
    },
    240_000,
  );
});
