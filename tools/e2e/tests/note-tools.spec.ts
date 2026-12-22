import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, type LatticePoint } from "./editor-page.ts";

const CC_BY_4 = "Licensed under CC BY 4.0 : see CAreadme.txt";
const KIOSK_FILE = "my-kiosk.ldr";
const USER_KIOSK = [
  "0 My kiosk, a user's own model built from official parts",
  `0 Name: ${KIOSK_FILE}`,
  "0 Author: lug-layout e2e",
  `0 !LICENSE ${CC_BY_4}`,
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3036.dat",
  "1 4 0 -8 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "",
].join("\n");
const NUDGES = 5;
const STUD_LDU = 20;

interface NoteRow {
  readonly id: string;
  readonly note: {
    readonly kind: string;
    readonly text?: string;
    readonly rot?: number;
    readonly outline?: ReadonlyArray<readonly [number, number]>;
    readonly from?: { readonly on: string };
  };
  readonly span: { readonly ax: number; readonly az: number; readonly bx: number } | null;
}

async function noteRows(page: Page): Promise<ReadonlyArray<NoteRow>> {
  const rows: unknown = JSON.parse((await page.locator("#note-state").textContent()) ?? "[]");
  if (!Array.isArray(rows)) throw new Error("#note-state isn't a list of notes");
  return rows.filter((row): row is NoteRow => typeof row === "object" && row !== null);
}

async function chooseAnnotateTool(page: Page, name: string): Promise<void> {
  await page.getByRole("toolbar").getByRole("button", { name: "Annotate", exact: true }).click();
  await page.getByRole("menuitemradio", { name, exact: true }).click();
}

async function clickCorners(editor: EditorPage, corners: ReadonlyArray<LatticePoint>) {
  for (const corner of corners) await editor.clickAt(corner);
}

