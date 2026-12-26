import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { EditorPage, STUD, type LatticePoint } from "./editor-page.ts";
import { readZip } from "@brr/storage/zip";

const MODULE_FILE = "my-track-module.ldr";
const USER_MODULE = [
  `0 ${MODULE_FILE}, a user's own track module of official parts`,
  `0 Name: ${MODULE_FILE}`,
  "0 Author: lug-layout e2e (a user's file written at test time from official parts)",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 16 -160 -8 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 16 160 -8 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 71 310 -24 -200 0 0 1 0 1 0 -1 0 0 3700.dat",
  "1 71 310 -24 200 0 0 1 0 1 0 -1 0 0 3700.dat",
  "1 71 -310 -24 -200 0 0 1 0 1 0 -1 0 0 3700.dat",
  "1 71 -310 -24 200 0 0 1 0 1 0 -1 0 0 3700.dat",
  "1 0 320 -14 -200 1 0 0 0 1 0 0 0 1 2780.dat",
  "1 0 320 -14 200 1 0 0 0 1 0 0 0 1 2780.dat",
  "",
].join("\n");
const SECOND_HALL_LDU = 30_000;

interface TableSurface {
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
}

function onLattice(ldu: number): number {
  return Math.round(ldu / STUD) * STUD;
}

async function tableCentre(page: Page, plan: number): Promise<LatticePoint> {
  const state: {
    readonly checks: ReadonlyArray<{ readonly tables: ReadonlyArray<{ surface: TableSurface }> }>;
  } = JSON.parse((await page.locator("#plan-state").textContent()) ?? "");
  const surface = state.checks[plan]?.tables[0]?.surface;
  if (!surface) throw new Error(`plan ${plan} has no table`);
  return {
    x: onLattice((surface.minX + surface.maxX) / 2),
    z: onLattice((surface.minZ + surface.maxZ) / 2),
  };
}

async function planWithModule(
  editor: EditorPage,
  page: Page,
  panel: Locator,
  item: string,
  plan: number,
): Promise<void> {
  await panel.locator('[data-action="new-plan"]').click();
  await panel.locator('[data-action="add-table"]').click();
  const centre = await tableCentre(page, plan);
  await editor.goTo(centre);
  await editor.placeAt(item, centre);
  await editor.escape();
}

async function mainSheetTexts(page: Page): Promise<ReadonlyArray<string>> {
  const sheets = page.getByRole("region", { name: "Print sheets" });
  await sheets.locator('select[name="sheet-set"]').selectOption({ label: "Main plan" });
  await sheets.locator('select[name="sheet-format"]').selectOption("svg");
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    sheets.getByRole("button", { name: "Download sheet" }).click(),
  ]);
  const bytes = await readFile(await file.path());
  await writeFile(test.info().outputPath(file.suggestedFilename()), bytes);
  const zip = file.suggestedFilename().endsWith(".zip") ? await readZip(bytes) : null;
  if (zip !== null && !zip.ok) throw new Error(`${file.suggestedFilename()} is not a readable zip`);
  const pages =
    zip === null
      ? [new TextDecoder().decode(bytes)]
      : [...zip.value.values()].map((entry) => new TextDecoder().decode(entry));
  return pages.flatMap((svg) =>
    [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/gu)].map(([, text]) => text ?? ""),
  );
}

interface Hall {
  readonly editor: EditorPage;
  readonly panel: Locator;
}

async function hallOfTwoPlans(page: Page): Promise<Hall> {
  const moduleFile = test.info().outputPath(MODULE_FILE);
  await writeFile(moduleFile, USER_MODULE);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const module = await editor.importModel(moduleFile);
  expect(module.status, module.text).toBe("placeable");
  await editor.escape();
  await editor.chooseMode("plan");
  const panel = page.locator(".plan-panel").first();
  if ((await panel.getAttribute("open")) === null) await panel.locator("> summary").click();
  await planWithModule(editor, page, panel, module.item, 0);
  await editor.goTo({ x: SECOND_HALL_LDU, z: 0 });
  await planWithModule(editor, page, panel, module.item, 1);
  await editor.saved();
  return { editor, panel };
}

test("in a hall of two plans, the parts list always shows the plan it names: switching plans shows that plan's list and downloads at once, with no list to build", async ({
  page,
}) => {
  const { panel } = await hallOfTwoPlans(page);
  const select = panel.getByRole("combobox", { name: "Active plan" });
  const bom = page.getByRole("region", { name: "Parts list" });
  const shown = async () => {
    await expect(bom).toHaveAttribute("data-parts-list", "current");
    return {
      scope: (await bom.locator('label:has(input[value="plan"])').textContent())?.trim(),
      listed: (await bom.getAttribute("data-scope")) === `plan:${await select.inputValue()}`,
      placements: await bom.locator("dl").count(),
      downloads: await bom.locator(".bom-downloads").count(),
    };
  };
  await select.selectOption({ index: 0 });
  await bom.locator('input[value="plan"]').check();
  const plan1 = await shown();
  await select.selectOption({ index: 1 });
  const switchedToPlan2 = await shown();
  await select.selectOption({ index: 0 });
  const backToPlan1 = await shown();

  expect([plan1, switchedToPlan2, backToPlan1]).toEqual([
    { scope: "Plan (Plan 1)", listed: true, placements: 1, downloads: 1 },
    { scope: "Plan (Plan 2)", listed: true, placements: 1, downloads: 1 },
    { scope: "Plan (Plan 1)", listed: true, placements: 1, downloads: 1 },
  ]);
});

