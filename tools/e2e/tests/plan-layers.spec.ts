import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { EditorPage, STUD, TRACK_ITEM, type Box, type ScreenPoint } from "./editor-page.ts";

const COTTAGE = fileURLToPath(
  new URL("../../../packages/test-fixtures/user-models/cottage-on-baseplate.ldr", import.meta.url),
);
const STRAIGHT_LDU = 16 * STUD;
const TRACK_INSET_LDU = 6 * STUD;
const RULER_FROM_TRACK_LDU = 6 * STUD;
const RULER_PAST_TRACK_LDU = 14 * STUD;
const RULER_CLEAR_OF_TRACK_LDU = 5 * STUD;
const SCAN_LDU = 3 * STUD;
const ZOOM_IN = -500;
const SHOWS_LINE = 40;
const LOCOMOTIVE = "omr:10133-1";
const RUN_HALF_LDU = 48 * STUD;
const CLEAR_OF_THE_TRAIN_LDU = 30 * STUD;
const UNDER_THE_TRAIN_LDU = 12 * STUD;
const ZOOM_IN_ON_THE_TRAIN = -900;
const ACROSS_THE_LINE_PX = 2;
const COVERED_AT_LEAST_PX = 5;
const MOSTLY_SHOWN = 0.75;

type Rgb = readonly [number, number, number];

interface Shot {
  readonly at: (point: ScreenPoint) => Rgb;
}

function distance(a: Rgb, b: Rgb): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function redness([r, g, b]: Rgb): number {
  return r - Math.max(g, b);
}

async function shoot(page: Page): Promise<Shot> {
  const canvas = page.locator("canvas.scene");
  const box = await canvas.boundingBox();
  if (!box) throw new Error("the scene canvas isn't laid out");
  const png = await canvas.screenshot();
  const decoded = await page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const surface = document.createElement("canvas");
    surface.width = image.width;
    surface.height = image.height;
    const context = surface.getContext("2d");
    if (!context) throw new Error("no 2D context to read the shot");
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    let binary = "";
    for (let offset = 0; offset < data.length; offset += 32_768) {
      binary += String.fromCharCode(...data.subarray(offset, offset + 32_768));
    }
    return {
      width: image.width,
      height: image.height,
      rgba: btoa(binary),
    };
  }, png.toString("base64"));
  const rgba = Buffer.from(decoded.rgba, "base64");
  const scale = decoded.width / box.width;
  return {
    at: ({ sx, sy }) => {
      const x = Math.round((sx - box.x) * scale);
      const y = Math.round((sy - box.y) * scale);
      const i = (y * decoded.width + x) * 4;
      return [rgba[i] ?? 0, rgba[i + 1] ?? 0, rgba[i + 2] ?? 0];
    },
  };
}

function along(from: ScreenPoint, to: ScreenPoint): ReadonlyArray<ScreenPoint> {
  const steps = Math.max(Math.abs(to.sx - from.sx), Math.abs(to.sy - from.sy));
  return Array.from({ length: Math.ceil(steps) + 1 }, (_, i) => ({
    sx: from.sx + ((to.sx - from.sx) * i) / Math.max(steps, 1),
    sy: from.sy + ((to.sy - from.sy) * i) / Math.max(steps, 1),
  }));
}

async function chooseSelect(page: Page): Promise<void> {
  await page.getByRole("toolbar").getByRole("button", { name: "Select", exact: true }).click();
}

function bestOf<T>(items: ReadonlyArray<T>, score: (item: T) => number): T {
  const [first, ...rest] = items;
  if (first === undefined) throw new Error("nothing to choose from");
  return rest.reduce((best, item) => (score(item) > score(best) ? item : best), first);
}

