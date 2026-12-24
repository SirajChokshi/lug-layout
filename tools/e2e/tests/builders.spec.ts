import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { editStateText, EditorPage, TRACK_ITEM, type LatticePoint } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const FIRST: LatticePoint = { x: 0, z: 0 };
const SECOND: LatticePoint = { x: 0, z: 800 };
const ON_THE_LINE: LatticePoint = { x: 0, z: -800 };

function customCabin(): string {
  return [
    "0 Custom cabin built for the builders test",
    "0 Name: my-cabin.ldr",
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 1 0 -48 0 1 0 0 0 1 0 0 0 1 3003.dat",
    "1 15 0 -56 0 1 0 0 0 1 0 0 0 1 3023.dat",
    "",
  ].join("\n");
}

interface WorldTags {
  readonly world: {
    readonly refs: ReadonlyArray<string>;
    readonly placements: {
      readonly refId: ReadonlyArray<number>;
      readonly owner: ReadonlyArray<number | null>;
      readonly layer: ReadonlyArray<number>;
    };
    readonly laidTrack: ReadonlyArray<{ readonly owner?: number; readonly layer?: number }>;
  };
}

async function tags(page: Page) {
  const text = await editStateText(page);
  if (text === "") return null;
  const state: WorldTags = JSON.parse(text);
  const { refs, placements, laidTrack } = state.world;
  return {
    models: placements.refId
      .map(
        (ref, i) =>
          `${refs[ref] ?? ref} owner ${placements.owner[i] ?? "none"} layer ${placements.layer[i] ?? 0}`,
      )
      .toSorted(),
    trackOwners: [...new Set(laidTrack.map((piece) => piece.owner ?? "none"))].toSorted(),
    trackLayers: [...new Set(laidTrack.map((piece) => piece.layer ?? 0))].toSorted(),
  };
}

test("a builder's own imported cabin and laid track go to a builder from the Owner field, draw in that builder's colour, move onto the builder's own layer and stay owned after a reload", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const file = test.info().outputPath("my-cabin.ldr");
  await writeFile(file, customCabin());
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  const cabin = imported.item;
  await editor.zoom(700);
  await editor.placeAt(BASEPLATE, FIRST);
  await editor.placeAt(cabin, FIRST);
  await editor.placeAt(BASEPLATE, SECOND);
  await editor.placeAt(cabin, SECOND);
  await editor.escape();
  await editor.choose(TRACK_ITEM);
  const laid = await editor.dragTrack({ x: -400, z: ON_THE_LINE.z }, { x: 400, z: ON_THE_LINE.z });
  expect(laid.pieces).toBeGreaterThan(1);
  await editor.escape();

  const panel = page.locator(".builders-panel");
  await panel.locator("summary").click();
  for (const name of ["Ada", "Grace"]) {
    await panel.getByRole("textbox", { name: "New builder's name" }).fill(name);
    await panel.getByRole("button", { name: "Add builder" }).click();
  }
  const row = (name: string) =>
    panel.locator(".builder-row", {
      has: page.getByRole("textbox", { name: `Name of builder ${name}` }),
    });
  const ada = Number(await row("Ada").getAttribute("data-builder"));
  const grace = Number(await row("Grace").getAttribute("data-builder"));

  const field = page.locator(".selection-panel").getByLabel("Owner");
  expect(await editor.select(FIRST)).toBe(cabin);
  await editor.shiftClickAt(ON_THE_LINE);
  await field.selectOption({ label: "Ada" });
  await expect(field).toHaveValue(String(ada));
  expect(await editor.select(SECOND)).toBe(cabin);
  await field.selectOption({ label: "Grace" });
  await expect(field).toHaveValue(String(grace));
  await editor.escape();
  await expect(row("Ada").locator(".builder-holdings-count")).toHaveText("1 model, 1 track piece");

  await panel.getByRole("checkbox", { name: "Colour by builder" }).check();
  await editor.waitForFarTierAndMeshesSettled();
  await row("Ada").getByRole("button", { name: "Move Ada's parts to their own layer" }).click();
  const layers = page.locator("details", {
    has: page.getByRole("heading", { name: /^layers$/iu }),
  });
  if ((await layers.getAttribute("open")) === null) await layers.locator("summary").click();
  const adasLayer = Number(
    await page
      .locator("li[data-layer]", {
        has: page.getByRole("button", { name: "Add new parts to Ada" }),
      })
      .getAttribute("data-layer"),
  );
  await expect.poll(() => tags(page)).not.toBeNull();
  const assigned = await tags(page);
  await editor.saved();
  await editor.reload();
  await expect
    .poll(() => tags(page), { timeout: 180_000, message: "the owners come back" })
    .toEqual(assigned);

  expect(assigned).toEqual({
    models: [
      `${BASEPLATE} owner none layer 0`,
      `${BASEPLATE} owner none layer 0`,
      `${cabin} owner ${ada} layer ${adasLayer}`,
      `${cabin} owner ${grace} layer 0`,
    ].toSorted(),
    trackOwners: [ada, "none"],
    trackLayers: [0, adasLayer],
  });
});
