import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, STUD, TRACK_ITEM, type LatticePoint } from "./editor-page.ts";
import { userFile } from "./catalog-track-file.ts";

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

async function placementAt(
  editor: EditorPage,
  item: string,
  at: LatticePoint,
  rot = 0,
): Promise<{
  readonly accepted: boolean;
  readonly x: number;
  readonly z: number;
  readonly rot: number;
  readonly joints: number;
}> {
  await editor.aim(item, at, rot);
  const { placement } = await editor.hoverIn("assist");
  if (!placement) throw new Error(`${item} has no placement at ${at.x}, ${at.z}`);
  const { accepted, joints, pose } = placement;
  return { accepted, x: pose.x, z: pose.z, rot: pose.rot, joints };
}

async function heldTrackJoins(
  editor: EditorPage,
  item: string,
  at: LatticePoint,
): Promise<{ readonly at: LatticePoint | null; readonly joins: string | null }> {
  const { accepted, x, z } = await placementAt(editor, item, at);
  const joins = /track joins at (\d+ of \d+) ends/u.exec(await editor.toolHud())?.[1] ?? null;
  return { at: accepted ? { x, z } : null, joins };
}

function nearestStudPoint({ x, z }: LatticePoint): LatticePoint {
  return { x: Math.round(x / STUD) * STUD, z: Math.round(z / STUD) * STUD };
}

async function openEditor(page: Page): Promise<EditorPage> {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(700);
  return editor;
}

async function raisedHalt(page: Page, baseplateAt: LatticePoint) {
  const editor = await openEditor(page);
  await editor.placeAt(BASEPLATE, baseplateAt);
  await editor.escape();
  await editor.choose(WIDE_TRACK);
  for (let plate = 0; plate < BRICK_PLATES; plate++) await editor.press("PageUp");
  await editor.dragTrack({ x: -3 * STRAIGHT_LDU - STRAIGHT_LDU, z: 0 }, { x: -STRAIGHT_LDU, z: 0 });
  await editor.escape();
  await editor.escape();
  const raised = await imported(editor, "my-raised-halt.ldr", RAISED_HALT);
  const [shiftX, , shiftZ] = await editor.frameShift(raised);
  const join = { x: SITE.x - shiftX, z: SITE.z - shiftZ };
  return { editor, raised, join };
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

  const off = await placementAt(editor, halt, { x: join.x, z: join.z - TWO_STUDS });
  const turned = await placementAt(editor, halt, turnedWithWestEndTwoStudsOff, QUARTER_TURN);
  const far = await placementAt(editor, halt, {
    x: join.x + OUT_OF_REACH,
    z: join.z - OUT_OF_REACH,
  });
  await editor.placeAt(halt, { x: join.x + TWO_STUDS, z: join.z });

  expect({ off, turned, far }).toMatchObject({
    off: { accepted: true, ...join },
    turned: { accepted: true, ...join, rot: 0 },
    far: { accepted: true, x: join.x + OUT_OF_REACH, z: join.z - OUT_OF_REACH },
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
  const { editor, raised, join } = await raisedHalt(page, SITE);
  const atJoin = await placementAt(editor, raised, join);

  const off = await placementAt(editor, raised, { x: join.x, z: join.z + TWO_STUDS });
  const away = { x: join.x + 10 * STUD, z: join.z + 10 * STUD };
  const far = await placementAt(editor, raised, away);
  await editor.placeAt(raised, { x: join.x + TWO_STUDS, z: join.z - TWO_STUDS });

  expect(atJoin.accepted).toBe(true);
  expect(off).toEqual({ accepted: true, ...join, rot: 0, joints: atJoin.joints });
  expect(far).toMatchObject({ accepted: true, ...away });
  expect(far.joints).toBeGreaterThan(0);
  expect(atJoin.joints).toBeGreaterThan(0);
  expect(await editor.trackCounts()).toMatchObject({ openEnds: 2, joins: 4 });
  expect((await editor.trackEnds()).map((end) => [end.xLdu, end.zLdu])).toEqual([
    [-4 * STRAIGHT_LDU, 0],
    [STRAIGHT_LDU, 0],
  ]);
});

test("a user's raised halt held two studs off and refused where it would cross the run isn't drawn onto the run's join when that join would sit it on fewer baseplate studs than where it's held", async ({
  page,
}) => {
  const { editor, raised, join } = await raisedHalt(page, {
    x: SITE.x,
    z: SITE.z + ONE_ROW_SHORT_OF_THE_JOIN,
  });
  const held = { x: join.x, z: join.z + TWO_STUDS };

  const atJoin = await placementAt(editor, raised, join);
  const heldOff = await placementAt(editor, raised, held);

  expect(heldOff).toMatchObject({ accepted: false, ...held });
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
