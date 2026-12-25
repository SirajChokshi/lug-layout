import { expect, it } from "vitest";
import { titleWithoutSize } from "./palette-panel.tsx";

it("drops a row's size from its title whichever way round the title says it, and leaves any other number alone", () => {
  const titles = [
    { title: "4186 Baseplate 48 x 48", size: "48×48" },
    { title: "3857 Baseplate 16 x 32 with Square Corners", size: "32×16" },
    { title: "My module 32 × 32", size: "32×32" },
    { title: "Wall 1 x 32 x 5", size: "32×1" },
    { title: "Tower 16 x 320", size: "32×16" },
    { title: "My station", size: "64×32" },
    { title: "Straight", size: "16 long" },
  ].map(titleWithoutSize);

  expect(titles).toEqual([
    "4186 Baseplate",
    "3857 Baseplate with Square Corners",
    "My module",
    "Wall 1 x 32 x 5",
    "Tower 16 x 320",
    "My station",
    "Straight",
  ]);
});
