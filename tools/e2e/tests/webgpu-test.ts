import { expect, test } from "@playwright/test";
import type { EditorPage } from "./editor-page.ts";

const WEBGPU_ON_VULKAN = [
  "--enable-unsafe-webgpu",
  "--enable-features=Vulkan",
  "--use-angle=vulkan",
];

export const webGpuTest = test.extend({
  launchOptions: [
    async ({ launchOptions }, use) => {
      const args = (launchOptions.args ?? []).filter((arg) => !arg.startsWith("--use-angle="));
      await use({ ...launchOptions, args: [...args, ...WEBGPU_ON_VULKAN] });
    },
    { scope: "worker" },
  ],
});

export async function requireWebGpu(editor: EditorPage): Promise<void> {
  const api = await editor.hud("API");
  webGpuTest.skip(
    api !== "webgpu" && !process.env["CI"],
    `this Chrome drew the editor on ${api}; on Linux without a GPU, WebGPU needs Mesa's lavapipe Vulkan driver (mesa-vulkan-drivers)`,
  );
  expect(api).toBe("webgpu");
}
