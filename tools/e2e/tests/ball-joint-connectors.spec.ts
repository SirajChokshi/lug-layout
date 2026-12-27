import { expect, test, type Page } from "@playwright/test";
import { EditorPage, type DumpedPlacementHover, type LatticePoint } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const ORIGIN: LatticePoint = { x: 0, z: 0 };
const USER_FILES = new URL("../../../packages/test-fixtures/user-files/", import.meta.url).pathname;
const SEAT_FROM_BALL: LatticePoint = { x: 80, z: 20 };
const AIM_STEP = 20;
const AIM_REACH = 40;

function ballJoints(hover: DumpedPlacementHover | null): number {
  return (hover?.mates ?? [])
    .filter((mate) => mate.kind.sections.some((section) => section.profile === "sphere"))
    .reduce((sum, mate) => sum + mate.joints, 0);
}

async function seatOn(editor: EditorPage, ball: string): Promise<LatticePoint> {
  const placed = (await editor.poses()).find((pose) => pose.item === ball);
  if (!placed) throw new Error(`${ball} was not placed`);
  return { x: placed.x + SEAT_FROM_BALL.x, z: placed.z + SEAT_FROM_BALL.z };
}

async function settledHover(editor: EditorPage, page: Page): Promise<DumpedPlacementHover | null> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  let hover: DumpedPlacementHover | null = null;
  await expect
    .poll(async () => {
      hover = await editor.hoverPlacement();
      return hover === null || (hover.settled && hover.turnSettled);
    })
    .toBe(true);
  return hover;
}

async function aimAtSeat(page: Page, editor: EditorPage, seat: LatticePoint) {
  for (let dx = -AIM_REACH; dx <= AIM_REACH; dx += AIM_STEP) {
    for (let dz = -AIM_REACH; dz <= AIM_REACH; dz += AIM_STEP) {
      const at = await editor.screenOf({ x: seat.x + dx, z: seat.z + dz });
      await page.mouse.move(at.sx, at.sy);
      const hover = await settledHover(editor, page);
      if (hover?.pose.x === seat.x && hover.pose.z === seat.z) return { at, hover };
    }
  }
  throw new Error(`the held model never reached ${seat.x}, ${seat.z}`);
}

test("a user's own trailer tongue seats on the ball joint of the user's own hitch", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(300);
  await editor.placeAt(BASEPLATE, ORIGIN);
  await editor.escape();
  const hitch = await editor.importModel(`${USER_FILES}my-ball-hitch.ldr`);
  expect(hitch.status, hitch.text).toBe("placeable");
  await editor.clickAt(ORIGIN);
  await editor.escape();
  const seat = await seatOn(editor, hitch.item);
  const trailer = await editor.importModel(`${USER_FILES}my-ball-trailer.ldr`);
  expect(trailer.status, trailer.text).toBe("placeable");

  const { at, hover } = await aimAtSeat(page, editor, seat);
  expect({ accepted: hover.accepted, balls: ballJoints(hover) }).toEqual({
    accepted: true,
    balls: 1,
  });
  await expect(page.locator(".placement-chip")).toContainText(/ball/i);
  await page.mouse.click(at.sx, at.sy);
  await editor.escape();
  const placed = (await editor.poses()).find((pose) => pose.item === trailer.item);
  expect(placed).toMatchObject({ x: seat.x, z: seat.z, yPlates: 0 });
});

for (const [name, base, held] of [
  [
    "a user's own 8mm CV joint female seats on the user's own CV joint male",
    "my-cv-joint-male.mpd",
    "my-cv-joint-female.mpd",
  ],
  [
    "a user's own older 8mm CV joint male ball seats in the user's own 3L CV joint socket",
    "my-long-cv-socket.mpd",
    "my-older-cv-male.mpd",
  ],
] as const) {
  test(name, async ({ page }) => {
    const editor = await EditorPage.open(page);
    await editor.serveLdrawLibrary();
    await editor.zoom(300);
    await editor.placeAt(BASEPLATE, ORIGIN);
    await editor.escape();
    const first = await editor.importModel(`${USER_FILES}${base}`);
    expect(first.status, first.text).toBe("placeable");
    await editor.clickAt(ORIGIN);
    await editor.escape();
    const placed = (await editor.poses()).find((pose) => pose.item === first.item);
    if (!placed) throw new Error(`${first.item} was not placed`);
    const second = await editor.importModel(`${USER_FILES}${held}`);
    expect(second.status, second.text).toBe("placeable");
    const [baseX, , baseZ] = await editor.frameShift(first.item);
    const [heldX, , heldZ] = await editor.frameShift(second.item);
    const seat = { x: placed.x + baseX - heldX, z: placed.z + baseZ - heldZ };

    const { at, hover } = await aimAtSeat(page, editor, seat);
    expect({ accepted: hover.accepted, balls: ballJoints(hover) }).toEqual({
      accepted: true,
      balls: 1,
    });
    await expect(page.locator(".placement-chip")).toContainText(/ball/i);
    await page.mouse.click(at.sx, at.sy);
    await editor.escape();
    const joined = (await editor.poses()).find((pose) => pose.item === second.item);
    expect(joined).toMatchObject({ x: seat.x, z: seat.z, yPlates: placed.yPlates });
  });
}

