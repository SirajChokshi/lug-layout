import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, STUD, TRACK_ITEM, type LatticePoint } from "./editor-page.ts";

const WIDE_TRACK = "track:ldraw:53401";
const BASEPLATE = "ldraw:3811@2";
const BRICK_PLATES = 3;
const RUN_Z = -2400;
const RUN_WEST = -1600;
const RUN_EAST = -640;
const STRAIGHT_LDU = 16 * STUD;
const TWO_STUDS = 2 * STUD;
const OUT_OF_REACH = 20 * STUD;
const QUARTER_TURN = 1;
const ONE_ROW_SHORT_OF_THE_JOIN = 15 * STUD;
const SITE: LatticePoint = { x: 0, z: 0 };

function userFile(name: string, lines: ReadonlyArray<string>): string {
  return [
    `0 ${name}`,
    `0 Name: ${name}`,
    "0 Author: lug-layout e2e (a user's file written at test time from official parts)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    ...lines,
    "",
  ].join("\n");
}

const WIDE_HALT = userFile("my-wide-halt.ldr", [
  "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 53401.dat",
  "1 16 160 0 0 1 0 0 0 1 0 0 0 1 53401.dat",
  ...[-240, -80, 80, 240].flatMap((x) => [
    `1 71 ${x} 0 -110 1 0 0 0 1 0 0 0 1 3460.dat`,
    `1 71 ${x} 0 -130 1 0 0 0 1 0 0 0 1 3460.dat`,
  ]),
]);

const DOUBLED_RUN = userFile("my-doubled-run.ldr", [
  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 53401.dat",
  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 53401.dat",
  "1 16 320 0 0 1 0 0 0 1 0 0 0 1 53401.dat",
  "1 16 640 0 0 1 0 0 0 1 0 0 0 1 53401.dat",
]);
const DOUBLED_SITE: LatticePoint = { x: 960, z: -1200 };
const WEST_HEADING = 8;

const RAISED_HALT = userFile("my-raised-halt.ldr", [
  ...[-300, -100, 100, 300].map((x) => `1 4 ${x} 0 0 0 0 1 0 1 0 -1 0 0 3001.dat`),
  "1 72 -160 -8 0 1 0 0 0 1 0 0 0 1 53401.dat",
  "1 72 160 -8 0 1 0 0 0 1 0 0 0 1 53401.dat",
]);

async function imported(editor: EditorPage, name: string, text: string): Promise<string> {
  const file = test.info().outputPath(name);
  await writeFile(file, text);
  const outcome = await editor.importModel(file);
  expect(outcome.status, outcome.text).toBe("placeable");
  return outcome.item;
}

async function hoverPose(
  editor: EditorPage,
  item: string,
  at: LatticePoint,
  rot = 0,
): Promise<{
  readonly x: number;
  readonly z: number;
  readonly rot: number;
  readonly joints: number;
} | null> {
  await editor.aim(item, at, rot);
  await expect.poll(async () => (await editor.hoverState())?.placement?.settled).toBe(true);
  const placement = (await editor.hoverState())?.placement;
  if (!placement?.accepted) return null;
  return {
    x: placement.pose.x,
    z: placement.pose.z,
    rot: placement.pose.rot,
    joints: placement.joints,
  };
}

async function heldTrackJoins(
  editor: EditorPage,
  item: string,
  at: LatticePoint,
): Promise<{ readonly at: LatticePoint | null; readonly joins: string | null }> {
  const pose = await hoverPose(editor, item, at);
  const joins = /track joins at (\d+ of \d+) ends/u.exec(await editor.toolHud())?.[1] ?? null;
  return { at: pose && { x: pose.x, z: pose.z }, joins };
}

function nearestStudPoint({ x, z }: LatticePoint): LatticePoint {
  return { x: Math.round(x / STUD) * STUD, z: Math.round(z / STUD) * STUD };
}

async function placementAt(
  editor: EditorPage,
  item: string,
  at: LatticePoint,
): Promise<{
  readonly accepted: boolean;
  readonly x: number;
  readonly z: number;
  readonly joints: number;
}> {
  await editor.aim(item, at);
  await expect.poll(async () => (await editor.hoverState())?.placement?.settled).toBe(true);
  const placement = (await editor.hoverState())?.placement;
  if (!placement) throw new Error(`${item} has no placement at ${at.x}, ${at.z}`);
  return {
    accepted: placement.accepted,
    x: placement.pose.x,
    z: placement.pose.z,
    joints: placement.joints,
  };
}

async function openEditor(page: Page): Promise<EditorPage> {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(700);
  return editor;
}

