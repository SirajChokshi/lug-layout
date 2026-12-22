import { expect, test, type Page } from "@playwright/test";
import { EditorPage, type DumpedPlacementHover, type LatticePoint } from "./editor-page.ts";

const BASEPLATE = "ldraw:3811@2";
const ORIGIN: LatticePoint = { x: 0, z: 0 };
const USER_FILES = new URL("../../../packages/test-fixtures/user-files/", import.meta.url).pathname;
const SEATED_TRAILER: LatticePoint = { x: 80, z: 20 };

function ballJoints(hover: DumpedPlacementHover | null): number {
  return (hover?.mates ?? [])
    .filter((mate) => mate.kind.sections.some((section) => section.profile === "sphere"))
    .reduce((sum, mate) => sum + mate.joints, 0);
}

async function aimAtSeat(page: Page, editor: EditorPage, seat: LatticePoint) {
  for (let dx = -20; dx <= 20; dx += 20) {
    for (let dz = -20; dz <= 20; dz += 20) {
      const at = await editor.screenOf({ x: seat.x + dx, z: seat.z + dz });
      await page.mouse.move(at.sx, at.sy);
      await page.waitForTimeout(200);
      const hover = await editor.hoverPlacement();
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
  const trailer = await editor.importModel(`${USER_FILES}my-ball-trailer.ldr`);
  expect(trailer.status, trailer.text).toBe("placeable");

  const { at, hover } = await aimAtSeat(page, editor, SEATED_TRAILER);
  expect({ accepted: hover.accepted, balls: ballJoints(hover) }).toEqual({
    accepted: true,
    balls: 1,
  });
  await expect(page.locator(".placement-chip")).toContainText(/ball/i);
  await page.mouse.click(at.sx, at.sy);
  await editor.escape();
  const placed = (await editor.poses()).find((pose) => pose.item === trailer.item);
  expect(placed).toMatchObject({ x: SEATED_TRAILER.x, z: SEATED_TRAILER.z, yPlates: 0 });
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
  const socket = await editor.importModel(`${USER_FILES}my-own-socket-arm.mpd`);
  expect(socket.status, socket.text).toBe("placeable");

  const { at, hover } = await aimAtSeat(page, editor, SEATED_TRAILER);
  expect({ accepted: hover.accepted, balls: ballJoints(hover) }).toEqual({
    accepted: true,
    balls: 1,
  });
  await page.mouse.click(at.sx, at.sy);
  await editor.escape();
  const placed = (await editor.poses()).find((pose) => pose.item === socket.item);
  expect(placed).toMatchObject({ x: SEATED_TRAILER.x, z: SEATED_TRAILER.z, yPlates: 0 });
});
