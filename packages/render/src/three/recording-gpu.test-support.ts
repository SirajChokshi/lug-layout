import { vi } from "vitest";

const EVERY_USAGE = new Proxy({}, { get: () => 1 });
const LIMIT = 16_384;

class Resource {
  destroyed = false;
  readonly size: number;
  private readonly mapped: ArrayBuffer;

  constructor({ size }: { readonly size?: unknown }) {
    this.size = typeof size === "number" ? size : 0;
    this.mapped = new ArrayBuffer(this.size);
  }

  getMappedRange(): ArrayBuffer {
    return this.mapped;
  }

  unmap(): void {}

  createView(): { readonly texture: Resource } {
    return { texture: this };
  }

  destroy(): void {
    this.destroyed = true;
  }
}

interface Entry {
  readonly resource?: unknown;
}

function heldIn({ resource }: Entry): Resource | null {
  if (resource instanceof Resource) return resource;
  if (typeof resource !== "object" || resource === null) return null;
  if ("buffer" in resource && resource.buffer instanceof Resource) return resource.buffer;
  if ("texture" in resource && resource.texture instanceof Resource) return resource.texture;
  return null;
}

class BindGroup {
  readonly held: ReadonlyArray<Resource>;

  constructor(entries: ReadonlyArray<Entry>) {
    this.held = entries.map(heldIn).filter((resource) => resource !== null);
  }
}

class Encoder {
  readonly used = new Set<Resource>();
  draws = 0;

  setPipeline(): void {}

  setBindGroup(_slot: number, group: BindGroup): void {
    for (const resource of group.held) this.used.add(resource);
  }

  setVertexBuffer(_slot: number, buffer: Resource): void {
    this.used.add(buffer);
  }

  setIndexBuffer(buffer: Resource): void {
    this.used.add(buffer);
  }

  draw(): void {
    this.draws++;
  }

  drawIndexed(): void {
    this.draws++;
  }

  setViewport(): void {}
  setScissorRect(): void {}
  setBlendConstant(): void {}
  setStencilReference(): void {}
}

class RenderBundleEncoder extends Encoder {
  finish(): RenderBundleEncoder {
    return this;
  }
}

function labelled({ label = "" }: { readonly label?: string }): object {
  return { label, getBindGroupLayout: () => ({}) };
}

class Device {
  readonly features = new Set(["core-features-and-limits"]);
  readonly limits = new Proxy({}, { get: () => LIMIT });
  readonly adapterInfo = { vendor: "test", architecture: "", device: "", description: "" };
  readonly lost = new Promise<never>(() => undefined);
}

export type DrawnRun = readonly ["encoded" | "replayed", number];

class PassEncoder extends Encoder {
  readonly runs: Array<DrawnRun> = [];
  readonly replayedFrom = new Set<Resource>();
  private counted = 0;

  executeBundles(bundles: ReadonlyArray<RenderBundleEncoder>): void {
    this.closeRun();
    let replayed = 0;
    for (const bundle of bundles) {
      for (const resource of bundle.used) {
        if (resource.destroyed) throw new Error("a replayed bundle uses a destroyed resource");
        this.replayedFrom.add(resource);
      }
      replayed += bundle.draws;
    }
    this.runs.push(["replayed", replayed]);
  }

  end(): void {
    this.closeRun();
  }

  private closeRun(): void {
    if (this.draws > this.counted) this.runs.push(["encoded", this.draws - this.counted]);
    this.counted = this.draws;
  }
}

export class RecordingGpu {
  passes: PassEncoder[] = [];
  bundlesRecorded = 0;
  private readonly written = new Set<Resource>();

  startFrame(): void {
    this.passes = [];
    this.bundlesRecorded = 0;
    this.written.clear();
  }

  replayedBuffersWritten(): number {
    const replayed = new Set(this.passes.flatMap(({ replayedFrom }) => [...replayedFrom]));
    return [...this.written].filter((buffer) => replayed.has(buffer)).length;
  }

  constructor() {
    const device = this.device();
    vi.stubGlobal("self", globalThis);
    vi.stubGlobal("GPUDevice", Device);
    vi.stubGlobal("GPURenderBundleEncoder", RenderBundleEncoder);
    for (const usage of ["GPUBufferUsage", "GPUTextureUsage", "GPUShaderStage", "GPUMapMode"]) {
      vi.stubGlobal(usage, EVERY_USAGE);
    }
    vi.stubGlobal("requestAnimationFrame", () => 0);
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    vi.stubGlobal("navigator", {
      userAgent: "test",
      gpu: {
        requestAdapter: async () => ({
          features: new Set<string>(),
          requestDevice: async () => device,
        }),
        getPreferredCanvasFormat: () => "bgra8unorm",
      },
    });
    vi.stubGlobal("document", { createElement: () => this.canvas() });
  }

  canvas(): HTMLCanvasElement {
    const canvas = {
      width: 1,
      height: 1,
      clientWidth: 800,
      clientHeight: 600,
      style: {},
      ownerDocument: { defaultView: null },
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      setAttribute: () => undefined,
      getContext: () => ({
        configure: () => undefined,
        unconfigure: () => undefined,
        getCurrentTexture: () => new Resource({}),
      }),
    };
    return canvas as unknown as HTMLCanvasElement;
  }

  private device(): Device {
    return Object.assign(new Device(), {
      createBuffer: (descriptor: { readonly size: number }) => new Resource(descriptor),
      createTexture: () => new Resource({}),
      createSampler: labelled,
      createShaderModule: labelled,
      createBindGroupLayout: labelled,
      createPipelineLayout: labelled,
      createRenderPipeline: labelled,
      createBindGroup: ({ entries }: { readonly entries: ReadonlyArray<Entry> }) =>
        new BindGroup(entries),
      createRenderBundleEncoder: () => {
        this.bundlesRecorded++;
        return new RenderBundleEncoder();
      },
      createCommandEncoder: () => ({
        beginRenderPass: () => {
          const pass = new PassEncoder();
          this.passes.push(pass);
          return pass;
        },
        copyTextureToTexture: () => undefined,
        copyBufferToBuffer: () => undefined,
        finish: () => ({}),
      }),
      pushErrorScope: () => undefined,
      popErrorScope: async () => null,
      addEventListener: () => undefined,
      destroy: () => undefined,
      queue: {
        submit: () => undefined,
        writeBuffer: (buffer: Resource) => this.written.add(buffer),
        writeTexture: () => undefined,
        onSubmittedWorkDone: async () => undefined,
      },
    });
  }
}
