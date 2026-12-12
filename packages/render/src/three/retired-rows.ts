import type { MeshPage } from "./mesh-page.ts";
import type { ColorIndexedMesh } from "./plastic-materials.ts";
import { StudMesh } from "./stud-mesh.ts";

const MESH_KIND_VALUES = 4;
const MIRRORED_VALUES = 2;
const LOOK_SLOT_VALUES = 256;
const RETIRED_IN = "retiredIn";
export const KEPT_GENERATIONS = 6;

type RowMesh = ColorIndexedMesh | StudMesh;

function variantOf(meshes: MeshPage, row: number): number {
  const geometryIndex = meshes.geometryIndex[row] ?? 0;
  const lookSlot = meshes.lookSlot[row] ?? 0;
  const mirrored = meshes.mirrored[row] ?? 0;
  const kind = meshes.kind[row] ?? 0;
  return (
    ((geometryIndex * LOOK_SLOT_VALUES + lookSlot) * MIRRORED_VALUES + mirrored) *
      MESH_KIND_VALUES +
    kind
  );
}

function retiredIn(mesh: RowMesh): number {
  const generation: unknown = mesh.userData[RETIRED_IN];
  return typeof generation === "number" ? generation : 0;
}

class MeshStack<T extends RowMesh> {
  readonly items: Array<T | undefined> = [];
  size = 0;

  push(mesh: T): void {
    this.items[this.size++] = mesh;
  }

  pop(): T | undefined {
    if (this.size === 0) return undefined;
    const mesh = this.items[--this.size];
    this.items[this.size] = undefined;
    return mesh;
  }
}

class RowPool<T extends RowMesh> {
  private readonly byShape = new Map<number, Map<number, MeshStack<T>>>();

  push(meshes: MeshPage, row: number, mesh: T): void {
    const shape = meshes.shape[row] ?? 0;
    const variant = variantOf(meshes, row);
    let variants = this.byShape.get(shape);
    if (!variants) {
      variants = new Map();
      this.byShape.set(shape, variants);
    }
    let stack = variants.get(variant);
    if (!stack) {
      stack = new MeshStack();
      variants.set(variant, stack);
    }
    stack.push(mesh);
  }

  pop(meshes: MeshPage, row: number): T | undefined {
    return this.byShape
      .get(meshes.shape[row] ?? 0)
      ?.get(variantOf(meshes, row))
      ?.pop();
  }

  disposeRetiredBefore(generation: number): number {
    this.cutoff = generation;
    this.disposed = 0;
    this.byShape.forEach(this.disposeShape);
    return this.disposed;
  }

  private cutoff = 0;
  private disposed = 0;
  private readonly disposeStack = (stack: MeshStack<T>): void => {
    let kept = 0;
    for (let i = 0; i < stack.size; i++) {
      const mesh = stack.items[i];
      if (!mesh) continue;
      if (retiredIn(mesh) < this.cutoff) {
        mesh.dispose();
        this.disposed++;
      } else {
        stack.items[kept++] = mesh;
      }
    }
    for (let i = kept; i < stack.size; i++) stack.items[i] = undefined;
    stack.size = kept;
  };
  private readonly disposeShape = (variants: Map<number, MeshStack<T>>): void => {
    variants.forEach(this.disposeStack);
  };

  clear(): void {
    this.byShape.clear();
  }
}

export class RetiredRows {
  private readonly parts = new RowPool<ColorIndexedMesh>();
  private readonly studs = new RowPool<StudMesh>();
  private held = 0;
  private generation = 0;
  private retiredThisGeneration = false;

  retire(meshes: MeshPage, row: number, mesh: RowMesh): void {
    mesh.userData[RETIRED_IN] = this.generation;
    if (mesh instanceof StudMesh) this.studs.push(meshes, row, mesh);
    else this.parts.push(meshes, row, mesh);
    this.held++;
    this.retiredThisGeneration = true;
  }

  takePart(meshes: MeshPage, row: number): ColorIndexedMesh | undefined {
    const mesh = this.parts.pop(meshes, row);
    if (mesh) this.held--;
    return mesh;
  }

  takeStud(meshes: MeshPage, row: number): StudMesh | undefined {
    const mesh = this.studs.pop(meshes, row);
    if (mesh) this.held--;
    return mesh;
  }

  settle(): void {
    if (!this.retiredThisGeneration) return;
    this.disposeRetiredBefore(this.generation - KEPT_GENERATIONS);
    this.generation++;
    this.retiredThisGeneration = false;
  }

  disposeAll(): void {
    this.disposeRetiredBefore(Number.POSITIVE_INFINITY);
    this.parts.clear();
    this.studs.clear();
  }

  private disposeRetiredBefore(generation: number): void {
    if (this.held === 0) return;
    this.held -=
      this.parts.disposeRetiredBefore(generation) + this.studs.disposeRetiredBefore(generation);
  }
}
