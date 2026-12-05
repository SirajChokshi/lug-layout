import {
  InstancedBufferGeometry,
  InstancedMesh,
  Mesh,
  Sphere,
  type BufferGeometry,
  type InstancedBufferAttribute,
  type Material,
  type Object3D,
} from "three/webgpu";
import { fitStudSphere } from "./instance-spheres.ts";
import type { StudBasisTable } from "./stud-basis-table.ts";

export function studGeometry(
  primitive: BufferGeometry,
  studTranslations: InstancedBufferAttribute,
  studBasisAndColorIndex: InstancedBufferAttribute,
): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(primitive.index);
  geometry.setAttribute("position", primitive.getAttribute("position"));
  geometry.setAttribute("normal", primitive.getAttribute("normal"));
  geometry.setAttribute("studTranslations", studTranslations);
  geometry.setAttribute("studBasisAndColorIndex", studBasisAndColorIndex);
  geometry.boundingSphere = primitive.boundingSphere?.clone() ?? null;
  geometry.instanceCount = studBasisAndColorIndex.count;
  return geometry;
}

export class StudMesh extends Mesh<InstancedBufferGeometry, Material> {
  readonly boundingSphere = new Sphere();

  constructor(
    geometry: InstancedBufferGeometry,
    material: Material,
    readonly studTranslations: InstancedBufferAttribute,
    readonly studBasisAndColorIndex: InstancedBufferAttribute,
    private readonly studBases: StudBasisTable,
  ) {
    super(geometry, material);
  }

  computeBoundingSphere(): void {
    fitStudSphere(this, this.studBases.columns);
  }

  override dispose(): void {
    super.dispose();
    this.studTranslations.dispose();
    this.studBasisAndColorIndex.dispose();
  }
}

export function isInstanced(object: Object3D): object is InstancedMesh | StudMesh {
  return object instanceof InstancedMesh || object instanceof StudMesh;
}
