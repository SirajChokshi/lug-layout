import { expect, it } from "vitest";
import { packSortedPaths, unpackSortedPaths } from "./sorted-paths.ts";

it("packs a sorted listing smaller and gives every path back, however much two neighbours share", () => {
  const long = `parts/${"a-very-long-folder-name/".repeat(3)}`;
  const paths = ["p/8/stud.dat", "p/stud.dat", "parts/3001.dat", "parts/3001p01.dat"].concat(
    `${long}one.dat`,
    `${long}two.dat`,
  );

  const packed = packSortedPaths(paths);

  expect(unpackSortedPaths(packed)).toEqual(paths);
  expect(packed.length).toBeLessThan(paths.join("\n").length);
  expect(unpackSortedPaths(packSortedPaths([]))).toEqual([]);
});