test("zone, label and ruler tools draw notes through the UI in 3D and the 2D plan of a fresh world, and a ruler drawn onto a user's own model follows it", async ({
  page,
}) => {
  const kioskFile = test.info().outputPath(KIOSK_FILE);
  await writeFile(kioskFile, USER_KIOSK);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const kiosk = await editor.importModel(kioskFile);
  expect(kiosk.status, kiosk.text).toBe("placeable");
  await editor.placeAt(kiosk.item, { x: 0, z: 0 });
  await editor.escape();
  await editor.zoom(400);

  await chooseAnnotateTool(page, "Zones Z");
  await expect(editor.root).toHaveAttribute("data-mode", "zone");
  await editor.dragFrom({ x: -400, z: -200 }, { x: -200, z: -80 });
  await editor.escape();
  await clickCorners(editor, [
    { x: 200, z: -200 },
    { x: 400, z: -200 },
    { x: 400, z: -40 },
  ]);
  await editor.press("Enter");
  await page.screenshot({ path: test.info().outputPath("zones-3d.png") });

  await page.getByRole("button", { name: "2D plan" }).click();
  await editor.goTo({ x: 0, z: 0 });
  await editor.press("n");
  await expect(editor.root).toHaveAttribute("data-mode", "text");
  await editor.clickAt({ x: -300, z: 120 });
  await page.keyboard.type("Ada's kiosk");
  await page.keyboard.press("Enter");
  await editor.press("r");
  await expect(page.locator(".note-texts text")).toHaveText("Ada's kiosk");

  await editor.press("Shift+U");
  await expect(editor.root).toHaveAttribute("data-mode", "ruler");
  await editor.dragFrom({ x: 0, z: 0 }, { x: 400, z: 0 });
  await page.screenshot({ path: test.info().outputPath("notes-plan.png") });
  const drawn = await noteRows(page);
  await editor.escape();
  await editor.escape();
  expect(await editor.select({ x: 0, z: 0 })).toBe(kiosk.item);
  const before = (await editor.poses()).find((pose) => pose.item === kiosk.item);
  for (let nudge = 0; nudge < NUDGES; nudge++) await editor.press("ArrowRight");
  const after = (await editor.poses()).find((pose) => pose.item === kiosk.item);
  const followed = (await noteRows(page)).find((row) => row.note.kind === "ruler");

  expect(
    drawn.map(({ note, span }) => ({
      kind: note.kind,
      outline: note.outline,
      text: note.text,
      rot: note.rot,
      from: note.from?.on,
      span: note.kind === "ruler" ? span : undefined,
    })),
  ).toEqual([
    {
      kind: "zone",
      outline: [
        [-400, -200],
        [-200, -200],
        [-200, -80],
        [-400, -80],
      ],
    },
    {
      kind: "zone",
      outline: [
        [200, -200],
        [400, -200],
        [400, -40],
      ],
    },
    { kind: "text", text: "Ada's kiosk", rot: 1 },
    { kind: "ruler", from: "model", span: { ax: 0, az: 0, bx: 400, bz: 0 } },
  ]);
  expect(after && before && Math.abs(after.x - before.x) + Math.abs(after.z - before.z)).toBe(
    NUDGES * STUD_LDU,
  );
  expect(followed?.span).toMatchObject({
    ax: (after?.x ?? 0) - (before?.x ?? 0),
    az: (after?.z ?? 0) - (before?.z ?? 0),
    bx: 400,
  });

  await page.getByRole("toolbar").getByRole("button", { name: "Annotate", exact: true }).click();
  await page.locator('.menu-list [data-action="legend-tool"]').click();
  await expect(editor.root).toHaveAttribute("data-mode", "legend");
  await editor.clickAt({ x: -600, z: 300 });
  await expect(page.locator(".note-panel .legend-row")).toHaveCount(1);
  const legend = page.locator(".note-texts .note-legend");
  await expect(legend).toBeVisible();
  await expect(legend.locator(".note-legend-label")).toHaveText(["Zone 1, Zone 2"]);
  await expect(legend.locator(".note-legend-swatch")).toHaveCount(1);
  await page
    .locator(".note-panel")
    .getByRole("textbox", { name: "Row 1" })
    .fill("WWWWW MMMMM WWWWW");
  await page.locator(".note-panel").getByRole("textbox", { name: "Row 1" }).press("Enter");
  await editor.escape();
  await editor.escape();
  await expect(legend.locator(".note-legend-label")).toHaveText(["WWWWW MMMMM WWWWW"]);
  await expect
    .poll(() =>
      legend.evaluate((node) => {
        const card = node.querySelector(".note-legend-card")?.getBoundingClientRect();
        if (!card) return ["no card"];
        return [...node.querySelectorAll("text")]
          .filter((text) => {
            const box = text.getBoundingClientRect();
            return (
              box.left < card.left ||
              box.right > card.right ||
              box.top < card.top ||
              box.bottom > card.bottom
            );
          })
          .map((text) => text.textContent ?? "");
      }),
    )
    .toEqual([]);
  await page.screenshot({ path: test.info().outputPath("legend-plan.png") });

  await editor.press("n");
  await editor.clickAt({ x: 300, z: -120 });
  await page.keyboard.type("Yard");
  await page.keyboard.press("Enter");
  await editor.escape();
  await editor.escape();
  await expect(page.locator(".note-texts .note-text")).toHaveText(["Ada's kiosk", "Yard"]);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const covers = [...document.querySelectorAll(".note-texts > g")]
          .filter((node) => node.getAttribute("visibility") === "visible")
          .map((node) => node.getBoundingClientRect());
        return [...document.querySelectorAll("svg.scene-labels g.scene-label")]
          .filter((node) => node.getAttribute("visibility") === "visible")
          .flatMap((node) => {
            const pill = node.querySelector("rect")?.getBoundingClientRect();
            if (!pill) return [];
            return covers.some(
              (cover) =>
                pill.left < cover.right &&
                cover.left < pill.right &&
                pill.top < cover.bottom &&
                cover.top < pill.bottom,
            )
              ? [node.textContent ?? ""]
              : [];
          });
      }),
    )
    .toEqual([]);
});
