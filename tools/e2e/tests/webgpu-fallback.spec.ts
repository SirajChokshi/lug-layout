import { expect, test as base } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";

const test = base.extend({
  launchOptions: [
    async ({ launchOptions }, use) => {
      await use({
        ...launchOptions,
        args: [...(launchOptions.args ?? []), "--enable-unsafe-webgpu"],
      });
    },
    { scope: "worker" },
  ],
});

test("asking for WebGPU always opens a drawing editor: on WebGPU, or on WebGL2 with the reason WebGPU couldn't present", async ({
  page,
}) => {
  const editor = await EditorPage.open(page, "", "webgpu");

  const api = await editor.hud("API");
  const failure = await editor.hud("WebGPU failed");
  const triangles = await editor.steadyTriangles();

  expect({ api, failureNamed: failure !== "", drawing: triangles > 0 }).toEqual(
    api === "webgpu"
      ? { api: "webgpu", failureNamed: false, drawing: true }
      : { api: "webgl2 (asked webgpu)", failureNamed: true, drawing: true },
  );
});
