import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import type { ImportContext, IPartBundleLoader } from "@brr/catalog";
import {
  BrickCompiler,
  BundleThenLibraryConnectors,
  LdrawMirror,
  LibraryConnectorStore,
  LibraryListing,
  ModelImportEngine,
  NO_BYTE_CACHE,
  layoutParts,
  type FetchFunction,
  type ImportJob,
  type ILibraryListing,
  type ImportResult,
  type ListedFiles,
  type LayoutPart,
  type ModelPiece,
  type PartConnectorSource,
  type PlacementListener,
  type RollingDiagnosticsRows,
  type StudioSource,
} from "@brr/import";
import type { BundleLod, RecordedIdentification } from "@brr/schema/bundle";
import { readdir, readFile } from "node:fs/promises";
import type { IModelImporter } from "./worker-model-importer.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const pinnedLibraries = [
  new URL("../../../../.cache/ldraw/", import.meta.url),
  new URL("../../../../.cache/ldraw-audit/", import.meta.url),
];
const pinnedOmr = new URL("../../../../.cache/omr/", import.meta.url);
const HTTP_NOT_FOUND = 404;
const LDRAW_PATH = /\/ldraw\/(?<path>.+)$/u;

async function pinnedText(path: string): Promise<string | null> {
  for (const root of pinnedLibraries) {
    const text = await readFile(new URL(path, root), "utf8").catch(() => null);
    if (text !== null) return text;
  }
  return null;
}

export const pinnedMirror: FetchFunction = async (url) => {
  const path = LDRAW_PATH.exec(url)?.groups?.["path"];
  const text = path === undefined ? null : await pinnedText(path);
  return text === null ? new Response(null, { status: HTTP_NOT_FOUND }) : new Response(text);
};

const LISTED_DIRECTORIES = ["parts", "p"] as const;

let pinnedPathsRead: Promise<ReadonlySet<string>> | null = null;

function pinnedPaths(): Promise<ReadonlySet<string>> {
  pinnedPathsRead ??= (async () => {
    const paths = new Set<string>();
    for (const root of pinnedLibraries) {
      for (const directory of LISTED_DIRECTORIES) {
        const entries = await readdir(new URL(`${directory}/`, root), { recursive: true }).catch(
          (): string[] => [],
        );
        for (const entry of entries) paths.add(`${directory}/${entry.replaceAll("\\", "/")}`);
      }
    }
    return paths;
  })();
  return pinnedPathsRead;
}

class PinnedLibraryListing implements ILibraryListing {
  constructor(private readonly listing: ILibraryListing) {}

  async read(): Promise<ListedFiles> {
    const [listed, pinned] = await Promise.all([this.listing.read(), pinnedPaths()]);
    return {
      source: listed.source,
      files: new Set([...listed.files].filter((path) => pinned.has(path))),
    };
  }
}

export function pinnedOmrModel(file: string): Promise<string> {
  return readFile(new URL(file, pinnedOmr), "utf8");
}

const NO_CONNECTOR_RECORDS: PartConnectorSource = { read: async () => ({ kind: "unlisted" }) };

const BUNDLE_URL = "https://bundle.test/";

const bundleFiles: FetchFunction = async (url) =>
  readFile(new URL(url.slice(BUNDLE_URL.length), bundleRoot)).then(
    (bytes) => new Response(bytes),
    () => new Response(null, { status: HTTP_NOT_FOUND }),
  );

const libraryConnectorsRoot = new URL(
  "../../../../tools/asset-pipeline/dist/library-connectors/",
  import.meta.url,
);
const LIBRARY_CONNECTORS_URL = "https://library-connectors.test/";

const libraryConnectorFiles: FetchFunction = async (url) =>
  readFile(new URL(url.slice(LIBRARY_CONNECTORS_URL.length), libraryConnectorsRoot)).then(
    (bytes) => new Response(bytes),
    () => new Response(null, { status: HTTP_NOT_FOUND }),
  );

