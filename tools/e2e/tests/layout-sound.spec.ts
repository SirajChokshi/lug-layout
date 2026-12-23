import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { EditorPage, TRACK_ITEM, chooseShellMode, type LatticePoint } from "./editor-page.ts";

const BASE_NAME = "custom-base.ldr";
const BRICK_NAME = "custom-brick.ldr";
const LOOSE: LatticePoint = { x: 800, z: 0 };
const AUDIBLE = 0.01;
const RECORD_SLICE_MS = 50;
const DECODE_RATE = 44_100;

interface SoundTap {
  readonly recorder: MediaRecorder;
  readonly chunks: Blob[];
}

interface TappedWindow {
  soundTap: SoundTap | null;
}

function customModel(name: string, part: string, color: number): string {
  return [
    `0 Custom model built for the sound test`,
    `0 Name: ${name}`,
    "0 Author: lug-layout e2e (generated at test time)",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    `1 ${color} 0 0 0 1 0 0 0 1 0 0 0 1 ${part}.dat`,
    "",
  ].join("\n");
}

async function imported(editor: EditorPage, name: string, text: string): Promise<string> {
  const file = test.info().outputPath(name);
  await writeFile(file, text);
  const outcome = await editor.importModel(file);
  expect(outcome.status, outcome.text).toBe("placeable");
  return outcome.item;
}

async function listenToOutput(page: Page): Promise<void> {
  await page.addInitScript(
    ({ slice }) => {
      const tapped = window as unknown as TappedWindow;
      tapped.soundTap = null;
      const RealContext = window.AudioContext;
      window.AudioContext = class extends RealContext {
        private readonly tap: MediaStreamAudioDestinationNode;

        constructor(options?: AudioContextOptions) {
          super(options);
          this.tap = this.createMediaStreamDestination();
          const chunks: Blob[] = [];
          const recorder = new MediaRecorder(this.tap.stream);
          recorder.ondataavailable = (event) => chunks.push(event.data);
          recorder.start(slice);
          tapped.soundTap = { recorder, chunks };
        }

        override get destination(): AudioDestinationNode {
          return this.tap as unknown as AudioDestinationNode;
        }
      };
    },
    { slice: RECORD_SLICE_MS },
  );
}

async function recordedPeak(page: Page): Promise<number> {
  return page.evaluate(async (rate) => {
    const tap = (window as unknown as TappedWindow).soundTap;
    if (!tap) return 0;
    await new Promise<void>((done) => {
      tap.recorder.onstop = () => done();
      tap.recorder.stop();
    });
    const audio = await new OfflineAudioContext(1, 1, rate).decodeAudioData(
      await new Blob(tap.chunks).arrayBuffer(),
    );
    let peak = 0;
    for (const sample of audio.getChannelData(0)) peak = Math.max(peak, Math.abs(sample));
    return peak;
  }, DECODE_RATE);
}

test("sound is off until the builder turns it on, then a custom brick joining a custom base plays a click and a loose brick on the table stays quiet", async ({
  page,
}) => {
  await listenToOutput(page);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const base = await imported(editor, BASE_NAME, customModel(BASE_NAME, "3031", 2));
  const brick = await imported(editor, BRICK_NAME, customModel(BRICK_NAME, "3003", 4));
  const sound = page.locator('[data-action="toggle-sound"]');
  await expect(sound).toHaveAttribute("aria-pressed", "false");

  await editor.placeAt(base, { x: 0, z: 0 });
  await editor.placeAt(brick, { x: 0, z: 0 });
  await expect(sound).toHaveAttribute("data-join-sounds", "0");
  expect(await page.evaluate(() => (window as unknown as TappedWindow).soundTap)).toBeNull();

  await sound.click();
  await expect(sound).toHaveAttribute("aria-pressed", "true");
  await editor.undo();
  await editor.placeAt(brick, { x: 0, z: 0 });
  await expect(sound).toHaveAttribute("data-join-sounds", "1");

  await editor.placeAt(brick, LOOSE);
  await expect(sound).toHaveAttribute("data-join-sounds", "1");
  expect(await recordedPeak(page)).toBeGreaterThan(AUDIBLE);

  await editor.reload();
  await expect(sound).toHaveAttribute("aria-pressed", "true");
});

test("laying a run of track that joins its pieces plays a click once sound is on", async ({
  page,
}) => {
  await listenToOutput(page);
  const editor = await EditorPage.open(page);
  const sound = page.locator('[data-action="toggle-sound"]');
  await sound.click();
  await editor.choose(TRACK_ITEM);
  const run = await editor.dragTrack({ x: -640, z: 0 }, { x: 640, z: 0 });
  expect(run.joins).toBeGreaterThan(0);
  await expect(sound).toHaveAttribute("data-join-sounds", "1");
  expect(await recordedPeak(page)).toBeGreaterThan(AUDIBLE);
});

test("a running train is heard once sound is on", async ({ page }) => {
  await listenToOutput(page);
  await page.goto("/?api=webgl2&state=1");
  await expect(page.locator(".editor")).toHaveAttribute("data-status", "ready", {
    timeout: 150_000,
  });
  await page.locator('.welcome [data-starter="train-loop"]').click();
  await expect(page.locator(".welcome")).toHaveCount(0, { timeout: 150_000 });
  const sound = page.locator('[data-action="toggle-sound"]');
  await sound.click();
  await chooseShellMode(page, "play");
  const cab = page.locator("section.play-panel");
  await expect(cab).toHaveAttribute("data-play-status", "running");
  for (let press = 0; press < 4; press++) await page.keyboard.press("]");
  await expect.poll(async () => Number(await cab.getAttribute("data-speed"))).toBeGreaterThan(0);
  await expect(sound).toHaveAttribute("data-train-sounds", "1");
  await page.waitForTimeout(500);
  expect(await recordedPeak(page)).toBeGreaterThan(AUDIBLE);
});
