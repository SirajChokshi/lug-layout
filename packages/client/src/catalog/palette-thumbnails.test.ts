import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ImportCancelled } from "../import/import-cancelled.ts";
import { PaletteThumbnails } from "./palette-thumbnails.ts";
import type { ItemThumbnail } from "./thumbnail-scene.ts";
import type { IThumbnailRenderer } from "./worker-thumbnails.ts";

const WALL = "my-wall.ldr";
const GATE = "my-gate.ldr";
const SHED = "my-shed.ldr";
const SHOWN_AFTER_EACH_REMOUNT = ["my-depot.ldr", "my-signal-box.ldr", "my-water-tower.ldr"];
const WORKER_CRASH = "the import worker crashed: out of memory";

type DrawingFailure = (item: string, drawing: number) => Error | null;

class FailingRenderer implements IThumbnailRenderer {
  drawings = 0;

  constructor(
    private readonly items: ReadonlyMap<ItemThumbnail, string>,
    private readonly failure: DrawingFailure,
  ) {}

  async renderThumbnail(thumbnail: ItemThumbnail): Promise<string> {
    this.drawings++;
    const item = this.items.get(thumbnail) ?? "";
    const failed = this.failure(item, this.drawings);
    if (failed !== null) throw failed;
    return `thumbnail of ${item}`;
  }
}

function paletteOf(items: ReadonlyArray<string>, failure: DrawingFailure) {
  const sources = new Map(
    items.map((item) => [item, { scene: {} as ItemThumbnail["scene"], colors: [] }]),
  );
  const renderer = new FailingRenderer(
    new Map([...sources].map(([item, source]) => [source, item])),
    failure,
  );
  const thumbnails = new PaletteThumbnails(
    {
      itemThumbnail: async (item) => sources.get(item) ?? null,
      instancesThumbnail: () => Promise.reject(new Error("these items are models, not track")),
    },
    renderer,
    { itemInstances: () => null },
  );
  return { thumbnails, renderer };
}

function settled(): Promise<void> {
  return new Promise((settle) => setTimeout(settle, 0));
}

const unhandled: string[] = [];
const noteUnhandled = (reason: unknown): void => {
  unhandled.push(String(reason));
};

beforeEach(() => {
  unhandled.length = 0;
  process.on("unhandledRejection", noteUnhandled);
  vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => {
    draw(0);
    return 0;
  });
});

afterEach(() => {
  process.off("unhandledRejection", noteUnhandled);
  vi.unstubAllGlobals();
});

it("draws the rest of the palette when a thumbnail is cancelled with an import, draws the cancelled one when it's asked for again, and leaves no rejection unhandled", async () => {
  const { thumbnails } = paletteOf([WALL, GATE, SHED], (_item, drawing) =>
    drawing === 1 ? new ImportCancelled() : null,
  );
  for (const item of [WALL, GATE, SHED]) thumbnails.request(item);
  await vi.waitFor(() => expect(thumbnails.snapshot().urls.size).toBe(2));
  const afterCancel = Object.fromEntries(thumbnails.snapshot().urls);

  thumbnails.request(WALL);
  await vi.waitFor(() => expect(thumbnails.snapshot().urls.size).toBe(3));
  await settled();

  expect({
    afterCancel,
    asked: Object.fromEntries(thumbnails.snapshot().urls),
    failed: [...thumbnails.snapshot().failed],
    unhandled,
  }).toEqual({
    afterCancel: { [GATE]: `thumbnail of ${GATE}`, [SHED]: `thumbnail of ${SHED}` },
    asked: {
      [WALL]: `thumbnail of ${WALL}`,
      [GATE]: `thumbnail of ${GATE}`,
      [SHED]: `thumbnail of ${SHED}`,
    },
    failed: [],
    unhandled: [],
  });
});

