import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, byPosition, type LatticePoint, type Pose } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const USER_FILE = "my-signal-box.ldr";
const MODEL_AT: LatticePoint = { x: -480, z: 0 };
const NEXT_PLATE_AT: LatticePoint = { x: -480, z: 640 };
const NEXT_MODEL_AT: LatticePoint = { x: 800, z: 0 };
const TABLE: readonly [LatticePoint, LatticePoint] = [
  { x: -1120, z: -640 },
  { x: 160, z: 640 },
];
const READER_ZOOM = 300;

const USER_SIGNAL_BOX = [
  `0 ${USER_FILE}, a user's own model of official parts`,
  `0 Name: ${USER_FILE}`,
  "0 Author: lug-layout e2e",
  "1 72 0 0 0 1 0 0 0 1 0 0 0 1 3031.dat",
  "1 4 -20 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "1 4 20 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "1 15 0 -32 0 1 0 0 0 1 0 0 0 1 3031.dat",
  "",
].join("\n");

function byPositionThenItem(a: Pose, b: Pose): number {
  return byPosition(a, b) || a.item.localeCompare(b.item);
}

async function worldAndVerdict(editor: EditorPage) {
  return {
    poses: (await editor.poses()).toSorted(byPositionThenItem),
    verdict: await editor.planRows(),
  };
}

function partsList(page: Page) {
  return page.getByRole("region", { name: "Parts list" });
}

async function currentPartsList(page: Page): Promise<string> {
  const list = partsList(page);
  await expect(list).toHaveAttribute("data-parts-list", "current");
  await expect(list.locator("dl")).toHaveCount(1);
  return list.locator("dl").innerText();
}

async function worldPartsList(page: Page): Promise<string> {
  await partsList(page).locator('input[name="bom-scope"][value="world"]').check();
  return currentPartsList(page);
}

test("a read-only second tab on a world holding a user's own model shows each edit the first tab saves, with its plan verdict and parts list, and keeps its own camera and selection", async ({
  page,
}) => {
  const userFile = test.info().outputPath(USER_FILE);
  await writeFile(userFile, USER_SIGNAL_BOX);
  const owner = await EditorPage.open(page);
  await owner.serveLdrawLibrary();
  const signalBox = await owner.importModel(userFile);
  expect(signalBox.status, signalBox.text).toBe("placeable");
  await owner.escape();
  await owner.zoom(500);
  await owner.drawTable(...TABLE);
  await owner.placeAt(BASEPLATE, MODEL_AT);
  await owner.placeAt(signalBox.item, MODEL_AT);
  await owner.escape();
  await owner.saved();

  const readerTab = await page.context().newPage();
  const reader = await EditorPage.open(readerTab);
  await expect(readerTab.getByText("Read-only: open in another tab")).toHaveCount(1);
  const opened = await worldAndVerdict(owner);
  await expect.poll(() => worldAndVerdict(reader)).toEqual(opened);
  const selected = await reader.select(MODEL_AT);
  expect(selected).toContain(signalBox.item);
  await reader.zoom(READER_ZOOM);
  const readerCamera = await reader.cameraView();

  await owner.placeAt(BASEPLATE, NEXT_PLATE_AT);
  await owner.escape();
  await owner.saved();
  const saved = await worldAndVerdict(owner);
  expect(saved.poses).toHaveLength(3);
  expect(saved.verdict).not.toEqual(opened.verdict);

  await expect.poll(() => worldAndVerdict(reader)).toEqual(saved);
  expect(await reader.root.getAttribute("data-selection")).toBe(selected);
  expect(await reader.cameraView()).toBe(readerCamera);
  await readerTab.screenshot({ path: test.info().outputPath("read-only-tab-followed.png") });

  await owner.chooseMode("plan");
  await reader.chooseMode("plan");
  const readBefore = await worldPartsList(readerTab);
  expect(readBefore).toBe(await worldPartsList(page));

  await reader.escape();
  await expect(reader.root).toHaveAttribute("data-selection", "");
  await owner.chooseMode("build");
  await owner.placeAt(signalBox.item, NEXT_MODEL_AT);
  await owner.escape();
  await owner.saved();
  await owner.chooseMode("plan");
  const ownerAfter = await currentPartsList(page);
  expect(ownerAfter).not.toBe(readBefore);

  await expect.poll(() => currentPartsList(readerTab)).toBe(ownerAfter);
  await expect(
    partsList(readerTab).locator('input[name="bom-scope"][value="world"]'),
  ).toBeChecked();
  await readerTab.close();
});

const REMOVED_AT: LatticePoint = { x: -480, z: 0 };
const STALE_AT: LatticePoint = { x: -480, z: 640 };

test("a stale tab on a browser without Web Locks can't save over the newer copy another tab saved, keeps its edit unsaved there, and opens the newer copy when asked", async ({
  page,
  context,
}) => {
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, "locks", { get: () => undefined });
  });
  const stale = await EditorPage.open(page);
  await stale.zoom(900);
  await stale.placeAt(BASEPLATE, REMOVED_AT);
  await stale.escape();
  await stale.saved();

  const newerTab = await context.newPage();
  const newer = await EditorPage.open(newerTab);
  await newer.zoom(900);
  await stale.zoom(900);
  await expect.poll(async () => (await newer.poses()).length).toBe(1);
  await newer.select(REMOVED_AT);
  await newer.press("Delete");
  await newer.saved();
  expect(await newer.poses()).toEqual([]);

  await stale.placeAt(BASEPLATE, STALE_AT);
  await stale.escape();
  await expect(stale.root).toHaveAttribute("data-save", "failed");
  await expect(page.getByText("Not saved: another tab saved newer work")).toHaveCount(1);
  expect((await stale.poses()).toSorted(byPositionThenItem).map(({ x, z }) => [x, z])).toEqual([
    [REMOVED_AT.x, REMOVED_AT.z],
    [STALE_AT.x, STALE_AT.z],
  ]);

  page.once("dialog", (dialog) => void dialog.accept());
  await page.locator('[data-action="open-newer-save"]').click();
  await expect(stale.root).toHaveAttribute("data-save", "saved");
  await expect(page.getByText("Not saved: another tab saved newer work")).toHaveCount(0);
  expect(await stale.poses()).toEqual([]);

  await stale.reload();
  expect(await stale.poses()).toEqual([]);
  await newer.reload();
  expect(await newer.poses()).toEqual([]);
  await newerTab.close();
});
