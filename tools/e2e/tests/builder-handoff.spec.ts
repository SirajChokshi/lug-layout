import { readWorldArchive, worldNotes, worldTrack, type WorldContentsV2 } from "@brr/schema/world";
import { readZip } from "@brr/storage/zip";
import { expect, test, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import {
  EditorPage,
  chooseFromFileMenu,
  newWorldFromFileMenu,
  startEmpty,
  type LatticePoint,
} from "./editor-page.ts";

const ADA: LatticePoint = { x: 300, z: 300 };
const GRACE: LatticePoint = { x: 700, z: 300 };
const ADA_ADDED: LatticePoint = { x: 300, z: 560 };

function model(name: string, colour: number): string {
  return [
    `0 ${name}, a user's own model of official parts`,
    `0 Name: ${name}`,
    "0 Author: lug-layout e2e",
    `1 ${colour} 0 0 0 1 0 0 0 1 0 0 0 1 3036.dat`,
    "1 4 0 -8 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "",
  ].join("\n");
}

interface Archive {
  readonly world: WorldContentsV2;
  readonly files: ReadonlyArray<string>;
  readonly credits: string;
}

async function archiveOf(path: string): Promise<Archive> {
  const zip = await readZip(await readFile(path));
  if (!zip.ok) throw new Error(`can't read ${path}`);
  const texts = new Map<string, string>();
  const files: string[] = [];
  for (const [name, bytes] of zip.value) {
    if (name.startsWith("imports/")) files.push(name);
    else texts.set(name, new TextDecoder().decode(bytes));
  }
  const world = readWorldArchive(texts);
  if (!world.ok) throw new Error(world.issues.map((issue) => issue.message).join("; "));
  return { world: world.value, files, credits: world.value.credits };
}

function owned(archive: Archive): ReadonlyArray<string> {
  const roster = archive.world.manifest.contributors ?? [];
  return archive.world.shards
    .flatMap((shard) => shard.placements)
    .map((placement) => {
      const owner = roster.find((builder) => builder.id === placement.owner)?.name ?? "none";
      return `${owner} ${placement.x},${placement.z}`;
    })
    .toSorted();
}

async function download(page: Page, action: string, name: string): Promise<string> {
  const waiting = page.waitForEvent("download");
  if (action === "export-world") await chooseFromFileMenu(page, action);
  else await page.locator(`[data-action="${action}"]`).click();
  const file = test.info().outputPath(name);
  await (await waiting).saveAs(file);
  return file;
}

async function openBuilders(page: Page, builder: string): Promise<void> {
  const panel = page.locator(".builders-panel");
  if ((await panel.getAttribute("open")) === null) await panel.locator("> summary").click();
  await page.locator(".builder-handoff select").selectOption({ label: builder });
}

async function label(
  editor: EditorPage,
  page: Page,
  at: LatticePoint,
  text: string,
  owner: string,
) {
  await editor.escape();
  await editor.press("n");
  await editor.clickAt(at);
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await page.locator(".note-panel .owner-field select").selectOption({ label: owner });
  await editor.escape();
  await editor.escape();
}

test("a coordinator sends one builder's models and notes as a world or kit, and the member edits and returns them with ownership kept", async ({
  page,
  browser,
  baseURL,
}) => {
  const adaFile = test.info().outputPath("ada-kiosk.ldr");
  const graceFile = test.info().outputPath("grace-kiosk.ldr");
  const extraFile = test.info().outputPath("ada-shed.ldr");
  await writeFile(adaFile, model("ada-kiosk.ldr", 2));
  await writeFile(graceFile, model("grace-kiosk.ldr", 1));
  await writeFile(extraFile, model("ada-shed.ldr", 14));

  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await newWorldFromFileMenu(page, "Club show");
  await startEmpty(page);
  const ada = await editor.importModel(adaFile);
  expect(ada.status, ada.text).toBe("placeable");
  await editor.placeAt(ada.item, ADA);
  await editor.escape();
  const grace = await editor.importModel(graceFile);
  expect(grace.status, grace.text).toBe("placeable");
  await editor.placeAt(grace.item, GRACE);
  await editor.escape();

  await page.locator(".builders-panel > summary").click();
  for (const name of ["Grace", "Ada"]) {
    await page.locator('.builders-panel input[aria-label="New builder\'s name"]').fill(name);
    await page.getByRole("button", { name: "Add builder" }).click();
  }
  await editor.select(ADA);
  await page.locator(".owner-field select").selectOption({ label: "Ada" });
  await editor.select(GRACE);
  await page.locator(".owner-field select").selectOption({ label: "Grace" });
  await editor.escape();
  await page.locator('[data-action="view-plan"]').click();
  await label(editor, page, { x: 300, z: 140 }, "Ada: add a shed", "Ada");
  await label(editor, page, { x: 700, z: 140 }, "Grace: keep the entrance", "Grace");
  await editor.saved();

  await openBuilders(page, "Ada");
  const world = await archiveOf(await download(page, "export-builder-world", "ada-world.brr.zip"));
  expect(owned(world)).toEqual(["Ada 300,300"]);
  expect(world.world.manifest.contributors?.map((builder) => builder.name)).toEqual(["Ada"]);
  expect(
    worldNotes(world.world.notes).map((note) => (note.kind === "text" ? note.text : "")),
  ).toEqual(["Ada: add a shed"]);
  expect(world.files).toHaveLength(1);
  expect(world.files[0]).toContain("ada-kiosk.ldr");
  expect(world.credits).not.toContain("grace-kiosk.ldr");

  const kitPath = await download(page, "export-builder-kit", "ada-kit.brr.zip");
  const kit = await archiveOf(kitPath);
  expect(owned(kit)).toEqual(["Ada 300,300"]);
  expect(worldNotes(kit.world.notes)).toHaveLength(1);

  const context = await browser.newContext(baseURL === undefined ? {} : { baseURL });
  const memberPage = await context.newPage();
  const member = await EditorPage.open(memberPage);
  await member.serveLdrawLibrary();
  await startEmpty(memberPage);
  await memberPage.locator(".kit-library > summary").click();
  await memberPage
    .locator('input[aria-label="Add club kit files (.brr.zip)"]')
    .setInputFiles(kitPath);
  await memberPage.getByRole("button", { name: /^Open .* as a world$/ }).click();
  await expect.poll(async () => (await member.poses()).length).toBe(1);
  await expect(memberPage.locator(".note-texts text")).toHaveText(["Ada: add a shed"]);

  await member.select(ADA);
  await member.press("ArrowRight");
  await member.escape();
  const extra = await member.importModel(extraFile);
  expect(extra.status, extra.text).toBe("placeable");
  await member.placeAt(extra.item, ADA_ADDED);
  await member.escape();
  await member.saved();
  await openBuilders(memberPage, "Ada");
  const returnedPath = await download(memberPage, "export-builder-return", "ada-returned.brr.zip");
  const returned = await archiveOf(returnedPath);
  expect(owned(returned)).toEqual(["Ada 300,560", "Ada 320,300"]);
  expect(returned.files).toHaveLength(2);
  await context.close();

  await openBuilders(page, "Grace");
  await page.locator('.builder-handoff input[type="file"]').setInputFiles(returnedPath);
  await page.locator('[data-action="confirm-builder-return"]').click();
  await expect(page.locator(".toast").filter({ hasText: "Ada" }).last()).toBeVisible();
  expect(owned(await archiveOf(await download(page, "export-world", "unchanged.brr.zip")))).toEqual(
    ["Ada 300,300", "Grace 700,300"],
  );

  await openBuilders(page, "Ada");
  await page.locator('.builder-handoff input[type="file"]').setInputFiles(returnedPath);
  await page.locator('[data-action="confirm-builder-return"]').click();
  await expect(page.locator(".builder-handoff [role=status]")).toContainText(
    "Ada's returned contribution is now in this world.",
  );
  await editor.saved();
  await editor.reload();
  const merged = await archiveOf(await download(page, "export-world", "merged.brr.zip"));
  expect(owned(merged)).toEqual(["Ada 300,560", "Ada 320,300", "Grace 700,300"]);
  expect(
    worldNotes(merged.world.notes)
      .map((note) => (note.kind === "text" ? note.text : ""))
      .toSorted(),
  ).toEqual(["Ada: add a shed", "Grace: keep the entrance"]);
  expect(merged.files).toHaveLength(3);
  expect(worldTrack(merged.world.shards)).toEqual([]);

  await chooseFromFileMenu(page, "open-world");
  await page
    .locator(".worlds-dialog .world-row")
    .filter({ hasText: "Club show (before Ada returned work)" })
    .getByRole("button", { name: "Open Club show (before Ada returned work)", exact: true })
    .click();
  await expect(page.locator(".world-title-name")).toHaveText(
    "Club show (before Ada returned work)",
  );
  const previous = await archiveOf(await download(page, "export-world", "previous.brr.zip"));
  expect(owned(previous)).toEqual(["Ada 300,300", "Grace 700,300"]);
  expect(previous.files).toHaveLength(2);
});
