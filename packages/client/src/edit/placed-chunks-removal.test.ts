import { testRoads } from "../layout/layout-module.test-support.ts";
import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { EditHistory, World } from "@brr/domain";
import { CHUNK_LDU, chunkOf } from "@brr/math";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { ColorTable } from "../scene/viewer-scene.ts";
import { HeadlessBackend } from "./headless-editor.test-support.ts";
import { modelPlaceable } from "./placeable.ts";
import { PlacedChunks } from "./placed-chunks.ts";
import { RecordingPlanScene } from "./plan-scene.test-support.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";

const GREEN_GROCER = "10185-1";

it("draws a placed set's parts from one chunk, so each part type is drawn once, though its box crosses chunk corners", async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  const { bundle, model, entry } = await container
    .get(PART_BUNDLE_LOADER)
    .loadModel("standard", GREEN_GROCER);
  const placeable = modelPlaceable(
    testRoads,
    `${entry.origin}:${GREEN_GROCER}`,
    GREEN_GROCER,
    GREEN_GROCER,
    model,
    { name: GREEN_GROCER, source: entry.source, sections: model.sections },
    bundle.parts,
    new ColorTable(bundle),
    null,
  );
  const backend = new HeadlessBackend();
  const placed = new PlacedChunks(backend, new RecordingPlanScene());
  const history = new EditHistory(new World());
  placed.apply(
    history.place({
      refId: 0,
      colorId: 0,
      x: CHUNK_LDU,
      z: CHUNK_LDU,
      yPlates: 0,
      rot: 0,
      layer: 0,
      group: null,
    }),
    () => placeable,
  );
  const [box] = placed.models().map((placedModel) => placedModel.box);
  if (!box) throw new Error("the set wasn't placed");

  expect({
    crossesChunkCorner:
      chunkOf(box.minX) !== chunkOf(box.maxX) && chunkOf(box.minZ) !== chunkOf(box.maxZ),
    partCountsOfChunksWithParts: [...backend.chunks.values()]
      .map((chunk) => chunk.count)
      .filter((count) => count > 0),
  }).toEqual({
    crossesChunkCorner: true,
    partCountsOfChunksWithParts: [placeable.parts.count],
  });
});
