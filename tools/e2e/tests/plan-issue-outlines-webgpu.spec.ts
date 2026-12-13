import { expect, test as base } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";
import {
  expectOutlinesDrawnOverRibbon,
  issueOutlinesAcrossRibbon,
  presentedWebGpuFrame,
  readPresentedWebGpuFrames,
  WEBGPU_ROW_ALIGNMENT,
} from "./plan-issue-crossing.ts";

const WEBGPU_ON_VULKAN = [
  "--enable-unsafe-webgpu",
  "--enable-features=Vulkan",
  "--use-angle=vulkan",
];

const test = base.extend({
  launchOptions: [
    async ({ launchOptions }, use) => {
      const args = (launchOptions.args ?? []).filter((arg) => !arg.startsWith("--use-angle="));
      await use({ ...launchOptions, args: [...args, ...WEBGPU_ON_VULKAN] });
    },
    { scope: "worker" },
  ],
});

test("on WebGPU, in the 2D plan plan-issue outlines draw over a train's clearance ribbon where they cross, read from the presented frame: a user's own post in the train-loop's way, off a drawn table", async ({
  page,
}) => {
  await page.context().addInitScript(readPresentedWebGpuFrames, WEBGPU_ROW_ALIGNMENT);
  const editor = await EditorPage.openStarter(page, "train-loop", "webgpu");
  const api = await editor.hud("API");
  test.skip(
    api !== "webgpu" && !process.env["CI"],
    `this Chrome drew the editor on ${api}; on Linux without a GPU, WebGPU needs Mesa's lavapipe Vulkan driver (mesa-vulkan-drivers)`,
  );
  expect(api).toBe("webgpu");
  expectOutlinesDrawnOverRibbon(
    await issueOutlinesAcrossRibbon(page, editor, test.info(), presentedWebGpuFrame),
  );
});
