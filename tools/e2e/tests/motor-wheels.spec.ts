import { expect, test } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { EditorPage, TRACK_ITEM } from "./editor-page.ts";

const MY_MOTOR_CAR = fileURLToPath(
  new URL("../../../packages/import/test-data/my-9v-motor-car.mpd", import.meta.url),
);
const ON_THE_TRACK = { x: 0, z: 0 };

test("my car built on a 9V motor is set on the rails of 9V track and runs there", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(500);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -320, z: 0 }, { x: 320, z: 0 });
  await editor.escape();

  const imported = await editor.importModel(MY_MOTOR_CAR);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.placeAt(imported.item, ON_THE_TRACK);
  await editor.escape();

  expect(await editor.trainsOnRails()).toBe(1);
  await editor.startPlay();
  expect(await editor.playState()).toMatchObject({ status: "running", bogiesOff: 0 });
});
