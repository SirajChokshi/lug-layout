import { Group } from "three/webgpu";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GroundUnderlay } from "../scene-backend.ts";
import { DisplayGround } from "./display-ground.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("floor-plan underlay on the ground", () => {
  it("tries an image it can't decode once, however the view moves, and reports it undrawn", async () => {
    const decodes: Blob[] = [];
    vi.stubGlobal("createImageBitmap", (image: Blob) => {
      decodes.push(image);
      return Promise.reject(
        new DOMException("the image could not be decoded", "InvalidStateError"),
      );
    });
    const ground = new DisplayGround(new Group(), 100_000, () => {});
    let undrawn = 0;
    const corrupt: GroundUnderlay = {
      image: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" }),
      cornerX: 0,
      cornerZ: 0,
      lduPerPixel: 1,
      opacity: 0.5,
      undrawn: () => {
        undrawn++;
      },
    };
    const settings = { topYLdu: -8, floorYLdu: -1887, grid: true, table: null };
    ground.configure({ ...settings, underlay: corrupt });
    for (let move = 0; move < 10; move++) {
      ground.anchor(move * 640, 0);
      await Promise.resolve();
      await Promise.resolve();
    }
    ground.configure({ ...settings, underlay: { ...corrupt, opacity: 0.8 } });
    ground.anchor(0, 0);
    await Promise.resolve();
    await Promise.resolve();
    expect({ decodes: decodes.length, undrawn }).toEqual({ decodes: 1, undrawn: 1 });

    const replaced = { ...corrupt, image: new Blob([new Uint8Array([0xff, 0xd8, 0xff])]) };
    ground.configure({ ...settings, underlay: replaced });
    ground.anchor(0, 0);
    await Promise.resolve();
    await Promise.resolve();
    ground.anchor(640, 0);
    expect({ decodes, undrawn }).toEqual({ decodes: [corrupt.image, replaced.image], undrawn: 2 });
  });
});

interface FakeBitmap {
  readonly width: number;
  readonly height: number;
  closed: boolean;
  close(): void;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

describe("floor-plan underlay texture", () => {
  it("is drawn no larger than the GPU's texture limit and is freed when the ground is torn down", async () => {
    const made: FakeBitmap[] = [];
    const bitmap = (width: number, height: number): FakeBitmap => {
      const fake: FakeBitmap = {
        width,
        height,
        closed: false,
        close() {
          fake.closed = true;
        },
      };
      made.push(fake);
      return fake;
    };
    vi.stubGlobal(
      "createImageBitmap",
      (source: Blob | FakeBitmap, options?: { resizeWidth: number; resizeHeight: number }) =>
        Promise.resolve(
          options && !(source instanceof Blob)
            ? bitmap(options.resizeWidth, options.resizeHeight)
            : bitmap(3000, 1500),
        ),
    );
    const ground = new DisplayGround(new Group(), 100_000, () => {});
    ground.limitUnderlay(2048);
    ground.configure({
      topYLdu: -8,
      floorYLdu: -1887,
      grid: true,
      table: null,
      underlay: {
        image: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" }),
        cornerX: 0,
        cornerZ: 0,
        lduPerPixel: 1,
        opacity: 1,
        undrawn: () => {},
      },
    });
    ground.anchor(0, 0);
    await settle();
    const live = () => made.filter((each) => !each.closed).map((each) => [each.width, each.height]);
    expect(live()).toEqual([[2048, 1024]]);

    ground.limitUnderlay(1024);
    await settle();
    expect(live()).toEqual([[1024, 512]]);

    ground.releaseUnderlay();
    ground.anchor(640, 0);
    await settle();
    expect({ live: live(), made: made.length }).toEqual({ live: [], made: 4 });
  });

  it("keeps drawing when a decode the GPU limit superseded fails late", async () => {
    const held: {
      failFirst: (reason: Error) => void;
      finishSecond: (value: FakeBitmap) => void;
    } = { failFirst: () => undefined, finishSecond: () => undefined };
    let calls = 0;
    const made: FakeBitmap[] = [];
    const bitmap = (width: number, height: number): FakeBitmap => {
      const fake: FakeBitmap = {
        width,
        height,
        closed: false,
        close() {
          fake.closed = true;
        },
      };
      made.push(fake);
      return fake;
    };
    vi.stubGlobal(
      "createImageBitmap",
      (_source: Blob | FakeBitmap, options?: { resizeWidth: number; resizeHeight: number }) => {
        calls++;
        if (calls === 1) {
          return new Promise<FakeBitmap>((_resolve, reject) => {
            held.failFirst = reject;
          });
        }
        if (calls === 2) {
          return new Promise<FakeBitmap>((resolve) => {
            held.finishSecond = resolve;
          });
        }
        return Promise.resolve(
          options ? bitmap(options.resizeWidth, options.resizeHeight) : bitmap(3000, 1500),
        );
      },
    );
    const ground = new DisplayGround(new Group(), 100_000, () => {});
    let undrawn = 0;
    ground.configure({
      topYLdu: -8,
      floorYLdu: -1887,
      grid: true,
      table: null,
      underlay: {
        image: new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" }),
        cornerX: 0,
        cornerZ: 0,
        lduPerPixel: 1,
        opacity: 1,
        undrawn: () => {
          undrawn++;
        },
      },
    });
    ground.anchor(0, 0);
    ground.limitUnderlay(1024);
    await settle();
    held.failFirst(new DOMException("late failure of the superseded decode", "InvalidStateError"));
    await settle();
    held.finishSecond(bitmap(3000, 1500));
    await settle();
    await settle();
    const drawn = made.filter((each) => !each.closed).map((each) => [each.width, each.height]);
    expect({ undrawn, drawn }).toEqual({ undrawn: 0, drawn: [[1024, 512]] });
  });
});
