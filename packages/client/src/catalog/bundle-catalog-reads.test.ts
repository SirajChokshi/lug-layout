import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const MANIFEST = /\/manifest\.json$/u;
const LOD = "standard";
type Form = "packed" | "per-part";

class BundleFiles implements IAssetFetcher {
  readonly requested: string[] = [];

  constructor(private readonly form: Form) {}

  async bytes(path: string): Promise<ArrayBuffer> {
    this.requested.push(path);
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    this.requested.push(path);
    const text = await readFile(new URL(path, bundleRoot), "utf8");
    if (this.form === "packed" || !MANIFEST.test(path)) return text;
    const { catalogPack: _pack, ...rest } = JSON.parse(text);
    return JSON.stringify(rest);
  }
}

function loaderOver(files: BundleFiles) {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(files);
  return container.get(PART_BUNDLE_LOADER);
}

it("reads every catalog part's shape and plan glyph from the bundle's one catalog pack, in one request, exactly as its per-part files give them", async () => {
  const packedFiles = new BundleFiles("packed");
  const perPartFiles = new BundleFiles("per-part");
  const packed = loaderOver(packedFiles);
  const perPart = loaderOver(perPartFiles);
  const { catalogParts, catalogPack } = await packed.loadIndex(LOD);
  await perPart.loadIndex(LOD);
  const indexRequests = {
    packed: packedFiles.requested.length,
    perPart: perPartFiles.requested.length,
  };

  const fromPack = await Promise.all(catalogParts.map((part) => packed.loadPartShape(LOD, part)));
  const fromFiles = await Promise.all(catalogParts.map((part) => perPart.loadPartShape(LOD, part)));
  const partFiles = catalogParts.flatMap(({ shape, glyph }) =>
    glyph === undefined ? [shape.file] : [shape.file, glyph.file],
  );

  expect({
    packedRequests: packedFiles.requested.slice(indexRequests.packed),
    perPartRequests: perPartFiles.requested.slice(indexRequests.perPart).toSorted(),
    shapes: fromPack,
  }).toEqual({
    packedRequests: [`${LOD}/${catalogPack?.file}`],
    perPartRequests: partFiles.map((file) => `${LOD}/${file}`).toSorted(),
    shapes: fromFiles,
  });
}, 60_000);
