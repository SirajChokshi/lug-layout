import { expect, test as base } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage, TRACK_ITEM } from "./editor-page.ts";

const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);
const WEBGPU_ON_VULKAN = [
  "--enable-unsafe-webgpu",
  "--enable-features=Vulkan",
  "--use-angle=vulkan",
];
const RUN_FROM = { x: -800, z: 0 };
const RUN_TO = { x: 800, z: 0 };
const ZOOM_OUT = 700;
const ON_THE_RUN = { x: 0, z: 0 };
const ON_RAILS = "follows the rails";

const test = base.extend({
  launchOptions: [
    async ({ launchOptions }, use) => {
      const args = (launchOptions.args ?? []).filter((arg) => !arg.startsWith("--use-angle="));
      await use({ ...launchOptions, args: [...args, ...WEBGPU_ON_VULKAN] });
    },
    { scope: "worker" },
  ],
});

test("on WebGPU, a user's own wagons held on laid track in the 2D plan draw there without stopping the editor", async ({
  page,
}) => {
  const editor = await EditorPage.open(page, "", "webgpu");
  const api = await editor.hud("API");
  test.skip(
    api !== "webgpu" && !process.env["CI"],
    `this Chrome drew the editor on ${api}; on Linux without a GPU, WebGPU needs Mesa's lavapipe Vulkan driver (mesa-vulkan-drivers)`,
  );
  expect(api).toBe("webgpu");
  await editor.serveLdrawLibrary();
  const wagons = await editor.importModel(MY_WAGONS);
  expect(wagons.status, wagons.text).toBe("placeable");
  await editor.chooseMode("plan");
  await editor.zoom(ZOOM_OUT);
  await editor.choose(TRACK_ITEM);
  const run = await editor.dragTrack(RUN_FROM, RUN_TO);
  expect(run.pieces).toBeGreaterThan(0);
  await editor.escape();

  await editor.choose(wagons.item);
  const onTrack = await editor.screenOf(ON_THE_RUN);
  await page.mouse.move(onTrack.sx, onTrack.sy);
  await expect.poll(() => editor.toolHud()).toContain(ON_RAILS);
  await editor.steadyTriangles();

  expect({
    status: await editor.root.getAttribute("data-status"),
    errors: await page.locator(".editor .error").allInnerTexts(),
  }).toEqual({ status: "ready", errors: [] });
});
