import { Box3, Sphere } from "three/webgpu";

export function boxAround(positions: Float32Array): Box3 {
  const box = new Box3();
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let v = 0; v + 2 < positions.length; v += 3) {
    const x = positions[v] ?? 0;
    const y = positions[v + 1] ?? 0;
    const z = positions[v + 2] ?? 0;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    minZ = Math.min(minZ, z);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    maxZ = Math.max(maxZ, z);
  }
  box.min.set(minX, minY, minZ);
  box.max.set(maxX, maxY, maxZ);
  return box;
}

export function sphereAround(positions: Float32Array, box: Box3): Sphere {
  const sphere = new Sphere();
  const { x: centreX, y: centreY, z: centreZ } = box.getCenter(sphere.center);
  let farthest = 0;
  for (let v = 0; v + 2 < positions.length; v += 3) {
    const x = centreX - (positions[v] ?? 0);
    const y = centreY - (positions[v + 1] ?? 0);
    const z = centreZ - (positions[v + 2] ?? 0);
    farthest = Math.max(farthest, x * x + y * y + z * z);
  }
  sphere.radius = Math.sqrt(farthest);
  return sphere;
}
