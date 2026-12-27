import { CHUNK_LDU } from "@brr/math";
import { Fn, mat4, modelWorldMatrix, renderGroup, select, uniform, vec4 } from "three/tsl";
import { Matrix4, Vector2, type Object3D, type WebGPURenderer } from "three/webgpu";

const CHUNK_MARKER_ELEMENT = 3;

export class ChunkRenderOrigin {
  private readonly chunks = new WeakMap<Object3D, Vector2>();
  private readonly origin = new Vector2();
  private readonly stable = new Matrix4();

  constructor() {
    this.stable.elements[CHUNK_MARKER_ELEMENT] = 1;
  }

  add(group: Object3D, originX: number, originZ: number): void {
    if (!Number.isInteger(originX / CHUNK_LDU) || !Number.isInteger(originZ / CHUNK_LDU)) {
      this.chunks.delete(group);
      return;
    }
    const chunk = this.chunks.get(group);
    if (chunk) chunk.set(originX / CHUNK_LDU, originZ / CHUNK_LDU);
    else this.chunks.set(group, new Vector2(originX / CHUNK_LDU, originZ / CHUNK_LDU));
  }

  set(originX: number, originZ: number): void {
    this.origin.set(originX / CHUNK_LDU, originZ / CHUNK_LDU);
  }

  install(renderer: WebGPURenderer): void {
    const origin = uniform(this.origin).setGroup(renderGroup);
    const stored = uniform(new Matrix4()).onObjectUpdate(({ object }) => {
      if (!object) return this.stable;
      const parent = object.parent;
      const chunk =
        parent && object.matrixWorld === parent.matrixWorld ? this.chunks.get(parent) : undefined;
      if (!chunk) return object.matrixWorld;
      this.stable.elements[12] = chunk.x;
      this.stable.elements[14] = chunk.y;
      return this.stable;
    });
    const matrix = Fn(() => {
      const t = stored.mul(vec4(0, 0, 0, 1));
      const chunk = mat4(
        vec4(1, 0, 0, 0),
        vec4(0, 1, 0, 0),
        vec4(0, 0, 1, 0),
        vec4(t.x.sub(origin.x).mul(CHUNK_LDU), 0, t.z.sub(origin.y).mul(CHUNK_LDU), 1),
      );
      const isChunk = stored.mul(vec4(1, 0, 0, 0)).w.equal(1);
      return select(isChunk, chunk, stored);
    })().toVar("chunkWorldMatrix");

    const context = renderer.contextNode.value;
    if (typeof context === "object" && context !== null) {
      Object.assign(context, {
        overrideNodes: new Map([[modelWorldMatrix, () => matrix]]),
      });
    }
  }
}
