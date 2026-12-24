import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, STUD, type LatticePoint } from "./editor-page.ts";
import { libraryPart } from "./library-part.ts";

const BASEPLATE = "ldraw:3811@2";
const HIPS_AND_LEGS = libraryPart("73200bp05");
const TORSO_WITH_ARMS = libraryPart("76382puh");
const RED = 4;
const BLUE = 1;
const LEGS_AT: LatticePoint = { x: 0, z: 0 };
const CUSTOM_LEGS_AT: LatticePoint = { x: 0, z: -6 * STUD };
const HIP_PEGS = 2;
const QUARTER_TURN = 1;
const ONE_PEG = 1;
const OVERVIEW_ZOOM = 120;
const TILTS_TOWARD_TOP_DOWN = 4;
const TILT_STEP_PX = 52;
const ZOOM_IN_STEPS = 3;
const ZOOM_IN_STEP = -120;

async function tiltTowardTopDown(page: Page): Promise<void> {
  const box = await page.locator("canvas.scene").boundingBox();
  if (!box) throw new Error("the scene canvas has no box to drag the view from");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(x, y + TILTS_TOWARD_TOP_DOWN * TILT_STEP_PX, {
    steps: TILTS_TOWARD_TOP_DOWN,
  });
  await page.mouse.up({ button: "right" });
}

async function frameTheFigure(editor: EditorPage, at: LatticePoint): Promise<void> {
  for (let step = 0; step < ZOOM_IN_STEPS; step++) await editor.zoomAt(at, ZOOM_IN_STEP);
}

function usersFile(name: string, line: string): string {
  return [
    `0 ${name}, a user's own figure part`,
    `0 Name: ${name}`,
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    line,
    "",
  ].join("\n");
}

async function seatOn(editor: EditorPage, page: Page, at: LatticePoint) {
  const point = await editor.screenOf(at);
  await page.mouse.move(point.sx, point.sy);
  const { placement } = await editor.hoverIn("assist");
  return {
    accepted: placement?.accepted,
    joints: placement?.joints,
    restsOn: placement?.restsOn.map((placed) => placed.item),
    hits: placement?.hit?.partLabel ?? null,
  };
}

async function oneStudAround(
  editor: EditorPage,
  page: Page,
  at: LatticePoint,
): Promise<string | null> {
  for (const [dx, dz] of [
    [0, 0],
    [STUD, 0],
    [-STUD, 0],
    [0, STUD],
    [0, -STUD],
  ] as const) {
    const seat = await seatOn(editor, page, { x: at.x + dx, z: at.z + dz });
    if (seat.accepted && seat.joints === ONE_PEG) return editor.toolHud();
  }
  return null;
}

test("a library torso with arms seats on both hip pegs of library hips and legs at the straight pose, and a quarter turn on one peg says it's held by 1 of 2", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(OVERVIEW_ZOOM);
  await tiltTowardTopDown(page);
  await editor.placeAt(BASEPLATE, LEGS_AT);
  await editor.escape();
  await editor.searchPalette(HIPS_AND_LEGS.number);
  const legs = await editor.pickLibraryPart(HIPS_AND_LEGS, RED);
  expect(legs.status, legs.text).toBe("placeable");
  await editor.clickAt(LEGS_AT);
  await editor.escape();
  await frameTheFigure(editor, LEGS_AT);

  await editor.searchPalette(TORSO_WITH_ARMS.number);
  const torso = await editor.pickLibraryPart(TORSO_WITH_ARMS, BLUE);
  expect(torso.status, torso.text).toBe("placeable");
  const straight = await seatOn(editor, page, LEGS_AT);
  const straightHud = await editor.toolHud();
  await editor.turnGhostTo(QUARTER_TURN);
  const turnedHud = await oneStudAround(editor, page, LEGS_AT);

  expect(straight).toEqual({
    accepted: true,
    joints: HIP_PEGS,
    restsOn: [legs.item],
    hits: null,
  });
  expect(straightHud).toContain("2 round sockets take 2 round pegs");
  expect(straightHud).not.toContain("held by");
  expect(turnedHud).toContain("1 round socket takes 1 round peg");
  expect(turnedHud).toContain("held by 1 of 2 round pegs");
});

const SHORT_FIGURES = [
  { legs: "41879a.dat", legsLift: -24, torso: "973.dat" },
  { legs: "41879b.dat", legsLift: -24, torso: "76382.dat" },
] as const;

