import { expect, it } from "vitest";
import { moduleUpdatedBy } from "./module-update.ts";
import { IDENTITY_MATRIX, type Placeable } from "./placeable.ts";

const PARTS = 3;

function titled(id: string, file: string, title: string): Placeable {
  return {
    id,
    credit: {
      name: file,
      sections: [{ name: file, title, author: "", license: null, ldrawOrg: null }],
    },
    frameShift: [0, 0, 0],
    partTransforms: {
      count: PARTS,
      partIndex: Uint32Array.from({ length: PARTS }, (_, part) => part),
      matrices: Float32Array.from(Array.from({ length: PARTS }, () => [...IDENTITY_MATRIX]).flat()),
    },
  } as unknown as Placeable;
}

it.each(["untitled.ldr", "Untitled", "untitled model"])(
  "matches two builds an editor left titled %s by their bricks, not by that title",
  (title) => {
    const shed = titled("user:shed", "my-shed.ldr", title);
    const barn = titled("user:barn", "my-barn.ldr", title);
    expect(moduleUpdatedBy(barn, [shed], () => 0)?.match).toBe("same-build");
  },
);
