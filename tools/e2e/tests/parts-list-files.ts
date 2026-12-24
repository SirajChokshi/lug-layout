import type { Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

export async function downloadedList(page: Page, group: string, button: string): Promise<string> {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("group", { name: group }).getByRole("button", { name: button }).click(),
  ]);
  return readFile(await file.path(), "utf8");
}
