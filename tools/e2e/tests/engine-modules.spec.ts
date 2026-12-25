import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage, STUD } from "./editor-page.ts";

const LAYOUT_ASSET = /^\/assets\/brick-layout-[\w-]+\.wasm$/u;
const PLAN_ASSET = /^\/assets\/brick-plan-[\w-]+\.wasm$/u;
const APP_WASM_ASSET = /^\/assets\/[\w-]+-[\w-]+\.wasm$/u;
const TURNED_RUN = "my-turned-r40-run.ldr";
const TURNED_RUN_FILE = fileURLToPath(
  new URL(`../../../packages/import/test-data/${TURNED_RUN}`, import.meta.url),
);
const SMALL_TABLE_LDU = 16 * STUD;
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
  expect(fetched.filter((url) => PLAN_ASSET.test(url.pathname))).toEqual([]);
  expect(
    fetched.filter(
      (url) => url.origin !== new URL(page.url()).origin || !APP_WASM_ASSET.test(url.pathname),
    ),
  ).toEqual([]);
});

test("a plan fetches the plan module once a user's own track off the stud grid needs judging, and lists that track as off the tables", async ({
  page,
}) => {
  const planModules: string[] = [];
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (PLAN_ASSET.test(pathname)) planModules.push(pathname);
  });
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const run = await editor.importModel(TURNED_RUN_FILE);
  expect(run.status, run.text).toBe("placeable");
  await editor.zoom(400);
  await editor.placeAt(run.item, { x: 0, z: 0 });
  await editor.escape();
  expect(planModules).toEqual([]);

  await editor.drawTable({ x: 0, z: 0 }, { x: SMALL_TABLE_LDU, z: SMALL_TABLE_LDU });

  await expect
    .poll(async () => (await editor.planRows()).map((row) => `${row.rule}: ${row.message}`))
    .toContainEqual(
      expect.stringContaining(
        `trackOffTable: Track carried by ${TURNED_RUN} at stud 0, 0 overhangs`,
      ),
    );
  expect(planModules).toEqual([expect.stringMatching(PLAN_ASSET)]);
});