it("marks a thumbnail whose drawing crashes the import worker as not drawn, draws the rest of the palette, tries it once more on the next request, and after a second failure keeps it not drawn without asking again, so a model whose preview crashes the worker can't crash it at every remount", async () => {
  const { thumbnails, renderer } = paletteOf(
    [WALL, GATE, SHED, ...SHOWN_AFTER_EACH_REMOUNT],
    (item) => (item === WALL ? new Error(WORKER_CRASH) : null),
  );
  for (const item of [WALL, GATE, SHED]) thumbnails.request(item);
  await vi.waitFor(() => expect(thumbnails.snapshot().urls.size).toBe(2));
  const failedFirst = [...thumbnails.snapshot().failed];
  const drawingsAfterRemount: number[] = [];

  for (const shownAfter of SHOWN_AFTER_EACH_REMOUNT) {
    thumbnails.request(WALL);
    thumbnails.request(shownAfter);
    await vi.waitFor(() => expect(thumbnails.snapshot().urls.has(shownAfter)).toBe(true));
    drawingsAfterRemount.push(renderer.drawings);
  }
  await settled();

  expect({
    failedFirst,
    drawn: [...thumbnails.snapshot().urls.keys()],
    failed: [...thumbnails.snapshot().failed],
    drawingsAfterRemount,
    unhandled,
  }).toEqual({
    failedFirst: [WALL],
    drawn: [GATE, SHED, ...SHOWN_AFTER_EACH_REMOUNT],
    failed: [WALL],
    drawingsAfterRemount: [5, 6, 7],
    unhandled: [],
  });
});

it("draws a thumbnail whose first drawing crashed the import worker when it's asked for again, and no longer marks it not drawn", async () => {
  const { thumbnails, renderer } = paletteOf([WALL, GATE], (item, drawing) =>
    item === WALL && drawing === 1 ? new Error(WORKER_CRASH) : null,
  );
  for (const item of [WALL, GATE]) thumbnails.request(item);
  await vi.waitFor(() => expect(thumbnails.snapshot().urls.has(GATE)).toBe(true));
  const failedFirst = [...thumbnails.snapshot().failed];

  thumbnails.request(WALL);
  await vi.waitFor(() => expect(thumbnails.snapshot().urls.has(WALL)).toBe(true));
  thumbnails.request(WALL);
  await settled();

  expect({
    failedFirst,
    drawn: Object.fromEntries(thumbnails.snapshot().urls),
    failed: [...thumbnails.snapshot().failed],
    drawings: renderer.drawings,
    unhandled,
  }).toEqual({
    failedFirst: [WALL],
    drawn: { [GATE]: `thumbnail of ${GATE}`, [WALL]: `thumbnail of ${WALL}` },
    failed: [],
    drawings: 3,
    unhandled: [],
  });
});

it("draws only the rows still showing when their turn comes, and draws a row that left once it shows again", async () => {
  const { thumbnails, renderer } = paletteOf([WALL, GATE, SHED], () => null);
  thumbnails.request(WALL)();
  thumbnails.request(GATE)();
  thumbnails.request(GATE);
  thumbnails.request(SHED);
  await vi.waitFor(() => expect(thumbnails.snapshot().urls.has(SHED)).toBe(true));
  await settled();
  const whileAway = [...thumbnails.snapshot().urls.keys()];
  const drawingsWhileAway = renderer.drawings;

  thumbnails.request(WALL);
  await vi.waitFor(() => expect(thumbnails.snapshot().urls.has(WALL)).toBe(true));

  expect({ whileAway, drawingsWhileAway, drawings: renderer.drawings }).toEqual({
    whileAway: [GATE, SHED],
    drawingsWhileAway: 2,
    drawings: 3,
  });
});

it("draws while the pointer keeps moving", async () => {
  vi.stubGlobal("addEventListener", (_type: string, moved: () => void) => {
    moved();
    setInterval(moved, 50).unref();
  });
  const { thumbnails } = paletteOf([WALL], () => null);
  thumbnails.request(WALL);

  await vi.waitFor(() => expect(thumbnails.snapshot().urls.has(WALL)).toBe(true), {
    timeout: 500,
  });
});

it("draws a hotbar slot's picture before library rows still waiting, also when the library asked for it first, and leaves the rest in their order", async () => {
  const waiting: Array<() => void> = [];
  vi.stubGlobal("requestIdleCallback", (draw: () => void) => {
    waiting.push(draw);
    return waiting.length;
  });
  const [depot = ""] = SHOWN_AFTER_EACH_REMOUNT;
  const { thumbnails, renderer } = paletteOf([WALL, GATE, SHED, depot], () => null);
  thumbnails.request(WALL);
  thumbnails.request(GATE);
  thumbnails.request(SHED);
  await settled();
  waiting.shift()?.();
  await settled();
  const whileWaiting = [...thumbnails.snapshot().urls.keys()];

  thumbnails.request(SHED, true);
  thumbnails.request(depot, true);
  await settled();
  while (waiting.length > 0) {
    waiting.shift()?.();
    await settled();
  }

  expect({
    whileWaiting,
    drawn: [...thumbnails.snapshot().urls.keys()],
    drawings: renderer.drawings,
  }).toEqual({
    whileWaiting: [WALL],
    drawn: [WALL, SHED, depot, GATE],
    drawings: 4,
  });
});
