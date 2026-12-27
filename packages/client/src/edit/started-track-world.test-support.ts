import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { Container } from "inversify";
import { mainThreadModules } from "../client.module.ts";
import { installTestLayoutKernel } from "../layout/layout-module.test-support.ts";
import { PLACEABLE_CATALOG, TRACK_NETWORK, TRACK_WORLD } from "../tokens.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";

export const STRAIGHT = "ldraw:74746";
const NO_PLACED = { models: () => [], version: 0 };

export async function startTrackWorld() {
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
  await installTestLayoutKernel(container);
  await container.get(PLACEABLE_CATALOG).start(bundle);
  const network = container.get(TRACK_NETWORK);
  const world = container.get(TRACK_WORLD);
  world.start(bundle, NO_PLACED);
  const drawing = world.drawing();
  const straight = bundle.trackCatalog.pieces.findIndex((piece) => piece.part === STRAIGHT);
  if (!drawing || straight < 0) throw new Error("the track world has no 9V straight to lay");
  return { bundle, network, world, drawing, straight };
}
