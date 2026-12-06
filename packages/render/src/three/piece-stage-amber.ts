import { InstancedBufferAttribute, type Group } from "three/webgpu";
import { GHOST_PART_REFUSED } from "../scene-backend.ts";
import { grownCapacity } from "./grown-capacity.ts";
import type { MeshPage } from "./mesh-page.ts";
import { ColorIndexedMesh, showPieceStageAmber } from "./plastic-materials.ts";
import { StudMesh } from "./stud-mesh.ts";

export const STAGE_AMBER_SHOWN = 1;
export const STAGE_AMBER_HIDDEN = 0;

export function writePieceStageAmber(
  holder: Group,
  meshes: MeshPage,
  marks: Uint8Array,
  rows: InstancedBufferAttribute[],
): void {
  for (let row = 0; row < meshes.kind.length; row++) {
    const mesh = holder.children[row];
    if (!(mesh instanceof ColorIndexedMesh) && !(mesh instanceof StudMesh)) {
      throw new Error(`ghost mesh row ${row} has no per-instance stage amber to set`);
    }
    const start = meshes.start[row] ?? 0;
    const count = Math.max(meshes.nearCount[row] ?? 0, meshes.shellCount[row] ?? 0);
    let amber = rows[row];
    if (!amber || amber.count < count) {
      amber?.dispose();
      amber = new InstancedBufferAttribute(
        new Float32Array(grownCapacity(amber?.count ?? 0, count)),
        1,
      );
      rows[row] = amber;
    }
    const values = amber.array;
    let changed = false;
    for (let i = 0; i < count; i++) {
      const shown =
        marks[start + i] === GHOST_PART_REFUSED ? STAGE_AMBER_HIDDEN : STAGE_AMBER_SHOWN;
      if (values[i] !== shown) {
        values[i] = shown;
        changed = true;
      }
    }
    if (changed) amber.needsUpdate = true;
    showPieceStageAmber(mesh, amber);
  }
}
