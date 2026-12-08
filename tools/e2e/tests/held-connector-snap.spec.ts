import { expect, test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { zeta16, zeta16ToStuds } from "@brr/math";
import { EditorPage, STUD, type LatticePoint } from "./editor-page.ts";

const CURVE = "track-piece:ldraw:74747";
const SWITCH_ID = "ldraw:75541-f1";
const SWITCH = `track-piece:${SWITCH_ID}`;
const CURVE_END_HEADING = 1;
const HALF_TURN = 8;
const HEADINGS = 16;
const verifiedCatalog = new URL("../../../docs/verified-facts/track-catalog.json", import.meta.url);

interface CatalogEnd {
  readonly coefficients: ReadonlyArray<string>;
  readonly heading: number;
}

async function switchEnds(): Promise<ReadonlyArray<CatalogEnd>> {
  const catalog: { pieces: ReadonlyArray<{ id: string; connectors: ReadonlyArray<CatalogEnd> }> } =
    JSON.parse(await readFile(verifiedCatalog, "utf8"));
  const piece = catalog.pieces.find((candidate) => candidate.id === SWITCH_ID);
  if (!piece) throw new Error(`${SWITCH_ID} is not in the verified track catalog`);
  return piece.connectors;
}

function stud(ldu: number): number {
  return Math.round(ldu / STUD) * STUD;
}

test("a held 9V switch turns onto a laid curve's 22.5 degree open end by whichever of its ends is held beside it, and a click lays it there joined", async ({
  page,
}) => {
  const ends = await switchEnds();
  const editor = await EditorPage.open(page);
  await editor.zoom(500);
  await editor.placeAt(CURVE, { x: 0, z: 0 });
  await editor.escape();
  await editor.escape();
  const curveEnd = (await editor.trackEnds()).find((end) => end.heading === CURVE_END_HEADING);
  if (!curveEnd) throw new Error("the laid curve has no 22.5 degree open end");
  const beside = (connector: number): LatticePoint => {
    const local = zeta16ToStuds(zeta16((ends[connector]?.coefficients ?? []).map(BigInt)));
    return { x: stud(curveEnd.xLdu - local.x * STUD), z: stud(curveEnd.zLdu - local.z * STUD) };
  };
  const panel = page.locator("section.track-panel");
  const attach = panel
    .locator("dl > div", { has: page.locator("dt", { hasText: /^Attach$/u }) })
    .locator("dd");

  await editor.aim(SWITCH, beside(0));
  const attached: string[] = [];
  for (const connector of [0, 1, 2]) {
    await editor.hoverAt(await editor.screenOf(beside(connector)));
    await expect(panel).toHaveAttribute("data-snapped", "1");
    attached.push((await attach.textContent()) ?? "");
  }
  await editor.clickAt(beside(2));

  expect(attached).toEqual([
    "end 1 of 3 on an open end, exactly",
    "end 2 of 3 on an open end, exactly",
    "end 3 of 3 on an open end, exactly",
  ]);
  expect(await editor.trackCounts()).toMatchObject({ pieces: 2, joins: 1 });
  expect((await editor.laidTrack()).find((piece) => piece.ref === SWITCH_ID)?.heading).toBe(
    (CURVE_END_HEADING + HALF_TURN - (ends[2]?.heading ?? 0) + HEADINGS) % HEADINGS,
  );
});
