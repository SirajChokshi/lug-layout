import { readFile, writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { EditorPage, STUD, routeMiddle } from "./editor-page.ts";

const OVERHANGING_WAGON = new URL(
  "../../../packages/import/test-data/my-overhanging-wagon.ldr",
  import.meta.url,
);

function yardLine(name: string): string {
  return [
    `0 ${name}`,
    `0 Name: ${name}.ldr`,
    "0 Author: lug-layout e2e (a user's model written at test time from official parts)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    ...[160, 480, 800].map((x) => `1 72 ${x} 0 0 1 0 0 0 1 0 0 0 1 74746.dat`),
    "",
  ].join("\n");
}

test("a builder's own wide wagon warns when imported parallel tracks are too close, the warning frames both tracks, and moving one track apart clears it until undo", async ({
  page,
}, info) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(400);

  const lines: string[] = [];
  for (const [index, name] of ["my-north-yard-line", "my-south-yard-line"].entries()) {
    const file = info.outputPath(`${name}.ldr`);
    await writeFile(file, yardLine(name));
    const imported = await editor.importModel(file);
    expect(imported.status, imported.text).toBe("placeable");
    await editor.placeAt(imported.item, { x: 0, z: (index * 8 - 12) * STUD });
    await editor.escape();
    lines.push(imported.item);
  }

  const wagonFile = info.outputPath("my-wide-load-wagon.ldr");
  const wagonText = (await readFile(OVERHANGING_WAGON, "utf8")).replaceAll(
    "my-overhanging-wagon",
    "my-wide-load-wagon",
  );
  await writeFile(wagonFile, wagonText);
  const wagon = await editor.importModel(wagonFile);
  expect(wagon.status, wagon.text).toBe("placeable");
  await editor.chooseMode("plan");
  const routes = await editor.trackRoutes();
  expect(routes).toHaveLength(6);
  const north = routes[0]?.from.zLdu;
  const south = routes[routes.length - 1]?.from.zLdu;
  if (north === undefined || south === undefined)
    throw new Error("the imported tracks have no routes");
  expect(south - north).toBe(8 * STUD);
  const middle = routes.find((route) => route.from.zLdu === north && routeMiddle(route).x === 0);
  if (!middle) throw new Error("the north line has no middle track");
  await editor.placeAt(wagon.item, routeMiddle(middle));
  await editor.escape();
  expect(await editor.trainsOnRails()).toBe(1);

  const warning = page
    .locator('.layout-checks [data-rule="parallelTrack"] button.plan-issue')
    .filter({
      hasText: "Parallel tracks 8 studs apart are too close for trains to pass each other",
    });
  await expect(warning).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.layout-checks [data-rule="parallelTrack"]')).toHaveAttribute(
    "data-severity",
    "warning",
  );

  await page.locator('[data-action="check-this-layout"]').click();
  await expect
    .poll(async () => (await editor.planRows()).filter((row) => row.rule === "parallelTrack"))
    .toEqual([
      {
        rule: "parallelTrack",
        severity: "warning",
        message:
          "Parallel tracks 8 studs apart are too close for trains to pass each other: my-wide-load-wagon.ldr would hit a train on the neighboring track. Move the tracks farther apart.",
      },
    ]);

  await editor.zoom(600);
  await warning.click();
  await expect.poll(() => editor.selectionCount()).toBe(2);
  await expect(warning).toHaveAttribute("aria-current", "true");

  const lower = routes.find((route) => route.from.zLdu === south && routeMiddle(route).x === 0);
  if (!lower) throw new Error("the south line has no middle track");
  expect(await editor.select({ x: lower.from.xLdu + 2 * STUD, z: south })).toBe(lines[1]);
  const zField = page.getByRole("group", { name: "Selection", exact: true }).getByLabel("Z studs");
  await zField.fill(String(Number(await zField.inputValue()) + 16));
  await zField.press("Enter");
  await editor.escape();
  await expect
    .poll(async () => [...new Set((await editor.trackRoutes()).map((route) => route.from.zLdu))])
    .toEqual([north, south + 16 * STUD]);
  await expect(page.locator('[data-check="parallelTrack"][data-coverage]')).toHaveAttribute(
    "data-coverage",
    "ok",
    { timeout: 60_000 },
  );
  await expect(page.locator('[data-rule="parallelTrack"]')).toHaveCount(0);
  await expect
    .poll(async () => (await editor.planRows()).filter((row) => row.rule === "parallelTrack"))
    .toEqual([]);

  await editor.undo();
  await expect(warning).toBeVisible({ timeout: 60_000 });
});
