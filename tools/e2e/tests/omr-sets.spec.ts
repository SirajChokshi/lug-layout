import { BundleIndex, OmrSetsFile } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { importRef } from "@brr/schema/world";
import { expect, test, type Route } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { EditorPage, fileChooserOpenedBy } from "./editor-page.ts";

const STANDARD_BUNDLE = new URL("../../asset-pipeline/dist/bundle/standard/", import.meta.url);
const MY_WAGONS = fileURLToPath(
  new URL("../../../packages/import/test-data/my-container-and-tank-wagons.ldr", import.meta.url),
);
const NOT_THE_PINNED_FILE = "0 a file the index doesn't pin\n";
const PALETTE_SET = "7936-1";
const IMPORTED_TIMEOUT_MS = 180_000;
const PALETTE_SET_FILE = new URL(`../../../.cache/omr/${PALETTE_SET}.mpd`, import.meta.url);
const IMPORT_REF = /^import:[0-9a-f]{64}$/u;
const OWN_PLATE = [
  "0 Own plate built for the set download test",
  "0 Name: own-plate.ldr",
  "0 Author: lug-layout e2e (generated at test time)",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 7 0 0 0 1 0 0 0 1 0 0 0 1 3035.dat",
  "",
].join("\n");

interface ShippedSets {
  readonly baseUrl: string;
  readonly modelled: string;
  readonly model: string;
  readonly unmodelled: string;
}

function otherPalette(palette: OmrSetsFile["palette"], sha256: string): OmrSetsFile["palette"] {
  const kept = (at: number): boolean => palette.sha256[at] !== sha256;
  const keep = <T>(column: ReadonlyArray<T>): T[] => column.filter((_, at) => kept(at));
  return {
    file: keep(palette.file),
    variant: keep(palette.variant),
    set: keep(palette.set),
    sha256: keep(palette.sha256),
    shape: keep(palette.shape),
    name: keep(palette.name),
    year: keep(palette.year),
    theme: keep(palette.theme),
  };
}

async function bundleJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(file, STANDARD_BUNDLE), "utf8"));
}

async function shippedSets(): Promise<ShippedSets> {
  const manifest = decodedOrThrow(
    decode(BundleIndex, await bundleJson("manifest.json")),
    "manifest",
  );
  if (manifest.omrSets === undefined) throw new Error("the shipped bundle has no OMR set index");
  const index = decodedOrThrow(
    decode(OmrSetsFile, await bundleJson(manifest.omrSets.file)),
    manifest.omrSets.file,
  );
  const withModel = new Set(index.models.set);
  const modelled = index.sets.number[index.models.set[0] ?? -1];
  const model = index.models.file[0];
  const unmodelled = index.sets.number.find((_, set) => !withModel.has(set));
  if (modelled === undefined || model === undefined || unmodelled === undefined) {
    throw new Error("the shipped index lists no set with a model, or none without");
  }
  return { baseUrl: index.baseUrl, modelled, model, unmodelled };
}

test("a set the palette doesn't carry is found by its number and refused unless its download is the pinned file, and a set with no model takes the builder's own file", async ({
  page,
}) => {
  const sets = await shippedSets();
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const downloads: string[] = [];
  await page.context().route(`${sets.baseUrl}**`, async (route) => {
    downloads.push(route.request().url());
    await route.fulfill({ status: 200, body: NOT_THE_PINNED_FILE });
  });

  const found = await editor.searchSets(sets.modelled);
  await expect(found.locator(`[data-omr-set="${sets.modelled}"]`)).toHaveCount(1);
  expect(await editor.pickOmrModel(sets.model)).toContain(
    `the downloaded ${sets.model} isn't the file its SHA-256 pins`,
  );
  expect(downloads).toEqual([`${sets.baseUrl}${encodeURIComponent(sets.model)}`]);
  expect((await editor.refs()).filter((ref) => IMPORT_REF.test(ref))).toEqual([]);

  const unmodelled = (await editor.searchSets(sets.unmodelled)).locator(
    `[data-omr-set="${sets.unmodelled}"]`,
  );
  await expect(unmodelled.locator("[data-omr-model]")).toHaveCount(0);
  await expect(unmodelled.locator("[data-omr-unmodelled]")).toContainText("No LDraw model yet");
  await unmodelled.getByRole("button", { name: "Import your own file", exact: true }).focus();
  await page.keyboard.press("Tab");
  expect(
    await page.evaluate(() => {
      const node = document.activeElement;
      return node instanceof HTMLElement &&
        node !== document.body &&
        node.checkVisibility() &&
        !node.matches('input[type="file"]')
        ? "next visible control"
        : "lost focus or a file input";
    }),
  ).toBe("next visible control");
  const wagons = await editor.importOwnFileOfSet(sets.unmodelled, MY_WAGONS);
  expect(wagons.status, wagons.text).toBe("placeable");
  expect(wagons.item).toMatch(IMPORT_REF);
});

