import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { decodeCatalogPack, encodeCatalogPack } from "@brr/schema/bundle";
import { decodedOrThrow } from "@brr/schema/decode";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const MANIFEST = /\/manifest\.json$/u;
const CATALOG_PACK = /\/catalog-pack\.[0-9a-f]{16}\.bin$/u;
const MESH_PACK = /\/mesh-pack-[^/]+\.bin$/u;
const LOD = "standard";

type ServedPack = (pack: Uint8Array) => Uint8Array | null;

class BundleFiles implements IAssetFetcher {
  readonly requested: string[] = [];

  constructor(
    private readonly options: { readonly withoutPack?: boolean; readonly pack?: ServedPack } = {},
  ) {}

  async bytes(path: string): Promise<ArrayBuffer> {
    if (!MESH_PACK.test(path)) this.requested.push(path);
    const file = new Uint8Array(await readFile(new URL(path, bundleRoot)));
    const served = this.options.pack && CATALOG_PACK.test(path) ? this.options.pack(file) : file;
    if (served === null) throw new Error(`GET ${path} failed with 404`);
    return served.slice().buffer;
  }

  async text(path: string): Promise<string> {
    this.requested.push(path);
    const text = await readFile(new URL(path, bundleRoot), "utf8");
    if (!this.options.withoutPack || !MANIFEST.test(path)) return text;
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

function repacked(pack: Uint8Array, without: string): Uint8Array {
  const files = decodedOrThrow(decodeCatalogPack(new Uint8Array(gunzipSync(pack))), "the pack");
  return gzipSync(encodeCatalogPack([...files].filter(([name]) => name !== without)));
}

it("reads every catalog part's shape and plan glyph from the bundle's one catalog pack, in one request, exactly as its per-part files give them, each glyph in a buffer of its own, and keeps none of the pack after", async () => {
  const packedFiles = new BundleFiles();
  const perPartFiles = new BundleFiles({ withoutPack: true });
  const packed = loaderOver(packedFiles);
  const perPart = loaderOver(perPartFiles);
  const { catalogParts, catalogPack } = await packed.loadIndex(LOD);
  await perPart.loadIndex(LOD);
  const indexRequests = {
    packed: packedFiles.requested.length,
    perPart: perPartFiles.requested.length,
  };

  const fromPack = await packed.loadPartShapes(LOD, catalogParts);
  const fromFiles = await perPart.loadPartShapes(LOD, catalogParts);
  const firstRead = packedFiles.requested.slice(indexRequests.packed);
  await packed.loadPartShapes(LOD, catalogParts);
  const partFiles = catalogParts.flatMap(({ shape, glyph }) =>
    glyph === undefined ? [shape.file] : [shape.file, glyph.file],
  );
  const packPath = `${LOD}/${catalogPack?.file}`;

  expect({
    firstRead,
    packedRequests: packedFiles.requested.slice(indexRequests.packed),
    perPartRequests: perPartFiles.requested.slice(indexRequests.perPart).toSorted(),
    shapes: fromPack,
    glyphsSharingABuffer: fromPack.filter(
      ({ glyph }) => glyph !== undefined && glyph.buffer.byteLength !== glyph.byteLength,
    ).length,
  }).toEqual({
    firstRead: [packPath],
    packedRequests: [packPath, packPath],
    perPartRequests: partFiles.map((file) => `${LOD}/${file}`).toSorted(),
    shapes: fromFiles,
    glyphsSharingABuffer: 0,
  });
}, 60_000);

it.each<readonly [string, ServedPack, (packPath: string) => string]>([
  [
    "answers 404",
    () => null,
    (packPath) =>
      `The part bundle is unreachable: ${packPath} failed: GET ${packPath} failed with 404`,
  ],
  [
    "isn't gzip",
    () => Uint8Array.from("not a catalog pack", (c) => c.charCodeAt(0)),
    (packPath) => `${packPath} isn't a whole gzip-compressed catalog pack`,
  ],
  [
    "is cut in half",
    (pack) => pack.subarray(0, pack.length >> 1),
    (packPath) => `${packPath} isn't a whole gzip-compressed catalog pack`,
  ],
])(
  "refuses a catalog pack that %s, naming it, and reads no per-part file instead",
  async (_, servedPack, refusal) => {
    const files = new BundleFiles({ pack: servedPack });
    const loader = loaderOver(files);
    const { catalogParts, catalogPack } = await loader.loadIndex(LOD);
    const indexRequests = files.requested.length;
    const packPath = `${LOD}/${catalogPack?.file}`;

    const failure = await loader.loadPartShapes(LOD, catalogParts).then(
      () => "loaded",
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );

    expect({ failure, requests: files.requested.slice(indexRequests) }).toEqual({
      failure: refusal(packPath),
      requests: [packPath],
    });
  },
  60_000,
);

it("refuses a catalog pack that lacks a catalog part's shape, naming the pack and the file, and reads no per-part file instead", async () => {
  const { catalogParts, catalogPack } = await loaderOver(new BundleFiles()).loadIndex(LOD);
  const missing = catalogParts[0]?.shape.file ?? "";
  const files = new BundleFiles({ pack: (pack) => repacked(pack, missing) });
  const loader = loaderOver(files);
  await loader.loadIndex(LOD);
  const indexRequests = files.requested.length;
  const packPath = `${LOD}/${catalogPack?.file}`;

  await expect(loader.loadPartShapes(LOD, catalogParts)).rejects.toThrow(
    `${packPath} doesn't hold ${missing}`,
  );
  expect(files.requested.slice(indexRequests)).toEqual([packPath]);
}, 60_000);
