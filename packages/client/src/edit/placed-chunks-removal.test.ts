import { testRoads } from "../layout/layout-module.test-support.ts";
import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { EditHistory, World, type PlacementRef } from "@brr/domain";
import { CHUNK_LDU, chunkOf } from "@brr/math";
import {
  SCENE_BACKEND,
  type BufferMemory,
  type ChunkInstances,
  type ISceneBackend,
  type RebaseEvent,
} from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { ColorTable } from "../scene/viewer-scene.ts";
import { modelPlaceable, partPlaceable } from "./placeable.ts";
import { PlacedChunks } from "./placed-chunks.ts";
import { RecordingPlanScene } from "./plan-scene.test-support.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const BASEPLATE = "ldraw:3811";
const GREEN_GROCER = "10185-1";
const ROW_Z = 320;

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

class NullBackend implements ISceneBackend {
  async init(): Promise<never> {
    throw new Error("not used");
  }
  setPalette(): void {}
  addParts(): void {}
  setPartMeshes(): void {}
  setFarStuds(): void {}
  setFarModelMesh(): void {}
  setColors(): void {}
  setChunk(_key: number, _chunk: ChunkInstances): void {}
  deleteChunk(_key: number): void {}
  setNeededMeshListener(): void {}
  setGhost(): void {}
  placeGhost(): void {}
  setGhostVerdict(): void {}
  setSelectionBoxes(): void {}
  setHoverBoxes(): void {}
  setPlanOverlays(): void {}
  setMarkers(): void {}
  setTrackEnds(): void {}
  setShadows(): void {}
  setGround(): void {}
  setVehicle(): void {}
  setVehiclePose(): void {}
  deleteVehicle(): void {}
  setIssueBoxes(): void {}
  setGuides(): void {}
  setVersionGuides(): void {}
  setNoteShapes(): void {}
  setEnvelope(): void {}
  projectToNdc(): void {}
  rayThrough(): void {}
  rayThroughNdc(): void {}
  setView(): void {}
  resize(): void {}
  renderFrame(): void {}
  needsFrame(): boolean {
    return true;
  }
  async waitForGpu(): Promise<void> {}
  rebaseLog(): ReadonlyArray<RebaseEvent> {
    return [];
  }
  bufferMemory(): BufferMemory {
    return { vertexIndexBytes: 0, otherBytes: 0 };
  }
  forceTier(): void {}
  setFarModel(): void {}
}

it("removes, in one edit, two placements whose columns share a chunk", async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(new NullBackend());
  const bundle = await container
    .get(PART_BUNDLE_LOADER)
    .load("standard", (part) => part.id === BASEPLATE);
  const index = bundle.parts.findIndex((part) => part.id === BASEPLATE);
  const part = bundle.parts[index];
  const color = part?.producedColor;
  if (!part || color === undefined) throw new Error(`${BASEPLATE} has no produced colour`);
  const placeable = partPlaceable(
    testRoads,
    part,
    index,
    color,
    String(color),
    bundle.parts,
    new ColorTable(bundle),
    bundle.tablePlane.depthBelowTopLdu,
  );
  const history = new EditHistory(new World());
  const placed = new PlacedChunks(new NullBackend(), new RecordingPlanScene());
  const placeAt = (x: number): PlacementRef | null => {
    const edit = history.place({
      refId: index,
      colorId: color,
      x,
      z: ROW_Z,
      yPlates: 0,
      rot: 0,
      layer: 0,
      group: null,
    });
    placed.apply(edit, () => placeable);
    return edit.changes[0]?.placement ?? null;
  };
  const west = placeAt(0);
  const east = placeAt(640);

  const both = history.commit("remove", [
    { placement: west, to: null },
    { placement: east, to: null },
  ]);

  expect(() => placed.apply(both, () => placeable)).not.toThrow();
  expect(placed.models()).toEqual([]);
});

class ChunkPartCounts extends NullBackend {
  readonly parts = new Map<number, number>();

  override setChunk(key: number, chunk: ChunkInstances): void {
    this.parts.set(key, chunk.count);
  }

  override deleteChunk(key: number): void {
    this.parts.delete(key);
  }
}

it("draws a placed set's parts from one chunk, so each part type is drawn once, though its box crosses chunk corners", async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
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
  const backend = new ChunkPartCounts();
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
    partCountsOfChunksWithParts: [...backend.parts.values()].filter((count) => count > 0),
  }).toEqual({
    crossesChunkCorner: true,
    partCountsOfChunksWithParts: [placeable.parts.count],
  });
});