test("the editor fetches the real-set inputs only once a More sets pick has downloaded an official set's pinned file, never while it opens or sits ready", async ({
  page,
}) => {
  const manifest = decodedOrThrow(
    decode(BundleIndex, await bundleJson("manifest.json")),
    "manifest",
  );
  const { omrSets, realSetInputs } = manifest;
  if (omrSets === undefined || realSetInputs === undefined) {
    throw new Error("the shipped bundle has no OMR set index or real-set inputs");
  }
  const index = decodedOrThrow(decode(OmrSetsFile, await bundleJson(omrSets.file)), omrSets.file);
  const bytes = await readFile(PALETTE_SET_FILE);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const set = index.sets.number.length;
  const withPaletteSet: OmrSetsFile = {
    ...index,
    sets: {
      number: [...index.sets.number, PALETTE_SET],
      name: [...index.sets.name, "Level Crossing"],
      year: [...index.sets.year, 2010],
      theme: [...index.sets.theme, 0],
      parts: [...index.sets.parts, 1],
    },
    models: {
      file: [...index.models.file, `${PALETTE_SET}.mpd`],
      variant: [...index.models.variant, ""],
      sha256: [...index.models.sha256, sha256],
      bytes: [...index.models.bytes, bytes.length],
      set: [...index.models.set, set],
      shape: [
        ...index.models.shape,
        index.palette.shape[index.palette.sha256.indexOf(sha256)] ?? null,
      ],
    },
    palette: otherPalette(index.palette, sha256),
  };
  let downloaded = false;
  const inputRequests: Array<{ readonly afterDownload: boolean }> = [];
  page.on("request", (request) => {
    if (request.url().endsWith(realSetInputs.file)) {
      inputRequests.push({ afterDownload: downloaded });
    }
  });
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await page.context().route(`**/${omrSets.file}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(withPaletteSet),
    }),
  );
  await page.context().route(`${index.baseUrl}**`, async (route) => {
    downloaded = true;
    await route.fulfill({ status: 200, body: bytes });
  });
  await editor.waitForFarTierAndMeshesSettled();
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestIdleCallback(() => requestIdleCallback(() => resolve()));
      }),
  );
  expect(inputRequests).toEqual([]);

  await editor.searchSets(PALETTE_SET);
  const refused = await editor.pickOmrModel(`${PALETTE_SET}.mpd`);
  await expect(page.locator("#edit-state")).toHaveAttribute("data-held-item", importRef(sha256), {
    timeout: IMPORTED_TIMEOUT_MS,
  });

  expect({ refused, inputRequests }).toEqual({
    refused: null,
    inputRequests: [{ afterDownload: true }],
  });
});

test("the Sets tab browses a theme and a part of it with no query, says which sets have no LDraw model, and with only sets that have a model hides and counts the rest", async ({
  page,
}) => {
  await EditorPage.open(page);
  const palette = page.locator(".palette");
  await palette.locator('[role="tab"][data-filter="sets"]').click();
  const theme = palette.locator('[data-set-filter="theme"]');
  await expect(theme.locator('option[value="Train"]')).toHaveCount(1);
  await theme.selectOption("Train");
  await palette.locator('[data-set-filter="subtheme"]').selectOption("9V");
  const sets = palette.locator(".palette-results [data-omr-set]");
  const unmodelled = palette.locator('.palette-results [data-omr-set][data-modelled="false"]');
  await expect(sets.first()).toBeVisible();
  const tags = await sets.locator(".palette-tag").allTextContents();
  expect(new Set(tags)).toEqual(new Set(["Train › 9V"]));
  await expect(unmodelled.first().locator('[data-badge="no-model"]')).toBeVisible();

  await palette.locator('[data-set-filter="modelled"]').check();
  await expect(unmodelled).toHaveCount(0);
  const hidden = palette.locator("[data-sets-without-model]");
  expect(Number(await hidden.getAttribute("data-sets-without-model"))).toBeGreaterThan(0);
  await hidden.locator("button").click();
  await expect(unmodelled.first()).toBeVisible();
  await expect(hidden).toHaveCount(0);
});

const STATION = "2150-1";
const STATION_FILE = new URL(`../../../.cache/omr/${STATION}.mpd`, import.meta.url);
const STATION_LABEL = "2150-1 Train Station (1996)";

function plainCopy(source: string): string {
  const sections: Array<{ name: string; lines: string[] }> = [];
  const names = new Map<string, string>();
  for (const line of source.replaceAll("\r\n", "\n").split("\n")) {
    if (line.startsWith("0 FILE ")) {
      const name = line.slice("0 FILE ".length).trim();
      names.set(name.toLowerCase(), `my-part-${names.size + 1}.ldr`);
      sections.push({ name, lines: [] });
    } else {
      sections.at(-1)?.lines.push(line);
    }
  }
  const renamed = (name: string): string => names.get(name.trim().toLowerCase()) ?? name;
  const out = [
    "0 FILE my-station.ldr",
    "0 My own copy",
    "0 Author: club builder",
    "0 !LDRAW_ORG Model",
    `1 16 400 0 -300 0 0 -1 0 1 0 1 0 0 ${renamed(sections[0]?.name ?? "")}`,
  ];
  for (const section of sections) {
    out.push(`0 FILE ${renamed(section.name)}`);
    for (const line of section.lines.toReversed()) {
      const parts = line.split(/\s+/u);
      out.push(
        parts[0] === "1" && parts.length >= 15
          ? [...parts.slice(0, 14), renamed(parts.slice(14).join(" "))].join(" ")
          : line,
      );
    }
  }
  return `${out.join("\n")}\n`;
}

test("a builder's own copy of a known set, renamed, turned and moved, is recognised as that set, and a copy with a recoloured part is not", async ({
  page,
}) => {
  const copy = plainCopy(await readFile(STATION_FILE, "utf8"));
  const mine = test.info().outputPath("my-station.mpd");
  await writeFile(mine, copy);
  const recoloured = test.info().outputPath("my-recoloured-station.mpd");
  await writeFile(recoloured, copy.replace(/^1 (?!4 )\d+ (.*\.dat)$/mu, "1 4 $1"));
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();

  const recognised = await editor.importModel(mine);
  expect(recognised.status, recognised.text).toBe("placeable");
  expect(recognised.text).toContain(`my-station.mpd added as ${STATION_LABEL}`);
  await editor.searchPalette("my-station");
  await expect(page.locator(`.palette [data-item="${recognised.item}"]`)).toHaveCount(0);

  const edited = await editor.importModel(recoloured);
  expect(edited.status, edited.text).toBe("placeable");
  expect(edited.text).toMatch(/^my-recoloured-station\.mpd added(?! as )/u);
});

const MORE_SETS_WAGON = "10170-1";
const MORE_SETS_WAGON_FILE = new URL(`../../../.cache/omr/${MORE_SETS_WAGON}.mpd`, import.meta.url);

test("a set picked from More sets is shelved with its theme like the palette's sets, not under Your models", async ({
  page,
}) => {
  const sets = await shippedSets();
  const bytes = await readFile(MORE_SETS_WAGON_FILE);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await page
    .context()
    .route(`${sets.baseUrl}**`, (route) => route.fulfill({ status: 200, body: bytes }));
  await editor.searchSets(MORE_SETS_WAGON);
  expect(await editor.pickOmrModel(`${MORE_SETS_WAGON}.mpd`)).toBeNull();
  await editor.escape();
  await page.locator(".palette-search").fill("");
  const shelved = page.locator(`.palette [data-item^="import:"]`, { hasText: MORE_SETS_WAGON });
  await expect(shelved).toHaveCount(1, { timeout: IMPORTED_TIMEOUT_MS });
  const shelf = await shelved.evaluate(
    (row) => row.closest("[data-shelf]")?.getAttribute("data-shelf") ?? "",
  );
  expect(shelf).toBe("trains");
  await expect(page.locator('.palette [data-shelf="yours"]')).toHaveCount(0);
});

test("a set's download keeps the aim its own pick came from, whatever the builder picks while it downloads", async ({
  page,
}, testInfo) => {
  const manifest = decodedOrThrow(
    decode(BundleIndex, await bundleJson("manifest.json")),
    "manifest",
  );
  const { omrSets } = manifest;
  if (omrSets === undefined) throw new Error("the shipped bundle has no OMR set index");
  const index = decodedOrThrow(decode(OmrSetsFile, await bundleJson(omrSets.file)), omrSets.file);
  const second = index.models.set.findIndex((set) => set !== index.models.set[0]);
  const picks = [0, second].map((model) => ({
    number: index.sets.number[index.models.set[model] ?? -1],
    file: index.models.file[model],
  }));
  if (second < 0 || picks.some((pick) => pick.number === undefined || pick.file === undefined)) {
    throw new Error("the index has fewer than two set models");
  }
  const downloads = await Promise.all(
    ["10013-1", "10014-1"].map(async (name) => {
      const bytes = await readFile(new URL(`../../../.cache/omr/${name}.mpd`, import.meta.url));
      return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
    }),
  );
  const downloadOf = (model: number) =>
    model === 0 ? downloads[0] : model === second ? downloads[1] : undefined;
  const pinned: OmrSetsFile = {
    ...index,
    models: {
      ...index.models,
      sha256: index.models.sha256.map((value, model) => downloadOf(model)?.sha256 ?? value),
      bytes: index.models.bytes.map((value, model) => downloadOf(model)?.bytes.length ?? value),
    },
  };
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await page.context().route(`**/${omrSets.file}`, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(pinned),
    }),
  );

  const run = async (setByKeyboard: boolean) => {
    await page.locator("#layout").focus();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    const { promise: released, resolve: release } = Promise.withResolvers<void>();
    const served = downloads[setByKeyboard ? 0 : 1];
    if (!served) throw new Error("no download for this set");
    const download = async (route: Route): Promise<void> => {
      await released;
      await route.fulfill({ status: 200, body: served.bytes });
    };
    await page.context().route(`${index.baseUrl}**`, download);
    const pick = picks[setByKeyboard ? 0 : 1];
    await editor.searchSets(pick?.number ?? "");
    const model = page.locator(`.palette-ranked [data-omr-model="${pick?.file ?? ""}"]`);
    if (setByKeyboard) {
      await model.focus();
      await page.keyboard.press("Enter");
    } else {
      await model.click();
    }
    await expect(model).toHaveAttribute("aria-busy", "true");
    await page.locator(".palette-search").fill("");
    const other = testInfo.outputPath(setByKeyboard ? "pointer-import.ldr" : "keyboard-import.ldr");
    await writeFile(other, OWN_PLATE);
    if (setByKeyboard) {
      await page.mouse.click(1, 1);
      const imported = await editor.importModel(other);
      await expect(page.locator("#edit-state")).toHaveAttribute("data-held-item", imported.item);
      expect((await editor.toolHud()).includes("hide the cursor")).toBe(false);
    } else {
      await page.locator(".menubar .menu-button", { hasText: "File" }).focus();
      await page.keyboard.press("Enter");
      await page.locator('.menu-list [data-action="import-model"]').focus();
      const chooser = await fileChooserOpenedBy(page, () => page.keyboard.press("Enter"));
      await chooser.setFiles(other);
      await expect(page.locator("#edit-state")).toHaveAttribute("data-held-item", IMPORT_REF);
      await expect(page.locator(".tool-hud")).toContainText("hide the cursor");
    }
    release();
    await expect(page.locator("#edit-state")).toHaveAttribute(
      "data-held-item",
      importRef(served.sha256),
      {
        timeout: IMPORTED_TIMEOUT_MS,
      },
    );
    await expect(page.locator("#edit-state")).toHaveAttribute("data-held-tables", "ready", {
      timeout: IMPORTED_TIMEOUT_MS,
    });
    await editor.waitForFarTierAndMeshesSettled();
    await page.context().unroute(`${index.baseUrl}**`, download);
    return (await editor.toolHud()).includes("hide the cursor");
  };

  expect({
    keyboardSetThenPointerImport: await run(true),
    pointerSetThenKeyboardImport: await run(false),
  }).toEqual({ keyboardSetThenPointerImport: true, pointerSetThenKeyboardImport: false });
});
