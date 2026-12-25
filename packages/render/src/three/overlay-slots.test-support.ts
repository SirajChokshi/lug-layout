import { InterleavedBufferAttribute, type BufferGeometry } from "three/webgpu";

export function slotBuffer(
  geometry: BufferGeometry,
  name: string,
): InterleavedBufferAttribute["data"] {
  const attribute = geometry.getAttribute(name);
  if (!(attribute instanceof InterleavedBufferAttribute)) {
    throw new Error("slots aren't interleaved");
  }
  return attribute.data;
}

export function slotRecord(geometry: BufferGeometry, slot: number) {
  const read = (name: string, size: number): number[] => {
    const attribute = geometry.getAttribute(name);
    return [
      attribute.getX(slot),
      attribute.getY(slot),
      attribute.getZ(slot),
      attribute.getW(slot),
    ].slice(0, size);
  };
  return {
    world: [0, 1, 2, 3].flatMap((column) => read(`slotWorld${column}`, 4)),
    normal: [0, 1, 2].flatMap((column) => read(`slotNormal${column}`, 3)),
    color: read("slotColor", 3),
  };
}

export function bitwiseEqual(a: ReadonlyArray<number>, b: ReadonlyArray<number>): boolean {
  return a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
}