test("a user's own 6-wide halt held two studs off where its track meets drawn track is drawn onto that exact join and placed joined, turned a quarter with an end two studs off it turns back onto the join, and out of reach it stays at the cursor", async ({
  page,
}) => {
  const editor = await openEditor(page);
  await editor.choose(WIDE_TRACK);
  await editor.dragTrack({ x: RUN_WEST, z: RUN_Z }, { x: RUN_EAST, z: RUN_Z });
  await editor.escape();
  await editor.escape();
  const halt = await imported(editor, "my-wide-halt.ldr", WIDE_HALT);
  const [shiftX, , shiftZ] = await editor.frameShift(halt);
  const join = { x: RUN_EAST + STRAIGHT_LDU - shiftX, z: RUN_Z - shiftZ };
  const westEnd = { x: RUN_EAST - join.x, z: RUN_Z - join.z };
  const turnedWithWestEndTwoStudsOff = nearestStudPoint({
    x: RUN_EAST - westEnd.z,
    z: RUN_Z + westEnd.x - TWO_STUDS,
  });

  const off = await hoverPose(editor, halt, { x: join.x, z: join.z - TWO_STUDS });
  const turned = await hoverPose(editor, halt, turnedWithWestEndTwoStudsOff, QUARTER_TURN);
  const far = await hoverPose(editor, halt, {
    x: join.x + OUT_OF_REACH,
    z: join.z - OUT_OF_REACH,
  });
  await editor.placeAt(halt, { x: join.x + TWO_STUDS, z: join.z });

  expect({
    off: off && { x: off.x, z: off.z },
    turned: turned && { x: turned.x, z: turned.z, rot: turned.rot },
    far: far && { x: far.x, z: far.z },
  }).toEqual({
    off: join,
    turned: { ...join, rot: 0 },
    far: { x: join.x + OUT_OF_REACH, z: join.z - OUT_OF_REACH },
  });
  expect(await editor.trackCounts()).toMatchObject({ openEnds: 2, joins: 4 });
  expect((await editor.trackEnds()).map((end) => [end.xLdu, end.zLdu])).toEqual([
    [RUN_WEST, RUN_Z],
    [RUN_EAST + 2 * STRAIGHT_LDU, RUN_Z],
  ]);
});

test("a user's raised halt standing on bricks keeps its stud mates on a baseplate while it is drawn onto the exact join with a raised 6-wide run, and away from the run its stud-mate assist is unchanged", async ({
  page,
}) => {
  const editor = await openEditor(page);
  await editor.placeAt(BASEPLATE, SITE);
  await editor.escape();
  await editor.choose(WIDE_TRACK);
  for (let plate = 0; plate < BRICK_PLATES; plate++) await editor.press("PageUp");
  await editor.dragTrack({ x: -3 * STRAIGHT_LDU - STRAIGHT_LDU, z: 0 }, { x: -STRAIGHT_LDU, z: 0 });
  await editor.escape();
  await editor.escape();
  const raised = await imported(editor, "my-raised-halt.ldr", RAISED_HALT);
  const [shiftX, , shiftZ] = await editor.frameShift(raised);
  const join = { x: SITE.x - shiftX, z: SITE.z - shiftZ };
  const atJoin = await hoverPose(editor, raised, join);

  const off = await hoverPose(editor, raised, { x: join.x, z: join.z + TWO_STUDS });
  const away = { x: join.x + 10 * STUD, z: join.z + 10 * STUD };
  const far = await hoverPose(editor, raised, away);
  await editor.placeAt(raised, { x: join.x + TWO_STUDS, z: join.z - TWO_STUDS });

  expect({ off, far: far && { x: far.x, z: far.z } }).toEqual({
    off: { x: join.x, z: join.z, rot: 0, joints: atJoin?.joints },
    far: away,
  });
  expect(far?.joints ?? 0).toBeGreaterThan(0);
  expect(atJoin?.joints ?? 0).toBeGreaterThan(0);
  expect(await editor.trackCounts()).toMatchObject({ openEnds: 2, joins: 4 });
  expect((await editor.trackEnds()).map((end) => [end.xLdu, end.zLdu])).toEqual([
    [-4 * STRAIGHT_LDU, 0],
    [STRAIGHT_LDU, 0],
  ]);
});

