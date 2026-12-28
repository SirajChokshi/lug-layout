import { vi } from "vitest";
import type { LookSettings } from "../scene-backend.ts";
import { ThreeSceneBackend } from "./three-scene-backend.ts";

const CANVAS_WIDTH_PX = 640;
const CANVAS_HEIGHT_PX = 480;
export const LARGEST_TEXTURE_PX = 8_192;
const ADAPTER_INFO = { vendor: "counting", architecture: "", device: "", description: "" };

export interface GpuFrame {
  readonly shaderModules: number;
  readonly pipelines: number;
  readonly bindGroups: number;
  readonly draws: number;
}

type FrameTally = { -readonly [Key in keyof GpuFrame]: GpuFrame[Key] };

const NOTHING_COUNTED: GpuFrame = { shaderModules: 0, pipelines: 0, bindGroups: 0, draws: 0 };

class CountingPass {
  constructor(private readonly tally: FrameTally) {}

  draw(): void {
    this.tally.draws++;
  }

  drawIndexed(): void {
    this.tally.draws++;
  }

  end(): void {}

  executeBundles(): void {}

  setBindGroup(): void {}

  setIndexBuffer(): void {}

  setPipeline(): void {}

  setScissorRect(): void {}

  setStencilReference(): void {}

  setVertexBuffer(): void {}

  setViewport(): void {}
}

class CountingBundleEncoder extends CountingPass {
  finish() {
    return {};
  }
}

class CountingDevice {
  private readonly tally: FrameTally = { ...NOTHING_COUNTED };
  largestTexturePx = 0;
  readonly adapterInfo = ADAPTER_INFO;
  readonly features = new Set(["core-features-and-limits"]);
  readonly limits = { maxTextureDimension2D: LARGEST_TEXTURE_PX };
  readonly lost = new Promise(() => {});
  readonly buffers = new Set<object>();
  readonly queue = {
    submit: () => {},
    writeBuffer: () => {},
    writeTexture: () => {},
    onSubmittedWorkDone: async () => undefined,
  };

  taken(): GpuFrame {
    const taken = { ...this.tally };
    Object.assign(this.tally, NOTHING_COUNTED);
    return taken;
  }

  addEventListener(): void {}

  pushErrorScope(): void {}

  async popErrorScope(): Promise<null> {
    return null;
  }

  createCommandEncoder() {
    return {
      beginRenderPass: () => new CountingPass(this.tally),
      copyTextureToTexture: () => {},
      copyBufferToBuffer: () => {},
      finish: () => ({}),
    };
  }

  createRenderBundleEncoder() {
    return new CountingBundleEncoder(this.tally);
  }

  createShaderModule() {
    this.tally.shaderModules++;
    return {};
  }

  createRenderPipeline() {
    this.tally.pipelines++;
    return { getBindGroupLayout: () => ({}) };
  }

  async createRenderPipelineAsync() {
    return this.createRenderPipeline();
  }

  createBindGroup() {
    this.tally.bindGroups++;
    return {};
  }

  createBindGroupLayout() {
    return {};
  }

  createPipelineLayout() {
    return {};
  }

  createSampler() {
    return {};
  }

  createTexture(descriptor: GPUTextureDescriptor) {
    const { width, height } = descriptor.size as GPUExtent3DDict;
    this.largestTexturePx = Math.max(this.largestTexturePx, width, height ?? 1);
    return { ...descriptor, createView: () => ({}), destroy: () => {} };
  }

  createBuffer({ size }: GPUBufferDescriptor) {
    const mapped = new ArrayBuffer(size);
    const buffer = {
      size,
      getMappedRange: () => mapped,
      unmap: () => {},
      destroy: () => this.buffers.delete(buffer),
    };
    this.buffers.add(buffer);
    return buffer;
  }
}

function gpuCanvas(view: unknown = null) {
  const context = {
    configure: () => {},
    unconfigure: () => {},
    getCurrentTexture: () => ({ createView: () => ({}) }),
  };
  return {
    width: CANVAS_WIDTH_PX,
    height: CANVAS_HEIGHT_PX,
    clientWidth: CANVAS_WIDTH_PX,
    clientHeight: CANVAS_HEIGHT_PX,
    style: {},
    ownerDocument: { defaultView: view, documentElement: { getAttribute: () => null } },
    addEventListener: () => {},
    removeEventListener: () => {},
    getContext: () => context,
  };
}

function installGpu(device: CountingDevice): void {
  const adapter = { features: device.features, requestDevice: async () => device };
  vi.stubGlobal("navigator", {
    userAgent: "",
    gpu: { requestAdapter: async () => adapter, getPreferredCanvasFormat: () => "bgra8unorm" },
  });
  vi.stubGlobal("document", { createElement: gpuCanvas, createElementNS: gpuCanvas });
  vi.stubGlobal("self", { requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} });
  vi.stubGlobal("GPUDevice", CountingDevice);
  vi.stubGlobal("GPURenderBundleEncoder", CountingBundleEncoder);
  vi.stubGlobal("GPUShaderStage", { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 });
  vi.stubGlobal("GPUTextureUsage", {
    COPY_SRC: 1,
    COPY_DST: 2,
    TEXTURE_BINDING: 4,
    STORAGE_BINDING: 8,
    RENDER_ATTACHMENT: 16,
  });
  vi.stubGlobal("GPUBufferUsage", {
    MAP_READ: 1,
    COPY_SRC: 4,
    COPY_DST: 8,
    INDEX: 16,
    VERTEX: 32,
    UNIFORM: 64,
    STORAGE: 128,
  });
}

export interface CountedBackend {
  readonly backend: ThreeSceneBackend;
  taken(): GpuFrame;
  largestTexturePx(): number;
  heldBuffers(): number;
}

export async function countedBackend(
  look: LookSettings,
  view: unknown = null,
  pixelRatio = 1,
): Promise<CountedBackend> {
  const device = new CountingDevice();
  installGpu(device);
  const backend = new ThreeSceneBackend();
  await backend.init({
    canvas: gpuCanvas(view) as unknown as HTMLCanvasElement,
    api: "webgpu",
    pixelRatio,
    antialias: true,
    look,
  });
  return {
    backend,
    taken: () => device.taken(),
    largestTexturePx: () => device.largestTexturePx,
    heldBuffers: () => device.buffers.size,
  };
}
