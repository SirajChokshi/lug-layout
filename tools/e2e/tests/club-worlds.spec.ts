import {
  expect,
  test,
  type Browser,
  type BrowserContextOptions,
  type Page,
} from "@playwright/test";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { openBundleParts } from "../src/held-out/bundle.ts";
import { fromLdrawFrame, pinHoleJoints } from "../src/held-out/editor-pairs.ts";
import { blockPools, modulePair, type ModulePair } from "../src/held-out/generator.ts";
import { poolCandidates } from "../src/held-out/pool-candidates.ts";
import {
  EditorPage,
  TRACK_ITEM,
  nearestLattice,
  pinnedLdrawFetch,
  startEmpty,
  type LatticePoint,
  type Pose,
} from "./editor-page.ts";
import { UsersOwnParts } from "./users-own-parts.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const BUNDLE_ROOT = join(REPO_ROOT, "tools/asset-pipeline/dist/bundle");
const PINNED_LIBRARY = join(REPO_ROOT, ".cache/ldraw");
const PAIR_SEED = 7;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const GENERATOR_ATTEMPTS = 8;
const GEOMETRY_LINE = /^(?:[1-5] |0 BFC (?!CERTIFY))/u;
const CC_BY_4 = "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt";
const GENERATED_AUTHOR = "0 Author: lug-layout held-out generator";
const SIGN_ON_TOP = "1 4 0 -200 0 1 0 0 0 1 0 0 0 1 sign.dat";
const MARKET_STREET = "omr:10190-1";
const ROAD_STRAIGHT = "ldraw:44336p04@72";
const LOCOMOTIVE = "omr:10133-1";
const CABOOSE = "omr:10014-1";
const LOCOMOTIVE_NAME = "10133-1 Burlington Northern Santa Fe Locomotive";
const ORIGIN: LatticePoint = { x: 0, z: 0 };
const MARKET_STREET_BESIDE: LatticePoint = { x: 640, z: 0 };
const ROAD_BELOW: LatticePoint = { x: 0, z: 640 };
const CAROL_SIGN_AT_HOME: LatticePoint = { x: 0, z: 600 };
const CAROL_SIGN_AT_THE_SHOW: LatticePoint = { x: 4400, z: 0 };
const PROBE_AWAY: LatticePoint = { x: 0, z: -4800 };
const EAST = 0;
const WEST = 8;
const ADD_INPUT =
  'input[aria-label="Add a world or plan file to this world (.brr.zip, .brrplan.zip)"]';

type Vec3 = readonly [number, number, number];

async function generatedPair(): Promise<ModulePair> {
  const bundle = await openBundleParts(BUNDLE_ROOT);
  const pools = blockPools(
    await poolCandidates(bundle, pinnedLdrawFetch()),
    bundle.parts.values(),
    bundle.colors,
  );
  for (let seed = PAIR_SEED; seed < PAIR_SEED + GENERATOR_ATTEMPTS; seed++) {
    try {
      return modulePair(pools, seed);
    } catch {
      continue;
    }
  }
  throw new Error(`no module pair from seed ${PAIR_SEED}`);
}

async function geometry(part: string): Promise<ReadonlyArray<string>> {
  const text = await readFile(join(PINNED_LIBRARY, part), "utf8");
  return text.split(/\r?\n/u).filter((line) => GEOMETRY_LINE.test(line));
}

function sign(author: string, from: string, lines: ReadonlyArray<string>): ReadonlyArray<string> {
  return [
    "0 FILE sign.dat",
    `0 ${author}'s sign`,
    "0 Name: sign.dat",
    `0 Author: ${author}`,
    "0 !LDRAW_ORG Unofficial_Part",
    CC_BY_4,
    `0 !HISTORY 2026-12-01 [club] Modified from LDraw ${from}: renamed`,
    "0 BFC CERTIFY CCW",
    ...lines,
    "0 NOFILE",
  ];
}

