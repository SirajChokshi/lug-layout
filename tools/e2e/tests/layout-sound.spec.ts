import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import {
  EditorPage,
  TRACK_ITEM,
  chooseShellMode,
  serveLdrawLibrary,
  type LatticePoint,
} from "./editor-page.ts";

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

async function recordingPeak(page: Page, stop: boolean): Promise<number> {
  return page.evaluate(
    async ({ rate, finish }) => {
      const tap = (window as unknown as TappedWindow).soundTap;
      if (!tap) return 0;
      await new Promise<void>((done) => {
        if (finish) {
          tap.recorder.onstop = () => done();
          tap.recorder.stop();
        } else {
          tap.recorder.addEventListener("dataavailable", () => done(), { once: true });
          tap.recorder.requestData();
        }
      });
      const blob = new Blob(tap.chunks);
      if (!finish && blob.size === 0) return 0;
      const decoder = new OfflineAudioContext(1, 1, rate);
      const data = await blob.arrayBuffer();
      const audio = finish
        ? await decoder.decodeAudioData(data)
        : await decoder.decodeAudioData(data).catch(() => null);
      if (audio === null) return 0;
      let peak = 0;
      for (const sample of audio.getChannelData(0)) peak = Math.max(peak, Math.abs(sample));
      return peak;
    },
    { rate: DECODE_RATE, finish: stop },
  );
}

async function recordedPeak(page: Page): Promise<number> {
  await expect.poll(() => recordingPeak(page, false)).toBeGreaterThan(AUDIBLE);
  return recordingPeak(page, true);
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
  await serveLdrawLibrary(page.context());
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
  expect(await recordedPeak(page)).toBeGreaterThan(AUDIBLE);
});

const GREEN_BASEPLATE = "ldraw:3811@2";
const SHED_NAME = "custom-shed.ldr";
const PIN_MODULE_NAME = "custom-pin-module.ldr";
const FILL_FROM: LatticePoint = { x: 40, z: 40 };
const FILL_TO: LatticePoint = { x: 600, z: 600 };
const PIN_MODULE_AT: LatticePoint = { x: 3200, z: 0 };
const PIN_MODULE_BESIDE: LatticePoint = { x: 3200 + 660, z: 0 };
const PIN_OFFER = /Adds \d+ × .+ to join/u;

const SHED = [
  "0 Custom shed for the sound test",
  `0 Name: ${SHED_NAME}`,
  "0 Author: lug-layout e2e (generated at test time)",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 4 0 0 40 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 14 -20 -24 20 1 0 0 0 1 0 0 0 1 3003.dat",
  "",
].join("\n");

const PIN_MODULE = [
  "0 Custom module with empty Technic holes at two edges",
  `0 Name: ${PIN_MODULE_NAME}`,
  "0 Author: lug-layout e2e (generated at test time)",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 0 310 -24 -240 0 0 1 0 1 0 -1 0 0 3701.dat",
  "1 0 310 -24 240 0 0 1 0 1 0 -1 0 0 3701.dat",
  "1 0 -310 -24 -240 0 0 1 0 1 0 -1 0 0 3701.dat",
  "1 0 -310 -24 240 0 0 1 0 1 0 -1 0 0 3701.dat",
  "",
].join("\n");

async function dragFill(editor: EditorPage, shed: string): Promise<void> {
  const { page } = editor;
  const a = await editor.screenOf(FILL_FROM);
  const b = await editor.screenOf(FILL_TO);
  await page.mouse.move(a.sx, a.sy);
  await editor.hoverIn((await editor.placementModes()).mode);
  await page.mouse.down();
  for (let step = 1; step <= 8; step++) {
    const t = step / 8;
    await page.mouse.move(a.sx + (b.sx - a.sx) * t, a.sy + (b.sy - a.sy) * t);
  }
  await expect.poll(() => editor.toolHint()).toMatch(/Filling \d+ ×/u);
  await page.mouse.up();
  await expect
    .poll(async () => (await editor.poses()).filter((pose) => pose.item === shed).length)
    .toBeGreaterThan(1);
  await editor.saved();
}

async function holdPinModuleBeside(editor: EditorPage, item: string): Promise<void> {
  const { page } = editor;
  await editor.choose(item);
  const at = await editor.screenOf(PIN_MODULE_BESIDE);
  await page.mouse.move(at.sx, at.sy);
  await expect.poll(() => editor.toolHint(), { timeout: 60_000 }).toMatch(PIN_OFFER);
}

async function dropPinModule(editor: EditorPage, module: string): Promise<void> {
  const { page } = editor;
  const at = await editor.screenOf(PIN_MODULE_BESIDE);
  await expect.poll(() => editor.toolHint(), { timeout: 60_000 }).toMatch(PIN_OFFER);
  await editor.hoverIn("assist");
  await page.mouse.click(at.sx, at.sy);
  await expect
    .poll(async () => (await editor.poses()).filter((pose) => pose.item === module).length)
    .toBe(2);
  await editor.saved();
}

