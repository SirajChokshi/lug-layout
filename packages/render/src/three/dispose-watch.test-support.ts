import {
  InstancedBufferGeometry,
  LineSegments,
  Mesh,
  type Material,
  type Object3D,
} from "three/webgpu";

export type Renderable = Mesh | LineSegments;

export function renderablesUnder(...roots: ReadonlyArray<Object3D>): Renderable[] {
  const found: Renderable[] = [];
  for (const root of roots) {
    root.traverse((object) => {
      if (object instanceof Mesh || object instanceof LineSegments) found.push(object);
    });
  }
  return found;
}

function materialsOf(object: Renderable): ReadonlyArray<Material> {
  return Array.isArray(object.material) ? object.material : [object.material];
}

function drawnCount(object: Renderable): number {
  const { geometry } = object;
  return geometry instanceof InstancedBufferGeometry
    ? geometry.instanceCount
    : (geometry.getAttribute("position")?.count ?? 0);
}

export function drawState(objects: ReadonlyArray<Renderable>): ReadonlyArray<string> {
  return objects.map(
    (object) =>
      `${object.type} ${object.visible ? "shown" : "hidden"} ${object.parent ? "in" : "out of"} the scene, ${drawnCount(object)} drawn`,
  );
}

export class DisposeWatch {
  private readonly watched = new Set<Renderable>();
  private readonly listening = new Set<object>();
  private readonly disposed = new Set<object>();

  watch(objects: ReadonlyArray<Renderable>): void {
    for (const object of objects) {
      if (this.watched.has(object)) continue;
      this.watched.add(object);
      this.listen(object, (done) => object.addEventListener("dispose", done));
      const { geometry } = object;
      this.listen(geometry, (done) => geometry.addEventListener("dispose", done));
      for (const material of materialsOf(object)) {
        this.listen(material, (done) => material.addEventListener("dispose", done));
      }
    }
  }

  dropped(live: ReadonlyArray<Renderable>): {
    readonly disposed: number;
    readonly kept: number;
    readonly disposedByType: Readonly<Record<string, number>>;
  } {
    const shown = new Set(live);
    let disposed = 0;
    let kept = 0;
    const disposedByType: Record<string, number> = {};
    for (const object of this.watched) {
      if (shown.has(object)) continue;
      if (this.disposed.has(object)) {
        disposed++;
        disposedByType[object.type] = (disposedByType[object.type] ?? 0) + 1;
      } else kept++;
    }
    return { disposed, kept, disposedByType };
  }

  disposedAmong(objects: ReadonlyArray<Renderable>): ReadonlyArray<string> {
    return objects.flatMap((object) => [
      ...(this.disposed.has(object) ? [`${object.type} object`] : []),
      ...(this.disposed.has(object.geometry) ? [`${object.type} geometry`] : []),
      ...materialsOf(object).flatMap((material) =>
        this.disposed.has(material) ? [`${object.type} material`] : [],
      ),
    ]);
  }

  private listen(target: object, subscribe: (done: () => void) => void): void {
    if (this.listening.has(target)) return;
    this.listening.add(target);
    subscribe(() => this.disposed.add(target));
  }
}
