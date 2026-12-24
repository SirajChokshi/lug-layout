import { expect, test, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import type { EditorPage, LatticePoint, PlanRect } from "./editor-page.ts";
import { readZip } from "@brr/storage/zip";
import { boothOnTable, rowsOf } from "./booth-venue.ts";

const AISLE_BEHIND: readonly [LatticePoint, LatticePoint] = [
  { x: 4160, z: 1920 },
  { x: 8960, z: 3840 },
];
const AISLE_IN_FRONT: readonly [LatticePoint, LatticePoint] = [
  { x: 4160, z: 5760 },
  { x: 8960, z: 8000 },
];

function mmRect(x: number, z: number, width: number, depth: number): PlanRect {
  return { x, z, width, depth };
}

function withoutId<T extends { readonly id: string }>({ id: _id, ...rest }: T) {
  return rest;
}

async function venueOf(editor: EditorPage) {
  const [plan] = await editor.plans();
  const footprint = plan?.footprint;
  return {
    origin: [plan?.originChunkX, plan?.originChunkZ],
    planMm: [footprint?.roomWidthMm, footprint?.roomDepthMm],
    tables: footprint?.tables.map((table) => table.rect),
    rooms: footprint?.rooms.map(withoutId),
    obstacles: footprint?.obstacles.map(withoutId),
    aisles: footprint?.aisles.map(withoutId),
  };
}

async function tablePlanSheet(
  page: Page,
): Promise<{ readonly file: string; readonly svg: string }> {
  const sheets = page.getByRole("region", { name: "Print sheets" });
  await sheets.locator('select[name="sheet-set"]').selectOption({ label: "Table plan" });
  await sheets.locator('select[name="sheet-format"]').selectOption("svg");
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    sheets.getByRole("button", { name: "Download sheet" }).click(),
  ]);
  const name = file.suggestedFilename();
  const bytes = await readFile(await file.path());
  await writeFile(test.info().outputPath(name), bytes);
  if (!name.endsWith(".zip")) return { file: name, svg: new TextDecoder().decode(bytes) };
  const zip = await readZip(bytes);
  if (!zip.ok) throw new Error(`${name} is not a readable zip`);
  const pages = [...zip.value.values()].map((entry) => new TextDecoder().decode(entry));
  return { file: name, svg: pages.join("\n") };
}

function venueOnSheet({ file, svg }: { readonly file: string; readonly svg: string }) {
  const texts = (pattern: RegExp) => [...svg.matchAll(pattern)].map(([, text]) => text);
  return {
    file,
    areas: texts(/<rect class="((?:aisle|obstacle) [a-z]+)"/gu),
    hatches: texts(/<path class="(hatch)"/gu).length,
    aisleLabels: texts(/<text class="label"[^>]*>([^<]* · (?:public|crew))<\/text>/gu),
    legend: texts(
      /<text class="legend"[^>]*>([^<]*(?:aisle|keep clear|Power point)[^<]*)<\/text>/gu,
    ),
  };
}

async function shot(editor: EditorPage, page: Page, name: string): Promise<void> {
  await editor.waitForFarTierAndMeshesSettled();
  await page.screenshot({ path: test.info().outputPath(name) });
}

test("a venue's room rectangles, pillar, door, power point and the aisles drawn on the plan canvas flush behind and in front of the table are drawn on the plan and on its printed table plan by kind and side, saved with the plan, and a user's own model is reached from the crew aisles alone", async ({
  page,
}) => {
  const editor = await boothOnTable(page);
  const beforeVenue = await rowsOf(editor);

  await editor.addVenueItem("rooms", {});
  await editor.addVenueItem("rooms", { width: 1200, depth: 1600, x: 4000 });
  await editor.addVenueItem("obstacles", {});
  await editor.addVenueItem("obstacles", { x: 3600, z: 2900, width: 400, depth: 100 }, "door");
  await editor.addVenueItem("obstacles", { x: 700, z: 800, width: 100, depth: 100 }, "power");
  await editor.drawAisles([AISLE_BEHIND, AISLE_IN_FRONT]);
  const drawnAisles = (await venueOf(editor)).aisles;
  await editor.editVenueItem("aisles", 1, { depth: 900 }, "public");
  await editor.saved();
  const publicFront = { venue: await venueOf(editor), rows: await rowsOf(editor) };
  await page.locator('.plan-panel [data-action="view-plan"]').click();
  await editor.press("b");
  await shot(editor, page, "venue-public-front.png");
  const tablePlan = venueOnSheet(await tablePlanSheet(page));

  await page.locator('[data-venue="aisles"]').nth(1).locator("select").selectOption("crew");
  await editor.saved();
  const crewBothSides = { venue: await venueOf(editor), rows: await rowsOf(editor) };
  await shot(editor, page, "venue-crew-both-sides.png");
  await editor.press("b");

  const venue = {
    origin: [4, 3],
    planMm: [5200, 3000],
    tables: [mmRect(640, 768, 1920, 768)],
    rooms: [
      { name: "Room 1", rect: mmRect(0, 0, 4000, 3000) },
      { name: "Room 2", rect: mmRect(4000, 0, 1200, 1600) },
    ],
    obstacles: [
      { name: "Obstacle 1", rect: mmRect(0, 0, 400, 400), kind: "pillar" },
      { name: "Obstacle 2", rect: mmRect(3600, 2900, 400, 100), kind: "door" },
      { name: "Obstacle 3", rect: mmRect(700, 800, 100, 100), kind: "power" },
    ],
    aisles: [
      { name: "Aisle 1", rect: mmRect(640, 0, 1920, 768), side: "crew" },
      { name: "Aisle 2", rect: mmRect(640, 1536, 1920, 900), side: "public" },
    ],
  };
  expect({ beforeVenue, drawnAisles, publicFront, tablePlan, crewBothSides }).toEqual({
    beforeVenue: [],
    drawnAisles: [
      { name: "Aisle 1", rect: mmRect(640, 0, 1920, 768), side: "crew" },
      { name: "Aisle 2", rect: mmRect(640, 1536, 1920, 896), side: "crew" },
    ],
    tablePlan: {
      file: expect.stringMatching(/^World-1\.plan-1\.table-plan-fit-a3\.svg(?:\.zip)?$/u),
      areas: ["aisle crew", "aisle public", "obstacle pillar", "obstacle door", "obstacle power"],
      hatches: 2,
      aisleLabels: ["Aisle 1 · crew", "Aisle 2 · public"],
      legend: [
        "Public aisle",
        "Crew aisle (reach)",
        "Pillar (keep clear)",
        "Door (keep clear)",
        "Power point (marker)",
      ],
    },
    publicFront: {
      venue,
      rows: [{ rule: "reach", message: expect.stringMatching(/from every crew aisle\.$/u) }],
    },
    crewBothSides: {
      venue: {
        ...venue,
        aisles: venue.aisles.map((aisle) => ({ ...aisle, side: "crew" })),
      },
      rows: [],
    },
  });

  await editor.reload();
  await expect(page.locator(".welcome")).toHaveCount(0);
  await expect.poll(() => venueOf(editor)).toEqual(crewBothSides.venue);
  await expect.poll(() => rowsOf(editor)).toEqual([]);
  await editor.chooseMode("plan");
  await page.locator('section[aria-label="Aisles"]').scrollIntoViewIfNeeded();
  await shot(editor, page, "venue-reloaded.png");
});
