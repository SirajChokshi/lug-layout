import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { allocationWindows } from "@brr/config/allocation";
import { pose16, zeta16 } from "@brr/math";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { chainedPoses } from "../connect/track-instances.test-support.ts";
import { layoutKernelOf } from "../layout/layout-kernel-instance.ts";
import { PLACEABLE_CATALOG, TRACK_NETWORK, TRACK_WORLD } from "../tokens.ts";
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

function collectSetupGarbage(): void {
  globalThis.gc?.();
}

async function withdrawingWorld(laid: number, engine: "twin" | "module") {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  const bundle = await container.get(PART_BUNDLE_LOADER).loadIndex("standard");
  await container.get(PLACEABLE_CATALOG).start(bundle);
  const network = container.get(TRACK_NETWORK);
  if (engine === "module") {
    network.useKernel(
      await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout"))),
    );
  } else {
    network.withoutKernel();
  }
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
  const members = network.memberCount;
  let withdrawnEveryCall = true;
  const during = (): void => {
    if (network.memberCount !== members - MOVING.size) withdrawnEveryCall = false;
  };
  const withdraw = (): void => world.withoutLaid(MOVING, during);
  if (engine === "twin") {
    for (let call = 0; call < CALLS_PER_WINDOW; call++) withdraw();
    return { members, withdrawnEveryCall: withdrawnEveryCall && network.memberCount === members };
  }
  collectSetupGarbage();
  const windows = allocationWindows(withdraw, {
    windowCalls: CALLS_PER_WINDOW,
    warmWindows: WARM_WINDOWS,
    windows: MEASURED_WINDOWS,
  });
  return {
    members,
    windows,
    withdrawnEveryCall: withdrawnEveryCall && network.memberCount === members,
  };
}

it(
  "withdraws a held group's laid pieces from the track network and puts them back without allocating on the module, however much track is laid, and puts them all back on the twin",
  async () => {
    const module = [];
    for (const laid of LAID_SIZES) {
      module.push(await withdrawingWorld(laid, "module"));
    }
    const twin = [];
    for (const laid of LAID_SIZES) {
      twin.push(await withdrawingWorld(laid, "twin"));
    }

    const quiet = Array.from({ length: MEASURED_WINDOWS }, () => QUIET_WINDOW);
    expect(module).toEqual(
      LAID_SIZES.map((laid) => ({ members: laid, windows: quiet, withdrawnEveryCall: true })),
    );
    expect(twin).toEqual(LAID_SIZES.map((laid) => ({ members: laid, withdrawnEveryCall: true })));
  },
  TIMEOUT_MS,
);
