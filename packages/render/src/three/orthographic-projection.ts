import {
  WebGLCoordinateSystem,
  WebGPUCoordinateSystem,
  type OrthographicCamera,
} from "three/webgpu";

export function writeOrthographicProjection(
  camera: OrthographicCamera,
  projection: Float64Array,
): void {
  const view = camera.view;
  const coordinateSystem = camera.coordinateSystem;
  if (
    (view !== null && view.enabled) ||
    (coordinateSystem !== WebGLCoordinateSystem && coordinateSystem !== WebGPUCoordinateSystem)
  ) {
    camera.updateProjectionMatrix();
    return;
  }
  const doubleZoom = 2 * camera.zoom;
  const halfWidth = (camera.right - camera.left) / doubleZoom;
  const halfHeight = (camera.top - camera.bottom) / doubleZoom;
  const centreX = (camera.right + camera.left) / 2;
  const centreY = (camera.top + camera.bottom) / 2;
  const left = centreX - halfWidth;
  const right = centreX + halfWidth;
  const top = centreY + halfHeight;
  const bottom = centreY - halfHeight;
  const near = camera.near;
  const far = camera.far;
  let depthScale: number;
  let depthOffset: number;
  if (camera.reversedDepth) {
    depthScale = 1 / (far - near);
    depthOffset = far / (far - near);
  } else if (coordinateSystem === WebGLCoordinateSystem) {
    depthScale = -2 / (far - near);
    depthOffset = -(far + near) / (far - near);
  } else {
    depthScale = -1 / (far - near);
    depthOffset = -near / (far - near);
  }
  projection.fill(0);
  projection[0] = 2 / (right - left);
  projection[5] = 2 / (top - bottom);
  projection[10] = depthScale;
  projection[12] = -(right + left) / (right - left);
  projection[13] = -(top + bottom) / (top - bottom);
  projection[14] = depthOffset;
  projection[15] = 1;
  camera.projectionMatrix.fromArray(projection);
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
}
