import type { PartAsset, StudPrimitiveAsset } from "@brr/catalog";
import {
  INHERIT_COLOR,
  MATRIX_FLOATS,
  type PartMesh,
  type ThumbnailBox,
  type ThumbnailColor,
  type ThumbnailScene,
} from "@brr/catalog/thumbnail";
import type { ChunkInstances } from "@brr/render";
import type { ColorTable } from "../scene/viewer-scene.ts";

export interface ItemThumbnail {
  readonly scene: ThumbnailScene;
  readonly colors: ReadonlyArray<ThumbnailColor>;
}

export function studPrimitiveMeshes(
  studPrimitives: ReadonlyArray<StudPrimitiveAsset>,
): ReadonlyArray<PartMesh> {
  return studPrimitives.map(({ mesh }) => ({
    positions: mesh.positions,
    normals: mesh.normals,
    groups: [{ ldrawColor: INHERIT_COLOR, indices: mesh.indices }],
  }));
}

class SceneMeshes {
  readonly meshes: PartMesh[] = [];
  private readonly slots = new Map<PartMesh, number>();
  readonly codes = new Set<number>();

  slotOf(mesh: PartMesh): number {
    let slot = this.slots.get(mesh);
    if (slot === undefined) {
      slot = this.meshes.length;
      this.meshes.push(mesh);
      this.slots.set(mesh, slot);
      for (const group of mesh.groups) {
        if (group.ldrawColor !== INHERIT_COLOR) this.codes.add(group.ldrawColor);
      }
    }
    return slot;
  }
}

export function itemThumbnail(
  model: ChunkInstances,
  parts: ReadonlyArray<PartAsset>,
  studMeshes: ReadonlyArray<PartMesh>,
  colors: ColorTable,
  box: ThumbnailBox,
): ItemThumbnail {
  const { studs } = model;
  const count = model.count + studs.count;
  const mesh = new Uint32Array(count);
  const color = new Uint16Array(count);
  const matrices = new Float32Array(count * MATRIX_FLOATS);
  const scene = new SceneMeshes();
  for (let i = 0; i < model.count; i++) {
    const part = parts[model.partIndex[i] ?? 0];
    if (!part) throw new Error(`thumbnail instance ${i} names a missing part`);
    mesh[i] = scene.slotOf(part.mesh);
    color[i] = colors.codeAt(model.colorIndex[i] ?? 0);
  }
  matrices.set(model.matrices.subarray(0, model.count * MATRIX_FLOATS));
  for (let s = 0; s < studs.count; s++) {
    const stud = studMeshes[studs.primitiveIndex[s] ?? 0];
    if (!stud) throw new Error(`thumbnail stud ${s} names a missing stud primitive`);
    mesh[model.count + s] = scene.slotOf(stud);
    color[model.count + s] = colors.codeAt(studs.colorIndex[s] ?? 0);
  }
  matrices.set(
    studs.matrices.subarray(0, studs.count * MATRIX_FLOATS),
    model.count * MATRIX_FLOATS,
  );
  for (const code of color) scene.codes.add(code);
  return {
    scene: { meshes: scene.meshes, count, mesh, color, matrices, box },
    colors: colors.thumbnailColors(scene.codes),
  };
}
