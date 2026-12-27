import { afterEach, expect, it, vi } from "vitest";
import { startWebGpu } from "./webgpu-start.ts";

const INSTANCE_DROPPED = "A valid external Instance reference no longer exists.";

interface FakeDevice {
  readonly device: GPUDevice;
  readonly destroy: ReturnType<typeof vi.fn<() => void>>;
  lose(info: { readonly reason: GPUDeviceLostReason; readonly message: string }): void;
}

function fakeDevice(options: {
  readonly workDone: () => Promise<undefined>;
  readonly onSubmit?: (lose: FakeDevice["lose"]) => void;
}): FakeDevice {
  const lost = Promise.withResolvers<GPUDeviceLostInfo>();
  const lose: FakeDevice["lose"] = (info) => lost.resolve(info as unknown as GPUDeviceLostInfo);
  const destroy = vi.fn<() => void>();
  const device = {
    lost: lost.promise,
    destroy,
    createCommandEncoder: () => ({
      beginRenderPass: () => ({ end: () => {} }),
      finish: () => ({}),
    }),
    queue: {
      submit: () => options.onSubmit?.(lose),
      onSubmittedWorkDone: options.workDone,
    },
  } as unknown as GPUDevice;
  return { device, destroy, lose };
}

function installGpu(device: GPUDevice): void {
  const adapter = { features: new Set<string>(), requestDevice: async () => device };
  vi.stubGlobal("navigator", {
    gpu: { requestAdapter: async () => adapter, getPreferredCanvasFormat: () => "rgba8unorm" },
  });
  vi.stubGlobal("document", {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        configure: () => {},
        unconfigure: () => {},
        getCurrentTexture: () => ({ createView: () => ({}) }),
      }),
    }),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("a device whose submitted work never finishes and is then lost doesn't hang start-up: it gives up on WebGPU with the lost reason and destroys the device", async () => {
  const waitingForWork = Promise.withResolvers<void>();
  const fake = fakeDevice({
    workDone: () => {
      waitingForWork.resolve();
      return new Promise<undefined>(() => {});
    },
  });
  installGpu(fake.device);

  const started = startWebGpu();
  await Promise.race([waitingForWork.promise, started]);
  fake.lose({ reason: "unknown", message: INSTANCE_DROPPED });

  expect({ start: await started, destroyed: fake.destroy.mock.calls.length }).toEqual({
    start: { kind: "failed", reason: `device lost (unknown): ${INSTANCE_DROPPED}` },
    destroyed: 1,
  });
});

it("a device lost right after the probe frame is submitted is reported by its lost reason, not handed on, and destroyed", async () => {
  const fake = fakeDevice({
    workDone: async () => undefined,
    onSubmit: (lose) => lose({ reason: "unknown", message: INSTANCE_DROPPED }),
  });
  installGpu(fake.device);

  expect({ start: await startWebGpu(), destroyed: fake.destroy.mock.calls.length }).toEqual({
    start: { kind: "failed", reason: `device lost (unknown): ${INSTANCE_DROPPED}` },
    destroyed: 1,
  });
});

it("a device that presents its probe frame is handed on whole and kept", async () => {
  const fake = fakeDevice({ workDone: async () => undefined });
  installGpu(fake.device);

  const start = await startWebGpu();

  expect({
    handedOn: start.kind === "device" && start.device === fake.device,
    destroyed: fake.destroy.mock.calls.length,
  }).toEqual({
    handedOn: true,
    destroyed: 0,
  });
});
