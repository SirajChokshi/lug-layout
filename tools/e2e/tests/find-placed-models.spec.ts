import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, STUD } from "./editor-page.ts";

const CABIN_FILE = "my-signal-cabin.ldr";
const WEST = { x: -20 * STUD, z: 0 };
const EAST = { x: 20 * STUD, z: 8 * STUD };

const USER_CABIN = [
  `0 ${CABIN_FILE}, a user's own signal cabin of official parts on a 6 x 8 plate`,
  `0 Name: ${CABIN_FILE}`,
  "0 Author: lug-layout e2e",
  "1 7 0 0 0 1 0 0 0 1 0 0 0 1 3036.dat",
  "1 4 -20 -24 -40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 -20 -24 40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 1 -20 -48 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "",
].join("\n");

async function viewAfterMoving(editor: EditorPage, move: () => Promise<void>): Promise<string> {
  const before = await editor.restingView();
  await move();
  await expect
    .poll(() => editor.cameraView(), { message: "the camera leaves the view it rested at" })
    .not.toBe(before);
  return editor.restingView();
}

async function viewAfterKey(editor: EditorPage, key: string): Promise<string> {
  return viewAfterMoving(editor, () => editor.press(key));
}

test("Ctrl K lists each placed copy of a user's own model at its stud, and choosing one selects that copy and frames it as Frame does", async ({
  page,
}) => {
  const file = test.info().outputPath(CABIN_FILE);
  await writeFile(file, USER_CABIN);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const cabin = await editor.importModel(file);
  expect(cabin.status, cabin.text).toBe("placeable");
  await editor.escape();
  await editor.zoom(600);
  await editor.placeAt(cabin.item, WEST);
  await editor.placeAt(cabin.item, EAST);
  await editor.escape();
  const before = await editor.restingView();

  await editor.press("Control+k");
  await page.locator(".cmdk-input").fill("signal cabin");
  const placed = page.locator('.cmdk-result[data-result^="placed:"]');
  await expect(placed).toHaveCount(2);
  const listed = await placed.locator(".cmdk-result-title").allTextContents();
  await page.screenshot({ path: test.info().outputPath("placed-copies-listed.png") });
  const framed = await viewAfterMoving(editor, async () => {
    await placed
      .filter({
        hasText: `outside ${CABIN_FILE}, 40 studs past the right edge and 8 studs from the back`,
      })
      .click();
    await expect(page.locator(".cmdk")).toHaveCount(0);
  });
  const chosen = {
    item: await editor.root.getAttribute("data-selection"),
    count: await editor.selectionCount(),
    x: await page.getByLabel("X studs").inputValue(),
    z: await page.getByLabel("Z studs").inputValue(),
  };
  await page.screenshot({ path: test.info().outputPath("placed-copy-framed.png") });
  const fitted = await viewAfterKey(editor, "Home");
  const frameKey = await viewAfterKey(editor, "f");

  expect(listed.toSorted()).toEqual([
    `${CABIN_FILE} (23 studs left and 4 studs back from the layout's starting point)`,
    `${CABIN_FILE} (outside ${CABIN_FILE}, 40 studs past the right edge and 8 studs from the back)`,
  ]);
  expect(chosen).toEqual({
    item: cabin.item,
    count: 1,
    x: String(EAST.x / STUD),
    z: String(EAST.z / STUD),
  });
  expect({ moved: framed !== before, refitted: fitted !== framed }).toEqual({
    moved: true,
    refitted: true,
  });
  expect(frameKey).toBe(framed);
});

test("Frame frames a user's own model to the same view whether or not the Tool HUD is showing an outcome", async ({
  page,
}) => {
  const file = test.info().outputPath(CABIN_FILE);
  await writeFile(file, USER_CABIN);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const cabin = await editor.importModel(file);
  expect(cabin.status, cabin.text).toBe("placeable");
  await editor.escape();
  await editor.zoom(600);
  await editor.placeAt(cabin.item, EAST);
  await editor.escape();
  await editor.select(EAST);
  await editor.press("ArrowRight");
  await editor.press("ArrowLeft");
  const outcome = page.locator(".tool-outcome");
  await expect(outcome).toHaveText(`Moved ${CABIN_FILE}`);
  const withOutcome = await viewAfterKey(editor, "f");
  await expect(outcome).toBeEmpty({ timeout: 15_000 });
  await viewAfterMoving(editor, () => editor.zoom(600));

  expect(await viewAfterKey(editor, "f")).toBe(withOutcome);
});
