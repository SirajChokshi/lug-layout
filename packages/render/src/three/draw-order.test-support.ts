import { StandardDrawingPipeline, type Camera, type Material, type Object3D } from "three/webgpu";
import { ChunkCullingPipeline } from "./chunk-culling.ts";
import { opaqueSort, transparentSort } from "./tie-order.ts";

interface RenderItem {
  readonly object: Object3D;
  readonly material: Material;
  readonly groupOrder: number;
  readonly renderOrder: number;
  readonly z: number;
}

interface RenderItems {
  readonly opaque: RenderItem[];
  readonly transparent: RenderItem[];
}

export function drawOrder(scene: Object3D, camera: Camera): ReadonlyArray<Object3D> {
  const { opaque, transparent } = listedBy(new ChunkCullingPipeline(), scene, camera);
  return [...opaque.toSorted(opaqueSort), ...transparent.toSorted(transparentSort)].map(
    ({ object }) => object,
  );
}

export function threesRenderList(scene: Object3D, camera: Camera): ReadonlyArray<RenderItem> {
  const { opaque, transparent } = listedBy(new StandardDrawingPipeline(), scene, camera);
  return [...opaque, ...transparent];
}

function listedBy(pipeline: StandardDrawingPipeline, scene: Object3D, camera: Camera): RenderItems {
  const opaque: RenderItem[] = [];
  const transparent: RenderItem[] = [];
  const list = {
    opaque,
    transparent,
    push: (
      object: Object3D,
      _geometry: unknown,
      material: Material,
      groupOrder: number,
      z: number,
    ) =>
      (material.transparent ? transparent : opaque).push({
        object,
        material,
        groupOrder,
        renderOrder: object.renderOrder,
        z,
      }),
  };
  Object.assign(pipeline, { renderer: { sortObjects: true } });
  const project = pipeline.project.bind(pipeline) as unknown as (
    object: Object3D,
    camera: Camera,
    groupOrder: number,
    renderList: typeof list,
    clippingContext: null,
  ) => void;
  const begin = pipeline.begin.bind(pipeline) as unknown as (
    camera: Camera,
    renderContext: object,
  ) => void;
  begin(camera, {});
  project(scene, camera, 0, list, null);
  return { opaque, transparent };
}
