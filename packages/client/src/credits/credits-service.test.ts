import { ASSET_FETCHER, BUNDLE_LODS, type IAssetFetcher } from "@brr/catalog";
import {
  BundleIndex,
  ConnectorIndexFile,
  PinnedOmrErrataFile,
  SectionVocabularyFile,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { CREDITS } from "../tokens.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

async function bundleJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(path, bundleRoot), "utf8"));
}

it("credits the license and every attribution line of each level of detail's connectivity package and section vocabulary, on the page and in the exported text", async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  const credits = container.get(CREDITS);
  const view = await credits.load();
  const text = credits.exportText(view);
  for (const lod of BUNDLE_LODS) {
    const manifestPath = `${lod}/manifest.json`;
    const manifest = decodedOrThrow(
      decode(BundleIndex, await bundleJson(manifestPath)),
      manifestPath,
    );
    const indexPath = `${lod}/${manifest.connectivity.file}`;
    const connectivity = decodedOrThrow(
      decode(ConnectorIndexFile, await bundleJson(indexPath)),
      indexPath,
    );
    const shipped = [{ licenses: connectivity.licenses, attribution: connectivity.attribution }];
    if (manifest.compiler) {
      const vocabularyPath = `${lod}/${manifest.compiler.sectionVocabulary.file}`;
      const vocabulary = decodedOrThrow(
        decode(SectionVocabularyFile, await bundleJson(vocabularyPath)),
        vocabularyPath,
      );
      shipped.push({ licenses: [vocabulary.license], attribution: vocabulary.attribution });
    }
    for (const credited of shipped) {
      expect(credited.attribution).not.toEqual([]);
      expect(view.dataPackages).toContainEqual(expect.objectContaining(credited));
      for (const line of [...credited.licenses, ...credited.attribution]) {
        expect(text).toContain(line);
      }
    }
  }
});

it("credits every OMR erratum each level of detail bakes in as modified from OMR, on the page and in the exported text", async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "disclaimer" }));
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  const credits = container.get(CREDITS);
  const view = await credits.load();
  const text = credits.exportText(view);
  const baked: string[] = [];
  for (const lod of BUNDLE_LODS) {
    const manifestPath = `${lod}/manifest.json`;
    const manifest = decodedOrThrow(
      decode(BundleIndex, await bundleJson(manifestPath)),
      manifestPath,
    );
    for (const model of manifest.models) {
      for (const erratum of model.errata ?? []) {
        baked.push(`${lod} ${model.name} ${erratum.line}`);
        expect(view.sets.find((set) => set.name === model.name)?.errata).toContainEqual(erratum);
        expect(text).toContain(
          `Modified from OMR, line ${erratum.line}: ${erratum.from} → ${erratum.to}. ${erratum.summary}`,
        );
      }
    }
  }
  expect(baked.length, "the bundle bakes at least one OMR erratum").toBeGreaterThan(0);
  const standard = decodedOrThrow(
    decode(BundleIndex, await bundleJson("standard/manifest.json")),
    "standard/manifest.json",
  );
  const pinned = decodedOrThrow(
    decode(PinnedOmrErrataFile, await bundleJson(`standard/${standard.omrErrata?.file ?? ""}`)),
    "omr-errata",
  );
  const bakedFiles = new Set(standard.models.map((model) => model.sha256));
  const moreSets = Object.entries(pinned.files).filter(([sha256]) => !bakedFiles.has(sha256));
  expect(moreSets.length, "More sets files carry errata").toBeGreaterThan(0);
  expect(view.pinnedOmrErrata).toEqual(pinned.files);
  expect(view.correctedOmrFiles.map((file) => file.sha256).toSorted()).toEqual(
    moreSets.map(([sha256]) => sha256).toSorted(),
  );
  for (const [sha256, errata] of moreSets) {
    expect(text).toContain(`  ${pinned.models[sha256]} (sha256 ${sha256})`);
    for (const erratum of errata)
      expect(text).toContain(
        `    Modified from OMR, line ${erratum.line}: ${erratum.from} → ${erratum.to}. ${erratum.summary}`,
      );
  }
});
