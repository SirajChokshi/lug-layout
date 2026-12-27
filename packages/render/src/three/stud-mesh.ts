import {
  InstancedBufferGeometry,
  Mesh,
  Sphere,
  type BufferGeometry,
  type InstancedBufferAttribute,
  type Material,
} from "three/webgpu";
import { fitStudSphere } from "./instance-spheres.ts";
import type { StudBasisTable } from "./stud-basis-table.ts";
import type { StudBatch } from "./stud-batches.ts";

const STUD_TRANSLATIONS = "studTranslations";
const STUD_BASIS_AND_COLOR_INDEX = "studBasisAndColorIndex";

function bindStudInstances(
  geometry: InstancedBufferGeometry,
  studTranslations: InstancedBufferAttribute,
  studBasisAndColorIndex: InstancedBufferAttribute,
  count: number,
): void {
  geometry.setAttribute(STUD_TRANSLATIONS, studTranslations);
  geometry.setAttribute(STUD_BASIS_AND_COLOR_INDEX, studBasisAndColorIndex);
  geometry.instanceCount = count;
}

export function studGeometry(
  primitive: BufferGeometry,
  studTranslations: InstancedBufferAttribute,
  studBasisAndColorIndex: InstancedBufferAttribute,
  count = studBasisAndColorIndex.count,
): InstancedBufferGeometry {
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(primitive.index);
  geometry.setAttribute("position", primitive.getAttribute("position"));
  geometry.setAttribute("normal", primitive.getAttribute("normal"));
  bindStudInstances(geometry, studTranslations, studBasisAndColorIndex, count);
  geometry.boundingSphere = primitive.boundingSphere?.clone() ?? null;
  return geometry;
}

export class StudMesh extends Mesh<InstancedBufferGeometry, Material> {
  readonly boundingSphere = new Sphere();
  batch: StudBatch | null = null;
  batchSlot = -1;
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

  get bases(): StudBasisTable {
    return this.studBases;
  }

  get capacity(): number {
    return this.studBasisAndColorIndex.count;
  }

  bind(translations: InstancedBufferAttribute, basisAndColorIndex: InstancedBufferAttribute): void {
    const count = this.near.instanceCount;
    this.studTranslations = translations;
    this.studBasisAndColorIndex = basisAndColorIndex;
    bindStudInstances(this.near, translations, basisAndColorIndex, count);
    if (this.shell) bindStudInstances(this.shell, translations, basisAndColorIndex, count);
    if (this.geometry !== this.near && this.geometry !== this.shell)
      bindStudInstances(this.geometry, translations, basisAndColorIndex, count);
  }

  setInstanceCount(count: number): void {
    this.near.instanceCount = count;
    if (this.shell) this.shell.instanceCount = count;
  }

  shellOf(source: BufferGeometry): InstancedBufferGeometry {
    if (this.shell && this.shellSource === source) return this.shell;
    this.shell = studGeometry(
      source,
      this.studTranslations,
      this.studBasisAndColorIndex,
      this.near.instanceCount,
    );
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
