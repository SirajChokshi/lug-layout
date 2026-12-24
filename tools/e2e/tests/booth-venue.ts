import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, type LatticePoint } from "./editor-page.ts";

export const BOOTH_FILE = "my-ticket-booth.ldr";
const USER_BOOTH = [
  `0 ${BOOTH_FILE}, a user's own model of official parts`,
  `0 Name: ${BOOTH_FILE}`,
  "0 Author: lug-layout e2e",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 1 -20 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "1 1 20 -24 0 0 0 1 0 1 0 -1 0 0 3001.dat",
  "1 14 0 -32 0 1 0 0 0 1 0 0 0 1 3031.dat",
  "",
].join("\n");

const PLAN_MIDDLE: LatticePoint = { x: 7560, z: 5660 };
const TABLE: readonly [LatticePoint, LatticePoint] = [
  { x: 4160, z: 3840 },
  { x: 8960, z: 5760 },
];
const BOOTH_ON_THE_FRONT_EDGE: LatticePoint = { x: 6560, z: 5440 };

export async function rowsOf(editor: EditorPage) {
  return (await editor.planRows()).map(({ rule, message }) => ({ rule, message }));
}

export async function boothOnTable(page: Page): Promise<EditorPage> {
  const boothFile = test.info().outputPath(BOOTH_FILE);
  await writeFile(boothFile, USER_BOOTH);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const booth = await editor.importModel(boothFile);
  expect(booth.status, booth.text).toBe("placeable");
  await editor.escape();
  await editor.goTo(PLAN_MIDDLE);
  await editor.chooseMode("plan");
  await page.locator('[data-action="new-plan"]').click();
  await editor.drawTable(...TABLE);
  await editor.placeAt(booth.item, BOOTH_ON_THE_FRONT_EDGE);
  await editor.escape();
  await editor.saved();
  await expect(page.locator(".plan-panel [data-unmeasured]")).toHaveCount(0);
  return editor;
}