function asMember(model: ModulePair["subject"], title: string, author: string): string {
  return model.text
    .replaceAll(`0 FILE ${model.names.file}`, "0 FILE module.mpd")
    .replaceAll(`0 Name: ${model.names.file}`, "0 Name: module.mpd")
    .replace(/^0 MILS (?:module|partner) \d+$/mu, `0 ${title}`)
    .replaceAll(GENERATED_AUTHOR, `0 Author: ${author}`);
}

function withMainLine(text: string, line: string): string {
  const at = text.indexOf("\n0 FILE ", 1);
  return at < 0 ? `${text.trimEnd()}\n${line}\n` : `${text.slice(0, at)}\n${line}${text.slice(at)}`;
}

async function written(path: string, text: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  return path;
}

function importId(text: string): string {
  return `import:${createHash("sha256").update(text).digest("hex")}`;
}

function out(path: string): string {
  return test.info().outputPath(path);
}

async function memberFiles(pair: ModulePair) {
  const aliceSign = sign("Alice Example", "parts/3001.dat", await geometry("parts/3001.dat"));
  const carolSign = sign("Carol Example", "parts/3003.dat", await geometry("parts/3003.dat"));
  const alice = [
    withMainLine(asMember(pair.subject, "Alice's MILS module", "Alice Example"), SIGN_ON_TOP),
    ...aliceSign,
    "",
  ].join("\n");
  const bob = asMember(pair.partner, "Bob's street module", "Bob Example");
  const carol = [
    "0 FILE station-sign.mpd",
    "0 Carol's station sign",
    "0 Name: station-sign.mpd",
    "0 Author: Carol Example",
    "0 !LDRAW_ORG Model",
    CC_BY_4,
    "1 7 0 0 0 1 0 0 0 1 0 0 0 1 3031.dat",
    "1 1 0 -8 0 1 0 0 0 1 0 0 0 1 sign.dat",
    "0 NOFILE",
    ...carolSign,
    "",
  ].join("\n");
  return {
    alice: { path: await written(out("alice/module.mpd"), alice), item: importId(alice) },
    bob: { path: await written(out("bob/module.mpd"), bob), item: importId(bob) },
    carol: { path: await written(out("carol/station-sign.mpd"), carol), item: importId(carol) },
  };
}

function contextOptions(
  baseURL: string | undefined,
  viewport: BrowserContextOptions["viewport"],
  deviceScaleFactor: number | undefined,
): BrowserContextOptions {
  return {
    ...(baseURL === undefined ? {} : { baseURL }),
    ...(viewport === undefined ? {} : { viewport }),
    ...(deviceScaleFactor === undefined ? {} : { deviceScaleFactor }),
  };
}

async function openWorldMenu(page: Page): Promise<void> {
  const menu = page.locator(".world-menu");
  if ((await menu.getAttribute("open")) === null) await menu.locator("> summary").click();
}

async function atHome(
  browser: Browser,
  options: BrowserContextOptions,
  name: string,
  build: (editor: EditorPage) => Promise<void>,
): Promise<string> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await openWorldMenu(page);
  await page.getByLabel("New world name").fill(name);
  await page.locator(".world-new button[type=submit]").click();
  await expect(page.locator(".world-glance strong")).toHaveText(name);
  await startEmpty(page);
  await build(editor);
  await editor.saved();
  await openWorldMenu(page);
  const download = page.waitForEvent("download", { timeout: DOWNLOAD_TIMEOUT_MS });
  await page.getByRole("button", { name: "Export .brr.zip" }).click();
  const file = out(`members/${(await download).suggestedFilename()}`);
  await (await download).saveAs(file);
  await page.screenshot({ path: out(`members/${name}.png`) });
  await context.close();
  return file;
}

async function imported(editor: EditorPage, path: string): Promise<string> {
  const outcome = await editor.importModel(path);
  expect(outcome.status, outcome.text).toBe("placeable");
  return outcome.item;
}

