import { expect, it } from "vitest";
import { boxInContext } from "./editor-camera.ts";

it("puts a box in context: three times its plan span, centred on it, at its own heights", () => {
  expect(boxInContext({ minX: 100, minY: -8, minZ: 200, maxX: 740, maxY: 24, maxZ: 520 })).toEqual({
    minX: -540,
    minY: -8,
    minZ: -120,
    maxX: 1380,
    maxY: 24,
    maxZ: 840,
  });
});
