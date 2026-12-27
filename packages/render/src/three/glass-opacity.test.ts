import { expect, it } from "vitest";
import { linearOpacities } from "./glass-opacity.ts";

const toLinear = (display: number): number => display ** 2.2;
const toDisplay = (linear: number): number => linear ** (1 / 2.2);

it("blends black and white glass in linear light to what LDraw's display blend gives over black and white", () => {
  const alpha = 128 / 255;
  const opacities = linearOpacities(alpha);
  const over = (glass: number, behind: number) =>
    toDisplay(
      toLinear(glass) * (glass === 1 ? opacities.white : opacities.black) +
        toLinear(behind) * (1 - (glass === 1 ? opacities.white : opacities.black)),
    );

  expect(over(1, 0)).toBeCloseTo(alpha, 6);
  expect(over(0, 1)).toBeCloseTo(1 - alpha, 6);
  expect(over(1, 1)).toBeCloseTo(1, 6);
  expect(over(0, 0)).toBeCloseTo(0, 6);
});
