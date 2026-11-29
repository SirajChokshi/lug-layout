import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { LdrawPartFacts } from "../catalog/crosswalk.ts";
import { MANIFEST_FILE } from "../publish.ts";
import { attachModelTrackPieces } from "./model-track.ts";

const CA_LICENSE = "Licensed under CC BY 4.0 : see CAreadme.txt";

function facts(title: string): LdrawPartFacts {
  return { title, keywords: [], ldrawOrg: "Part", license: CA_LICENSE, components: [] };
}

const ldrawParts = new Map([
  ["74746", facts("Train Track  9V Straight")],
  ["2865", facts("~Moved to 74746")],
  ["53401", facts("Train Track 6 Studs Wide Straight")],
  ["3001", facts("Brick  2 x  4")],
  ["3023b", facts("Plate  1 x  2 with Groove")],
  ["3023", facts("~Moved to 3023b")],
]);

const models = {
  "my-crossing": {
    parts: ["ldraw:2865", "ldraw:3001", "ldraw:53401", "ldraw:3023"],
    instances: { part: [0, 1, 0, 1, 2, 3, 3] },
  },
  "my-cottage": { parts: ["ldraw:3001", "ldraw:3023"], instances: { part: [0, 0, 1] } },
};

let directory = "";

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

it("counts each model's track pieces from its own instances, a part moved to a track piece counting as that piece", async () => {
  directory = await mkdtemp(join(tmpdir(), "model-track-"));
  for (const [name, model] of Object.entries(models)) {
    await writeFile(join(directory, `model-${name}.json`), JSON.stringify(model));
  }
  await writeFile(
    join(directory, MANIFEST_FILE),
    JSON.stringify({
      models: Object.keys(models).map((name) => ({ name, file: `model-${name}.json` })),
      trackCatalog: { pieces: [{ part: "ldraw:74746" }, { part: "ldraw:53401" }] },
    }),
  );

  await attachModelTrackPieces(directory, ldrawParts);

  const manifest = JSON.parse(await readFile(join(directory, MANIFEST_FILE), "utf8")) as {
    models: ReadonlyArray<{ readonly name: string; readonly trackPieces: number }>;
  };
  expect(manifest.models.map(({ name, trackPieces }) => [name, trackPieces])).toEqual([
    ["my-crossing", 3],
    ["my-cottage", 0],
  ]);
});
