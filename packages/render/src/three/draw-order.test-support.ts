import {
  Group,
  Line,
  Matrix4,
  Mesh,
  Points,
  StandardDrawingPipeline,
  Vector4,
  type Camera,
  type Material,
  type Object3D,
} from "three/webgpu";
import { opaqueSort, transparentSort } from "./tie-order.ts";

interface Drawn {
  readonly object: Object3D;
  readonly groupOrder: number;
  readonly renderOrder: number;
  readonly z: number;
}

export function drawOrder(scene: Object3D, camera: Camera): ReadonlyArray<Object3D> {
  const projected = new Matrix4().multiplyMatrices(
    camera.projectionMatrix,
    camera.matrixWorldInverse,
  );
  const point = new Vector4();
  const opaque: Drawn[] = [];
  const transparent: Drawn[] = [];
  const visit = (object: Object3D, groupOrder: number): void => {
    if (!object.visible) return;
    let order = groupOrder;
    if (object.layers.test(camera.layers)) {
      if (object instanceof Group) order = object.renderOrder;
      else if (object instanceof Mesh || object instanceof Line || object instanceof Points) {
        const { material } = object;
        if (!Array.isArray(material) && material.visible) {
          point.setFromMatrixPosition(object.matrixWorld).applyMatrix4(projected);
          const drawn = { object, groupOrder: order, renderOrder: object.renderOrder, z: point.z };
          (material.transparent ? transparent : opaque).push(drawn);
        }
      }
    }
    for (const child of object.children) visit(child, order);
  };
  visit(scene, 0);
  return [...opaque.toSorted(opaqueSort), ...transparent.toSorted(transparentSort)].map(
    (drawn) => drawn.object,
  );
}

interface RenderItem extends Drawn {
  readonly material: Material;
}

export function threesRenderList(scene: Object3D, camera: Camera): ReadonlyArray<RenderItem> {
  const items: RenderItem[] = [];
  const list = {
    push: (
      object: Object3D,
      _geometry: unknown,
      material: Material,
      groupOrder: number,
      z: number,
    ) => items.push({ object, material, groupOrder, renderOrder: object.renderOrder, z }),
  };
  const pipeline = new StandardDrawingPipeline();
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
  return items;
}