test("in the 2D plan, track laid on a user's own model's plate shows over its glyph, the model's red issue outline stays over its selection, and a ruler stays drawn over the track", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const cottage = await editor.importModel(COTTAGE);
  expect(cottage.status, cottage.text).toBe("placeable");
  await editor.zoom(400);
  await editor.placeAt(cottage.item, { x: 0, z: 0 });
  await editor.escape();
  const [placed] = await editor.footprints();
  if (!placed) throw new Error("the cottage isn't in the plan");
  const plate: Box = placed.box;
  await editor.drawTable(
    { x: plate.minX + 8 * STUD, z: plate.minZ - 8 * STUD },
    { x: plate.maxX + 16 * STUD, z: plate.maxZ + 8 * STUD },
  );
  const trackZ = plate.maxZ - TRACK_INSET_LDU;
  const rulerX = plate.minX + TRACK_INSET_LDU + STRAIGHT_LDU / 2;
  await editor.press("t");
  await editor.dragTrack(
    { x: plate.minX + TRACK_INSET_LDU, z: trackZ },
    { x: plate.minX + TRACK_INSET_LDU + STRAIGHT_LDU, z: trackZ },
  );
  await chooseSelect(page);
  await page.getByRole("button", { name: "2D plan" }).click();
  const framed = { x: plate.minX + TRACK_INSET_LDU, z: trackZ };
  await editor.goTo(framed);
  await editor.zoomAt(framed, ZOOM_IN);
  await page.screenshot({ path: test.info().outputPath("plan-track-on-the-cottage.png") });

  const unselected = await shoot(page);
  const acrossTrack = along(
    await editor.screenOf({ x: rulerX - 2 * STUD, z: trackZ - STUD }),
    await editor.screenOf({ x: rulerX - 2 * STUD, z: trackZ + STUD }),
  );
  const [besideTrack] = acrossTrack;
  if (!besideTrack) throw new Error("no pixels across the track");
  const plateColour = unselected.at(besideTrack);
  const centreline = bestOf(acrossTrack, (point) => distance(unselected.at(point), plateColour));
  const trackColour = unselected.at(centreline);
  const trackStandsOut = distance(trackColour, plateColour);
  const edgeScan = along(
    await editor.screenOf({ x: plate.minX - SCAN_LDU, z: 0 }),
    await editor.screenOf({ x: plate.minX + SCAN_LDU, z: 0 }),
  );
  const outlined = bestOf(edgeScan, (point) => redness(unselected.at(point)));
  const issueRed = unselected.at(outlined);

  await editor.select({ x: rulerX, z: 0 });
  await page.screenshot({ path: test.info().outputPath("plan-selected-flagged-cottage.png") });
  const selected = await shoot(page);
  const stillRed = Math.min(
    ...[-1, 0, 1].map((dx) =>
      distance(selected.at({ ...outlined, sx: outlined.sx + dx }), issueRed),
    ),
  );

  await chooseSelect(page);
  await editor.press("Shift+U");
  await expect(editor.root).toHaveAttribute("data-mode", "ruler");
  await editor.dragFrom(
    { x: rulerX, z: trackZ - RULER_FROM_TRACK_LDU },
    { x: rulerX, z: trackZ + RULER_PAST_TRACK_LDU },
  );
  await chooseSelect(page);
  await page.screenshot({ path: test.info().outputPath("plan-ruler-over-track.png") });
  const ruled = await shoot(page);
  const rulerScan = along(
    await editor.screenOf({ x: rulerX - STUD, z: trackZ - RULER_CLEAR_OF_TRACK_LDU }),
    await editor.screenOf({ x: rulerX + STUD, z: trackZ - RULER_CLEAR_OF_TRACK_LDU }),
  );
  const onRuler = bestOf(rulerScan, (point) => distance(ruled.at(point), unselected.at(point)));
  const rulerColour = ruled.at(onRuler);
  const crossing = ruled.at({ sx: onRuler.sx, sy: centreline.sy });
  await writeFile(
    test.info().outputPath("pixels.json"),
    JSON.stringify(
      { plateColour, trackColour, issueRed, stillRed, rulerColour, crossing, trackStandsOut },
      null,
      2,
    ),
  );

  expect({
    trackShowsOverTheGlyph: trackStandsOut > SHOWS_LINE,
    issueOutlineFoundBeforeSelecting: redness(issueRed) > SHOWS_LINE,
    issueOutlineStillRedOnceSelected: stillRed < SHOWS_LINE,
    rulerOverTrackAtTheCrossing: distance(crossing, rulerColour) < distance(crossing, trackColour),
  }).toEqual({
    trackShowsOverTheGlyph: true,
    issueOutlineFoundBeforeSelecting: true,
    issueOutlineStillRedOnceSelected: true,
    rulerOverTrackAtTheCrossing: true,
  });
});