test("a user's raised halt held two studs off and refused where it would cross the run isn't drawn onto the run's join when that join would sit it on fewer baseplate studs than where it's held", async ({
  page,
}) => {
  const editor = await openEditor(page);
  await editor.placeAt(BASEPLATE, { x: SITE.x, z: SITE.z + ONE_ROW_SHORT_OF_THE_JOIN });
  await editor.escape();
  await editor.choose(WIDE_TRACK);
  for (let plate = 0; plate < BRICK_PLATES; plate++) await editor.press("PageUp");
  await editor.dragTrack({ x: -3 * STRAIGHT_LDU - STRAIGHT_LDU, z: 0 }, { x: -STRAIGHT_LDU, z: 0 });
  await editor.escape();
  await editor.escape();
  const raised = await imported(editor, "my-raised-halt.ldr", RAISED_HALT);
  const [shiftX, , shiftZ] = await editor.frameShift(raised);
  const join = { x: SITE.x - shiftX, z: SITE.z - shiftZ };
  const held = { x: join.x, z: join.z + TWO_STUDS };

  const atJoin = await placementAt(editor, raised, join);
  const heldOff = await placementAt(editor, raised, held);

  expect(heldOff).toEqual({ accepted: false, ...held, joints: heldOff.joints });
  expect(atJoin).toMatchObject({ accepted: true, ...join });
  expect(atJoin.joints).toBeLessThan(heldOff.joints);
  expect(await editor.toolHint()).toMatch(
    /Placing my-raised-halt\.ldr.*Crosses the Train Track 6 Studs Wide Straight laid there/u,
  );
});

test("a user's wide halt held two studs short of a drawn run's open end is drawn onto the join and joins 1 of its 2 ends, and held two studs short of the doubled end of a user's run whose first straight is doubled it stays where it's held and joins neither", async ({
  page,
}) => {
  const editor = await openEditor(page);
  await editor.choose(WIDE_TRACK);
  await editor.dragTrack({ x: RUN_WEST, z: RUN_Z }, { x: RUN_EAST, z: RUN_Z });
  await editor.escape();
  await editor.escape();
  const doubled = await imported(editor, "my-doubled-run.ldr", DOUBLED_RUN);
  await editor.placeAt(doubled, DOUBLED_SITE);
  await editor.escape();
  const halt = await imported(editor, "my-wide-halt.ldr", WIDE_HALT);
  const [shiftX, , shiftZ] = await editor.frameShift(halt);
  const [doubledEnd] = (await editor.trackEnds())
    .filter((end) => end.zLdu === DOUBLED_SITE.z && end.heading === WEST_HEADING)
    .toSorted((a, b) => a.xLdu - b.xLdu);
  if (!doubledEnd) throw new Error("my-doubled-run.ldr has no open end facing west");
  const runJoin = { x: RUN_EAST + STRAIGHT_LDU - shiftX, z: RUN_Z - shiftZ };
  const shortOfTheDoubledEnd = {
    x: doubledEnd.xLdu - STRAIGHT_LDU - TWO_STUDS - shiftX,
    z: doubledEnd.zLdu - shiftZ,
  };

  const byTheRun = await heldTrackJoins(editor, halt, { x: runJoin.x + TWO_STUDS, z: runJoin.z });
  const byTheDoubledEnd = await heldTrackJoins(editor, halt, shortOfTheDoubledEnd);

  expect({ byTheRun, byTheDoubledEnd }).toEqual({
    byTheRun: { at: runJoin, joins: "1 of 2" },
    byTheDoubledEnd: { at: shortOfTheDoubledEnd, joins: "0 of 2" },
  });
});

const NINE_VOLT_HALT = WIDE_HALT.replaceAll("53401.dat", "74746.dat").replaceAll(
  "my-wide-halt.ldr",
  "my-nine-volt-halt.ldr",
);
const TWELVE_VOLT_TRACK = "track:ldraw:3240bc01";
const PLASTIC_ON_NINE_VOLT = "6 Studs Wide meets 9V (rails 6.2 vs 6.25 LDU wide)";
const NINE_VOLT_ON_PLASTIC = "9V meets 6 Studs Wide (rails 6.25 vs 6.2 LDU wide)";
const NINE_VOLT_ON_TWELVE_VOLT =
  "Mixed track systems: 9V meets 12V Slotted (rails 6.25 vs 4 LDU wide)";
const CROSSING_IN_PLASTIC = "9V Crossing 32087 in a 6 Studs Wide run";
const MIXED = "Mixed track systems";