async function bundleThenLibrary(
  loader: IPartBundleLoader,
  lod: BundleLod,
): Promise<PartConnectorSource> {
  const context = await loader.importContext(lod);
  const bundle: PartConnectorSource = { read: (partId) => loader.readPartConnectors(lod, partId) };
  if (context.libraryConnectors === null) return bundle;
  const library = new LibraryConnectorStore(
    LIBRARY_CONNECTORS_URL,
    context.libraryConnectors,
    libraryConnectorFiles,
    NO_BYTE_CACHE,
  ).source({ source: context.source, sectionVocabulary: context.sectionVocabulary.sha256 });
  return new BundleThenLibraryConnectors(bundle, library);
}

export function servedConnectors(
  loader: IPartBundleLoader,
  lod: BundleLod = "standard",
): PartConnectorSource {
  let composed: Promise<PartConnectorSource> | null = null;
  return {
    read: async (partId) => (await (composed ??= bundleThenLibrary(loader, lod))).read(partId),
  };
}

export class InThreadModelImporter implements IModelImporter {
  async warmCompiler(): Promise<void> {}

  private readonly listings = new Map<string, ILibraryListing>();

  constructor(
    private readonly loader: IPartBundleLoader,
    private readonly connectors: PartConnectorSource = NO_CONNECTOR_RECORDS,
    private readonly mirror: FetchFunction = pinnedMirror,
    private readonly listedFiles: FetchFunction = bundleFiles,
  ) {}

  private listing({ libraryFiles }: ImportContext): ILibraryListing | null {
    if (libraryFiles === null) return null;
    let listing = this.listings.get(libraryFiles.sha256);
    if (listing === undefined) {
      listing = new PinnedLibraryListing(
        new LibraryListing(libraryFiles, BUNDLE_URL, this.listedFiles, NO_BYTE_CACHE),
      );
      this.listings.set(libraryFiles.sha256, listing);
    }
    return listing;
  }

  importPiece(
    fileName: string,
    bytes: Uint8Array,
    piece: ModelPiece,
    lod: BundleLod = "standard",
    recorded?: RecordedIdentification,
  ): Promise<ImportResult> {
    return this.imported(fileName, new TextDecoder().decode(bytes), lod, {
      piece,
      ...(recorded === undefined ? {} : { recordedIdentification: recorded }),
    });
  }

  importText(
    fileName: string,
    text: string,
    lod: BundleLod = "standard",
    _onPlaced?: PlacementListener,
    recorded?: RecordedIdentification,
  ): Promise<ImportResult> {
    return this.imported(
      fileName,
      text,
      lod,
      recorded === undefined ? {} : { recordedIdentification: recorded },
    );
  }

  private async imported(
    fileName: string,
    text: string,
    lod: BundleLod,
    piece: Pick<ImportJob, "piece" | "recordedIdentification">,
  ): Promise<ImportResult> {
    const context = await this.loader.importContext(lod);
    const engine = new ModelImportEngine(
      await this.compiler(),
      new LdrawMirror(context.source, this.mirror, undefined, this.listing(context)),
      this.connectors,
      null,
      () => 0,
      [],
      null,
    );
    return engine.importText({
      fileName,
      text,
      lod,
      source: context.source,
      studPrimitives: context.studPrimitiveNames,
      unofficialAllowlist: context.unofficialAllowlist,
      primitives: context.primitives,
      sectionVocabulary: context.sectionVocabulary.vocabulary,
      cavityProbe: context.cavityProbe,
      bundlePartIds: context.partIds,
      ldconfigCodes: context.ldconfigCodes,
      translucentColors: context.translucentCodes,
      tableDepthLdu: context.tableDepthLdu,
      vehicles: context.vehicles,
      track: context.track,
      ...piece,
    });
  }

  importStudio(fileName: string): Promise<ImportResult> {
    return Promise.reject(new Error(`${fileName}: Studio files are not imported in this test`));
  }

  studioSource(fileName: string): Promise<StudioSource> {
    return Promise.reject(new Error(`${fileName}: Studio files are not read in this test`));
  }

  async rollingDiagnostics(): Promise<RollingDiagnosticsRows> {
    return {};
  }

  async layoutParts(fileName: string, text: string): Promise<ReadonlyArray<LayoutPart>> {
    return layoutParts(await this.compiler(), fileName, text);
  }

  private async compiler(): Promise<BrickCompiler> {
    return new BrickCompiler(await WebAssembly.compile(await engineModuleBytes("compiler")));
  }
}
