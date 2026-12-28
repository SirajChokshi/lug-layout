import type { BufferGeometry } from "three/webgpu";

export function markBodyCorners(geometry: BufferGeometry, corners: number): BufferGeometry {
  geometry.addGroup(0, corners);
  return geometry;
}

export function bodyCornersOf(geometry: BufferGeometry): number {
  return geometry.groups[0]?.count ?? geometry.index?.count ?? 0;
}