test("the hall's Main plan sheet states, in one title line, the verdict the plan panel shows, and lists the checks the panel lists as not made yet", async ({
  page,
}) => {
  const { panel } = await hallOfTwoPlans(page);
  await panel.getByRole("combobox", { name: "Active plan" }).selectOption({ index: 0 });
  const active = await panel.getAttribute("data-active-plan");
  const tally = page.locator(`.layout-checks [data-plan-check="${active}"] [data-plan-errors]`);
  const errors = Number(await tally.getAttribute("data-plan-errors"));
  const shown = (await tally.locator("[data-plan-verdict-text]").textContent()) ?? "";
  const texts = await mainSheetTexts(page);
  const listed = Number(
    await page
      .locator(`.layout-checks [data-plan-check="${active}"] [data-not-made]`)
      .getAttribute("data-not-made"),
  );
  const notMadeYet = texts
    .slice(texts.indexOf("Not checked yet"))
    .filter((text) => text.startsWith("· ")).length;
  expect([errors > 0, listed > 0, notMadeYet]).toEqual([true, true, listed]);
  expect(texts).toContain(shown);
});

for (const pointer of [
  { name: "fine", hasTouch: false },
  { name: "coarse", hasTouch: true },
] as const) {
  test.describe(`${pointer.name} pointer`, () => {
    test.use({ hasTouch: pointer.hasTouch });
    for (const viewport of [
      { width: 1024, height: 768 },
      { width: 1280, height: 800 },
    ]) {
      test(`every Print sheets select is as wide as its longest option at ${viewport.width} × ${viewport.height}`, async ({
        page,
      }) => {
        await page.setViewportSize(viewport);
        const editor = await EditorPage.open(page);
        await editor.zoom(500);
        await editor.drawTable({ x: 0, z: 0 }, { x: 960, z: 640 });
        await editor.escape();
        const sheets = page.getByRole("region", { name: "Print sheets" });
        await sheets.scrollIntoViewIfNeeded();

        const cut = await sheets.locator("select").evaluateAll((selects) =>
          selects.flatMap((select) => {
            const element = select as HTMLSelectElement;
            const shown = element.getBoundingClientRect().width;
            const width = element.style.width;
            element.style.width = "max-content";
            const needed = element.getBoundingClientRect().width;
            element.style.width = width;
            return shown < needed
              ? [`${element.name}: ${shown.toFixed(1)} of ${needed.toFixed(1)} px`]
              : [];
          }),
        );
        const spill = await sheets.evaluate((section) => section.scrollWidth - section.clientWidth);

        expect(cut).toEqual([]);
        expect(spill).toBe(0);
      });
    }
  });
}

const PARTS_LIST_STATUS = '[aria-label="Parts list"] [role="status"]';
const FIRST_STATUS_KEY = "partsListStatusFirstSeen";

test("the parts list's totals are polite status, in a region that is there before the list is built", async ({
  page,
}) => {
  await page.addInitScript(
    ({ selector, key }) => {
      const observer = new MutationObserver(() => {
        const region = document.querySelector(selector);
        if (region === null) return;
        observer.disconnect();
        Reflect.set(window, key, { region, text: region.textContent?.trim() ?? "" });
      });
      observer.observe(document, { childList: true, subtree: true });
    },
    { selector: PARTS_LIST_STATUS, key: FIRST_STATUS_KEY },
  );
  const editor = await EditorPage.open(page);
  await editor.chooseMode("plan");
  const bom = page.getByRole("region", { name: "Parts list" });
  const status = bom.getByRole("status");
  await expect(bom.locator("dl")).toHaveCount(1);
  const first = await page.evaluate(
    ({ selector, key }) => {
      const seen: unknown = Reflect.get(window, key);
      if (typeof seen !== "object" || seen === null) return null;
      return {
        before: Reflect.get(seen, "text"),
        sameRegion: Reflect.get(seen, "region") === document.querySelector(selector),
      };
    },
    { selector: PARTS_LIST_STATUS, key: FIRST_STATUS_KEY },
  );

  expect({ first, totals: await status.locator("dt").allInnerTexts() }).toEqual({
    first: { before: "", sameRegion: true },
    totals: ["Placements", "Parts placed", "Parts to get", "Rebrickable file", "BrickLink file"],
  });
});

const MIN_TARGET_PX = 24;

test("every Print sheets layer checkbox has a target at least 24 px square: its label, which toggles it", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.chooseMode("plan");
  await page.locator('[data-action="new-plan"]').click();
  const sheets = page.getByRole("region", { name: "Print sheets" });
  const labels = sheets.locator(".sheet-layers label");
  const sides = await labels.evaluateAll((nodes) =>
    nodes.map((node) => {
      const box = node.getBoundingClientRect();
      return Math.min(box.width, box.height);
    }),
  );
  const room = sheets.getByRole("checkbox", { name: "Room" });
  const wasChecked = await room.isChecked();
  const roomLabel = labels.filter({ has: page.locator('input[name="sheet-layer-room"]') });
  await roomLabel.scrollIntoViewIfNeeded();
  const roomTarget = await roomLabel.boundingBox();
  if (!roomTarget) throw new Error("the Room layer has no label box");
  await page.mouse.click(roomTarget.x + roomTarget.width - 2, roomTarget.y + 1);

  expect({
    layers: sides.length,
    tooSmall: sides.filter((side) => side < MIN_TARGET_PX).length,
    toggledFromTheCorner: (await room.isChecked()) !== wasChecked,
  }).toEqual({ layers: 12, tooSmall: 0, toggledFromTheCorner: true });
});
