import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import type { InputLock } from "../fetch-ldraw.ts";
import type { LdrawPartFacts } from "./crosswalk.ts";
import { readCrosswalkInputs } from "./inputs.ts";
import { partsMovedTo } from "./moved-parts.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));

function file(title: string, renumbersTo?: string): LdrawPartFacts {
  return {
    title,
    keywords: [],
    ldrawOrg: "Part",
    license: "",
    components: [],
    ...(renumbersTo === undefined ? {} : { renumbersTo }),
  };
}

it("lists, for each part, the old numbers whose ~Moved to stubs end at it, through a chain of moves", () => {
  const library = new Map([
    ["3811", file("Baseplate 32 x 32")],
    ["262", file("~Moved to 3811", "3811")],
    ["262old", file("~Moved to 262.dat", "262")],
    ["3001", file("Brick 2 x 4")],
  ]);

  expect(Object.fromEntries(partsMovedTo(library))).toEqual({ "3811": ["262", "262old"] });
});

it("follows only the pinned library's moves that renumber, never one whose stub turns or shifts the part it moved to", async () => {
  const lock = JSON.parse(
    await readFile(`${REPO_ROOT}tools/asset-pipeline/ldraw.lock.json`, "utf8"),
  ) as InputLock;
  if (lock.catalog === undefined) throw new Error("ldraw.lock.json pins no catalog sources");
  const { ldrawParts } = await readCrosswalkInputs(
    lock.catalog,
    `${REPO_ROOT}.cache/catalog`,
    lock.source,
    `${REPO_ROOT}.cache/ldraw`,
  );
  const moved = partsMovedTo(ldrawParts);

  expect({
    "3811": moved.get("3811"),
    "74746": moved.get("74746"),
    "2301b": moved.get("2301b"),
    "32080": moved.get("32080"),
  }).toEqual({ "3811": ["262"], "74746": ["2865"], "2301b": undefined, "32080": undefined });
}, 60_000);
