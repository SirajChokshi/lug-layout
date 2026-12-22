import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { expect, test } from "@playwright/test";
import { EditorPage } from "./editor-page.ts";

const LAYOUT_ASSET = /^\/assets\/brick-layout-[\w-]+\.wasm$/u;
const APP_WASM_ASSET = /^\/assets\/[\w-]+-[\w-]+\.wasm$/u;
const HOST_THAT_NEVER_PAUSES = { brr: { pause: () => 0 } };

async function shippedProtocol(): Promise<number> {
  const { instance } = await WebAssembly.instantiate(
    await engineModuleBytes("layout"),
    HOST_THAT_NEVER_PAUSES,
  );
  const protocol = instance.exports["brr_layout_protocol"];
  if (typeof protocol !== "function") throw new Error("the layout module exports no protocol");
  return Number(protocol());
}

test("the editor instantiates the layout module the app ships at start, fetched once from the app's own assets", async ({
  page,
}) => {
  const fetched: URL[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith(".wasm")) fetched.push(url);
  });
  const editor = await EditorPage.open(page);
  expect(await editor.layoutModule()).toEqual({
    state: "loaded",
    protocol: await shippedProtocol(),
    plugins: [
      { id: "pins", format: 1 },
      { id: "roads", format: 1 },
      { id: "track", format: 1 },
    ],
  });
  const layout = fetched.filter((url) => url.pathname.includes("brick-layout"));
  expect(layout.map((url) => url.pathname)).toEqual([expect.stringMatching(LAYOUT_ASSET)]);
  expect(layout[0]?.origin).toBe(new URL(page.url()).origin);
  expect(
    fetched.filter(
      (url) => url.origin !== new URL(page.url()).origin || !APP_WASM_ASSET.test(url.pathname),
    ),
  ).toEqual([]);
});
