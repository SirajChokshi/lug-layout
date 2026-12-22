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
