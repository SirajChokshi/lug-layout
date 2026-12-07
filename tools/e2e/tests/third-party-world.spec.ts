import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { writeStoredZip } from "@brr/storage/zip";
import { EditorPage } from "./editor-page.ts";

const STRAIGHT = "ldraw:74746";
const FX_CURVE = "fxbricks:FxTrackR56";
const FX_BRICKS = "thirdparty-fxbricks";
const STRAIGHT_STUDS = 16;
const ZETA16_COEFFICIENTS = 8;
const DISCLAIMER =
  "LEGO® is a trademark of the LEGO Group, which does not sponsor, authorize or endorse this site.";
const REFUSAL =
  'import failed: manifest.json: doesn\'t allow third-party parts, but the world lays Fx Bricks Curve R56 #2 from Fx Bricks. Set "allowThirdParty": true in manifest.json and import the world again';

function onTheXAxis(studs: number): ReadonlyArray<string> {
  return Array.from({ length: ZETA16_COEFFICIENTS }, (_, power) =>
    power === 0 ? String(studs) : "0",
  );
}

function handMadeWorld(flag: { readonly allowThirdParty?: boolean }): Uint8Array {
  const track = [
    { heading: 0, index: 0, position: onTheXAxis(0), ref: STRAIGHT, yPlates: 0 },
    { heading: 0, index: 1, position: onTheXAxis(STRAIGHT_STUDS), ref: FX_CURVE, yPlates: 0 },
  ];
  const manifest = {
    format: "brr.world",
    schemaVersion: 2,
    name: "My Fx world",
    bundleVersion: "written by hand",
    placements: 0,
    track: track.length,
    shards: [{ superChunk: [0, 0], placements: 0, track: track.length }],
    notes: 0,
    noteShards: [],
    view: { distance: 4000, pitch: 1.2, targetX: 0, targetY: 0, targetZ: 0, yaw: 0 },
    credits: "CREDITS.txt",
    disclaimer: DISCLAIMER,
    layers: [{ id: 0, kind: "parts", locked: false, name: "Parts", opacity: 100, visible: true }],
    ...flag,
  };
  const shard = {
    format: "brr.shard",
    schemaVersion: 2,
    superChunk: [0, 0],
    placements: [],
    track,
  };
  const encoder = new TextEncoder();
  return writeStoredZip([
    { name: "manifest.json", bytes: encoder.encode(JSON.stringify(manifest)) },
    { name: "shards/0_0.json", bytes: encoder.encode(JSON.stringify(shard)) },
    { name: "CREDITS.txt", bytes: encoder.encode(`My Fx world\n\n${DISCLAIMER}\n`) },
  ]);
}

async function importWorld(
  page: Page,
  name: string,
  flag: { readonly allowThirdParty?: boolean },
): Promise<void> {
  const file = test.info().outputPath(`${name}.brr.zip`);
  await writeFile(file, handMadeWorld(flag));
  await page.getByLabel("Import a .brr.zip world").setInputFiles(file);
}

test("a hand-made world laying Fx track without allowing third-party parts, or with the flag false, is refused naming the piece as the plan does and saying what to change, and opens once the flag is true", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  const error = page.locator("details.world-menu .world-outcome span");
  const root = page.locator(".editor");
  const before = (await root.getAttribute("data-world")) ?? "";

  await importWorld(page, "my-fx-world-without-flag", {});
  await expect(error).toHaveText(/^import failed/u);
  const withoutFlag = await error.textContent();
  await editor.reload();
  await expect(error).toHaveCount(0);
  await importWorld(page, "my-fx-world-flag-false", { allowThirdParty: false });
  await expect(error).toHaveText(/^import failed/u);
  const flagFalse = await error.textContent();
  await importWorld(page, "my-fx-world-allowed", { allowThirdParty: true });
  await expect(root).not.toHaveAttribute("data-world", before);

  expect({ withoutFlag, flagFalse }).toEqual({ withoutFlag: REFUSAL, flagFalse: REFUSAL });
  expect((await editor.laidTrack()).map((piece) => piece.ref)).toEqual([STRAIGHT, FX_CURVE]);
  await editor.chooseTrackSystem(FX_BRICKS);
  await expect(page.getByRole("checkbox", { name: /Third-party track/u })).toBeChecked();
});
