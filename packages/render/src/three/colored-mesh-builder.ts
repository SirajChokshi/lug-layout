import type { MeshArrays } from "@brr/catalog";

export interface ColoredMeshArrays extends MeshArrays {
  readonly colors: Float32Array;
}

interface ColoredPiece {
  readonly mesh: MeshArrays;
  readonly color: Float32Array;
}

export class ColoredMeshBuilder {
  private readonly pieces: ColoredPiece[] = [];
  private indexCount = 0;
  private mostVertices = 0;

  add(mesh: MeshArrays, color: Float32Array): void {
    this.pieces.push({ mesh, color: color.slice() });
    this.indexCount += mesh.indices.length;
    this.mostVertices = Math.max(this.mostVertices, mesh.positions.length / 3);
  }

  get corners(): number {
    return this.indexCount;
  }

  build(): ColoredMeshArrays | undefined {
    if (this.indexCount === 0) return undefined;
    const indices = new Uint32Array(this.indexCount);
    const sources = new Uint32Array(this.indexCount);
    const vertexEnds = this.keepUsedVertices(indices, sources);
    const vertices = vertexEnds.at(-1) ?? 0;
    const positions = new Float32Array(vertices * 3);
    const normals = new Float32Array(vertices * 3);
    const colors = new Float32Array(vertices * 3);
    let vertex = 0;
    this.pieces.forEach(({ mesh, color }, piece) => {
      for (const end = vertexEnds[piece] ?? 0; vertex < end; vertex++) {
        const source = (sources[vertex] ?? 0) * 3;
        const target = vertex * 3;
        positions[target] = mesh.positions[source] ?? 0;
        positions[target + 1] = mesh.positions[source + 1] ?? 0;
        positions[target + 2] = mesh.positions[source + 2] ?? 0;
        normals[target] = mesh.normals[source] ?? 0;
        normals[target + 1] = mesh.normals[source + 1] ?? 0;
        normals[target + 2] = mesh.normals[source + 2] ?? 0;
        colors.set(color, target);
      }
    });
    return { positions, normals, indices, colors };
  }

  private keepUsedVertices(indices: Uint32Array, sources: Uint32Array): ReadonlyArray<number> {
    const keptAs = new Uint32Array(this.mostVertices);
    let index = 0;
    let kept = 0;
    return this.pieces.map(({ mesh }) => {
      keptAs.fill(0);
      for (let i = 0; i < mesh.indices.length; i++) {
        const source = mesh.indices[i] ?? 0;
        let next = keptAs[source] ?? 0;
        if (next === 0) {
          sources[kept] = source;
          next = ++kept;
          keptAs[source] = next;
        }
        indices[index++] = next - 1;
      }
      return kept;
    });
  }
}
