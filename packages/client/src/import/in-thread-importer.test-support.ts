import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import type { ImportContext, IPartBundleLoader } from "@brr/catalog";
import {
  BrickCompiler,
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
import { mkdtemp, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { expect } from "vitest";
import type { IModelImporter } from "./worker-model-importer.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const ldrawLock = new URL("../../../../tools/asset-pipeline/ldraw.lock.json", import.meta.url);
const catalogRoot = new URL("../../../../.cache/catalog/", import.meta.url);
const LDRAW_ARCHIVE = "ldraw-library";
const runFile = promisify(execFile);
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

interface ArchivePin {
  readonly source: { readonly repo: string; readonly commit: string; readonly root: string };
  readonly files: Readonly<Record<string, string>>;
}

let archiveLibraryRead: Promise<URL> | null = null;

async function extracted(directory: string): Promise<boolean> {
  return stat(join(directory, "parts")).then(
    () => true,
    () => false,
  );
}

export async function extractLibraryArchive(
  archive: string,
  root: string,
  library: string,
): Promise<void> {
  if (await extracted(library)) return;
  const staging = await mkdtemp(`${library}-`);
  const removeStaging = () => rm(staging, { recursive: true, force: true });
  await runFile("tar", [
    "-xzf",
    archive,
    "-C",
    staging,
    `--strip-components=${root.split("/").length}`,
    `${root}/parts`,
    `${root}/p`,
  ]).catch(async (error: unknown) => {
    await removeStaging();
    throw error;
  });
  await rename(staging, library).catch(removeStaging);
}

function archiveLibrary(): Promise<URL> {
  archiveLibraryRead ??= (async () => {
    const lock = JSON.parse(await readFile(ldrawLock, "utf8")) as {
      readonly catalog?: Readonly<Record<string, ArchivePin>>;
    };
    const pin = lock.catalog?.[LDRAW_ARCHIVE];
    const [file, sha256] = Object.entries(pin?.files ?? {})[0] ?? [];
    if (pin === undefined || file === undefined || sha256 === undefined) {
      throw new Error("ldraw.lock.json pins no LDraw library archive");
    }
    const library = join(tmpdir(), `brr-ldraw-library-${sha256}`);
    await extractLibraryArchive(
      fileURLToPath(new URL(`${LDRAW_ARCHIVE}/${file}`, catalogRoot)),
      `${pin.source.repo.split("/").at(-1)}-${pin.source.commit}/${pin.source.root}`,
      library,
    );
    return pathToFileURL(`${library}/`);
  })();
  return archiveLibraryRead;
}

const SUBFILE_LINE = /^\s*1(?:\s+\S+){13}\s+(?<file>\S.*?)\s*$/u;

async function unpinnedClosure(
  parts: ReadonlyArray<string>,
  listed: ReadonlySet<string>,
  pinned: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  const servable = (path: string) => listed.has(path) && !pinned.has(path);
  const wanted = parts
    .map((part) => `parts/${part.slice(LDRAW_NAMESPACE.length)}.dat`)
    .filter(servable);
  const closure = new Set<string>();
  if (wanted.length === 0) return closure;
  const library = await archiveLibrary();
  for (let path = wanted.pop(); path !== undefined; path = wanted.pop()) {
    if (closure.has(path)) continue;
    closure.add(path);
    for (const line of (await readFile(new URL(path, library), "utf8")).split("\n")) {
      const reference = SUBFILE_LINE.exec(line)?.groups?.["file"];
      if (reference === undefined) continue;
      for (const directory of LIBRARY_DIRECTORIES) {
        const candidate = `${directory}${libraryPath(reference)}`;
        if (servable(candidate)) wanted.push(candidate);
      }
    }
  }
  return closure;
}

interface ServedLibrary {
  readonly listed: ListedFiles;
  readonly pinned: ReadonlySet<string>;
  readonly declared: ReadonlySet<string>;
}

class PinnedLibraryListing implements ILibraryListing {
  private servedRead: Promise<ServedLibrary> | null = null;

  constructor(
    private readonly listing: ILibraryListing,
    private readonly declaredParts: ReadonlyArray<string>,
  ) {}

  private served(): Promise<ServedLibrary> {
    this.servedRead ??= (async () => {
      const [listed, pinned] = await Promise.all([this.listing.read(), pinnedPaths()]);
      const declared = await unpinnedClosure(this.declaredParts, listed.files, pinned);
      return { listed, pinned, declared };
    })();
    return this.servedRead;
  }

  async read(): Promise<ListedFiles> {
    const { listed, pinned, declared } = await this.served();
    return {
      source: listed.source,
      files: new Set([...listed.files].filter((path) => pinned.has(path) || declared.has(path))),
    };
  }

  async dropped(): Promise<ReadonlySet<string>> {
    const { listed, pinned, declared } = await this.served();
    return new Set([...listed.files].filter((path) => !pinned.has(path) && !declared.has(path)));
  }

  mirror(pinnedFiles: FetchFunction): FetchFunction {
    return async (url) => {
      const path = LDRAW_PATH.exec(url)?.groups?.["path"];
      if (path === undefined || !(await this.served()).declared.has(path)) return pinnedFiles(url);
      return new Response(await readFile(new URL(path, await archiveLibrary()), "utf8"));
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
const PINNED_RECORDS_HELP =
  "a declared part reads its pinned record from tools/asset-pipeline/dist/library-connectors: run pnpm --filter @brr/asset-pipeline library-connectors";

const libraryConnectorFiles: FetchFunction = async (url) =>
  readFile(new URL(url.slice(LIBRARY_CONNECTORS_URL.length), libraryConnectorsRoot)).then(
    (bytes) => new Response(bytes),
    () => new Response(null, { status: HTTP_NOT_FOUND }),
  );

const NO_PINNED_RECORDS: PartConnectorSource = {
  read: async () => ({
    kind: "refused",
    reason: "the part bundle pins no library connector records",
  }),
};

function pinnedRecords(context: ImportContext): PartConnectorSource {
  if (context.libraryConnectors === null) return NO_PINNED_RECORDS;
  return new LibraryConnectorStore(
    LIBRARY_CONNECTORS_URL,
    context.libraryConnectors,
    libraryConnectorFiles,
    NO_BYTE_CACHE,
  ).source({ source: context.source, sectionVocabulary: context.sectionVocabulary.sha256 });
}

function declaredFirst(
  declared: ReadonlySet<string>,
  pinned: PartConnectorSource,
  served: PartConnectorSource,
): PartConnectorSource {
  return { read: (partId) => (declared.has(partId) ? pinned : served).read(partId) };
}

export function servedConnectors(
  loader: IPartBundleLoader,
  lod: BundleLod = "standard",
): PartConnectorSource {
  return { read: (partId) => loader.readPartConnectors(lod, partId) };
}

export interface OutsidePart {
  readonly file: string;
  readonly part: string;
}

const sharedOutsideParts: OutsidePart[] = [];

export function declareOutsideParts(file: string, parts: ReadonlyArray<string>): string {
  sharedOutsideParts.push(...parts.map((part) => ({ file, part })));
  return file;
}

const LDRAW_NAMESPACE = "ldraw:";
const LIBRARY_DIRECTORIES = ["parts/", "p/"] as const;
const DAT_SUFFIX = /\.dat$/iu;

function libraryPath(name: string): string {
  return name.toLowerCase().replaceAll("\\", "/");
}

function libraryPartId(name: string): string {
  return `${LDRAW_NAMESPACE}${libraryPath(name).replace(DAT_SUFFIX, "")}`;
}

interface ImportedParts {
  readonly fileName: string;
  readonly result: ImportResult;
  readonly bundleParts: ReadonlySet<string>;
  readonly dropped: ReadonlySet<string>;
  readonly declared: (part: string) => boolean;
}

function outsidePartIssues({
  fileName,
  result,
  bundleParts,
  dropped,
  declared,
}: ImportedParts): ReadonlyArray<string> {
  const outside = [...new Set(result.partIds)]
    .filter((id) => id.startsWith(LDRAW_NAMESPACE) && !bundleParts.has(id) && !declared(id))
    .map((id) => `${fileName} uses ${id}, which the part bundle doesn't list`);
  const refused = result.report.refusedConnectorRecords.map(({ partId, reason }) =>
    declared(partId)
      ? `${fileName} uses ${partId}, declared, whose pinned connector record was refused: ${reason} (${PINNED_RECORDS_HELP})`
      : `${fileName} uses ${partId}, whose connector record was refused: ${reason}`,
  );
  const leftOut = result.report.parts
    .flatMap((part) => (part.kind === "notInLibrary" && !part.definedInline ? [part.official] : []))
    .filter((name) =>
      LIBRARY_DIRECTORIES.some((directory) => dropped.has(`${directory}${libraryPath(name)}`)),
    )
    .map(libraryPartId)
    .filter((id) => !declared(id))
    .map(
      (id) =>
        `${fileName} uses ${id}, which the app's library serves but the pinned test library leaves out`,
    );
  return [...outside, ...refused, ...leftOut];
}

export type OutsidePartFailure = (issues: ReadonlyArray<string>) => void;

const OUTSIDE_PART_HELP =
  "build a unit test's model from parts the bundle lists, or declare the outside parts a test is about";

function outsidePartMessage(issues: ReadonlyArray<string>): string {
  return `${issues.join("; ")}: ${OUTSIDE_PART_HELP}`;
}

function failTheRunningTest(issues: ReadonlyArray<string>): void {
  expect
    .soft(issues)
    .toSatisfy((found: ReadonlyArray<string>) => found.length === 0, outsidePartMessage(issues));
}

export class InThreadModelImporter implements IModelImporter {
  async warmCompiler(): Promise<void> {}

  private readonly listings = new Map<string, PinnedLibraryListing>();

  constructor(
    private readonly loader: IPartBundleLoader,
    private readonly connectors: PartConnectorSource = NO_CONNECTOR_RECORDS,
    private readonly mirror: FetchFunction = pinnedMirror,
    private readonly listedFiles: FetchFunction = bundleFiles,
    private readonly outsideParts: ReadonlyArray<OutsidePart> = [],
    private readonly recordFailure: OutsidePartFailure = failTheRunningTest,
  ) {}

  declaringOutsideParts(parts: ReadonlyArray<OutsidePart>): InThreadModelImporter {
    return new InThreadModelImporter(
      this.loader,
      this.connectors,
      this.mirror,
      this.listedFiles,
      parts,
      this.recordFailure,
    );
  }

  recordingFailures(record: OutsidePartFailure): InThreadModelImporter {
    return new InThreadModelImporter(
      this.loader,
      this.connectors,
      this.mirror,
      this.listedFiles,
      this.outsideParts,
      record,
    );
  }

  private readonly pinned = new Map<string, PartConnectorSource>();

  private declared(): ReadonlyArray<OutsidePart> {
    return [...sharedOutsideParts, ...this.outsideParts];
  }

  private connectorsFor(fileName: string, context: ImportContext): PartConnectorSource {
    const declared = new Set(
      this.declared()
        .filter(({ file }) => file === fileName)
        .map(({ part }) => part),
    );
    if (this.connectors === NO_CONNECTOR_RECORDS || declared.size === 0) return this.connectors;
    const key = context.libraryConnectors?.sha256 ?? "";
    let records = this.pinned.get(key);
    if (records === undefined) {
      records = pinnedRecords(context);
      this.pinned.set(key, records);
    }
    return declaredFirst(declared, records, this.connectors);
  }

  private listing({ libraryFiles }: ImportContext): PinnedLibraryListing | null {
    if (libraryFiles === null) return null;
    let listing = this.listings.get(libraryFiles.sha256);
    if (listing === undefined) {
      listing = new PinnedLibraryListing(
        new LibraryListing(libraryFiles, BUNDLE_URL, this.listedFiles, NO_BYTE_CACHE),
        this.declared().map(({ part }) => part),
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
    const listing = this.listing(context);
    const engine = new ModelImportEngine(
      await this.compiler(),
      new LdrawMirror(
        context.source,
        listing === null ? this.mirror : listing.mirror(this.mirror),
        undefined,
        listing,
      ),
      this.connectorsFor(fileName, context),
      null,
      () => 0,
      [],
      null,
    );
    const result = await engine.importText({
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
    const issues = outsidePartIssues({
      fileName,
      result,
      bundleParts: new Set(context.partIds),
      dropped: listing === null ? new Set() : await listing.dropped(),
      declared: (part) =>
        this.declared().some((declared) => declared.file === fileName && declared.part === part),
    });
    if (issues.length > 0) {
      this.recordFailure(issues);
      throw new Error(outsidePartMessage(issues));
    }
    return result;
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
