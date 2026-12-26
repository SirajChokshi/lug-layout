import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chooseFromFileMenu, EditorPage } from "./editor-page.ts";

const CUSTOM = fileURLToPath(
  new URL("../../../packages/test-fixtures/user-files/my-own-ball-arm.mpd", import.meta.url),
);
const GARDEN = fileURLToPath(
  new URL("../../../packages/test-fixtures/user-files/my-friends-garden.ldr", import.meta.url),
);
const MANIFEST = fileURLToPath(
  new URL("../../../tools/asset-pipeline/dist/bundle/standard/manifest.json", import.meta.url),
);

interface ManifestModel {
  readonly name: string;
  readonly origin: string;
  readonly file: string;
  readonly instances: number;
  readonly lattice: unknown;
}

test("a builder prepares a world and its library, retries a failed download, and places a new library model offline", async ({
  page,
  context,
}) => {
  const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { models: ManifestModel[] };
  const model = manifest.models
    .filter((entry) => entry.lattice !== null)
    .toSorted((a, b) => a.instances - b.instances)[0];
  if (model === undefined) throw new Error("the bundle has no placeable model");

  const editor = await EditorPage.openStarter(page, "train-loop");
  await editor.serveLdrawLibrary();
  const imported = await editor.importModel(GARDEN);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.placeAt(imported.item, { x: 0, z: 0 });
  await editor.escape();
  const custom = await editor.importModel(CUSTOM);
  expect(custom.status, custom.text).toBe("placeable");
  await editor.escape();
  await editor.saved();
  const saved = await editor.poses();

  let failing = true;
  await context.route(`**/bundle/standard/${model.file}`, async (route) => {
    if (failing) await route.fulfill({ status: 503, body: "unavailable" });
    else await route.fallback();
  });

  await chooseFromFileMenu(page, "prepare-offline");
  const dialog = page.getByRole("dialog", { name: "Prepare for offline use" });
  await expect(dialog.getByRole("status")).toContainText("isn't ready for offline use", {
    timeout: 180_000,
  });
  await dialog.getByRole("button", { name: /Download for offline use|Retry download/ }).click();
  await expect(dialog.locator(".offline-preparation-missing")).toContainText(
    "The server answered 503",
    { timeout: 300_000 },
  );
  await expect(dialog.locator(".offline-preparation-missing")).toContainText(
    model.file.replace(/\.[0-9a-f]{16}\.json$/u, ".json"),
  );
  await expect(dialog.getByRole("status")).toContainText("isn't ready for offline use", {
    timeout: 300_000,
  });
  await expect(dialog).toHaveAttribute("data-offline-ready", "false");

  failing = false;
  await dialog.getByRole("button", { name: "Retry download" }).click();
  await expect(dialog.getByRole("status")).toContainText("is ready for offline use", {
    timeout: 300_000,
  });
  await dialog.getByRole("button", { name: /Close/ }).click();

  await context.unrouteAll({ behavior: "ignoreErrors" });
  await context.setOffline(true);
  await editor.reload();
  await expect.poll(() => editor.poses(), { timeout: 180_000 }).toEqual(saved);

  expect(await editor.holdModel(`${model.origin}:${model.name}`)).toBeNull();

  await chooseFromFileMenu(page, "prepare-offline");
  await expect(dialog.getByRole("status")).toContainText("is ready for offline use", {
    timeout: 180_000,
  });
});

test("a builder cancels an offline download and retries it", async ({ page, context }) => {
  await EditorPage.openStarter(page, "train-loop");
  await chooseFromFileMenu(page, "prepare-offline");
  const dialog = page.getByRole("dialog", { name: "Prepare for offline use" });
  await expect(dialog.getByRole("status")).toContainText("isn't ready for offline use", {
    timeout: 180_000,
  });

  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  let holding = true;
  await context.route("**/bundle/standard/model-*.json", async (route) => {
    if (holding) await held;
    await route.fallback().catch(() => undefined);
  });

  await dialog.getByRole("button", { name: /Download for offline use|Retry download/ }).click();
  await expect(dialog.getByRole("button", { name: "Cancel download" })).toBeVisible();
  await expect(dialog.getByRole("status")).toContainText(/Downloading… [1-9]/u, {
    timeout: 180_000,
  });
  await dialog.getByRole("button", { name: "Cancel download" }).click();
  await expect(dialog.getByRole("status")).toContainText("Download cancelled", {
    timeout: 60_000,
  });
  await expect(dialog).toHaveAttribute("data-offline-ready", "false");

  holding = false;
  release();
  await context.unrouteAll({ behavior: "ignoreErrors" });
  await dialog.getByRole("button", { name: "Retry download" }).click();
  await expect(dialog.getByRole("status")).toContainText("is ready for offline use", {
    timeout: 300_000,
  });
  await expect(dialog).toHaveAttribute("data-offline-ready", "true");
});
