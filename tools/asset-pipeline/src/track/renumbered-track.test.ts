import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { LdrawPartFacts, LdrawReference } from "../catalog/crosswalk.ts";
import { MANIFEST_FILE } from "../publish.ts";
import { attachRenumberedTrackParts } from "./renumbered-track.ts";

const CA_LICENSE = "Licensed under CC BY 4.0 : see CAreadme.txt";
const AT_IDENTITY = [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1];
const TURNED_HALF_ABOUT_Y = [0, 0, 0, -1, 0, 0, 0, 1, 0, 0, 0, -1];
const RED = 4;

function facts(title: string, soleReference?: LdrawReference): LdrawPartFacts {
  return {
    title,
    keywords: [],
    ldrawOrg: "Part",
    license: CA_LICENSE,
    components: soleReference ? [{ id: soleReference.id, color: soleReference.color }] : [],
    ...(soleReference ? { soleReference } : {}),
  };
}

function placing(id: string, color = 16, transform = AT_IDENTITY): LdrawReference {
  return { id, color, transform };
}

const ldrawParts = new Map<string, LdrawPartFacts>([
  ["74746", facts("Train Track  9V Straight")],
  ["74747", facts("Train Track  9V Curved")],
  ["straight-moved", facts("~Moved to 74746", placing("74746"))],
  ["straight-moved-again", facts("~Moved to straight-moved", placing("straight-moved"))],
  ["curve-alias", facts("=Train Track  9V Curved", placing("74747"))],
  ["curve-moved-turned", facts("~Moved to 74747", placing("74747", 16, TURNED_HALF_ABOUT_Y))],
  ["curve-moved-red", facts("~Moved to 74747", placing("74747", RED))],
  [
    "curve-moved-with-more",
    { ...facts("~Moved to 74747"), components: [{ id: "74747", color: 16 }] },
  ],
  ["curve-printed", facts("Train Track  9V Curved with Print", placing("74747"))],
  ["plate-moved", facts("~Moved to 3023b", placing("3023b"))],
  ["3023b", facts("Plate  1 x  2 with Groove")],
]);

const straight = { id: "lego-9v-straight", part: "ldraw:74746", connectors: [] };
const curve = { id: "lego-9v-curve", part: "ldraw:74747", connectors: [] };
const plastic = { id: "lego-plastic-straight", part: "ldraw:53401", connectors: [] };

let directory = "";

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

it("lists under each track piece the LDraw files that only renumber it, through chains of them, and no file that turns, recolours or adds to it or isn't a renaming", async () => {
  directory = await mkdtemp(join(tmpdir(), "renumbered-track-"));
  const models = [{ name: "my-crossing", file: "model-my-crossing.json" }];
  await writeFile(
    join(directory, MANIFEST_FILE),
    JSON.stringify({ models, trackCatalog: { n: 16, pieces: [straight, curve, plastic] } }),
  );

  await attachRenumberedTrackParts(directory, ldrawParts);

  expect(JSON.parse(await readFile(join(directory, MANIFEST_FILE), "utf8"))).toEqual({
    models,
    trackCatalog: {
      n: 16,
      pieces: [
        { ...straight, renumberedFrom: ["ldraw:straight-moved", "ldraw:straight-moved-again"] },
        { ...curve, renumberedFrom: ["ldraw:curve-alias"] },
        plastic,
      ],
    },
  });
});
