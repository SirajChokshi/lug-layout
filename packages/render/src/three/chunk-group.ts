import { Box3, BundleGroup, Matrix4 } from "three/webgpu";

const placedBefore = new Matrix4();
let refreshes = 0;

export class ChunkGroup extends BundleGroup {
  readonly rowBox = new Box3();
  refresh = 0;
  eyeDistanceSq = 0;

  constructor(readonly keepsStill = false) {
    super();
  }

  rowsChanged(): void {
    this.needsUpdate = true;
  }

  uniformsChanged(): void {
    this.refresh = ++refreshes;
  }

  override updateMatrixWorld(force?: boolean): void {
    if (this.matrixAutoUpdate) this.updateMatrix();
    if (!this.matrixWorldNeedsUpdate && force !== true) return;
    placedBefore.copy(this.matrixWorld);
    const parent = this.parent;
    if (parent) this.matrixWorld.multiplyMatrices(parent.matrixWorld, this.matrix);
    else this.matrixWorld.copy(this.matrix);
    this.matrixWorldNeedsUpdate = false;
    if (!placedBefore.equals(this.matrixWorld)) this.uniformsChanged();
  }

  holdSphere(spheres: Float64Array, at: number): void {
    const x = spheres[at] ?? 0;
    const y = spheres[at + 1] ?? 0;
    const z = spheres[at + 2] ?? 0;
    const radius = spheres[at + 3] ?? 0;
    const { min, max } = this.rowBox;
    min.x = Math.min(min.x, x - radius);
    min.y = Math.min(min.y, y - radius);
    min.z = Math.min(min.z, z - radius);
    max.x = Math.max(max.x, x + radius);
    max.y = Math.max(max.y, y + radius);
    max.z = Math.max(max.z, z + radius);
  }
}
