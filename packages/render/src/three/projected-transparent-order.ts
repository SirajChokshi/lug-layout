import {
  ArrayCamera,
  Matrix4,
  Sphere,
  Vector4,
  WebGLCoordinateSystem,
  WebGPUCoordinateSystem,
  type Camera,
  type CoordinateSystem,
} from "three/webgpu";
import { MATRIX4_FLOATS } from "./instance-page.ts";

const RIGHT_PLANE = 0;
const LEFT_PLANE = 1;
const BOTTOM_PLANE = 2;
const TOP_PLANE = 3;
const FAR_PLANE = 4;
const NEAR_PLANE = 5;
const FRUSTUM_PLANES = 6;
const PLANE_FLOATS = 4;
const CACHED_FLOATS = 5;
const CACHED_W = 3;
const CACHED_RADIUS = 4;

export class ProjectedTransparentOrder {
  private clipZ = new Float64Array(0);
  private visible = new Uint32Array(0);
  private scratch = new Uint32Array(0);
  private readonly projScreen = new Matrix4();
  private readonly planes = new Float64Array(FRUSTUM_PLANES * PLANE_FLOATS);
  private readonly world = new Matrix4();
  private readonly bounds = new Sphere();
  private readonly clip = new Vector4();
  private readonly instance = new Matrix4();
  private cached = new Float64Array(0);

  get visibleItems(): Uint32Array {
    return this.visible;
  }

  reserve(items: number): void {
    if (items <= this.visible.length) return;
    this.clipZ = new Float64Array(items);
    this.visible = new Uint32Array(items);
    this.scratch = new Uint32Array(items);
  }

  project(
    camera: Camera,
    worlds: Float64Array,
    partSpheres: readonly [Sphere, ...Sphere[]],
    items: number,
  ): number {
    if (camera instanceof ArrayCamera) throw new Error("array cameras aren't reproduced");
    this.reserve(items);
    this.setCamera(camera);
    const depthSign = camera.reversedDepth ? -1 : 1;
    const parts = partSpheres.length;
    let visibleCount = 0;
    for (let first = 0; first < items; first += parts) {
      this.world.fromArray(worlds, (first / parts) * MATRIX4_FLOATS);
      for (let item = first; item < Math.min(first + parts, items); item++) {
        const part = partSpheres[item - first];
        if (!part || !this.inFrustum(this.bounds.copy(part).applyMatrix4(this.world))) continue;
        const centre = part.center;
        this.clipZ[item] =
          depthSign *
          this.clip
            .set(centre.x, centre.y, centre.z, 1)
            .applyMatrix4(this.world)
            .applyMatrix4(this.projScreen).z;
        this.visible[visibleCount++] = item;
      }
    }
    this.sortVisible(visibleCount);
    return visibleCount;
  }

  cacheInstances(
    source: Float32Array,
    from: number,
    parent: Matrix4,
    part: Sphere,
    items: number,
  ): void {
    this.reserve(items);
    if (this.cached.length < items * CACHED_FLOATS) {
      this.cached = new Float64Array(this.visible.length * CACHED_FLOATS);
    }
    const cached = this.cached;
    const centre = part.center;
    for (let item = 0; item < items; item++) {
      this.instance.fromArray(source, (from + item) * MATRIX4_FLOATS);
      this.world.multiplyMatrices(parent, this.instance);
      const clip = this.clip.set(centre.x, centre.y, centre.z, 1).applyMatrix4(this.world);
      const o = item * CACHED_FLOATS;
      cached[o] = clip.x;
      cached[o + 1] = clip.y;
      cached[o + 2] = clip.z;
      cached[o + CACHED_W] = clip.w;
      cached[o + CACHED_RADIUS] = part.radius * this.world.getMaxScaleOnAxis();
    }
  }

