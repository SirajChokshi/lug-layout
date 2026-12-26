import { readFile, writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { EditorPage, editStateText } from "./editor-page.ts";

const MY_OVAL = new URL(
  "../../../packages/import/test-data/my-metal-railed-oval.mpd",
  import.meta.url,
);
const MY_TRAIN = new URL("../../../packages/import/test-data/my-log-train.ldr", import.meta.url);
const MY_ARTICULATED = new URL(
  "../../../packages/import/test-data/my-articulated-turntable-train.ldr",
  import.meta.url,
);
const STRAIGHT_LDU = 320;
const ADDED_STRAIGHTS = 3;
const LOOP_TRAINS = [
  "1 16 320 -15.920982780263 0 1 0 0 0 1 0 0 0 1 my-log-train.ldr",
  "1 16 -640 -15.920982780263 -1600 -1 0 0 0 1 0 0 0 -1 my-log-train.ldr",
  "1 16 320 0 1200 1 0 0 0 1 0 0 0 1 my-log-train.ldr",
];
const SECOND_CAR_FROM = -320;
const MAGNET_CLOSE_LDU = 100;
const PLACED_AT = { x: 0, z: 0 };
const UNTOUCHED_AT = { x: 0, z: 4000 };
const ZOOMED_OUT = 900;
const THROTTLE_PRESSES = 4;
const RUN_DEADLINE_MS = 30_000;
const SAMPLE_MS = 200;
const TRAINS_ON_THE_LOOP = 2;
const CARS_PER_TRAIN = 2;
const SEATED_9V = -15.920982780263;
const SEATED_PLASTIC = -15.964165688771953;
const PLASTIC_Z = 480;
const ARTICULATED_Z = -2080;
const ARTICULATED_CARS = 3;
const CLEARANCE_DEADLINE_MS = 60_000;

interface ModelTrainsDump {
  readonly trainClearance: {
    readonly state: string;
    readonly checking: boolean;
    readonly blocked: ReadonlyArray<{ readonly model: string }>;
  };
  readonly world: { readonly away: { readonly parts: number; readonly studs: number } };
}

async function dump(page: Page): Promise<ModelTrainsDump> {
  return JSON.parse(await editStateText(page)) as ModelTrainsDump;
}

function longerOval(oval: string): string {
  const shift = STRAIGHT_LDU * ADDED_STRAIGHTS;
  const lines = oval
    .replaceAll("my-metal-railed-oval.mpd", "my-loop-and-log-trains.mpd")
    .split("\n");
  lines.splice(1, 0, "0 !BRR FRAME ORIGIN");
  const end = lines.indexOf("0 NOFILE");
  const body = lines.slice(0, end).map((line) => {
    const fields = line.split(" ");
    if (fields[0] !== "1" || Number(fields[2]) >= 0) return line;
    fields[2] = String(Number(fields[2]) - shift);
    return fields.join(" ");
  });
  const added: string[] = [];
  for (let k = 1; k <= ADDED_STRAIGHTS; k++) {
    const x = 160 - STRAIGHT_LDU * k;
    added.push(`1 16 ${x} 0 0 1 0 0 0 1 0 0 0 1 my-metal-straight.dat`);
    added.push(`1 16 ${x} 0 -1600 -1 0 0 0 1 0 0 0 -1 my-metal-straight.dat`);
  }
  const plastic = [-2, -1, 0, 1, 2, 3].map(
    (k) => `1 16 ${160 + STRAIGHT_LDU * k} 0 ${PLASTIC_Z} 1 0 0 0 1 0 0 0 1 53401.dat`,
  );
  const articulatedLine = [-4, -3, -2, -1, 0, 1, 2, 3, 4].map(
    (k) =>
      `1 16 ${160 + STRAIGHT_LDU * k} 0 ${ARTICULATED_Z} 1 0 0 0 1 0 0 0 1 my-metal-straight.dat`,
  );
  const extraTrains = [
    `1 16 480 ${SEATED_PLASTIC} ${PLASTIC_Z} 1 0 0 0 1 0 0 0 1 my-log-train.ldr`,
    `1 16 160 ${SEATED_9V} ${ARTICULATED_Z} 1 0 0 0 1 0 0 0 1 my-articulated-turntable-train.ldr`,
  ];
  return [
    ...body,
    ...added,
    ...plastic,
    ...articulatedLine,
    ...LOOP_TRAINS,
    ...extraTrains,
    ...lines.slice(end),
  ].join("\n");
}

async function writeMyLoop(path: string): Promise<void> {
  const oval = longerOval(await readFile(MY_OVAL, "utf8"));
  const train = (await readFile(MY_TRAIN, "utf8"))
    .split("\n")
    .map((line) => {
      const fields = line.split(" ");
      if (fields[0] !== "1") return line;
      if (Number(fields[2]) < SECOND_CAR_FROM) {
        fields[2] = String(Number(fields[2]) + MAGNET_CLOSE_LDU);
      }
      return fields.join(" ");
    })
    .join("\n");
  const articulated = await readFile(MY_ARTICULATED, "utf8");
  await writeFile(
    path,
    `${oval.trimEnd()}\n0 FILE my-log-train.ldr\n${train.trimEnd()}\n0 NOFILE\n0 FILE my-articulated-turntable-train.ldr\n${articulated.trimEnd()}\n0 NOFILE\n`,
  );
}

async function writeUntouchedLoop(path: string): Promise<void> {
  const oval = (await readFile(MY_OVAL, "utf8"))
    .replaceAll("my-metal-railed-oval.mpd", "my-untouched-loop.mpd")
    .split("\n");
  const end = oval.indexOf("0 NOFILE");
  oval.splice(end, 0, "1 16 320 -16 0 1 0 0 0 1 0 0 0 1 my-log-train.ldr");
  const train = await readFile(MY_TRAIN, "utf8");
  await writeFile(
    path,
    `${oval.join("\n").trimEnd()}\n0 FILE my-log-train.ldr\n${train.trimEnd()}\n0 NOFILE\n`,
  );
}

test("a builder's own trains standing on the builder's own loop inside one imported model run from where they stand in Play, on two rail systems and across a shared bogie, while a train beside the loop stays put", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(ZOOMED_OUT);
  const file = test.info().outputPath("my-loop-and-log-trains.mpd");
  await writeMyLoop(file);
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.placeAt(imported.item, PLACED_AT);
  await editor.escape();
  const untouchedFile = test.info().outputPath("my-untouched-loop.mpd");
  await writeUntouchedLoop(untouchedFile);
  const untouched = await editor.importModel(untouchedFile);
  expect(untouched.status, untouched.text).toBe("placeable");
  await editor.placeAt(untouched.item, UNTOUCHED_AT);
  await editor.escape();

  await expect
    .poll(
      async () => {
        const { trainClearance } = await dump(page);
        return trainClearance.state !== "building" && !trainClearance.checking;
      },
      { timeout: CLEARANCE_DEADLINE_MS },
    )
    .toBe(true);
  expect((await dump(page)).trainClearance.blocked).toEqual([]);
  expect((await dump(page)).world.away).toEqual({ parts: 0, studs: 0 });

  await editor.startPlay();
  await expect.poll(() => editor.trainsOnRails()).toBe(TRAINS_ON_THE_LOOP + 2);
  await expect
    .poll(async () => {
      const { away } = (await dump(page)).world;
      return away.parts > 0 && away.studs > 0;
    })
    .toBe(true);
  expect(await editor.playState()).toMatchObject({
    status: "running",
    bogiesOff: 0,
    derailSpeed: 0,
  });
  const cab = page.locator("section.play-panel");
  await cab.locator('[data-camera="free"]').click();
  await page.locator('[data-action="fit-all"]').click();
  await editor.restingView();
  const listed = page.locator(".play-train-list button");
  await expect(listed).toHaveCount(TRAINS_ON_THE_LOOP + 2);
  const texts = await listed.allInnerTexts();
  expect(texts.filter((text) => text.includes(`+ ${CARS_PER_TRAIN - 1}`))).toHaveLength(
    TRAINS_ON_THE_LOOP + 1,
  );
  expect(texts.filter((text) => text.includes(`+ ${ARTICULATED_CARS - 1}`))).toHaveLength(1);
  await expect(page.locator('[aria-label="Models that won\'t run"] li')).toContainText(
    "my-untouched-loop.mpd",
  );
  const standing = await editor.playState();
  for (let press = 0; press < THROTTLE_PRESSES; press++) await editor.press("]");
  await expect
    .poll(async () => (await editor.playState()).xLdu, {
      timeout: RUN_DEADLINE_MS,
      intervals: [SAMPLE_MS],
    })
    .not.toBe(standing.xLdu);
  await page.screenshot({ path: test.info().outputPath("model-trains.png") });
  await editor.press("Shift+P");
});

