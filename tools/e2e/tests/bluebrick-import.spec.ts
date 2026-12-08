import { expect, test, type Page } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage, type LatticePoint } from "./editor-page.ts";

const CLUB_SQUARE = fileURLToPath(
  new URL("../../../packages/test-fixtures/bluebrick/club-square.bbm", import.meta.url),
);
const DROP: LatticePoint = { x: 0, z: 0 };
const HELD_NOTES_DONT_TURN =
  "Can't turn while held: this map's notes don't turn. Drop it, then turn its parts.";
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

test("a BlueBrick map imported from the world menu is held as one paste, refuses to turn while its notes ride along, and drops its parts, track and notes together", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const held = await editor.importBlueBrickMap(CLUB_SQUARE);
  expect(held.status, held.text).toBe("held");
  expect(held.text).toContain("Left out: 3811.14 (1): colour not offered (Yellow).");
  await editor.zoom(400);
  const drop = await editor.screenOf(DROP);
  await expect
    .poll(
      async () => {
        await editor.hoverAt(drop);
        return editor.toolHint();
      },
      { timeout: 60_000 },
    )
    .toContain("Pasting 3 models and 2 track pieces Click");
  await page.screenshot({ path: test.info().outputPath("bluebrick-held.png") });
  await editor.press("r");
  expect(await editor.toolHint()).toContain(HELD_NOTES_DONT_TURN);
  await page.screenshot({ path: test.info().outputPath("bluebrick-turn-refused.png") });

  await editor.clickAt(DROP);
  await editor.escape();
  await page.screenshot({ path: test.info().outputPath("bluebrick-dropped-3d.png") });
  await page.getByRole("button", { name: "2D plan" }).click();
  await editor.goTo(DROP);
  await page.screenshot({ path: test.info().outputPath("bluebrick-dropped-plan.png") });

  const poses = await editor.poses();
  expect(poses.map(({ item }) => item)).toEqual([
    "ldraw:3811@2",
    expect.stringMatching(IMPORT_REF),
    "ldraw:3811@2",
  ]);
  expect(poses.map(({ rot }) => rot)).toEqual([0, 0, 0]);
  expect(await editor.laidTrack()).toHaveLength(2);
  expect(await noteKinds(page)).toEqual(["zone", "text", "ruler from model"]);
});
