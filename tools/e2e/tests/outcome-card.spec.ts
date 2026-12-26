import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, STUD, TRACK_ITEM } from "./editor-page.ts";

const PLATE_LDU = 4 * STUD;
const PLATES = 6;
const AT = { x: 20 * STUD, z: 8 * STUD };
const PHONE_LANDSCAPE = { width: 852, height: 393 };
const PHONE_UPRIGHT = { width: 390, height: 844 };
const LAPTOP = { width: 1024, height: 768 };
const LONG_NAME =
  "riverside-station-modular-with-platform-canopy-and-goods-shed-final-version-3-for-club-show.ldr";

interface Viewport {
  readonly width: number;
  readonly height: number;
}

interface CardReading {
  readonly text: string;
  readonly rows: number;
  readonly cut: boolean;
  readonly painted: boolean;
  readonly coveredProbes: number;
}

function paintedWhole(element: Element): boolean {
  if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
  const rect = element.getBoundingClientRect();
  const inside = (box: DOMRect): boolean =>
    rect.left >= box.left &&
    rect.top >= box.top &&
    rect.right <= box.right &&
    rect.bottom <= box.bottom;
  if (!inside(new DOMRect(0, 0, innerWidth, innerHeight))) return false;
  for (let clip = element.parentElement; clip !== null; clip = clip.parentElement) {
    const { overflowX, overflowY } = getComputedStyle(clip);
    const clips = overflowX !== "visible" || overflowY !== "visible";
    if (clips && !inside(clip.getBoundingClientRect())) return false;
  }
  return true;
}

function flatColumn(name: string): string {
  const plates = Array.from(
    { length: PLATES },
    (_, i) => `1 4 0 0 ${i * PLATE_LDU} 1 0 0 0 1 0 0 0 1 3031.dat`,
  );
  return [
    `0 ${name}, a user's own column of ${PLATES} 4 x 4 plates laid along z`,
    `0 Name: ${name}`,
    "0 Author: lug-layout e2e",
    ...plates,
    "",
  ].join("\n");
}

async function selectedColumn(
  page: Page,
  name: string,
  viewport: Viewport | null,
): Promise<{ readonly editor: EditorPage; readonly item: string }> {
  const file = test.info().outputPath(name);
  await writeFile(file, flatColumn(name));
  const editor = await EditorPage.open(page);
  if (viewport) await page.setViewportSize(viewport);
  await editor.serveLdrawLibrary();
  const column = await editor.importModel(file);
  expect(column.status, column.text).toBe("placeable");
  await editor.escape();
  await editor.zoom(600);
  await editor.placeAt(column.item, AT);
  await editor.escape();
  expect(await editor.select(AT)).toBe(column.item);
  return { editor, item: column.item };
}

async function nudgedThereAndBack(editor: EditorPage): Promise<void> {
  await editor.press("ArrowRight");
  await editor.press("ArrowLeft");
}

async function framedCard(page: Page, editor: EditorPage, item: string): Promise<CardReading> {
  const outcome = page.locator(".tool-outcome");
  await expect(outcome).not.toBeEmpty();
  await editor.press("f");
  await editor.restingView();
  const card = await outcome.boundingBox();
  if (!card) throw new Error("the outcome card has no box");
  const { text, rows, cut } = await outcome.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const tops = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
    return {
      text: element.textContent ?? "",
      rows: tops.size,
      cut: element.scrollHeight > element.clientHeight,
    };
  });
  const painted = await outcome.evaluate(paintedWhole);
  await editor.escape();
  let coveredProbes = 0;
  for (const across of [0.25, 0.5, 0.75]) {
    for (const down of [3, card.height / 2]) {
      await page.mouse.click(card.x + card.width * across, card.y + down);
      if ((await page.locator(".editor").getAttribute("data-selection")) === item) {
        coveredProbes += 1;
      }
      await editor.escape();
    }
  }
  return { text, rows, cut, painted, coveredProbes };
}

test("Frame keeps a user's own model clear of the outcome card at 852 × 393", async ({ page }) => {
  const { editor, item } = await selectedColumn(page, "flat-column.ldr", null);
  await page.setViewportSize(PHONE_LANDSCAPE);
  await editor.press("Control+c");
  const reading = await framedCard(page, editor, item);

  expect({
    rows: reading.rows,
    painted: reading.painted,
    coveredProbes: reading.coveredProbes,
  }).toEqual({
    rows: 1,
    painted: true,
    coveredProbes: 0,
  });
});

test("an outcome too long for one row wraps to a second with none of it cut off, and Frame keeps the model clear of it", async ({
  page,
}) => {
  const { editor, item } = await selectedColumn(page, LONG_NAME, LAPTOP);
  await nudgedThereAndBack(editor);
  const reading = await framedCard(page, editor, item);

  expect({
    fullName: reading.text.includes(LONG_NAME),
    rows: reading.rows,
    cut: reading.cut,
    painted: reading.painted,
    coveredProbes: reading.coveredProbes,
  }).toEqual({ fullName: true, rows: 2, cut: false, painted: true, coveredProbes: 0 });
});

test("a refusal too long for an upright phone wraps, so all of it can be read", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -160, z: 0 }, { x: 160, z: 0 });
  await editor.escape();
  await page.setViewportSize(PHONE_UPRIGHT);
  await page.getByRole("button", { name: "Play", exact: true }).click();
  const outcome = page.locator(".tool-outcome");
  await expect(outcome).toContainText("no train is on the rails");

  expect(await outcome.evaluate((card) => card.scrollWidth - card.clientWidth)).toBe(0);
});