test("a show assembler adds Alice's, Bob's and Carol's worlds to the show at chosen poses: each is held like a kit and placed as one undo step, Bob's module joins Alice's by every Technic pin, same-named custom parts stay apart, and Carol's yard comes without her train, which the result names", async ({
  browser,
  baseURL,
  viewport,
  deviceScaleFactor,
}) => {
  test.setTimeout(1_500_000);
  const options = contextOptions(baseURL, viewport, deviceScaleFactor);
  const pair = await generatedPair();
  const files = await memberFiles(pair);
  let carolPieces = 0;

  const aliceWorld = await atHome(browser, options, "Alice's MILS module", async (editor) => {
    expect(await imported(editor, files.alice.path)).toBe(files.alice.item);
    await editor.zoom(500);
    await editor.placeAt(files.alice.item, ORIGIN);
    await editor.escape();
  });
  const bobWorld = await atHome(browser, options, "Bob's street", async (editor) => {
    expect(await imported(editor, files.bob.path)).toBe(files.bob.item);
    await editor.goTo({ x: 320, z: 320 });
    await editor.zoom(900);
    await editor.placeAt(files.bob.item, ORIGIN);
    await editor.placeAt(MARKET_STREET, MARKET_STREET_BESIDE);
    await editor.placeAt(ROAD_STRAIGHT, ROAD_BELOW);
    await editor.escape();
  });
  const carolWorld = await atHome(browser, options, "Carol's yard", async (editor) => {
    expect(await imported(editor, files.carol.path)).toBe(files.carol.item);
    await editor.goTo({ x: 0, z: 800 });
    await editor.zoom(1400);
    await editor.choose(TRACK_ITEM);
    await editor.dragTrack({ x: -800, z: 0 }, { x: 800, z: 0 });
    const ends = await editor.trackEnds();
    const east = ends.find((end) => end.heading === EAST);
    const west = ends.find((end) => end.heading === WEST);
    if (!east || !west) throw new Error(`a straight run has two ends: ${JSON.stringify(ends)}`);
    expect((await editor.dragTrack(nearestLattice(east), nearestLattice(west))).openEnds).toBe(0);
    await editor.escape();
    await editor.placeAt(files.carol.item, CAROL_SIGN_AT_HOME);
    await editor.placeAt(LOCOMOTIVE, ORIGIN);
    await editor.placeAt(CABOOSE, { x: -400, z: 0 });
    await editor.escape();
    expect(await editor.trainsOnRails()).toBe(1);
    carolPieces = (await editor.trackCounts()).pieces;
  });

  const context = await browser.newContext(options);
  const page = await context.newPage();
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  for (const world of [aliceWorld, bobWorld, carolWorld]) {
    await UsersOwnParts.of(context).learn(world);
  }
  const dropHeld = async (world: string, at: LatticePoint, item: string): Promise<Pose | null> => {
    await editor.escape();
    await editor.goTo(at);
    const point = await editor.screenOf(at);
    const before = await editor.poses();
    await expect(page.locator(ADD_INPUT)).toHaveCount(1);
    await page.locator(ADD_INPUT).setInputFiles(world);
    await expect(page.locator(".tool-hud")).toContainText("Pasting");
    await page.mouse.move(point.sx, point.sy - 2);
    await page.mouse.move(point.sx, point.sy);
    await page.mouse.click(point.sx, point.sy);
    await expect
      .poll(async () => (await editor.poses()).length, { message: `${world} is placed` })
      .toBeGreaterThan(before.length);
    return (
      (await editor.poses()).find(
        (pose) =>
          pose.item === item &&
          !before.some((old) => old.item === item && old.x === pose.x && old.z === pose.z),
      ) ?? null
    );
  };
  const probed = async (world: string, item: string): Promise<Pose> => {
    const landed = await dropHeld(world, PROBE_AWAY, item);
    if (!landed) throw new Error(`${item} from ${world} didn't land in free space`);
    return landed;
  };
  const addAt = async (world: string, item: string, want: LatticePoint, landed: Pose) => {
    await editor.undo();
    return dropHeld(
      world,
      { x: PROBE_AWAY.x + want.x - landed.x, z: PROBE_AWAY.z + want.z - landed.z },
      item,
    );
  };

  const alice = await addAt(
    aliceWorld,
    files.alice.item,
    ORIGIN,
    await probed(aliceWorld, files.alice.item),
  );
  const aliceOnly = await editor.poses();

  const bobProbe = await probed(bobWorld, files.bob.item);
  const placedShift = await editor.frameShift(files.alice.item);
  const heldShift = await editor.frameShift(files.bob.item);
  const offset: Vec3 = fromLdrawFrame(pair.partnerOffset);
  const flush: LatticePoint = {
    x: placedShift[0] + offset[0] - heldShift[0],
    z: placedShift[2] + offset[2] - heldShift[2],
  };
  const bob = await addAt(bobWorld, files.bob.item, flush, bobProbe);
  const show = await editor.poses();
  const alicesPoses = new Set(aliceOnly.map((pose) => JSON.stringify(pose)));
  const bobsStreet = show.filter((pose) => !alicesPoses.has(JSON.stringify(pose)));
  await page.screenshot({ path: out("bob-beside-alice.png") });
  await editor.undo();
  const bobUndone = await editor.poses();
  await editor.hoverPlacementAt(files.bob.item, flush);
  const held = await editor.hoverIn("assist");
  await editor.escape();
  await editor.redo();
  const bobRedone = await editor.poses();

  const carol = await addAt(
    carolWorld,
    files.carol.item,
    CAROL_SIGN_AT_THE_SHOW,
    await probed(carolWorld, files.carol.item),
  );
  const leftBehind = await page.locator(".toast[data-tone='warn']").allInnerTexts();
  const showTrack = {
    pieces: (await editor.trackCounts()).pieces,
    trains: await editor.trainsOnRails(),
  };
  await editor.escape();
  await editor.goTo({ x: 2000, z: 0 });
  await editor.zoom(1600);
  await page.screenshot({ path: out("show.png") });
  await editor.chooseMode("plan");
  const partsList = page.getByRole("region", { name: "Parts list" });
  await partsList.getByRole("button", { name: "Build parts list" }).click();
  const signs = partsList.locator('[data-kind="customParts"] li[data-part$="/sign.dat"]');
  await expect(signs).toHaveCount(2);
  const signIds = await signs.evaluateAll((rows) =>
    rows.map((row) => row.getAttribute("data-part") ?? ""),
  );

  expect({ alice, bob, carol }).toEqual({
    alice: { item: files.alice.item, ...ORIGIN, yPlates: 0, rot: 0 },
    bob: { item: files.bob.item, ...flush, yPlates: 0, rot: 0 },
    carol: { item: files.carol.item, ...CAROL_SIGN_AT_THE_SHOW, yPlates: 0, rot: 0 },
  });
  expect(bobsStreet.toSorted((a, b) => a.item.localeCompare(b.item))).toEqual(
    [
      { item: files.bob.item, ...flush, yPlates: 0, rot: 0 },
      { item: MARKET_STREET, x: flush.x + 640, z: flush.z, yPlates: 0, rot: 0 },
      { item: ROAD_STRAIGHT, x: flush.x, z: flush.z + 640, yPlates: 0, rot: 0 },
    ].toSorted((a, b) => a.item.localeCompare(b.item)),
  );
  expect({ bobUndone, bobRedone }).toEqual({ bobUndone: aliceOnly, bobRedone: show });
  expect(
    { accepted: held.placement?.accepted, joints: pinHoleJoints(held.placement?.mates ?? []) },
    "Bob's module where his world put it takes every one of Alice's pins",
  ).toEqual({ accepted: true, joints: pair.pins });
  expect(showTrack).toEqual({ pieces: carolPieces, trains: 0 });
  expect(leftBehind).toEqual([
    expect.stringContaining(`Carol's yard is held without its train ${LOCOMOTIVE_NAME} + 1`),
  ]);
  expect(new Set(signIds).size, `distinct custom ids: ${signIds.join(", ")}`).toBe(2);
});