test("in the 2D plan, a train standing on a 9V run is drawn over the run's centre line wherever it covers it", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(700);
  await editor.choose(TRACK_ITEM);
  await editor.dragTrack({ x: -RUN_HALF_LDU, z: 0 }, { x: RUN_HALF_LDU, z: 0 });
  await editor.escape();
  await editor.placeAt(LOCOMOTIVE, { x: 0, z: 0 });
  await editor.escape();
  expect(await editor.trainsOnRails()).toBe(1);
  await chooseSelect(page);
  await page.getByRole("button", { name: "2D plan" }).click();
  const framed = { x: -(CLEAR_OF_THE_TRAIN_LDU - UNDER_THE_TRAIN_LDU) / 2, z: 0 };
  await editor.goTo(framed);
  await editor.zoomAt(framed, ZOOM_IN_ON_THE_TRAIN);
  await page.screenshot({ path: test.info().outputPath("plan-train-on-a-9v-run.png") });

  const withTrain = await shoot(page);
  const acrossTrack = along(
    await editor.screenOf({ x: -CLEAR_OF_THE_TRAIN_LDU, z: -STUD }),
    await editor.screenOf({ x: -CLEAR_OF_THE_TRAIN_LDU, z: STUD }),
  );
  const [beside] = acrossTrack;
  if (!beside) throw new Error("no pixels across the track");
  const ground = withTrain.at(beside);
  const centreline = bestOf(acrossTrack, (point) => distance(withTrain.at(point), ground));
  const lineColour = withTrain.at(centreline);
  const row = along(
    { sx: (await editor.screenOf({ x: -UNDER_THE_TRAIN_LDU, z: 0 })).sx, sy: centreline.sy },
    { sx: (await editor.screenOf({ x: UNDER_THE_TRAIN_LDU, z: 0 })).sx, sy: centreline.sy },
  );
  await editor.undo();
  expect(await editor.trainsOnRails()).toBe(0);
  const withoutTrain = await shoot(page);
  const trainAt = (point: ScreenPoint): boolean =>
    distance(withTrain.at(point), withoutTrain.at(point)) > SHOWS_LINE;
  const covered = row.filter(
    (point) =>
      trainAt({ ...point, sy: point.sy - ACROSS_THE_LINE_PX }) &&
      trainAt({ ...point, sy: point.sy + ACROSS_THE_LINE_PX }),
  );
  const trainShows = (point: ScreenPoint): boolean => {
    const above = withTrain.at({ ...point, sy: point.sy - ACROSS_THE_LINE_PX });
    const below = withTrain.at({ ...point, sy: point.sy + ACROSS_THE_LINE_PX });
    const train: Rgb = [
      (above[0] + below[0]) / 2,
      (above[1] + below[1]) / 2,
      (above[2] + below[2]) / 2,
    ];
    const here = withTrain.at(point);
    return distance(here, train) < distance(here, lineColour);
  };
  const trainOverTheLine =
    covered.filter((point) => trainShows(point)).length / Math.max(covered.length, 1);
  await writeFile(
    test.info().outputPath("train-pixels.json"),
    JSON.stringify({ ground, lineColour, covered: covered.length, trainOverTheLine }, null, 2),
  );

  expect({
    centrelineFoundClearOfTheTrain: distance(lineColour, ground) > SHOWS_LINE,
    trainCoversTheCentreline: covered.length >= COVERED_AT_LEAST_PX,
    centrelineUnderTheTrain: trainOverTheLine > MOSTLY_SHOWN,
  }).toEqual({
    centrelineFoundClearOfTheTrain: true,
    trainCoversTheCentreline: true,
    centrelineUnderTheTrain: true,
  });
});
