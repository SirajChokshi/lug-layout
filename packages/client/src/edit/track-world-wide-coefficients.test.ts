import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { ZETA16_EXACT_NUMBER_BOUND, ZETA16_ZERO, pose16, zeta16, type Zeta16 } from "@brr/math";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { chainedPoses } from "../connect/track-instances.test-support.ts";
import {
  installTestLayoutKernel,
  layoutConfig,
  sessionOf,
} from "../layout/layout-module.test-support.ts";
import { PLACEABLE_CATALOG, TRACK_WORLD } from "../tokens.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";

const STRAIGHT = "ldraw:74746";
const RUN_STRAIGHTS = 2;
const NO_PLACED = { models: () => [], version: 0 };
const INT32_LIMIT = 2n ** 31n;
const RUN_SPACING_STUDS = 100n;
const WIDE_PELL_NUMERATOR = 4_478_554_083n;
const WIDE_PELL_DENOMINATOR = 3_166_815_962n;
const PELL_NUMERATOR = 14_398_739_476_117_879n;
const PELL_DENOMINATOR = 10_181_446_324_101_389n;

function nearOrigin(numerator: bigint, denominator: bigint, run: bigint): Zeta16 {
  return zeta16([numerator, 0n, -denominator, 0n, run * RUN_SPACING_STUDS, 0n, denominator, 0n]);
}

const ORIGINS: ReadonlyArray<Zeta16> = [
  ZETA16_ZERO,
  nearOrigin(WIDE_PELL_NUMERATOR, WIDE_PELL_DENOMINATOR, 1n),
  nearOrigin(PELL_NUMERATOR, PELL_DENOMINATOR, 2n),
];

async function farTrackWorld() {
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
  const network = sessionOf(container).search.network;
  const world = container.get(TRACK_WORLD);
  world.start(bundle, NO_PLACED);
  const drawing = world.drawing();
  const straight = bundle.trackCatalog.pieces.findIndex((piece) => piece.part === STRAIGHT);
  if (!drawing || straight < 0) throw new Error("the track world has no 9V straight to lay");
  for (const position of ORIGINS) {
    const run = chainedPoses(
      { parts: [], trackCatalog: bundle.trackCatalog },
      pose16(position, 0),
      Array.from({ length: RUN_STRAIGHTS }, () => STRAIGHT),
    );
    for (const [, placement] of run) {
      world.apply(drawing.arrangementChange(drawing.arrangementOfPiece(straight), placement, 0));
    }
  }
  return network;
}

it("joins laid straights in the layout module's world network exactly at the origin and on two Pell convergents of √2 beside it, one with coefficients past int32 and one past exact doubles", async () => {
  const network = await farTrackWorld();

  expect({
    widePastInt32: WIDE_PELL_DENOMINATOR >= INT32_LIMIT,
    wideExact: WIDE_PELL_NUMERATOR <= BigInt(Number.MAX_SAFE_INTEGER),
    pellPastExactNumbers: PELL_DENOMINATOR > BigInt(ZETA16_EXACT_NUMBER_BOUND),
    members: network.memberCount,
    joins: network.joins(),
    openEnds: network.openEnds().length,
  }).toEqual({
    widePastInt32: true,
    wideExact: true,
    pellPastExactNumbers: true,
    members: ORIGINS.length * RUN_STRAIGHTS,
    joins: ORIGINS.length * (RUN_STRAIGHTS - 1),
    openEnds: ORIGINS.length * 2,
  });
});