test("a user's own halt held where its track joins rails that carry other wheelsets says the track systems are mixed and still joins; rails that carry the same wheelsets only note their widths, both ways and for a Smart stroke that puts a 9V crossing into a 6-wide run", async ({
  page,
}) => {
  const editor = await openEditor(page);
  const plastic = await imported(editor, "my-wide-halt.ldr", WIDE_HALT);
  const nineVolt = await imported(editor, "my-nine-volt-halt.ldr", NINE_VOLT_HALT);
  const meet = async (laid: string, item: string, z: number): Promise<string> => {
    await editor.choose(laid);
    await editor.dragTrack({ x: RUN_WEST, z }, { x: RUN_EAST, z });
    await editor.escape();
    await editor.escape();
    const [shiftX, , shiftZ] = await editor.frameShift(item);
    const join = { x: RUN_EAST + STRAIGHT_LDU - shiftX, z: z - shiftZ };
    const { joins } = await heldTrackJoins(editor, item, join);
    const hint = await editor.toolHint();
    await editor.placeAt(item, join);
    await editor.escape();
    return `${joins ?? "no join"} | ${hint}`;
  };
  const plasticMeetsNineVolt = await meet(TRACK_ITEM, plastic, RUN_Z);
  const nineVoltMeetsPlastic = await meet(WIDE_TRACK, nineVolt, RUN_Z + 2 * STRAIGHT_LDU);
  const plasticMeetsPlastic = await meet(WIDE_TRACK, plastic, RUN_Z + 4 * STRAIGHT_LDU);
  const nineVoltMeetsTwelveVolt = await meet(TWELVE_VOLT_TRACK, nineVolt, RUN_Z + 6 * STRAIGHT_LDU);
  const joins = await editor.trackCounts();

  const below = RUN_Z - 3 * STRAIGHT_LDU;
  await editor.choose(WIDE_TRACK);
  await editor.dragTrack({ x: RUN_WEST, z: below }, { x: RUN_EAST, z: below });
  await editor.escape();
  await editor.escape();
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack(
    { x: RUN_WEST + STRAIGHT_LDU / 2, z: below - 2 * STRAIGHT_LDU },
    { x: RUN_WEST + STRAIGHT_LDU / 2, z: below + STRAIGHT_LDU },
  );
  const crossed = await editor.toolHint();

  expect({
    plasticMeetsNineVolt: [
      plasticMeetsNineVolt.split(" | ")[0],
      plasticMeetsNineVolt.includes(PLASTIC_ON_NINE_VOLT),
      plasticMeetsNineVolt.includes(MIXED),
    ],
    nineVoltMeetsPlastic: [
      nineVoltMeetsPlastic.split(" | ")[0],
      nineVoltMeetsPlastic.includes(NINE_VOLT_ON_PLASTIC),
      nineVoltMeetsPlastic.includes(MIXED),
    ],
    plasticMeetsPlastic: [plasticMeetsPlastic.split(" | ")[0], plasticMeetsPlastic.includes(MIXED)],
    nineVoltMeetsTwelveVolt: [
      nineVoltMeetsTwelveVolt.split(" | ")[0],
      nineVoltMeetsTwelveVolt.includes(NINE_VOLT_ON_TWELVE_VOLT),
    ],
    openEnds: joins.openEnds,
    crossed: [crossed.includes(CROSSING_IN_PLASTIC), crossed.includes(MIXED)],
  }).toEqual({
    plasticMeetsNineVolt: ["1 of 2", true, false],
    nineVoltMeetsPlastic: ["1 of 2", true, false],
    plasticMeetsPlastic: ["1 of 2", false],
    nineVoltMeetsTwelveVolt: ["1 of 2", true],
    openEnds: 8,
    crossed: [true, false],
  });
});

const NINE_VOLT_STRAIGHT = "track:ldraw:74746";
const MODULE_RUN_WEST = -960;
const MODULE_RUN_EAST = -320;

const STATION_MODULE = userFile("my-station-module.ldr", [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 16 -160 -8 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 16 160 -8 0 1 0 0 0 1 0 0 0 1 74746.dat",
  ...[-240, -80, 80, 240].flatMap((x) => [
    `1 71 ${x} -16 -140 1 0 0 0 1 0 0 0 1 3020.dat`,
    `1 71 ${x} -16 140 1 0 0 0 1 0 0 0 1 3020.dat`,
  ]),
  "1 4 -160 -40 -220 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 160 -40 -220 1 0 0 0 1 0 0 0 1 3001.dat",
]);

const RAISED_STATION_MODULE = userFile("my-raised-station-module.ldr", [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  ...[-280, -200, -120, -40, 40, 120, 200, 280].map(
    (x) => `1 71 ${x} -24 0 1 0 0 0 1 0 0 0 1 3001.dat`,
  ),
  "1 16 -160 -32 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 16 160 -32 0 1 0 0 0 1 0 0 0 1 74746.dat",
]);

