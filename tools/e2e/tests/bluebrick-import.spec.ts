import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { chooseShellMode, EditorPage } from "./editor-page.ts";

const fixture = (name: string): string =>
  fileURLToPath(new URL(`../../../packages/test-fixtures/bluebrick/${name}`, import.meta.url));
const CLUB_SQUARE = fixture("club-square.bbm");
const CLUB_9V_YARD = fixture("club-9v-yard.bbm");
const IMPORT_REF = /^import:/u;
const PARTS_LIST_TIMEOUT_MS = 120_000;

interface NoteRow {
  readonly note: { readonly kind: string; readonly from?: { readonly on: string } };
}

async function noteKinds(page: Page): Promise<ReadonlyArray<string>> {
  const rows: unknown = JSON.parse((await page.locator("#note-state").textContent()) ?? "[]");
  if (!Array.isArray(rows)) throw new Error("#note-state isn't a list of notes");
  return rows.map((row: NoteRow) =>
    row.note.from ? `${row.note.kind} from ${row.note.from.on}` : row.note.kind,
  );
}

async function shot(page: Page, name: string): Promise<void> {
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

test("a BlueBrick map picked with File > Import a BlueBrick map… opens as a new world named after its file, with its parts, track and notes where the map draws them, the map's event as the world's event, and its report", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const opened = await editor.importBlueBrickMap(CLUB_SQUARE);
  await expect(page.locator(".world-title-name")).toHaveText("club-square");
  await shot(page, "bluebrick-opened-3d");
  await page.getByRole("button", { name: "2D plan" }).click();
  await shot(page, "bluebrick-opened-plan");
  await chooseShellMode(page, "plan");
  await expect(page.locator(".event-panel .event-glance")).toHaveText("Station square");
  await shot(page, "bluebrick-opened-event");

  expect(opened.status, opened.text).toBe("opened");
  expect(opened.text).toBe(
    '"club-square.bbm" opened as a world: Left out: 3811.14 (1): colour not offered (Yellow).',
  );
  const poses = await editor.poses();
  expect(poses.map(({ item, x, z, rot }) => [item, x, z, rot])).toEqual([
    ["ldraw:3811@2", 320, 320, 0],
    [expect.stringMatching(IMPORT_REF), 760, 100, 0],
    ["ldraw:3811@2", 960, 320, 0],
  ]);
  expect(await editor.laidTrack()).toHaveLength(2);
  expect(await noteKinds(page)).toEqual(["zone", "text", "ruler from model"]);
});

test("a custom 9V yard map dropped on the canvas opens as a new world with its track laid exactly, its point included and its Dark Grey crossing, which no track brush offers in that colour, reported and left out, without holding anything", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const opened = await editor.dropFile(CLUB_9V_YARD);
  await expect(page.locator(".world-title-name")).toHaveText("club-9v-yard");
  await page.getByRole("button", { name: "2D plan" }).click();
  await shot(page, "bluebrick-dropped-yard-plan");

  expect(opened.status, opened.text).toBe("opened");
  expect(opened.text).toBe(
    '"club-9v-yard.bbm" opened as a world: Left out: 32087.8 (1): colour not offered (Dark Grey). 1 ruler end left where drawn: the part it was attached to wasn\'t placed.',
  );
  expect(await editor.toolHint()).not.toContain("Pasting");
  expect(await editor.poses()).toHaveLength(12);
  const track = await editor.laidTrack();
  expect(track).toHaveLength(33);
  expect([...new Set(track.map(({ ref }) => ref))].toSorted()).toEqual([
    "ldraw:74746",
    "ldraw:74747",
    "ldraw:75541-f1",
  ]);

  const leftOut = page.locator(".bom .bom-left-out li");
  const keptLeftOut = ["1× 32087.8 from club-9v-yard.bbm: colour not offered (Dark Grey)"];
  await chooseShellMode(page, "plan");
  await expect(page.locator('.bom[data-parts-list="current"]')).toHaveCount(1, {
    timeout: PARTS_LIST_TIMEOUT_MS,
  });
  await expect(leftOut).toHaveText(keptLeftOut);
  await expect(page.locator(".bom dt:text-is('Parts placed') + dd")).toHaveAttribute(
    "data-parts",
    "45",
  );
  await editor.reload();
  await chooseShellMode(page, "plan");
  await expect(page.locator('.bom[data-parts-list="current"]')).toHaveCount(1, {
    timeout: PARTS_LIST_TIMEOUT_MS,
  });
  await expect(leftOut).toHaveText(keptLeftOut);
});