  projectCached(camera: Camera, items: number): number {
    if (camera instanceof ArrayCamera) throw new Error("array cameras aren't reproduced");
    this.setCamera(camera);
    const depthSign = camera.reversedDepth ? -1 : 1;
    const cached = this.cached;
    const bounds = this.bounds;
    const centre = bounds.center;
    const projection = this.projScreen.elements;
    const px = projection[2] ?? 0;
    const py = projection[6] ?? 0;
    const pz = projection[10] ?? 0;
    const pw = projection[14] ?? 0;
    let visibleCount = 0;
    for (let item = 0; item < items; item++) {
      const o = item * CACHED_FLOATS;
      const x = cached[o] ?? 0;
      const y = cached[o + 1] ?? 0;
      const z = cached[o + 2] ?? 0;
      const w = cached[o + CACHED_W] ?? 0;
      const inverse = 1 / w;
      centre.set(x * inverse, y * inverse, z * inverse);
      bounds.radius = cached[o + CACHED_RADIUS] ?? 0;
      if (!this.inFrustum(bounds)) continue;
      this.clipZ[item] = depthSign * (px * x + py * y + pz * z + pw * w);
      this.visible[visibleCount++] = item;
    }
    this.sortVisible(visibleCount);
    return visibleCount;
  }

  private setCamera(camera: Camera): void {
    this.projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.setPlanes(camera.coordinateSystem, camera.reversedDepth);
  }

  private setPlanes(coordinateSystem: CoordinateSystem, reversedDepth: boolean): void {
    const nearIsClipped = coordinateSystem === WebGLCoordinateSystem;
    if (!nearIsClipped && coordinateSystem !== WebGPUCoordinateSystem) {
      throw new Error(`unknown coordinate system ${String(coordinateSystem)}`);
    }
    const me = this.projScreen.elements;
    const planes = this.planes;
    for (let column = 0; column < PLANE_FLOATS; column++) {
      const m = column * PLANE_FLOATS;
      const row0 = me[m] ?? 0;
      const row1 = me[m + 1] ?? 0;
      const row2 = me[m + 2] ?? 0;
      const row3 = me[m + 3] ?? 0;
      planes[RIGHT_PLANE * PLANE_FLOATS + column] = row3 - row0;
      planes[LEFT_PLANE * PLANE_FLOATS + column] = row3 + row0;
      planes[BOTTOM_PLANE * PLANE_FLOATS + column] = row3 + row1;
      planes[TOP_PLANE * PLANE_FLOATS + column] = row3 - row1;
      planes[FAR_PLANE * PLANE_FLOATS + column] = reversedDepth ? row2 : row3 - row2;
      planes[NEAR_PLANE * PLANE_FLOATS + column] = reversedDepth
        ? row3 - row2
        : nearIsClipped
          ? row3 + row2
          : row2;
    }
    for (let o = 0; o < FRUSTUM_PLANES * PLANE_FLOATS; o += PLANE_FLOATS) {
      const x = planes[o] ?? 0;
      const y = planes[o + 1] ?? 0;
      const z = planes[o + 2] ?? 0;
      const inverseNormalLength = 1.0 / Math.sqrt(x * x + y * y + z * z);
      planes[o] = x * inverseNormalLength;
      planes[o + 1] = y * inverseNormalLength;
      planes[o + 2] = z * inverseNormalLength;
      planes[o + 3] = (planes[o + 3] ?? 0) * inverseNormalLength;
    }
  }

  private inFrustum(sphere: Sphere): boolean {
    const centre = sphere.center;
    const negRadius = -sphere.radius;
    for (let plane = 0; plane < FRUSTUM_PLANES; plane++) {
      const o = plane * PLANE_FLOATS;
      const distance =
        (this.planes[o] ?? 0) * centre.x +
        (this.planes[o + 1] ?? 0) * centre.y +
        (this.planes[o + 2] ?? 0) * centre.z +
        (this.planes[o + 3] ?? 0);
      if (distance < negRadius) return false;
    }
    return true;
  }

  private sortVisible(count: number): void {
    let from = this.visible;
    let to = this.scratch;
    for (let width = 1; width < count; width *= 2) {
      for (let start = 0; start < count; start += 2 * width) {
        const middle = Math.min(start + width, count);
        const end = Math.min(start + 2 * width, count);
        let left = start;
        let right = middle;
        for (let k = start; k < end; k++) {
          const rightFirst =
            right < end &&
            (left >= middle ||
              (this.clipZ[from[right] ?? 0] ?? 0) > (this.clipZ[from[left] ?? 0] ?? 0));
          to[k] = rightFirst ? (from[right++] ?? 0) : (from[left++] ?? 0);
        }
      }
      const swap = from;
      from = to;
      to = swap;
    }
    if (from === this.visible) return;
    for (let i = 0; i < count; i++) this.visible[i] = from[i] ?? 0;
  }
}
