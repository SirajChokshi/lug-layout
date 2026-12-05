import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { pose16, zeta16 } from "@brr/math";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { chainedPoses } from "../connect/track-instances.test-support.ts";
import { allocationWindows, quietWindows } from "../layout/allocation-windows.test-support.ts";
import { layoutKernelOf } from "../layout/layout-kernel-instance.ts";
import { PLACEABLE_CATALOG, TRACK_NETWORK, TRACK_WORLD } from "../tokens.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { youngAllocatedBy } from "./young-allocation.test-support.ts";

const ALLOCATION_FLAGS: ReadonlyArray<string> = [
  "--expose-gc",
  "--no-turbo-inlining",
  "--no-maglev-inlining",
];
const STRAIGHT = "ldraw:74746";
const LAID_SIZES: ReadonlyArray<number> = [20, 200];
const MOVING: ReadonlySet<number> = new Set([2, 0, 1]);
const WARM_CALLS = 2_000;
const WINDOWS = 5;
const CALLS_PER_WINDOW = 500;
const NO_PLACED = { models: () => [], version: 0 };
const TENURED_WARM_WINDOWS = 20;
const TENURED_WINDOWS = 8;
const TENURED_CALLS_PER_WINDOW = 100;
const MAX_TWIN_BYTES_PER_EXTRA_LAID_PIECE = 1;

function requireAllocationFlags(): void {
  const missing = ALLOCATION_FLAGS.filter((flag) => !process.execArgv.includes(flag));
  if (!globalThis.gc || missing.length > 0) {
    throw new Error(
      `run the allocation tests with ${ALLOCATION_FLAGS.join(" ")}; missing ${missing.join(" ") || "gc"}`,
    );
  }
}

function nothing(): void {}

async function laidWorld(laid: number, engine: "twin" | "module") {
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
  return {
    members,
    withdraw,
    withdrawnEveryCall: () => withdrawnEveryCall && network.memberCount === members,
  };
}

async function withdrawingWorld(laid: number, engine: "twin" | "module") {
  const { members, withdraw, withdrawnEveryCall } = await laidWorld(laid, engine);
  const calls = (): void => {
    for (let call = 0; call < CALLS_PER_WINDOW; call++) withdraw();
  };
  for (let call = 0; call < WARM_CALLS; call++) withdraw();
  const windows = Array.from(
    { length: WINDOWS },
    () => youngAllocatedBy(calls).bytes - youngAllocatedBy(nothing).bytes,
  );
  const least = windows.reduce((low, bytes) => Math.min(low, bytes), Number.POSITIVE_INFINITY);
  return {
    members,
    bytesPerCall: Math.max(Math.round(least / CALLS_PER_WINDOW), 0),
    withdrawnEveryCall: withdrawnEveryCall(),
  };
}

async function tenuredWithdrawing(laid: number, engine: "twin" | "module") {
  const { members, withdraw, withdrawnEveryCall } = await laidWorld(laid, engine);
  const calls = (): void => {
    for (let call = 0; call < TENURED_CALLS_PER_WINDOW; call++) withdraw();
  };
  const windows = allocationWindows(calls, {
    warmUp: TENURED_WARM_WINDOWS,
    measured: TENURED_WINDOWS,
  });
  return { members, windows, withdrawnEveryCall: withdrawnEveryCall() };
}

it("withdraws a held group's laid pieces from the track network and puts them back without allocating, however much track is laid, on the module, and flat on the twin", async () => {
  requireAllocationFlags();
  const module = [];
  const twin = [];
  for (const laid of LAID_SIZES) {
    module.push(await withdrawingWorld(laid, "module"));
    twin.push(await withdrawingWorld(laid, "twin"));
  }

  expect(module).toEqual(
    LAID_SIZES.map((laid) => ({ members: laid, bytesPerCall: 0, withdrawnEveryCall: true })),
  );
  expect(twin.map(({ members, withdrawnEveryCall }) => ({ members, withdrawnEveryCall }))).toEqual(
    LAID_SIZES.map((laid) => ({ members: laid, withdrawnEveryCall: true })),
  );
  const [fewest, most] = twin;
  const extraPieces = (LAID_SIZES.at(-1) ?? 0) - (LAID_SIZES[0] ?? 0);
  expect(((most?.bytesPerCall ?? 0) - (fewest?.bytesPerCall ?? 0)) / extraPieces).toBeLessThan(
    MAX_TWIN_BYTES_PER_EXTRA_LAID_PIECE,
  );
});

it("withdraws a held group's laid pieces from the track network and puts them back without allocating in old space once the network's own tables have survived collections, on the twin and the module", async () => {
  const quiet = quietWindows(TENURED_WINDOWS);
  const measured = [];
  const expected = [];
  for (const laid of LAID_SIZES) {
    for (const engine of ["twin", "module"] as const) {
      measured.push({ engine, ...(await tenuredWithdrawing(laid, engine)) });
      expected.push({
        engine,
        members: laid,
        windows: quiet,
        withdrawnEveryCall: true,
      });
    }
  }

  expect(measured).toEqual(expected);
}, 60_000);
