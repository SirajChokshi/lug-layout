import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { LAID_TRACK_OWNER, type KernelZetaPose } from "@brr/domain";
import { allocationWindows } from "@brr/config/allocation";
import { pose16, zeta16 } from "@brr/math";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { chainedPoses } from "../connect/track-instances.test-support.ts";
import { installTestLayoutKernel, layoutConfig } from "../layout/layout-module.test-support.ts";
import { LAID_TRACK, PLACEABLE_CATALOG, TRACK_WORLD } from "../tokens.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";

const STRAIGHT = "ldraw:74746";
const LAID_SIZES: ReadonlyArray<number> = [20, 200];
const MOVING: ReadonlySet<number> = new Set([2, 0, 1]);
const CALLS_PER_WINDOW = 10_000;
const WARM_WINDOWS = 1;
const MEASURED_WINDOWS = 20;
const QUIET_WINDOW = { young: 0, old: 0, collections: 0 };
const TIMEOUT_MS = 60_000;
const NO_PLACED = { models: () => [], version: 0 };
const NEXT_TO_MOVING = 3;
const ORIGIN: KernelZetaPose = { position: [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n], heading: 0 };

function collectSetupGarbage(): void {
  globalThis.gc?.();
}

async function withdrawingWorld(laid: number) {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
      ...(await layoutConfig()),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  const bundle = await container.get(PART_BUNDLE_LOADER).loadIndex("standard");
  await container.get(PLACEABLE_CATALOG).start(bundle);
  await installTestLayoutKernel(container);
  const laidTrack = container.get(LAID_TRACK);
  const world = container.get(TRACK_WORLD);
  world.start(bundle, NO_PLACED);
  const drawing = world.drawing();
  const straight = bundle.trackCatalog.pieces.findIndex((piece) => piece.part === STRAIGHT);
  if (!drawing || straight < 0) throw new Error("the track world has no 9V straight to lay");
  const start = pose16(zeta16([0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 0);
  const run = chainedPoses(
    { parts: [], trackCatalog: bundle.trackCatalog },
    start,
    Array.from({ length: laid }, () => STRAIGHT),
  );
  for (const [, placement] of run) {
    world.apply(drawing.arrangementChange(drawing.arrangementOfPiece(straight), placement, 0));
  }
  const ends = [0, 1].map((end) => ({ owner: LAID_TRACK_OWNER, piece: NEXT_TO_MOVING, end }));
  const partnersOf = (): ReadonlyArray<number | null> => {
    const refs = laidTrack.refs(ends);
    return ends.map(({ owner, piece, end }) => refs.partner(owner, piece, end)?.piece ?? null);
  };
  const together = partnersOf();
  const apart = world.withoutLaid(MOVING, partnersOf);
  const ask = (): void => {
    laidTrack.trackFitMiss(ORIGIN, ORIGIN, 1);
  };
  const withdraw = (): void => world.withoutLaid(MOVING, ask);
  collectSetupGarbage();
  const windows = allocationWindows(withdraw, {
    windowCalls: CALLS_PER_WINDOW,
    warmWindows: WARM_WINDOWS,
    windows: MEASURED_WINDOWS,
  });
  return {
    windows,
    together: together.includes(NEXT_TO_MOVING - 1),
    apart: !apart.includes(NEXT_TO_MOVING - 1) && apart.includes(NEXT_TO_MOVING + 1),
  };
}

it(
  "withdraws a held group's laid pieces from the layout worker's track network for each question asked meanwhile, and holds the withdrawal on the main thread without allocating in young or old space, however much track is laid",
  async () => {
    const quiet = Array.from({ length: MEASURED_WINDOWS }, () => QUIET_WINDOW);
    const measured = [];
    const expected = [];
    for (const laid of LAID_SIZES) {
      measured.push(await withdrawingWorld(laid));
      expected.push({ windows: quiet, together: true, apart: true });
    }

    expect(measured).toEqual(expected);
  },
  TIMEOUT_MS,
);
