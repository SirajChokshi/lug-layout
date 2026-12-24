import { test, type Page } from "@playwright/test";
import type { EditorPage, PlanRow } from "./editor-page.ts";

export const SEAM_LDU = 320;
const TABLE_HALF_DEPTH_LDU = 640;
const OUTLINE_RULES: ReadonlySet<string> = new Set(["trackSeam", "trackOffTable", "fit", "seam"]);

export function outlineRows(rows: ReadonlyArray<PlanRow>): ReadonlyArray<string> {
  return rows
    .filter((row) => OUTLINE_RULES.has(row.rule))
    .map((row) => `${row.rule}: ${row.message}`);
}

export async function drawTablesMeetingAtTheSeam(editor: EditorPage): Promise<void> {
  await editor.drawTable(
    { x: -4 * SEAM_LDU, z: -TABLE_HALF_DEPTH_LDU },
    { x: SEAM_LDU, z: TABLE_HALF_DEPTH_LDU },
  );
  await editor.drawTable(
    { x: 5 * SEAM_LDU, z: TABLE_HALF_DEPTH_LDU },
    { x: SEAM_LDU, z: -TABLE_HALF_DEPTH_LDU },
  );
}

export async function checksShot(page: Page, name: string): Promise<void> {
  await page.locator(".plan-checks").scrollIntoViewIfNeeded();
  await page
    .locator(".plan-panel")
    .screenshot({ path: test.info().outputPath(`${name}-rows.png`) });
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}
