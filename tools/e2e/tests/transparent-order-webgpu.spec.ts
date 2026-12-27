import { expect, test as base } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";
import {
  expectSunkStudTinted,
  OPAQUE_RED_PIXEL,
  OPAQUE_RED_TEXEL,
  placeStackAndReadColours,
  probeWebGpuCanvasCapture,
  UNCOMPOSITED_CAPTURE_PIXEL,
} from "./transparent-stack.ts";

const WEBGPU_ON_VULKAN = [
  "--enable-unsafe-webgpu",
  "--enable-features=Vulkan",
  "--use-angle=vulkan",
];
const UNCOMPOSITED_WEBGPU = "webgpu canvases uncomposited";

const test = base.extend({
  launchOptions: [
    async ({ launchOptions }, use) => {
      const args = (launchOptions.args ?? []).filter((arg) => !arg.startsWith("--use-angle="));
      await use({ ...launchOptions, args: [...args, ...WEBGPU_ON_VULKAN] });
    },
    { scope: "worker" },
  ],
});

test("on WebGPU, a stud sunk into the transparent brick stacked on it shows through that brick tinted by it, as on WebGL2, wherever this Chrome composites WebGPU canvases into what it captures", async ({
  page,
}) => {
  const editor = await EditorPage.open(page, "", "webgpu");
  const api = await editor.hud("API");
  test.skip(
    api !== "webgpu" && !process.env["CI"],
    `this Chrome drew the editor on ${api}; on Linux without a GPU, WebGPU needs Mesa's lavapipe Vulkan driver (mesa-vulkan-drivers)`,
  );
  expect(api).toBe("webgpu");
  const probe = await probeWebGpuCanvasCapture(page);
  expect(probe.texture, "a WebGPU canvas cleared to opaque red holds red").toEqual([
    ...OPAQUE_RED_TEXEL,
  ]);
  const composited = probe.capture.every((channel, i) => channel === OPAQUE_RED_PIXEL[i]);
  if (!composited) {
    expect(
      probe.capture,
      "a WebGPU canvas this Chrome doesn't composite captures white, the one known way it fails",
    ).toEqual([...UNCOMPOSITED_CAPTURE_PIXEL]);
    test.info().annotations.push({
      type: UNCOMPOSITED_WEBGPU,
      description: `a WebGPU canvas cleared to opaque red holds ${JSON.stringify(probe.texture)} but captures as ${JSON.stringify(probe.capture)}: this Chrome draws WebGPU canvases on the Vulkan path without compositing them into page captures, so the stack's colours can't be read here`,
    });
  }
  test.skip(!composited, UNCOMPOSITED_WEBGPU);
  const colours = await placeStackAndReadColours(
    page,
    editor,
    test.info().outputPath("trans-stack-webgpu.png"),
  );
  expectSunkStudTinted(colours);
});

