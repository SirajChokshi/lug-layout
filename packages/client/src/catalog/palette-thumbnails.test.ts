import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ImportCancelled } from "../import/import-cancelled.ts";
import { PaletteThumbnails } from "./palette-thumbnails.ts";
import type { ItemThumbnail } from "./thumbnail-scene.ts";
import type { IThumbnailRenderer } from "./worker-thumbnails.ts";

const WALL = "my-wall.ldr";
const GATE = "my-gate.ldr";
const SHED = "my-shed.ldr";

class FirstDrawingCancelled implements IThumbnailRenderer {
  private drawings = 0;

  constructor(private readonly items: ReadonlyMap<ItemThumbnail, string>) {}

  async renderThumbnail(thumbnail: ItemThumbnail): Promise<string> {
    this.drawings++;
    if (this.drawings === 1) throw new ImportCancelled();
    return `thumbnail of ${this.items.get(thumbnail)}`;
  }
}

function paletteOf(items: ReadonlyArray<string>): PaletteThumbnails {
  const sources = new Map(
    items.map((item) => [item, { scene: {} as ItemThumbnail["scene"], colors: [] }]),
  );
  const itemOf = new Map([...sources].map(([item, source]) => [source, item]));
  return new PaletteThumbnails(
    { itemThumbnail: async (item) => sources.get(item) ?? null },
    new FirstDrawingCancelled(itemOf),
  );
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
  const thumbnails = paletteOf([WALL, GATE, SHED]);
  for (const item of [WALL, GATE, SHED]) thumbnails.request(item);
  await vi.waitFor(() => expect(thumbnails.snapshot().size).toBe(2));
  const afterCancel = Object.fromEntries(thumbnails.snapshot());

  thumbnails.request(WALL);
  await vi.waitFor(() => expect(thumbnails.snapshot().size).toBe(3));
  await new Promise((settle) => setTimeout(settle, 0));

  expect({ afterCancel, asked: Object.fromEntries(thumbnails.snapshot()), unhandled }).toEqual({
    afterCancel: { [GATE]: `thumbnail of ${GATE}`, [SHED]: `thumbnail of ${SHED}` },
    asked: {
      [WALL]: `thumbnail of ${WALL}`,
      [GATE]: `thumbnail of ${GATE}`,
      [SHED]: `thumbnail of ${SHED}`,
    },
    unhandled: [],
  });
});