async function heldHint(editor: EditorPage, item: string, at: LatticePoint): Promise<string> {
  await editor.aim(item, at, 0).catch(async () => {
    const point = await editor.screenOfPoint(at.x, 0, at.z);
    await editor.page.mouse.move(point.sx, point.sy);
  });
  await expect.poll(async () => (await editor.hoverState())?.placement?.settled).toBe(true);
  return editor.toolHint();
}

test("a user's station module imported from their .ldr says how far its track misses a laid end, short, past, aside or plates off, and still joins only exactly", async ({
  page,
}) => {
  const editor = await openEditor(page);
  await editor.choose(NINE_VOLT_STRAIGHT);
  await editor.dragTrack({ x: MODULE_RUN_WEST, z: 0 }, { x: MODULE_RUN_EAST, z: 0 });
  await editor.escape();
  const station = await imported(editor, "my-station-module.ldr", STATION_MODULE);
  const raised = await imported(editor, "my-raised-station-module.ldr", RAISED_STATION_MODULE);
  const precise = editor.placementSwitch();
  if ((await precise.getAttribute("aria-checked")) !== "true") await precise.click();
  const [sx, , sz] = await editor.frameShift(station);
  const join = { x: MODULE_RUN_EAST + STRAIGHT_LDU - sx, z: -sz };

  const short = await heldHint(editor, station, { x: join.x + STUD, z: join.z });
  const aside = await heldHint(editor, station, { x: join.x + TWO_STUDS, z: join.z + TWO_STUDS });
  const past = await heldHint(editor, station, { x: join.x - STUD, z: join.z });
  const higher = await heldHint(editor, raised, join);
  const exact = await heldHint(editor, station, join);

  expect(short).toContain("its track stops 1 stud short of the end of the Train Track 9V Straight");
  expect(aside).toContain("its track stops 2 studs short");
  expect(aside).toMatch(/2 studs to its (left|right)/u);
  expect(past).toContain("its track runs 1 stud past the end of the Train Track 9V Straight");
  expect(higher).toContain("3 plates lower");
  expect(exact).toContain("track joins at 1 of 2 ends");
  expect(exact).not.toContain("short of");
});

const HALF_STUD = STUD / 2;
const OFF_GRID_HALT = userFile("my-halt-off-the-stud-grid.ldr", [
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  `1 72 ${-160 + HALF_STUD} -8 0 1 0 0 0 1 0 0 0 1 53401.dat`,
  `1 72 ${160 + HALF_STUD} -8 0 1 0 0 0 1 0 0 0 1 53401.dat`,
  "1 4 -200 -24 -200 1 0 0 0 1 0 0 0 1 3001.dat",
]);
async function holdNear(
  editor: EditorPage,
  item: string,
  at: LatticePoint,
): Promise<{ readonly joins: string | null; readonly point: { sx: number; sy: number } }> {
  const point = await editor.hoverPlacementAt(item, at);
  await expect
    .poll(async () => (await editor.hoverState())?.placement?.trackJoins ?? 0)
    .toBeGreaterThan(0);
  const joins = /track joins at (\d+ of \d+) ends/u.exec(await editor.toolHud())?.[1] ?? null;
  return { joins, point };
}

test("a user's own halt whose track sits half a stud off its baseplate's stud grid joins the layout's track exactly where it's held by its open end", async ({
  page,
}) => {
  const editor = await openEditor(page);
  await editor.choose(WIDE_TRACK);
  await editor.dragTrack({ x: RUN_WEST, z: RUN_Z }, { x: RUN_EAST, z: RUN_Z });
  await editor.escape();
  await editor.escape();
  const halt = await imported(editor, "my-halt-off-the-stud-grid.ldr", OFF_GRID_HALT);
  const [shiftX, , shiftZ] = await editor.frameShift(halt);
  const haltNear = { x: RUN_EAST + STRAIGHT_LDU - shiftX, z: RUN_Z - shiftZ };
  const heldHalt = await holdNear(editor, halt, haltNear);
  await page.mouse.click(heldHalt.point.sx, heldHalt.point.sy);
  await editor.escape();
  await editor.escape();
  const afterHalt = (await editor.trackEnds()).map((end) => [end.xLdu, end.zLdu]);

  expect(heldHalt.joins).toBe("1 of 2");
  expect(afterHalt).toEqual([
    [RUN_WEST, RUN_Z],
    [RUN_EAST + 2 * STRAIGHT_LDU, RUN_Z],
  ]);
});
