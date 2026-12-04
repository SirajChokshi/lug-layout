export type WebGpuStart =
  | { readonly kind: "device"; readonly device: GPUDevice }
  | { readonly kind: "unavailable" }
  | { readonly kind: "failed"; readonly reason: string };

const PROBE_EDGE_PX = 1;
const TRANSPARENT: GPUColorDict = { r: 0, g: 0, b: 0, a: 0 };

export async function startWebGpu(): Promise<WebGpuStart> {
  const gpu = typeof navigator === "undefined" ? undefined : navigator.gpu;
  if (gpu === undefined) return { kind: "unavailable" };
  const adapter = await gpu.requestAdapter({ featureLevel: "compatibility" });
  if (adapter === null) return { kind: "unavailable" };
  let device: GPUDevice;
  try {
    device = await adapter.requestDevice({ requiredFeatures: supportedFeatures(adapter) });
  } catch (error) {
    return failed(error);
  }
  try {
    const lostFirst = device.lost.then((info) => {
      throw new Error(lostReason(info));
    });
    await Promise.race([presentOnce(gpu, device), lostFirst]);
    return { kind: "device", device };
  } catch (error) {
    device.destroy();
    return failed(error);
  }
}

function failed(error: unknown): WebGpuStart {
  return { kind: "failed", reason: error instanceof Error ? error.message : String(error) };
}

function supportedFeatures(adapter: GPUAdapter): GPUFeatureName[] {
  const supported = (name: string): name is GPUFeatureName => adapter.features.has(name);
  return [...adapter.features].filter(supported);
}

function lostReason(info: GPUDeviceLostInfo): string {
  return `device lost (${info.reason}): ${info.message}`;
}

async function presentOnce(gpu: GPU, device: GPUDevice): Promise<void> {
  const canvas = document.createElement("canvas");
  canvas.width = PROBE_EDGE_PX;
  canvas.height = PROBE_EDGE_PX;
  const context = canvas.getContext("webgpu");
  if (context === null) throw new Error("the canvas has no WebGPU context");
  context.configure({ device, format: gpu.getPreferredCanvasFormat(), alphaMode: "premultiplied" });
  try {
    const encoder = device.createCommandEncoder();
    encoder
      .beginRenderPass({
        colorAttachments: [
          {
            view: context.getCurrentTexture().createView(),
            loadOp: "clear",
            storeOp: "store",
            clearValue: TRANSPARENT,
          },
        ],
      })
      .end();
    device.queue.submit([encoder.finish()]);
    await device.queue.onSubmittedWorkDone();
  } finally {
    context.unconfigure();
  }
}
