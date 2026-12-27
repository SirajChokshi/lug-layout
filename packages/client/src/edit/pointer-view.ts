import {
  PROJECTED_IN_VIEW,
  PROJECTED_NDC_X,
  PROJECTED_NDC_Y,
  RAY_FLOATS,
  type ISceneBackend,
} from "@brr/render";

const SAMPLE_NDC = [
  [0, 0],
  [1, 0],
  [0, 1],
] as const;
const AXES = 3;
const DIRECTION = 3;
const MIDDLE = 0;
const RIGHT = RAY_FLOATS;
const UP = 2 * RAY_FLOATS;

export class PointerView {
  private readonly rays = new Float64Array(SAMPLE_NDC.length * RAY_FLOATS);
  private readonly sample = new Float64Array(RAY_FLOATS);

  capture(backend: Pick<ISceneBackend, "rayThrough">): void {
    for (let i = 0; i < SAMPLE_NDC.length; i++) {
      const at = SAMPLE_NDC[i];
      if (at === undefined) continue;
      backend.rayThrough(at[0], at[1], this.sample);
      this.rays.set(this.sample, i * RAY_FLOATS);
    }
  }

  copy(view: PointerView): void {
    this.rays.set(view.rays);
  }

  sameAs(view: PointerView): boolean {
    for (let i = 0; i < this.rays.length; i++) if (this.rays[i] !== view.rays[i]) return false;
    return true;
  }

  rayThrough(ndcX: number, ndcY: number, out: Float64Array): void {
    let squared = 0;
    for (let axis = 0; axis < AXES; axis++) {
      out[axis] =
        this.at(MIDDLE + axis) +
        ndcX * this.originStep(RIGHT, axis) +
        ndcY * this.originStep(UP, axis);
      const along =
        this.at(MIDDLE + DIRECTION + axis) +
        ndcX * this.directionStep(RIGHT, axis) +
        ndcY * this.directionStep(UP, axis);
      out[DIRECTION + axis] = along;
      squared += along * along;
    }
    const unit = 1 / (Math.sqrt(squared) || 1);
    for (let i = DIRECTION; i < RAY_FLOATS; i++) out[i] = (out[i] ?? 0) * unit;
  }

  projectToNdc(x: number, y: number, z: number, out: Float64Array, offset: number): void {
    const fromX = x - this.at(0);
    const fromY = y - this.at(1);
    const fromZ = z - this.at(2);
    const depth = fromX * this.at(3) + fromY * this.at(4) + fromZ * this.at(5);
    out[offset + PROJECTED_NDC_X] = this.across(RIGHT, fromX, fromY, fromZ, depth);
    out[offset + PROJECTED_NDC_Y] = this.across(UP, fromX, fromY, fromZ, depth);
    out[offset + PROJECTED_IN_VIEW] = depth > 0 ? 1 : 0;
  }

  private across(side: number, x: number, y: number, z: number, depth: number): number {
    let along = 0;
    let squared = 0;
    for (let axis = 0; axis < AXES; axis++) {
      const step = this.originStep(side, axis) + depth * this.directionStep(side, axis);
      along += (axis === 0 ? x : axis === 1 ? y : z) * step;
      squared += step * step;
    }
    return squared === 0 ? 0 : along / squared;
  }

  private originStep(side: number, axis: number): number {
    return this.at(side + axis) - this.at(MIDDLE + axis);
  }

  private directionStep(side: number, axis: number): number {
    const facing =
      this.at(side + 3) * this.at(3) +
      this.at(side + 4) * this.at(4) +
      this.at(side + 5) * this.at(5);
    return this.at(side + DIRECTION + axis) / facing - this.at(MIDDLE + DIRECTION + axis);
  }

  private at(index: number): number {
    return this.rays[index] ?? 0;
  }
}
