import { INSTANCE_MATRIX_FLOATS, type ChunkInstances } from "@brr/render";

export function copiedChunk(chunk: ChunkInstances): ChunkInstances {
  const { count, studs } = chunk;
  return {
    originX: chunk.originX,
    originZ: chunk.originZ,
    count,
    partIndex: chunk.partIndex.slice(0, count),
    colorIndex: chunk.colorIndex.slice(0, count),
    matrices: chunk.matrices.slice(0, count * INSTANCE_MATRIX_FLOATS),
    ...(chunk.voxelized ? { voxelized: chunk.voxelized.slice(0, count) } : {}),
    studs: {
      count: studs.count,
      primitiveIndex: studs.primitiveIndex.slice(0, studs.count),
      colorIndex: studs.colorIndex.slice(0, studs.count),
      matrices: studs.matrices.slice(0, studs.count * INSTANCE_MATRIX_FLOATS),
    },
  };
}
