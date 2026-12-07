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

const STUD_TRANSLATIONS = "studTranslations";
const STUD_BASIS_AND_COLOR_INDEX = "studBasisAndColorIndex";

function bindStudInstances(
  geometry: InstancedBufferGeometry,
  studTranslations: InstancedBufferAttribute,
  studBasisAndColorIndex: InstancedBufferAttribute,
): void {
  geometry.setAttribute(STUD_TRANSLATIONS, studTranslations);
  geometry.setAttribute(STUD_BASIS_AND_COLOR_INDEX, studBasisAndColorIndex);
  geometry.instanceCount = studBasisAndColorIndex.count;
}

export function studGeometry(
  primitive: BufferGeometry,
  studTranslations: InstancedBufferAttribute,
  studBasisAndColorIndex: InstancedBufferAttribute,
): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(primitive.index);
  geometry.setAttribute("position", primitive.getAttribute("position"));
  geometry.setAttribute("normal", primitive.getAttribute("normal"));
  bindStudInstances(geometry, studTranslations, studBasisAndColorIndex);
  geometry.boundingSphere = primitive.boundingSphere?.clone() ?? null;
  return geometry;
}

export class StudMesh extends Mesh<InstancedBufferGeometry, Material> {
  readonly boundingSphere = new Sphere();
  private shell: InstancedBufferGeometry | null = null;
  private shellSource: BufferGeometry | null = null;

  constructor(
    readonly near: InstancedBufferGeometry,
    material: Material,
    public studTranslations: InstancedBufferAttribute,
    public studBasisAndColorIndex: InstancedBufferAttribute,
    private readonly studBases: StudBasisTable,
  ) {
    super(near, material);
  }

  bindInstances(
    studTranslations: InstancedBufferAttribute,
    studBasisAndColorIndex: InstancedBufferAttribute,
  ): void {
    this.studTranslations = studTranslations;
    this.studBasisAndColorIndex = studBasisAndColorIndex;
    bindStudInstances(this.near, studTranslations, studBasisAndColorIndex);
    if (this.shell) bindStudInstances(this.shell, studTranslations, studBasisAndColorIndex);
  }

  shellOf(source: BufferGeometry): InstancedBufferGeometry {
    if (this.shell && this.shellSource === source) return this.shell;
    this.shell = studGeometry(source, this.studTranslations, this.studBasisAndColorIndex);
    this.shellSource = source;
    return this.shell;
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