test("a fill of custom sheds onto a baseplate clicks once with sound on and stays quiet with sound off", async ({
  page,
}) => {
  await listenToOutput(page);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const sound = page.locator('[data-action="toggle-sound"]');
  await editor.goTo({ x: 320, z: 320 });
  await editor.zoom(400);
  await editor.placeAt(GREEN_BASEPLATE, { x: 320, z: 320 });
  await editor.escape();
  const shed = await imported(editor, SHED_NAME, SHED);
  await editor.choose(shed);
  await editor.press("Shift+G");
  await editor.press("Shift+G");

  await dragFill(editor, shed);
  const filled = (await editor.poses()).filter((pose) => pose.item === shed);
  expect(filled.length).toBeGreaterThan(1);
  await expect(sound).toHaveAttribute("data-join-sounds", "0");
  expect(await page.evaluate(() => (window as unknown as TappedWindow).soundTap)).toBeNull();

  await editor.undo();
  await expect
    .poll(async () => (await editor.poses()).filter((pose) => pose.item === shed).length)
    .toBe(0);
  await sound.click();
  await expect(sound).toHaveAttribute("aria-pressed", "true");
  await dragFill(editor, shed);
  expect((await editor.poses()).filter((pose) => pose.item === shed)).toEqual(filled);
  await expect(sound).toHaveAttribute("data-join-sounds", "1");
  expect(await recordedPeak(page)).toBeGreaterThan(AUDIBLE);
});

test("a custom module joined to its copy only by pins clicks with sound on and stays quiet with sound off", async ({
  page,
}) => {
  await listenToOutput(page);
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const sound = page.locator('[data-action="toggle-sound"]');
  const module = await imported(editor, PIN_MODULE_NAME, PIN_MODULE);
  await editor.goTo({ x: PIN_MODULE_AT.x + 320, z: PIN_MODULE_AT.z });
  await editor.zoom(500);
  await editor.placeAt(module, PIN_MODULE_AT);
  await editor.escape();

  await holdPinModuleBeside(editor, module);
  const held = (await editor.hoverIn("assist")).placement;
  expect(held?.joints).toBe(0);
  expect(held?.bridges.some((bridge) => bridge.pin !== null)).toBe(true);
  await dropPinModule(editor, module);
  await expect(sound).toHaveAttribute("data-join-sounds", "0");
  expect(await page.evaluate(() => (window as unknown as TappedWindow).soundTap)).toBeNull();

  await editor.escape();
  await editor.undo();
  await expect
    .poll(async () => (await editor.poses()).filter((pose) => pose.item === module).length)
    .toBe(1);
  await sound.click();
  await expect(sound).toHaveAttribute("aria-pressed", "true");
  await holdPinModuleBeside(editor, module);
  await dropPinModule(editor, module);
  await expect(sound).toHaveAttribute("data-join-sounds", "1");
  expect(await recordedPeak(page)).toBeGreaterThan(AUDIBLE);
});

interface InterruptedWindow {
  soundContexts: AudioContext[];
  soundResumes: number;
}

test("after the browser interrupts audio, the next join resumes the same audio context", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const watched = window as unknown as InterruptedWindow;
    watched.soundContexts = [];
    watched.soundResumes = 0;
    const RealContext = window.AudioContext;
    window.AudioContext = class extends RealContext {
      constructor(options?: AudioContextOptions) {
        super(options);
        watched.soundContexts.push(this);
      }
    };
  });
  const editor = await EditorPage.open(page);
  await editor.serveLdrawLibrary();
  const base = await imported(editor, BASE_NAME, customModel(BASE_NAME, "3031", 2));
  const brick = await imported(editor, BRICK_NAME, customModel(BRICK_NAME, "3003", 4));
  const sound = page.locator('[data-action="toggle-sound"]');
  await editor.placeAt(base, { x: 0, z: 0 });
  await sound.click();
  await editor.placeAt(brick, { x: 0, z: 0 });
  await expect(sound).toHaveAttribute("data-join-sounds", "1");
  await editor.undo();

  await page.evaluate(async () => {
    const watched = window as unknown as InterruptedWindow;
    const context = watched.soundContexts[0];
    if (!context) throw new Error("no audio context was made");
    await context.suspend();
    const resume = context.resume.bind(context);
    let interrupted = true;
    Object.defineProperty(context, "state", {
      configurable: true,
      get: () => (interrupted ? "interrupted" : "running"),
    });
    context.resume = async () => {
      watched.soundResumes += 1;
      interrupted = false;
      return resume();
    };
  });

  await editor.placeAt(brick, { x: 0, z: 0 });
  await expect(sound).toHaveAttribute("data-join-sounds", "2");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const watched = window as unknown as InterruptedWindow;
        return {
          contexts: watched.soundContexts.length,
          resumed: watched.soundResumes > 0,
          state: watched.soundContexts[0]?.state,
        };
      }),
    )
    .toEqual({ contexts: 1, resumed: true, state: "running" });
});