test("a user's own torso seats on both hip pegs of the user's own short legs, bare or with arms", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(OVERVIEW_ZOOM);
  await tiltTowardTopDown(page);
  await editor.placeAt(BASEPLATE, LEGS_AT);
  await editor.escape();
  const seats: Array<{
    accepted: boolean | undefined;
    joints: number | undefined;
    restsOn: boolean[] | undefined;
  }> = [];
  for (const [index, figure] of SHORT_FIGURES.entries()) {
    const legsFile = test.info().outputPath(`my-short-legs-${index}.ldr`);
    const torsoFile = test.info().outputPath(`my-short-torso-${index}.ldr`);
    await writeFile(
      legsFile,
      usersFile(
        `my-short-legs-${index}.ldr`,
        `1 2 0 ${figure.legsLift} 0 1 0 0 0 1 0 0 0 1 ${figure.legs}`,
      ),
    );
    await writeFile(
      torsoFile,
      usersFile(`my-short-torso-${index}.ldr`, `1 1 0 -72 0 1 0 0 0 1 0 0 0 1 ${figure.torso}`),
    );
    const legs = await editor.importModel(legsFile);
    expect(legs.status, legs.text).toBe("placeable");
    const at = { x: (index === 0 ? -3 : 3) * STUD, z: 0 };
    await editor.placeAt(legs.item, at);
    await editor.escape();
    await frameTheFigure(editor, at);
    const box = (await editor.footprints()).find((f) => f.ref === legs.item)?.box;
    if (!box) throw new Error(`${figure.legs} has no footprint`);
    const torso = await editor.importModel(torsoFile);
    expect(torso.status, torso.text).toBe("placeable");
    await editor.choose(torso.item);
    const point = await editor.screenOfPoint(
      (box.minX + box.maxX) / 2,
      box.maxY,
      (box.minZ + box.maxZ) / 2,
    );
    await page.mouse.move(point.sx, point.sy);
    const { placement } = await editor.hoverIn("assist");
    seats.push({
      accepted: placement?.accepted,
      joints: placement?.joints,
      restsOn: placement?.restsOn.map((placed) => placed.item === legs.item),
    });
    await page.mouse.click(point.sx, point.sy);
    await editor.escape();
  }
  expect(seats).toEqual(
    SHORT_FIGURES.map(() => ({ accepted: true, joints: HIP_PEGS, restsOn: [true] })),
  );
});

test("a user's own figure files built from the library's printed hips and legs and its torso with arms seat on both hip pegs", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(OVERVIEW_ZOOM);
  await tiltTowardTopDown(page);
  const legsFile = test.info().outputPath("my-printed-legs.ldr");
  const torsoFile = test.info().outputPath("my-torso-with-arms.ldr");
  await writeFile(
    legsFile,
    usersFile("my-printed-legs.ldr", "1 4 0 -40 0 1 0 0 0 1 0 0 0 1 73200bp05.dat"),
  );
  await writeFile(
    torsoFile,
    usersFile("my-torso-with-arms.ldr", "1 1 0 -72 0 1 0 0 0 1 0 0 0 1 76382.dat"),
  );
  await editor.placeAt(BASEPLATE, LEGS_AT);
  await editor.escape();
  const legs = await editor.importModel(legsFile);
  expect(legs.status, legs.text).toBe("placeable");
  await editor.placeAt(legs.item, CUSTOM_LEGS_AT);
  await editor.escape();
  await frameTheFigure(editor, CUSTOM_LEGS_AT);
  const torso = await editor.importModel(torsoFile);
  expect(torso.status, torso.text).toBe("placeable");
  await editor.choose(torso.item);

  expect(await seatOn(editor, page, CUSTOM_LEGS_AT)).toEqual({
    accepted: true,
    joints: HIP_PEGS,
    restsOn: [legs.item],
    hits: null,
  });
});

test("a user's own torso and leg files are sized by the studs their anti-studs take", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(OVERVIEW_ZOOM);
  await editor.placeAt(BASEPLATE, LEGS_AT);
  await editor.escape();
  for (const [name, line, at, size] of [
    ["my-torso.ldr", "1 4 0 0 0 1 0 0 0 1 0 0 0 1 973.dat", { x: 0, z: 0 }, "2 × 1 studs"],
    ["my-leg.ldr", "1 1 0 0 0 1 0 0 0 1 0 0 0 1 3816b.dat", { x: 3 * STUD, z: 0 }, "1 × 1 studs"],
  ] as const) {
    const file = test.info().outputPath(name);
    await writeFile(file, usersFile(name, line));
    const model = await editor.importModel(file);
    expect(model.status, model.text).toBe("placeable");
    await editor.choose(model.item);
    const seat = await seatOn(editor, page, at);
    expect(seat.accepted, name).toBe(true);
    expect(seat.joints, name).toBeGreaterThan(0);
    await editor.clickAt(at);
    await editor.escape();
    await expect(
      page.locator(`.palette [data-item="${model.item}"] .catalog-meta`),
      name,
    ).toHaveText(new RegExp(`· ${size}(?: ·|$)`, "u"));
  }
});
