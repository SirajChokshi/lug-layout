import type { PlacementHandle } from "@brr/domain";
import { testRoads } from "../layout/layout-module.test-support.ts";
import { ColorTable } from "../scene/viewer-scene.ts";
import { fixtureBundleLoader } from "./fixture-model.test-support.ts";
import { partPlaceable, type Placeable } from "./placeable.ts";

const BASEPLATE = "ldraw:3811";
export const ROAD_PLATES = "road-plates";

export async function fixtureBaseplate(): Promise<Placeable> {
  const loader = fixtureBundleLoader();
  const index = await loader.loadIndex("standard");
  const part = index.catalogParts.find((catalogPart) => catalogPart.id === BASEPLATE);
  if (!part) throw new Error(`the fixture bundle has no ${BASEPLATE}`);
  const [shape] = await loader.loadPartShapes("standard", [part]);
  if (!shape) throw new Error(`the fixture bundle has no shape for ${BASEPLATE}`);
  const { bundle } = await loader.loadModel("standard", ROAD_PLATES);
  return partPlaceable(
    testRoads,
    shape,
    0,
    shape.producedColors?.colors[0]?.ldraw ?? 0,
    "baseplate",
    [shape],
    new ColorTable(bundle),
    bundle.tablePlane.depthBelowTopLdu,
  );
}

export interface LiveHandle extends PlacementHandle {
  kill(): void;
}

export function liveHandle(
  slot: number,
  refId: number,
  x: number,
  z: number,
  yPlates: number,
  rot: number,
  layer = 0,
): LiveHandle {
  let live = true;
  return {
    chunkKey: 0,
    slot,
    generation: 0,
    get live() {
      return live;
    },
    refId,
    colorId: 0,
    x,
    z,
    get yPlates() {
      if (!live) throw new Error(`placement handle (slot ${slot}) is stale`);
      return yPlates;
    },
    rot,
    layer,
    group: null,
    owner: null,
    name: null,
    kill() {
      live = false;
    },
  };
}
