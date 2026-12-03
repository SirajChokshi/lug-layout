import { expect, test, type Page } from "@playwright/test";
import { EditorPage, STUD, TRACK_ITEM, type ScreenPoint } from "./editor-page.ts";

const GREEN_BASEPLATE = "ldraw:3811@2";
const PLATE_XS = [-1600, -960, -320, 320, 960, 1600];
const RUN_END_LDU = 48 * STUD;
const RUN_ZS = [-12 * STUD, 0, 12 * STUD];
const PLATES_BETWEEN_RUNS = 2;
const MIN_RUN_PIECES = 3;
const DRAG_STEPS = 12;
const ZOOM_TO_TABLE = 700;
const ZOOM_STEP = 250;
const ZOOM_OUT_STEPS = 6;
const ZOOM_IN_STEPS = 10;

interface LabelBox {
  readonly id: string;
  readonly text: string;
  readonly shown: boolean;
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

async function labelBoxes(page: Page): Promise<ReadonlyArray<LabelBox>> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  return page.locator("svg.scene-labels g.scene-label").evaluateAll((groups) =>
    groups.map((group) => {
      const pill = group.querySelector("rect")?.getBoundingClientRect();
      return {
        id: group.getAttribute("data-label") ?? "",
        text: group.textContent ?? "",
        shown: group.getAttribute("visibility") === "visible",
        left: pill?.left ?? 0,
        top: pill?.top ?? 0,
        right: pill?.right ?? 0,
        bottom: pill?.bottom ?? 0,
      };
    }),
  );
}

function overlapping(labels: ReadonlyArray<LabelBox>): ReadonlyArray<string> {
  const shown = labels.filter((label) => label.shown);
  return shown.flatMap((a, i) =>
    shown
      .slice(i + 1)
      .filter((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)
      .map((b) => `${a.text} over ${b.text}`),
  );
}

function shownCount(labels: ReadonlyArray<LabelBox>): number {
  return labels.filter((label) => label.shown).length;
}

async function drag(page: Page, from: ScreenPoint, to: ScreenPoint): Promise<void> {
  await page.mouse.move(from.sx, from.sy);
  await page.mouse.down();
  for (let step = 1; step <= DRAG_STEPS; step++) {
    const t = step / DRAG_STEPS;
    await page.mouse.move(from.sx + (to.sx - from.sx) * t, from.sy + (to.sy - from.sy) * t);
  }
  await page.mouse.up();
}

test("height labels name each raised run once, never overlap, and zoomed out fewer show than closer in", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.zoom(ZOOM_TO_TABLE);
  for (const x of PLATE_XS) await editor.placeAt(GREEN_BASEPLATE, { x, z: 0 });
  await editor.choose(TRACK_ITEM);
  const runs = [];
  for (const z of RUN_ZS) {
    runs.push({
      from: await editor.screenOf({ x: -RUN_END_LDU, z }),
      to: await editor.screenOf({ x: RUN_END_LDU, z }),
    });
  }
  for (const [run, { from, to }] of runs.entries()) {
    for (let plate = 0; plate < PLATES_BETWEEN_RUNS; plate++) await editor.press("PageUp");
    await drag(page, from, to);
    await expect
      .poll(async () => (await editor.laidTrack()).length, { message: `raised run ${run} is laid` })
      .toBeGreaterThanOrEqual(MIN_RUN_PIECES * (run + 1));
  }
  for (let step = 0; step < ZOOM_OUT_STEPS; step++) await editor.zoom(ZOOM_STEP);
  const far = await labelBoxes(page);
  for (let step = 0; step < ZOOM_IN_STEPS; step++) await editor.zoom(-ZOOM_STEP);
  const near = await labelBoxes(page);

  expect(
    near
      .filter((label) => label.id !== "height:preview")
      .map((label) => label.text)
      .toSorted(),
  ).toEqual(["2 plates (6.4 mm)", "4 plates (12.8 mm)", "6 plates (19.2 mm)"]);
  expect({ far: overlapping(far), near: overlapping(near) }).toEqual({ far: [], near: [] });
  expect(shownCount(far)).toBeGreaterThan(0);
  expect(shownCount(near)).toBeGreaterThan(shownCount(far));
});
