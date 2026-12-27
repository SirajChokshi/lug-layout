import {
  InstancedBufferAttribute,
  type InstancedBufferGeometry,
  type Mesh,
  type BufferGeometry,
  type TypedArray,
} from "three/webgpu";
import { MATRIX4_FLOATS, TRANSLATION_FLOATS } from "./instance-page.ts";
import { ColorIndexedMesh } from "./plastic-materials.ts";
import type { RowCells } from "./row-cells.ts";
import { StudMesh, studGeometry } from "./stud-mesh.ts";

class UploadedRange {
  private readonly range = { start: 0, count: 0 };

  constructor(readonly attribute: InstancedBufferAttribute) {}

  get itemSize(): number {
    return this.attribute.itemSize;
  }

  upload(items: number): void {
    const { attribute, range } = this;
    range.count = items * attribute.itemSize;
    if (attribute.updateRanges.length === 0) attribute.updateRanges.push(range);
    attribute.needsUpdate = true;
  }
}

function copyItem(
  from: TypedArray,
  to: TypedArray,
  source: number,
  target: number,
  size: number,
): void {
  for (let i = 0; i < size; i++) to[target * size + i] = from[source * size + i] ?? 0;
}

export interface RowCopy {
  readonly mesh: Mesh;
  fill(cells: RowCells, held: Uint8Array): number;
  dispose(): void;
}

class PartRowCopy implements RowCopy {
  readonly mesh: ColorIndexedMesh;
  private readonly matrices: UploadedRange;
  private readonly colorIndices: UploadedRange;
  private readonly colors: UploadedRange | null;

  constructor(private readonly row: ColorIndexedMesh) {
    const capacity = row.instanceMatrix.count;
    const colorIndices = new InstancedBufferAttribute(new Uint32Array(capacity), 1);
    this.mesh = new ColorIndexedMesh(row.geometry, row.material, capacity, colorIndices);
    this.matrices = new UploadedRange(this.mesh.instanceMatrix);
    this.colorIndices = new UploadedRange(colorIndices);
    this.colors = this.copyOfColors(row.instanceColor);
  }

  fill({ cellOf, instances }: RowCells, held: Uint8Array): number {
    const { row, mesh, matrices, colorIndices, colors } = this;
    const from = row.instanceMatrix.array;
    const fromIndices = row.instanceColorIndex.array;
    const to = matrices.attribute.array;
    const toIndices = colorIndices.attribute.array;
    let copied = 0;
    for (let i = 0; i < instances; i++) {
      if (held[cellOf[i] ?? 0] === 0) continue;
      copyItem(from, to, i, copied, MATRIX4_FLOATS);
      if (colors && row.instanceColor) {
        copyItem(row.instanceColor.array, colors.attribute.array, i, copied, colors.itemSize);
      }
      toIndices[copied++] = fromIndices[i] ?? 0;
    }
    mesh.geometry = row.geometry;
    mesh.count = copied;
    matrices.upload(copied);
    colorIndices.upload(copied);
    colors?.upload(copied);
    return copied;
  }

  dispose(): void {
    this.mesh.dispose();
  }

  private copyOfColors(colors: InstancedBufferAttribute | null): UploadedRange | null {
    if (!colors) return null;
    const copy = new InstancedBufferAttribute(
      new Float32Array(colors.array.length),
      colors.itemSize,
    );
    this.mesh.instanceColor = copy;
    return new UploadedRange(copy);
  }
}

class StudRowCopy implements RowCopy {
  readonly mesh: StudMesh;
  private source: BufferGeometry;
  private readonly translations: UploadedRange;
  private readonly basisAndColorIndex: UploadedRange;

  constructor(private readonly row: StudMesh) {
    const { capacity } = row;
    const translations = new Float32Array(capacity * TRANSLATION_FLOATS);
    this.translations = new UploadedRange(
      new InstancedBufferAttribute(translations, TRANSLATION_FLOATS),
    );
    this.basisAndColorIndex = new UploadedRange(
      new InstancedBufferAttribute(new Uint32Array(capacity), 1),
    );
    this.source = row.geometry;
    this.mesh = new StudMesh(
      this.geometryOf(row.geometry),
      row.material,
      this.translations.attribute,
      this.basisAndColorIndex.attribute,
      row.studBases,
    );
  }

  fill({ cellOf, instances }: RowCells, held: Uint8Array): number {
    const { row, mesh, translations, basisAndColorIndex } = this;
    const from = row.studTranslations.array;
    const fromBasis = row.studBasisAndColorIndex.array;
    const to = translations.attribute.array;
    const toBasis = basisAndColorIndex.attribute.array;
    let copied = 0;
    for (let i = 0; i < instances; i++) {
      if (held[cellOf[i] ?? 0] === 0) continue;
      copyItem(from, to, i, copied, TRANSLATION_FLOATS);
      toBasis[copied++] = fromBasis[i] ?? 0;
    }
    if (this.source !== row.geometry) {
      this.source = row.geometry;
      mesh.geometry = this.geometryOf(row.geometry);
    }
    mesh.geometry.instanceCount = copied;
    translations.upload(copied);
    basisAndColorIndex.upload(copied);
    return copied;
  }

  dispose(): void {
    this.mesh.dispose();
  }

  private geometryOf(source: BufferGeometry): InstancedBufferGeometry {
    const { translations, basisAndColorIndex } = this;
    return studGeometry(source, translations.attribute, basisAndColorIndex.attribute);
  }
}

export function copyOfRow(row: ColorIndexedMesh | StudMesh): RowCopy {
  const copy = row instanceof StudMesh ? new StudRowCopy(row) : new PartRowCopy(row);
  copy.mesh.matrixAutoUpdate = false;
  return copy;
}
