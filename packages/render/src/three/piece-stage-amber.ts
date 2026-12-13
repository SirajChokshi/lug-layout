import type { InstancedBufferAttribute, Object3D } from "three/webgpu";
import { GHOST_PART_REFUSED } from "../scene-backend.ts";
import { showPieceStageAmber } from "./plastic-materials.ts";

export const STAGE_AMBER_SHOWN = 1;
export const STAGE_AMBER_HIDDEN = 0;

export function writePieceStageAmber(
  mesh: Object3D,
  amber: InstancedBufferAttribute,
  marks: Uint8Array,
  start: number,
  count: number,
): void {
  const values = amber.array;
  let changed = false;
  for (let i = 0; i < count; i++) {
    const shown = marks[start + i] === GHOST_PART_REFUSED ? STAGE_AMBER_HIDDEN : STAGE_AMBER_SHOWN;
    if (values[i] !== shown) {
      values[i] = shown;
      changed = true;
    }
  }
  if (changed) amber.needsUpdate = true;
  showPieceStageAmber(mesh, amber);
}
