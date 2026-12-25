import {
  BufferGeometry,
  Float32BufferAttribute,
  Mesh,
  MeshBasicNodeMaterial,
  type Camera,
} from "three/webgpu";
import { CHUNK_BUNDLE_RENDER_ORDER } from "./render-orders.ts";

interface EncodedState {
  readonly attributes: Record<string, unknown>;
  readonly bindingGroups: unknown[];
  pipeline: unknown;
  index: unknown;
}

interface OpenPass {
  readonly currentPass: Pick<GPURenderPassEncoder, "executeBundles">;
  readonly currentSets: EncodedState;
  readonly renderBundles: GPURenderBundle[];
}

interface PassKeeper {
  get(renderContext: unknown): unknown;
}

function keepsPasses(backend: object): backend is PassKeeper {
  return "get" in backend && typeof backend.get === "function";
}

function isOpenPass(pass: unknown): pass is OpenPass {
  return (
    typeof pass === "object" &&
    pass !== null &&
    "currentPass" in pass &&
    "currentSets" in pass &&
    "renderBundles" in pass &&
    Array.isArray(pass.renderBundles)
  );
}

export function replayBundles(backend: object, renderContext: unknown): void {
  const pass = keepsPasses(backend) ? backend.get(renderContext) : undefined;
  if (!isOpenPass(pass)) {
    throw new Error("this three.js backend keeps no open pass to replay chunk bundles in");
  }
  if (pass.renderBundles.length === 0) return;
  pass.currentPass.executeBundles(pass.renderBundles);
  pass.renderBundles.length = 0;
  const encoded = pass.currentSets;
  for (const slot in encoded.attributes) encoded.attributes[slot] = undefined;
  encoded.bindingGroups.length = 0;
  encoded.pipeline = null;
  encoded.index = null;
}

export class ChunkBundleSlot extends Mesh {
  constructor(replay: (camera: Camera) => void) {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0], 3));
    super(geometry, new MeshBasicNodeMaterial({ colorWrite: false, depthWrite: false }));
    this.count = 0;
    this.frustumCulled = false;
    this.matrixAutoUpdate = false;
    this.renderOrder = CHUNK_BUNDLE_RENDER_ORDER;
    this.onBeforeRender = (_renderer, _scene, camera) => replay(camera);
  }
}
