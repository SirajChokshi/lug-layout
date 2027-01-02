import {
  BoxGeometry,
  DoubleSide,
  FrontSide,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshBasicNodeMaterial,
  type BufferGeometry,
} from "three/webgpu";
import { DIMMED_LEVEL_OPACITY } from "../plan-track-levels.ts";
import { COLOR_CHANNELS } from "../scene-backend.ts";
import { MATRIX4_FLOATS, type InstancePage } from "./instance-page.ts";
import { OPAQUE_ALPHA } from "./plastic-materials.ts";

export interface PlanPartMesh {
  readonly body: BufferGeometry | null;
  readonly fixed: ReadonlyArray<BufferGeometry>;
  readonly minX: number;
  readonly minY: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly maxZ: number;
}

const AXIS = 3;
const SEE_THROUGH_ORDER_STEP = 0.1;

function levelMaterial(fixed: boolean, dimmed: boolean, alpha: number): MeshBasicNodeMaterial {
  return new MeshBasicNodeMaterial({
    side: alpha < OPAQUE_ALPHA ? FrontSide : DoubleSide,
    forceSinglePass: true,
    vertexColors: fixed,
    transparent: true,
    depthWrite: !dimmed,
    opacity: (dimmed ? DIMMED_LEVEL_OPACITY : 1) * (alpha / OPAQUE_ALPHA),
  });
}

export function lowestCorner(e: Float32Array, m: number, mesh: PlanPartMesh): number {
  const ax = e[m + 1] ?? 0;
  const ay = e[m + 5] ?? 0;
  const az = e[m + 9] ?? 0;
  return (
    (e[m + 13] ?? 0) +
    ax * (ax < 0 ? mesh.maxX : mesh.minX) +
    ay * (ay < 0 ? mesh.maxY : mesh.minY) +
    az * (az < 0 ? mesh.maxZ : mesh.minZ)
  );
}

interface Run {
  readonly geometry: BufferGeometry;
  readonly colored: boolean;
  readonly paint: number;
  readonly alpha: number;
  readonly instances: number[];
  readonly pages: InstancePage[];
}

export class PlanLevelParts {
  private readonly materials = new Map<string, MeshBasicNodeMaterial>();
  private readonly box = new BoxGeometry(1, 1, 1);
  private readonly matrix = new Matrix4();

  private materialOf({ colored, paint, alpha }: Run): MeshBasicNodeMaterial {
    const dimmed = paint !== 0;
    const key = `${colored}:${dimmed}:${alpha}`;
    let material = this.materials.get(key);
    if (!material) {
      material = levelMaterial(colored, dimmed, alpha);
      this.materials.set(key, material);
    }
    return material;
  }

  meshes(
    pages: Iterable<InstancePage>,
    originX: number,
    originZ: number,
    meshOf: (part: number) => PlanPartMesh | null,
    wanted: (page: InstancePage, n: number) => boolean,
    paintOf: (page: InstancePage, n: number) => number,
    alphaOf: (page: InstancePage, n: number) => number,
    orders: ReadonlyArray<number>,
  ): InstancedMesh[] {
    const runs = new Map<string, Run>();
    const runOf = (
      part: number,
      slot: number,
      geometry: BufferGeometry,
      colored: boolean,
      paint: number,
      alpha: number,
    ) => {
      const key = `${part}:${slot}:${paint}:${alpha}`;
      let run = runs.get(key);
      if (!run) {
        run = { geometry, colored, paint, alpha, instances: [], pages: [] };
        runs.set(key, run);
      }
      return run;
    };
    for (const page of pages) {
      for (let n = 0; n < page.partCount; n++) {
        if (!wanted(page, n)) continue;
        const part = page.shape[n] ?? 0;
        const mesh = meshOf(part);
        if (!mesh) continue;
        const paint = paintOf(page, n);
        const alpha = alphaOf(page, n);
        const take = (run: Run) => {
          run.instances.push(n);
          run.pages.push(page);
        };
        if (mesh.body === null && mesh.fixed.length === 0) {
          take(runOf(part, -1, this.box, false, paint, alpha));
          continue;
        }
        if (mesh.body) take(runOf(part, 0, mesh.body, false, paint, alpha));
        mesh.fixed.forEach((geometry, f) =>
          take(runOf(part, f + 1, geometry, true, paint, OPAQUE_ALPHA)),
        );
      }
    }
    const out: InstancedMesh[] = [];
    for (const run of runs.values()) {
      const count = run.instances.length;
      const instanced = new InstancedMesh(run.geometry, this.materialOf(run), count);
      const colors = run.colored ? null : new Float32Array(count * COLOR_CHANNELS);
      for (let k = 0; k < count; k++) {
        const page = run.pages[k];
        const n = run.instances[k] ?? 0;
        if (!page) continue;
        const e = page.matrices;
        const m = n * MATRIX4_FLOATS;
        const matrix = this.matrix;
        matrix.fromArray(e, m);
        matrix.elements[12] = (matrix.elements[12] ?? 0) + page.originX - originX;
        matrix.elements[14] = (matrix.elements[14] ?? 0) + page.originZ - originZ;
        if (run.geometry === this.box) {
          const mesh = meshOf(page.shape[n] ?? 0);
          if (mesh) {
            const local = new Matrix4().makeScale(
              mesh.maxX - mesh.minX,
              mesh.maxY - mesh.minY,
              mesh.maxZ - mesh.minZ,
            );
            local.setPosition(
              (mesh.maxX + mesh.minX) / 2,
              (mesh.maxY + mesh.minY) / 2,
              (mesh.maxZ + mesh.minZ) / 2,
            );
            matrix.multiply(local);
          }
        }
        instanced.setMatrixAt(k, matrix);
        if (colors) {
          for (let c = 0; c < AXIS; c++)
            colors[k * COLOR_CHANNELS + c] = page.linearColors[n * COLOR_CHANNELS + c] ?? 0;
        }
      }
      if (colors) instanced.instanceColor = new InstancedBufferAttribute(colors, COLOR_CHANNELS);
      instanced.matrixAutoUpdate = false;
      instanced.frustumCulled = false;
      instanced.renderOrder =
        (orders[run.paint] ?? 0) + (run.alpha < OPAQUE_ALPHA ? SEE_THROUGH_ORDER_STEP : 0);
      out.push(instanced);
    }
    return out;
  }
}
