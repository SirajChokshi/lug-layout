import { readWorldArchive, worldArchiveFiles } from "@brr/schema/world";
import { readZip, writeStoredZip } from "@brr/storage/zip";
import { expect, test, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import { chooseFromFileMenu } from "./editor-page.ts";

export const IMPORTS = "imports/";

type WorldFiles = ReadonlyMap<string, Uint8Array>;
type WorldArchive = Parameters<typeof worldArchiveFiles>[0];
type WorldShard = WorldArchive["shards"][number];

export async function exportedWorld(
  page: Page,
): Promise<{ readonly path: string; readonly files: WorldFiles }> {
  const download = page.waitForEvent("download");
  await chooseFromFileMenu(page, "export-world");
  const file = await download;
  const path = test.info().outputPath(file.suggestedFilename());
  await file.saveAs(path);
  const zip = await readZip(new Uint8Array(await readFile(path)));
  if (!zip.ok) throw new Error("the exported world isn't a zip");
  return { path, files: zip.value };
}

export function rewrittenWorld(
  files: WorldFiles,
  rewritten: (shard: WorldShard) => WorldShard,
): Uint8Array {
  const texts = new Map(
    [...files]
      .filter(([name]) => !name.startsWith(IMPORTS))
      .map(([name, bytes]) => [name, new TextDecoder().decode(bytes)]),
  );
  const archive = readWorldArchive(texts);
  if (!archive.ok) throw new Error("the exported world doesn't read back");
  const shards = archive.value.shards.map(rewritten);
  return writeStoredZip([
    ...worldArchiveFiles({ ...archive.value, shards }).map(({ name, text }) => ({
      name,
      bytes: new TextEncoder().encode(text),
    })),
    ...[...files]
      .filter(([name]) => name.startsWith(IMPORTS))
      .map(([name, bytes]) => ({ name, bytes })),
  ]);
}

export async function openWorldFile(page: Page, name: string, bytes: Uint8Array): Promise<void> {
  const path = test.info().outputPath(name);
  await writeFile(path, bytes);
  const root = page.locator(".editor");
  const open = (await root.getAttribute("data-world")) ?? "";
  await page.locator('input[aria-label="Import a .brr.zip world"]').setInputFiles(path);
  await expect(root).not.toHaveAttribute("data-world", open);
}