test("a user's own upright 8mm CV joint male turned a quarter turn seats in the user's own CV joint socket", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(300);
  await editor.placeAt(BASEPLATE, ORIGIN);
  await editor.escape();
  const socket = await editor.importModel(`${USER_FILES}my-upright-cv-socket.mpd`);
  expect(socket.status, socket.text).toBe("placeable");
  await editor.clickAt(ORIGIN);
  await editor.escape();
  const placed = (await editor.poses()).find((pose) => pose.item === socket.item);
  if (!placed) throw new Error(`${socket.item} was not placed`);
  const male = await editor.importModel(`${USER_FILES}my-upright-cv-male.mpd`);
  expect(male.status, male.text).toBe("placeable");
  await editor.turnGhostTo(1);
  const [socketX, , socketZ] = await editor.frameShift(socket.item);
  const [maleX, , maleZ] = await editor.frameShift(male.item);
  const seat = { x: placed.x + socketX - maleX, z: placed.z + socketZ - maleZ };

  const { at, hover } = await aimAtSeat(page, editor, seat);
  expect({ accepted: hover.accepted, balls: ballJoints(hover), rot: hover.pose.rot }).toEqual({
    accepted: true,
    balls: 1,
    rot: 1,
  });
  await expect(page.locator(".placement-chip")).toContainText(/ball/i);
  await page.mouse.click(at.sx, at.sy);
  await editor.escape();
  const joined = (await editor.poses()).find((pose) => pose.item === male.item);
  expect(joined).toMatchObject({ x: seat.x, z: seat.z, rot: 1 });
});

test("a user's own ball arm and socket arm, drawn from LDraw's joint-8 primitives, join at their ball joint", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(300);
  await editor.placeAt(BASEPLATE, ORIGIN);
  await editor.escape();
  const ball = await editor.importModel(`${USER_FILES}my-own-ball-arm.mpd`);
  expect(ball.status, ball.text).toBe("placeable");
  await editor.clickAt(ORIGIN);
  await editor.escape();
  const seat = await seatOn(editor, ball.item);
  const socket = await editor.importModel(`${USER_FILES}my-own-socket-arm.mpd`);
  expect(socket.status, socket.text).toBe("placeable");

  const { at, hover } = await aimAtSeat(page, editor, seat);
  expect({ accepted: hover.accepted, balls: ballJoints(hover) }).toEqual({
    accepted: true,
    balls: 1,
  });
  await page.mouse.click(at.sx, at.sy);
  await editor.escape();
  const placed = (await editor.poses()).find((pose) => pose.item === socket.item);
  expect(placed).toMatchObject({ x: seat.x, z: seat.z, yPlates: 0 });
});

async function aimAtBall(page: Page, editor: EditorPage, near: LatticePoint) {
  for (let dx = -AIM_REACH * 3; dx <= AIM_REACH * 3; dx += AIM_STEP) {
    for (let dz = -AIM_REACH * 3; dz <= AIM_REACH * 3; dz += AIM_STEP) {
      const at = await editor.screenOf({ x: near.x + dx, z: near.z + dz });
      await page.mouse.move(at.sx, at.sy);
      const hover = await settledHover(editor, page);
      if (hover?.accepted && ballJoints(hover) > 0) return { at, hover };
    }
  }
  throw new Error(`the held model never joined the ball near ${near.x}, ${near.z}`);
}

test("a user's own grouped socket seats on the user's own grouped ball", async ({ page }) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(300);
  await editor.placeAt(BASEPLATE, ORIGIN);
  await editor.escape();
  const spindle = await editor.importModel(`${USER_FILES}my-grouped-ball.mpd`);
  expect(spindle.status, spindle.text).toBe("placeable");
  await editor.clickAt(ORIGIN);
  await editor.escape();
  const seat = await seatOn(editor, spindle.item);
  const socket = await editor.importModel(`${USER_FILES}my-grouped-socket.mpd`);
  expect(socket.status, socket.text).toBe("placeable");

  const { at, hover } = await aimAtBall(page, editor, seat);
  expect({ accepted: hover.accepted, balls: ballJoints(hover) }).toEqual({
    accepted: true,
    balls: 1,
  });
  await page.mouse.click(at.sx, at.sy);
  await editor.escape();
  const placed = (await editor.poses()).find((pose) => pose.item === socket.item);
  expect(placed).toMatchObject({ x: hover.pose.x, z: hover.pose.z });
});

test("a trailer tongue turned a quarter turn still seats on its ball joint", async ({ page }) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(300);
  await editor.placeAt(BASEPLATE, ORIGIN);
  await editor.escape();
  const hitch = await editor.importModel(`${USER_FILES}my-grouped-ball.mpd`);
  expect(hitch.status, hitch.text).toBe("placeable");
  await editor.clickAt(ORIGIN);
  await editor.escape();
  const seat = await seatOn(editor, hitch.item);
  const trailer = await editor.importModel(`${USER_FILES}my-grouped-socket.mpd`);
  expect(trailer.status, trailer.text).toBe("placeable");
  await editor.turnGhostTo(1);

  const { hover } = await aimAtBall(page, editor, seat);
  expect({ accepted: hover.accepted, balls: ballJoints(hover), rot: hover.pose.rot }).toEqual({
    accepted: true,
    balls: 1,
    rot: 1,
  });
});
