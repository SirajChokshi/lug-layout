import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { chooseShellMode, EditorPage } from "./editor-page.ts";

const fixture = (name: string): string =>
  fileURLToPath(new URL(`../../../packages/test-fixtures/bluebrick/${name}`, import.meta.url));
const CLUB_SQUARE = fixture("club-square.bbm");
const IMPORT_REF = /^import:/u;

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

test("a BlueBrick map picked from the world menu opens as a new world named after its file, with its parts, track and notes where the map draws them, the map's event as the world's event, and its report", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const opened = await editor.importBlueBrickMap(CLUB_SQUARE);
  await expect(page.locator(".menubar-title")).toHaveText("club-square");
  await shot(page, "bluebrick-opened-3d");
  await page.getByRole("button", { name: "2D plan" }).click();
  await shot(page, "bluebrick-opened-plan");
  await chooseShellMode(page, "plan");
  await expect(page.locator(".event-panel .event-glance")).toHaveText("Station square");
  await shot(page, "bluebrick-opened-event");

  expect(opened.status, opened.text).toBe("opened");
  expect(opened.text).toBe(
    "club-square.bbm opened as a world: Left out: 3811.14 (1): colour not offered (Yellow).",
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

test("a custom BlueBrick map dropped on the canvas opens as a new world, the same as picking it, without holding anything", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const opened = await editor.dropFile(CLUB_SQUARE);
  await expect(page.locator(".menubar-title")).toHaveText("club-square");
  await shot(page, "bluebrick-dropped-3d");

  expect(opened.status, opened.text).toBe("opened");
  expect(await editor.toolHint()).not.toContain("Pasting");
  expect((await editor.poses()).map(({ x, z }) => [x, z])).toEqual([
    [320, 320],
    [760, 100],
    [960, 320],
  ]);
  expect(await editor.laidTrack()).toHaveLength(2);
});
