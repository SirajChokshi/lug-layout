import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  EditorPage,
  TRACK_ITEM,
  chooseFromFileMenu,
  nearestLattice,
  newWorldFromFileMenu,
} from "./editor-page.ts";

const CUSTOM_PILE = fileURLToPath(
  new URL("../../../packages/import/test-data/custom-pile.ldr", import.meta.url),
);
const BASEPLATE = "ldraw:3811@2";
const OFFICIAL_SET = "omr:7936-1";
const EAST = 0;
const WEST = 8;
const REPRESENTATION_GUARD = 1e-6;

interface Leaf {
  readonly key: string;
  readonly matrix: ReadonlyArray<number>;
}

function leavesOf(text: string): Leaf[] {
  const sections = new Map<string, string[]>();
  let current: string[] = [];
  let main = "";
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line.startsWith("0 FILE ")) {
      const name = line.slice(7).trim().toLowerCase();
      current = [];
      sections.set(name, current);
      if (main === "") main = name;
    } else if (line.startsWith("1 ")) current.push(line);
  }
  const leaves: Leaf[] = [];
  const walk = (name: string, outer: ReadonlyArray<number>, colour: number): void => {
    for (const line of sections.get(name) ?? []) {
      const tokens = line.split(/\s+/u);
      const n = tokens.slice(2, 14).map(Number);
      const inner = [n[3], n[4], n[5], n[0], n[6], n[7], n[8], n[1], n[9], n[10], n[11], n[2]].map(
        (value) => value ?? 0,
      );
      const product = Array.from({ length: 12 }, (_, i) => {
        const row = i >> 2;
        const column = i & 3;
        let sum = column === 3 ? (outer[row * 4 + 3] ?? 0) : 0;
        for (let k = 0; k < 3; k++) sum += (outer[row * 4 + k] ?? 0) * (inner[k * 4 + column] ?? 0);
        return sum;
      });
      const own = Number(tokens[1]);
      const colourHere = own === 16 ? colour : own;
      const reference = tokens.slice(14).join(" ").toLowerCase();
      if (sections.has(reference)) walk(reference, product, colourHere);
      else leaves.push({ key: `${reference} ${colourHere}`, matrix: product });
    }
  };
  walk(main, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], 16);
  return leaves;
}

function unmatchedLeaves(first: ReadonlyArray<Leaf>, second: ReadonlyArray<Leaf>): string[] {
  const [anchor] = first;
  if (!anchor) return [];
  let best = first.map((leaf) => leaf.key);
  for (const candidate of second.filter((leaf) => leaf.key === anchor.key)) {
    const shift = [3, 7, 11].map((i) => (candidate.matrix[i] ?? 0) - (anchor.matrix[i] ?? 0));
    const used = new Set<number>();
    const unmatched: string[] = [];
    for (const leaf of first) {
      const found = second.findIndex(
        (other, index) =>
          !used.has(index) &&
          other.key === leaf.key &&
          leaf.matrix.every(
            (value, i) =>
              Math.abs(value + (i % 4 === 3 ? (shift[i >> 2] ?? 0) : 0) - (other.matrix[i] ?? 0)) <=
              REPRESENTATION_GUARD,
          ),
      );
      if (found < 0) unmatched.push(leaf.key);
      else used.add(found);
    }
    if (unmatched.length < best.length) best = unmatched;
    if (best.length === 0) break;
  }
  return best;
}

async function exportLdraw(page: Page, name: string): Promise<{ file: string; text: string }> {
  const download = page.waitForEvent("download");
  await chooseFromFileMenu(page, "export-ldraw");
  const saved = await download;
  expect(saved.suggestedFilename()).toMatch(/\.mpd$/u);
  const file = test.info().outputPath(name);
  await saved.saveAs(file);
  return { file, text: await readFile(file, "utf8") };
}

test("exports the whole layout as one LDraw .mpd, and reopening that file lays every part back where it was", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -400, z: -1200 }, { x: 400, z: -1200 });
  const ends = await editor.trackEnds();
  const east = ends.find((end) => end.heading === EAST);
  const west = ends.find((end) => end.heading === WEST);
  if (!east || !west) throw new Error(`a straight run has two ends: ${JSON.stringify(ends)}`);
  await editor.dragTrack(nearestLattice(east), nearestLattice(west));
  await editor.escape();
  const laid = await editor.trackCounts();

  const custom = await editor.importModel(CUSTOM_PILE);
  expect(custom.status, custom.text).toBe("placeable");
  await editor.placeAt(BASEPLATE, { x: 0, z: 0 });
  await editor.placeAt(custom.item, { x: -500, z: 0 }, 1);
  await editor.placeAt(OFFICIAL_SET, { x: 1200, z: 600 });
  await editor.escape();
  expect(await editor.poses()).toHaveLength(3);

  const exported = await exportLdraw(page, "exported.mpd");
  expect(exported.text).toContain("custom-pile.ldr");
  const leaves = leavesOf(exported.text);
  expect(leaves.filter((leaf) => /^7474[67]\.dat /u.test(leaf.key)).length).toBeGreaterThanOrEqual(
    laid.pieces,
  );

  await newWorldFromFileMenu(page, "Reopened");
  const held = await editor.importLayout(exported.file);
  expect(held.status, held.text).toBe("held");
  expect(held.text).not.toContain("Left out");
  await editor.clickAt({ x: 0, z: 0 });
  await editor.escape();
  expect((await editor.poses()).length).toBeGreaterThan(1);

  const again = await exportLdraw(page, "exported-again.mpd");
  const reopened = leavesOf(again.text);
  expect(reopened).toHaveLength(leaves.length);
  expect(unmatchedLeaves(leaves, reopened)).toEqual([]);
});
