import { expect, test, type Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { EditorPage, chooseFromFileMenu } from "./editor-page.ts";

function ldraw(name: string, author: string, lines: ReadonlyArray<string>): string {
  return [
    `0 ${name}`,
    `0 Name: ${name}`,
    `0 Author: ${author}`,
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    ...lines,
    "",
  ].join("\n");
}

const SHED = ldraw("goods-shed.ldr", "Alice Moreno", [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 ..\\Shared\\module-base.ldr",
  "1 4 -40 -32 -20 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 40 -32 -20 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 15 0 -56 -20 1 0 0 0 1 0 0 0 1 shed-roof.ldr",
]);

function roof(color: number): string {
  return ldraw("shed-roof.ldr", "Alice Moreno", [
    `1 ${String(color)} -40 0 0 1 0 0 0 1 0 0 0 1 3031.dat`,
    `1 ${String(color)} 40 0 0 1 0 0 0 1 0 0 0 1 3031.dat`,
  ]);
}

const BASE = ldraw("module-base.ldr", "Club Standard", ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"]);
const CABIN = ldraw("signal-cabin.ldr", "Bob Baker", [
  "1 1 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 14 0 -32 0 1 0 0 0 1 0 0 0 1 3003.dat",
]);

async function clubFolder(root: string, roofColor: number): Promise<string> {
  const folder = join(root, "Club Library");
  const files: Readonly<Record<string, string>> = {
    "Alice/goods-shed.ldr": SHED,
    "Alice/shed-roof.ldr": roof(roofColor),
    "Bob/signal-cabin.ldr": CABIN,
    "Shared/module-base.ldr": BASE,
    "README.txt": "Members' modules for the spring show",
  };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(folder, path)), { recursive: true });
    await writeFile(join(folder, path), text);
  }
  return folder;
}

async function openClubFolder(page: Page, folder: string): Promise<void> {
  const chooser = page.waitForEvent("filechooser");
  await chooseFromFileMenu(page, "open-club-folder");
  await (await chooser).setFiles(folder);
  await expect(page.locator(".club-library")).toBeVisible();
}

test("a club folder opens as a Club section of the library, its model built from the submodels beside it is placed, and reading the folder again marks it updated so the editor's update offer swaps the placed copy", async ({
  page,
}) => {
  const root = test.info().outputPath("club");
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  await openClubFolder(page, await clubFolder(root, 15));
  const club = page.locator(".club-library");
  await expect(club.locator(".kit-shelf h3")).toHaveText(["Alice", "Bob", "Shared"]);
  const shed = club.locator('[data-club-path="Alice/goods-shed.ldr"]');
  await expect(shed).toContainText("Alice Moreno");

  await editor.zoom(400);
  await shed.locator("[data-club-item]").click();
  await expect(shed).toContainText("5 parts", { timeout: 120_000 });
  await expect(shed.locator("[data-club-item]")).toHaveAttribute("aria-pressed", "true");
  const point = await editor.screenOf({ x: 0, z: 0 });
  await page.mouse.move(point.sx, point.sy);
  await expect.poll(() => editor.heldTables()).toBe("ready");
  await page.mouse.click(point.sx, point.sy);
  await editor.escape();
  const placed = await editor.poses();
  expect(placed).toHaveLength(1);
  const first = placed[0]?.item;

  await clubFolder(root, 14);
  await openClubFolder(page, join(root, "Club Library"));
  await expect(shed.locator(".palette-kit-meta")).toContainText("Updated");
  await expect(club.locator('[data-club-path="Bob/signal-cabin.ldr"]')).not.toContainText(
    "Updated",
  );
  await shed.locator("[data-club-item]").click();
  const offer = page
    .locator('[data-action="replace-placed-copies"], [data-action="update-placed-copies"]')
    .filter({ visible: true })
    .first();
  await expect(offer).toBeVisible({ timeout: 120_000 });
  await offer.click();
  await expect
    .poll(async () => (await editor.poses())[0]?.item, { timeout: 120_000 })
    .not.toBe(first);
  expect((await editor.poses()).map(({ x, z }) => ({ x, z }))).toEqual(
    placed.map(({ x, z }) => ({ x, z })),
  );

  await editor.reload();
  await expect(page.locator(".club-library")).toBeVisible();
  await expect(page.locator(".club-library .club-row")).toHaveCount(4);

  await page.locator('button[aria-label="Close Club Library"]').click();
  await expect(page.locator(".club-library")).toHaveCount(0);
  await page.locator("input.club-folder-import").evaluate((input: HTMLInputElement, text) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([text], "signal-cabin.ldr"));
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }, CABIN);
  await expect(page.locator(".club-problem")).toHaveText(
    "This browser can't open a folder; drop the folder on the canvas, or choose the model files with Import a model file…",
  );
});
