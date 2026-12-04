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
  type ILibraryListing,
  type ImportResult,
  type ListedFiles,
  type LayoutPart,
  type PartConnectorSource,
  type RollingDiagnosticsRows,
  type StudioSource,
} from "@brr/import";
import type { BundleLod } from "@brr/schema/bundle";
import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { IModelImporter } from "./worker-model-importer.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const pinnedLibraries: ReadonlyArray<URL> = [
  new URL("../../../../.cache/ldraw/", import.meta.url),
  new URL("../../../../.cache/ldraw-audit/", import.meta.url),
];
const starterLibraries: ReadonlyArray<URL> = [
  ...pinnedLibraries,
  new URL("../../../../.cache/ldraw-starters/", import.meta.url),
];
const pinnedOmr = new URL("../../../../.cache/omr/", import.meta.url);
const HTTP_NOT_FOUND = 404;
const LDRAW_PATH = /\/ldraw\/(?<path>.+)$/u;

async function pinnedText(roots: ReadonlyArray<URL>, path: string): Promise<string | null> {
  for (const root of roots) {
    const text = await readFile(new URL(path, root), "utf8").catch(() => null);
    if (text !== null) return text;
  }
  return null;
}

function mirrorOf(roots: ReadonlyArray<URL>): FetchFunction {
  return async (url) => {
    const path = LDRAW_PATH.exec(url)?.groups?.["path"];
    const text = path === undefined ? null : await pinnedText(roots, path);
    return text === null ? new Response(null, { status: HTTP_NOT_FOUND }) : new Response(text);
  };
}

export const pinnedMirror: FetchFunction = mirrorOf(pinnedLibraries);
const starterMirror: FetchFunction = mirrorOf(starterLibraries);

const pinnedArchive = fileURLToPath(
  new URL("../../../../.cache/catalog/ldraw-library/ldraw-parts.tar.gz", import.meta.url),
);
const MIRRORED_FILE = /^\/[^/]+\/(?<repo>[^/]+)\/(?<commit>[0-9a-f]{40})\/(?<path>.+)$/u;
const ARCHIVED_FILE_BYTES = 16 * 1024 * 1024;

function archivedText(url: string): Promise<string | null> {
  const file = MIRRORED_FILE.exec(new URL(url).pathname)?.groups;
  const repo = file?.["repo"];
  const commit = file?.["commit"];
  const path = file?.["path"];
  if (repo === undefined || commit === undefined || path === undefined) {
    return Promise.resolve(null);
  }
  const inArchive = path.split("/").map(decodeURIComponent).join("/");
  const member = `${decodeURIComponent(repo)}-${commit}/${inArchive}`;
  return new Promise((resolve) => {
    execFile(
      "tar",
      ["-xzOf", pinnedArchive, member],
      { maxBuffer: ARCHIVED_FILE_BYTES },
      (error, stdout) => resolve(error ? null : stdout),
    );
  });
}

const pinnedArchiveMirror: FetchFunction = async (url) => {
  const pinned = await pinnedMirror(url);
  if (pinned.ok) return pinned;
  const text = await archivedText(url);
  return text === null ? new Response(null, { status: HTTP_NOT_FOUND }) : new Response(text);
};

const LISTED_DIRECTORIES = ["parts", "p"] as const;

const pinnedPathsRead = new Map<ReadonlyArray<URL>, Promise<ReadonlySet<string>>>();

async function readPinnedPaths(roots: ReadonlyArray<URL>): Promise<ReadonlySet<string>> {
  const paths = new Set<string>();
  for (const root of roots) {
    for (const directory of LISTED_DIRECTORIES) {
      const entries = await readdir(new URL(`${directory}/`, root), { recursive: true }).catch(
        (): string[] => [],
      );
      for (const entry of entries) paths.add(`${directory}/${entry.replaceAll("\\", "/")}`);
    }
  }
  return paths;
}

function pinnedPaths(roots: ReadonlyArray<URL>): Promise<ReadonlySet<string>> {
  let read = pinnedPathsRead.get(roots);
  if (read === undefined) {
    read = readPinnedPaths(roots);
    pinnedPathsRead.set(roots, read);
  }
  return read;
}

class PinnedLibraryListing implements ILibraryListing {
  constructor(
    private readonly listing: ILibraryListing,
    private readonly roots: ReadonlyArray<URL>,
    private readonly declared: ReadonlySet<string> = new Set(),
  ) {}

  async read(): Promise<ListedFiles> {
    const [listed, pinned] = await Promise.all([this.listing.read(), pinnedPaths(this.roots)]);
    return {
      source: listed.source,
      files: new Set(
        [...listed.files].filter((path) => pinned.has(path) || this.declared.has(path)),
      ),
    };
  }
}

type LibraryScope = (listing: ILibraryListing) => ILibraryListing;

const PINNED_CLOSURE: LibraryScope = (listing) =>
  new PinnedLibraryListing(listing, pinnedLibraries);
const STARTER_CLOSURE: LibraryScope = (listing) =>
  new PinnedLibraryListing(listing, starterLibraries);
const WHOLE_LIBRARY: LibraryScope = (listing) => listing;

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
    private readonly scope: LibraryScope = PINNED_CLOSURE,
  ) {}

  private listing({ libraryFiles }: ImportContext): ILibraryListing | null {
    if (libraryFiles === null) return null;
    let listing = this.listings.get(libraryFiles.sha256);
    if (listing === undefined) {
      listing = this.scope(
        new LibraryListing(libraryFiles, BUNDLE_URL, this.listedFiles, NO_BYTE_CACHE),
      );
      this.listings.set(libraryFiles.sha256, listing);
    }
    return listing;
  }

  async importText(
    fileName: string,
    text: string,
    lod: BundleLod = "standard",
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

export function wholeLibraryImporter(loader: IPartBundleLoader): InThreadModelImporter {
  return new InThreadModelImporter(
    loader,
    NO_CONNECTOR_RECORDS,
    pinnedArchiveMirror,
    bundleFiles,
    WHOLE_LIBRARY,
  );
}

export function importerWithArchivedFiles(
  loader: IPartBundleLoader,
  connectors: PartConnectorSource,
  libraryFiles: ReadonlyArray<string>,
): InThreadModelImporter {
  const declared = new Set(libraryFiles);
  return new InThreadModelImporter(
    loader,
    connectors,
    pinnedArchiveMirror,
    bundleFiles,
    (listing) => new PinnedLibraryListing(listing, pinnedLibraries, declared),
  );
}

export function starterImporter(
  loader: IPartBundleLoader,
  connectors: PartConnectorSource,
): InThreadModelImporter {
  return new InThreadModelImporter(loader, connectors, starterMirror, bundleFiles, STARTER_CLOSURE);
}
