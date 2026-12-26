import { BundleIndex, FixtureModels, type PaletteModel } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { fixtureBundleLoader } from "./fixture-model.test-support.ts";

const repoRoot = new URL("../../../../", import.meta.url);
const fixtureList = new URL("tools/asset-pipeline/fixture-models.json", repoRoot);
const shippedManifest = new URL(
  "tools/asset-pipeline/dist/bundle/standard/manifest.json",
  repoRoot,
);
const modelRoots: Readonly<Record<PaletteModel["origin"], URL>> = {
  generated: new URL("packages/test-fixtures/", repoRoot),
  omr: new URL(".cache/omr/", repoRoot),
};
const PART_LINE = /^1\s/u;
const SUBFILE = /^0\s+FILE\s+(.+?)\s*$/u;
const NO_FILE = /^0\s+NOFILE/u;
const INLINE_PART = /^0\s+!LDRAW_ORG\s+(?:\S+_)?Part\b/u;
const REFERENCE_FIELD = 14;

function placedParts(text: string): number {
  const files = new Map<string, string[]>();
  const parts = new Set<string>();
  let open: string[] | null = null;
  let current = "";
  for (const line of text.split("\n")) {
    const name = SUBFILE.exec(line)?.[1]?.toLowerCase();
    if (name !== undefined) {
      open = [];
      current = name;
      files.set(name, open);
    } else if (NO_FILE.test(line)) open = null;
    else {
      if (INLINE_PART.test(line)) parts.add(current);
      open?.push(line);
    }
  }
  const [main] = files.values();
  for (const part of parts) files.delete(part);
  const count = (lines: ReadonlyArray<string>): number =>
    lines
      .filter((line) => PART_LINE.test(line))
      .reduce((sum, line) => {
        const reference = line.trim().split(/\s+/u).slice(REFERENCE_FIELD).join(" ").toLowerCase();
        const sub = files.get(reference);
        return sum + (sub === undefined ? 1 : count(sub));
      }, 0);
  return count(main ?? text.split("\n"));
}

async function json(url: URL): Promise<unknown> {
  return JSON.parse(await readFile(url, "utf8"));
}

it("loads every test fixture model fully baked from its own bundle, and the shipped bundle carries none of them", async () => {
  const { models } = decodedOrThrow(decode(FixtureModels, await json(fixtureList)), "fixtures");
  const index = decodedOrThrow(decode(BundleIndex, await json(shippedManifest)), "shipped");
  const shipped = new Set(index.models.map((entry) => entry.name));
  expect(models.map((model) => model.name)).toContain("road-baseplates");

  for (const model of models) {
    const source = await readFile(new URL(model.file, modelRoots[model.origin]), "utf8");
    const baked = await fixtureBundleLoader().loadModelRecord("standard", model.name);
    expect({
      shipped: shipped.has(model.name),
      id: `${baked.entry.origin}:${baked.entry.name}`,
      instances: baked.model.instanceCount + (baked.undrawn?.at.length ?? 0),
    }).toEqual({
      shipped: false,
      id: `${model.origin}:${model.name}`,
      instances: placedParts(source),
    });
  }
}, 120_000);