const MY_MOTOR_CAR = new URL(
  "../../../packages/import/test-data/my-9v-motor-car.mpd",
  import.meta.url,
);
const SEATED_MOTOR_CAR_ON_9V = "-78.372990932477336";
const PAST_A_JOINT_LDU = 120;

async function writeMotorCarOnMyStraights(path: string): Promise<void> {
  const car = (await readFile(MY_MOTOR_CAR, "utf8")).trimEnd();
  const straights = [
    "0 FILE my-9v-straights-and-motor-car.mpd",
    "0 My four 9V straights with my motor car standing across the joint in their middle",
    "0 Name: my-9v-straights-and-motor-car.mpd",
    "0 Author: lug-layout e2e",
    ...[-480, -160, 160, 480].map((z) => `1 0 0 0 ${z} 0 0 1 0 1 0 -1 0 0 74746.dat`),
    `1 16 0 ${SEATED_MOTOR_CAR_ON_9V} 0 1 0 0 0 1 0 0 0 1 my-9v-motor-car.ldr`,
    "0 NOFILE",
  ];
  await writeFile(path, `${straights.join("\n")}\n${car}\n`);
}

test("a builder's own car on a 9V motor with rounded treads, standing across a joint of the builder's own 9V straights inside the builder's own model, rides those straights in Play and runs on across the joint", async ({
  page,
}) => {
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  await editor.zoom(500);
  const file = test.info().outputPath("my-9v-straights-and-motor-car.mpd");
  await writeMotorCarOnMyStraights(file);
  const imported = await editor.importModel(file);
  expect(imported.status, imported.text).toBe("placeable");
  await editor.placeAt(imported.item, PLACED_AT);
  await editor.escape();

  await editor.startPlay();
  await expect.poll(() => editor.trainsOnRails()).toBe(1);
  expect(await editor.playState()).toMatchObject({ status: "running", bogiesOff: 0 });
  const standing = await editor.playState();
  for (let press = 0; press < THROTTLE_PRESSES; press++) await editor.press("]");
  await expect
    .poll(async () => Math.abs((await editor.playState()).zLdu - standing.zLdu), {
      timeout: RUN_DEADLINE_MS,
      intervals: [SAMPLE_MS],
    })
    .toBeGreaterThan(PAST_A_JOINT_LDU);
  expect(await editor.playState()).toMatchObject({ bogiesOff: 0, derailSpeed: 0 });
  await page.screenshot({ path: test.info().outputPath("rounded-treads-carried.png") });
});
