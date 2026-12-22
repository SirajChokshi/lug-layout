import {
  BoxGeometry,
  DoubleSide,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshBasicNodeMaterial,
  type BufferGeometry,
} from "three/webgpu";
import { DIMMED_LEVEL_OPACITY } from "../plan-track-levels.ts";
import { COLOR_CHANNELS } from "../scene-backend.ts";
import { MATRIX4_FLOATS, type InstancePage } from "./instance-page.ts";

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
function bodyMaterial(dimmed: boolean): MeshBasicNodeMaterial {
  const material = new MeshBasicNodeMaterial({
    side: DoubleSide,
    transparent: dimmed,
    depthWrite: !dimmed,
    opacity: dimmed ? DIMMED_LEVEL_OPACITY : 1,
  });
  return material;
}

function fixedMaterial(dimmed: boolean): MeshBasicNodeMaterial {
  return new MeshBasicNodeMaterial({
    side: DoubleSide,
    vertexColors: true,
    transparent: dimmed,
    depthWrite: !dimmed,
    opacity: dimmed ? DIMMED_LEVEL_OPACITY : 1,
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
  readonly dimmed: boolean;
  readonly instances: number[];
  readonly pages: InstancePage[];
}

export class PlanLevelParts {
  readonly shared = new WeakSet<BufferGeometry>();
  private readonly materials = {
    body: bodyMaterial(false),
    dimmedBody: bodyMaterial(true),
    fixed: fixedMaterial(false),
    dimmedFixed: fixedMaterial(true),
  };
  private readonly box = new BoxGeometry(1, 1, 1);
  private readonly matrix = new Matrix4();

  constructor() {
    this.shared.add(this.box);
  }

  meshes(
    pages: Iterable<InstancePage>,
    originX: number,
    originZ: number,
    meshOf: (part: number) => PlanPartMesh | null,
    wanted: (page: InstancePage, n: number) => boolean,
    dimmedOf: (page: InstancePage, n: number, mesh: PlanPartMesh) => boolean,
    solidOrder: number,
    dimmedOrder: number,
  ): InstancedMesh[] {
    const runs = new Map<string, Run>();
    const runOf = (
      part: number,
      slot: number,
      geometry: BufferGeometry,
      colored: boolean,
      dimmed: boolean,
    ) => {
      const key = `${part}:${slot}:${dimmed ? 1 : 0}`;
      let run = runs.get(key);
      if (!run) {
        run = { geometry, colored, dimmed, instances: [], pages: [] };
        runs.set(key, run);
        this.shared.add(geometry);
      }
      return run;
    };
    for (const page of pages) {
      for (let n = 0; n < page.partCount; n++) {
        if (!wanted(page, n)) continue;
        const part = page.shape[n] ?? 0;
        const mesh = meshOf(part);
        if (!mesh) continue;
        const dimmed = dimmedOf(page, n, mesh);
        const take = (run: Run) => {
          run.instances.push(n);
          run.pages.push(page);
        };
        if (mesh.body === null && mesh.fixed.length === 0) {
          take(runOf(part, -1, this.box, false, dimmed));
          continue;
        }
        if (mesh.body) take(runOf(part, 0, mesh.body, false, dimmed));
        mesh.fixed.forEach((geometry, f) => take(runOf(part, f + 1, geometry, true, dimmed)));
      }
    }
    const out: InstancedMesh[] = [];
    for (const run of runs.values()) {
      const count = run.instances.length;
      const material = run.colored
        ? run.dimmed
          ? this.materials.dimmedFixed
          : this.materials.fixed
        : run.dimmed
          ? this.materials.dimmedBody
          : this.materials.body;
      const instanced = new InstancedMesh(run.geometry, material, count);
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
      instanced.renderOrder = run.dimmed ? dimmedOrder : solidOrder;
      out.push(instanced);
    }
    return out;
  }
}
