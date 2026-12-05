import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { STUD_LDU, ZETA16_ORDER, pose16, zeta16 } from "@brr/math";
import { SCENE_BACKEND, type LookSettings } from "@brr/render";
import { Container } from "inversify";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { EDITOR, MODEL_IMPORTER, PLACEABLE_CATALOG, TRACK_WORLD } from "../tokens.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { pierKits } from "./pier-kit.ts";
import { PierSites, pierGeometry } from "./pier-sites.ts";
import { youngAllocatedBy } from "./young-allocation.test-support.ts";

const INLINING_OFF: ReadonlyArray<string> = ["--no-turbo-inlining", "--no-maglev-inlining"];
const NINE_VOLT_STRAIGHT = "ldraw:74746";
const QUARTER_TURN_STEPS = ZETA16_ORDER / 4;
const PRE_WARM_STEPS = 10_000;
const WINDOW_STEPS = 200;
const MAX_WARM_UP_WINDOWS = 50;
const MEASURED_WINDOWS = 20;
const TRIES_PER_WINDOW = 5;
const NO_LOOK: LookSettings = {
  plastic: false,
  gtao: false,
  outlines: false,
  bevel: false,
  shadows: false,
  oit: false,
};
const MY_PIER = `0 My viaduct pier
0 Name: my-viaduct-pier.ldr
0 Author: A Builder
1 15 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat
1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3020.dat
1 15 0 -16 0 1 0 0 0 1 0 0 0 1 3020.dat
`;

type Step = (call: number) => void;

function collectOrThrow(): () => void {
  const collect = globalThis.gc;
  if (!collect)
    throw new Error("run the client allocation tests with --expose-gc, as vitest.config.ts does");
  return collect;
}

function steps(step: Step, calls: number): () => void {
  return () => {
    for (let call = 0; call < calls; call++) step(call);
  };
}

function bytesBeyondProbe(step: Step, collect: () => void): number | null {
  for (let attempt = 0; attempt < TRIES_PER_WINDOW; attempt++) {
    collect();
    const probe = youngAllocatedBy(steps(step, 0));
    const window = youngAllocatedBy(steps(step, WINDOW_STEPS));
    if (probe.collections === 0 && window.collections === 0) return window.bytes - probe.bytes;
  }
  return null;
}

function settledWindows(
  step: Step,
  settled: (bytes: number) => boolean,
): ReadonlyArray<number | null> {
  const collect = collectOrThrow();
  for (let call = 0; call < PRE_WARM_STEPS; call += WINDOW_STEPS) {
    youngAllocatedBy(steps(step, WINDOW_STEPS));
    youngAllocatedBy(steps(step, 0));
  }
  const warmUp: Array<number | null> = [bytesBeyondProbe(step, collect)];
  while (warmUp.length < MAX_WARM_UP_WINDOWS) {
    const bytes = bytesBeyondProbe(step, collect);
    const previous = warmUp.at(-1);
    warmUp.push(bytes);
    if (bytes !== null && bytes === previous && settled(bytes)) {
      return Array.from({ length: MEASURED_WINDOWS }, () => bytesBeyondProbe(step, collect));
    }
  }
  throw new Error(
    `the site search never read the same settled bytes in two warm-up windows running, in ${MAX_WARM_UP_WINDOWS} windows: ${warmUp.join(", ")}`,
  );
}

it("searches a user's own pier's sites under raised 9V straights without allocating: once two warm-up windows of kit lookups, site rankings and reads of every ranked site each read 0 young bytes beyond the probe's own, every measured window does too, while a search that copies its ranking per call reads above 0 in every window", async () => {
  expect(INLINING_OFF.filter((flag) => !process.execArgv.includes(flag))).toEqual([]);
  collectOrThrow();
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
  const bytes = new TextEncoder().encode(MY_PIER);
  expect(await editor.importModelFile({ name: "my-viaduct-pier.ldr", bytes })).toBe(true);
  await vi.waitFor(() => expect(editor.snapshot().studChecks).toBe(0), { timeout: 60_000 });
  const item = editor.snapshot().modelImport?.item;
  const pier = container
    .get(PLACEABLE_CATALOG)
    .placeables()
    .find((candidate) => candidate?.id === item);
  const trackWorld = container.get(TRACK_WORLD);
  await vi.waitFor(() => expect(trackWorld.support()).not.toBeNull(), { timeout: 60_000 });
  const support = trackWorld.support();
  const straight = trackWorld
    .drawing()
    ?.pieceParts()
    .find((part) => part.piece.id === NINE_VOLT_STRAIGHT);
  const geometry = pier && pierGeometry(pier);
  if (!pier || !geometry || !support || !straight)
    throw new Error("the pier or the 9V straight is missing");
  const kits = pierKits(
    (await container.get(PART_BUNDLE_LOADER).loadManifest("standard")).pierCourses,
  );
  const pieces = [0, 1, 2, 3].flatMap((turn) =>
    [0, 7, -12].map((offset) => {
      const at = zeta16([BigInt(offset), 0n, 0n, 0n, BigInt(-offset), 0n, 0n, 0n]);
      const placement = pose16(at, turn * QUARTER_TURN_STEPS);
      return {
        cells: support.antiStudCells(straight.catalogIndex, straight.piece.partFrame, placement),
        centreX: offset * STUD_LDU,
        centreZ: -offset * STUD_LDU + 0,
      };
    }),
  );
  const sites = new PierSites();
  const KIT = 0;
  const MATED = 1;
  const seen = new Int32Array(2);
  const search: Step = (call) => {
    const piece = pieces[call % pieces.length];
    if (!piece) return;
    seen[KIT] = Math.max(seen[KIT] ?? 0, sites.kitOf(kits, piece.cells) + 1);
    const count = sites.rank(geometry, pier.box, piece.cells, piece.centreX, piece.centreZ);
    for (let rank = 0; rank < count; rank++) {
      if (sites.x(rank) + sites.z(rank) + sites.rot(rank) >= 0) {
        seen[MATED] = Math.max(seen[MATED] ?? 0, sites.mates(rank));
      }
    }
  };
  let copied = new Int32Array(0);
  const copyingSearch: Step = (call) => {
    search(call);
    copied = Int32Array.of(sites.x(0), sites.z(0), sites.rot(0));
  };

  const measured = settledWindows(search, (window) => window === 0);
  const copying = settledWindows(copyingSearch, () => true);

  expect({
    measured,
    siteFound: (seen[MATED] ?? 0) > 0,
    kitFound: (seen[KIT] ?? 0) > 0,
    copied: copied.length,
  }).toEqual({
    measured: Array.from({ length: MEASURED_WINDOWS }, () => 0),
    siteFound: true,
    kitFound: true,
    copied: 3,
  });
  expect(copying.every((window) => window !== null && window > 0)).toBe(true);
}, 240_000);
