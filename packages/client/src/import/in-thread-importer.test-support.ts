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
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, expect, TestRunner } from "vitest";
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
const LEAKED_IMPORT_HELP = "await every import a test starts";

interface RunningImport {
  readonly test: unknown;
  readonly file: string;
  readonly record: OutsidePartFailure;
}

const runningImports = new Map<Promise<unknown>, RunningImport>();

function leakedImports(test: unknown): Map<OutsidePartFailure, string[]> {
  const leaked = new Map<OutsidePartFailure, string[]>();
  for (const [running, { test: startedIn, file, record }] of runningImports) {
    if (startedIn !== test) continue;
    runningImports.delete(running);
    leaked.set(record, [
      ...(leaked.get(record) ?? []),
      `${file} was still importing when its test ended`,
    ]);
  }
  return leaked;
}

afterEach(() => {
  const leaked = leakedImports(TestRunner.getCurrentTest());
  for (const [record, issues] of leaked) record(issues, LEAKED_IMPORT_HELP);
  const declarations = runningTestDeclarations;
  runningTestDeclarations = null;
  if (declarations === null || leaked.size > 0) return;
  for (const [record, issues] of unusedDeclarations(declarations)) {
    record(issues, UNUSED_DECLARATION_HELP);
  }
});

function keptInItsTest<T>(
  running: Promise<T>,
  file: string,
  record: OutsidePartFailure,
): Promise<T> {
  runningImports.set(running, { test: TestRunner.getCurrentTest(), file, record });
  const settled = (): void => {
    runningImports.delete(running);
  };
  running.then(settled, settled);
  return running;
}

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

export interface LibraryArchive {
  readonly file: string;
  readonly root: string;
  readonly sha256: string;
}

export type ReadLibraryArchive = () => Promise<LibraryArchive>;

const testLibraryRoot = fileURLToPath(
  new URL("../../../../.cache/test-ldraw-library/", import.meta.url),
);
const STAGING_PREFIX = "staging-";
const RESTORE_ARCHIVE_HELP = "run pnpm --filter @brr/asset-pipeline restore-ldraw";

class MissingTestLibrary extends Error {}

function missingTestLibrary(error: unknown): MissingTestLibrary | null {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof MissingTestLibrary) return cause;
  }
  return null;
}

async function present(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

async function removeOtherPins(library: string): Promise<void> {
  const root = dirname(library);
  for (const entry of await readdir(root)) {
    if (entry === basename(library) || entry.startsWith(STAGING_PREFIX)) continue;
    await rm(join(root, entry), { recursive: true, force: true });
  }
}

export async function extractLibraryArchive(
  archive: string,
  root: string,
  library: string,
): Promise<void> {
  if (await present(join(library, "parts"))) return;
  if (!(await present(archive))) {
    throw new MissingTestLibrary(
      `the pinned LDraw library archive ${archive} is missing: ${RESTORE_ARCHIVE_HELP}`,
    );
  }
  await mkdir(dirname(library), { recursive: true });
  const staging = await mkdtemp(join(dirname(library), STAGING_PREFIX));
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
  const renamed = await rename(staging, library).then(
    () => true,
    async () => {
      await removeStaging();
      return false;
    },
  );
  if (renamed) await removeOtherPins(library);
}

const pinnedArchive: ReadLibraryArchive = async () => {
  const lock = JSON.parse(await readFile(ldrawLock, "utf8")) as {
    readonly catalog?: Readonly<Record<string, ArchivePin>>;
  };
  const pin = lock.catalog?.[LDRAW_ARCHIVE];
  const [file, sha256] = Object.entries(pin?.files ?? {})[0] ?? [];
  if (pin === undefined || file === undefined || sha256 === undefined) {
    throw new Error("ldraw.lock.json pins no LDraw library archive");
  }
  return {
    file: fileURLToPath(new URL(`${LDRAW_ARCHIVE}/${file}`, catalogRoot)),
    root: `${pin.source.repo.split("/").at(-1)}-${pin.source.commit}/${pin.source.root}`,
    sha256,
  };
};

const extractedLibraries = new Map<string, Promise<URL>>();

function archiveLibrary({ file, root, sha256 }: LibraryArchive): Promise<URL> {
  const key = `${file}\u0000${sha256}`;
  let library = extractedLibraries.get(key);
  if (library === undefined) {
    const directory = join(testLibraryRoot, sha256);
    library = extractLibraryArchive(file, root, directory).then(() =>
      pathToFileURL(`${directory}/`),
    );
    extractedLibraries.set(key, library);
  }
  return library;
}

const SUBFILE_LINE = /^\s*1(?:\s+\S+){13}\s+(?<file>\S.*?)\s*$/u;

async function unpinnedClosure(
  parts: ReadonlyArray<string>,
  listed: ReadonlySet<string>,
  pinned: ReadonlySet<string>,
  readLibrary: () => Promise<URL>,
): Promise<ReadonlySet<string>> {
  const servable = (path: string) => listed.has(path) && !pinned.has(path);
  const wanted = parts
    .map((part) => `parts/${part.slice(LDRAW_NAMESPACE.length)}.dat`)
    .filter(servable);
  const closure = new Set<string>();
  if (wanted.length === 0) return closure;
  const library = await readLibrary();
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
    private readonly readLibrary: () => Promise<URL>,
  ) {}

  private served(): Promise<ServedLibrary> {
    this.servedRead ??= (async () => {
      const [listed, pinned] = await Promise.all([this.listing.read(), pinnedPaths()]);
      const declared = await unpinnedClosure(
        this.declaredParts,
        listed.files,
        pinned,
        this.readLibrary,
      );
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
      return new Response(await readFile(new URL(path, await this.readLibrary()), "utf8"));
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

interface TestDeclarations {
  readonly test: unknown;
  readonly declared: OutsidePart[];
  readonly used: Set<string>;
  readonly imported: Map<string, OutsidePartFailure>;
  readonly failed: Set<string>;
}

let runningTestDeclarations: TestDeclarations | null = null;

function testDeclarations(): TestDeclarations | null {
  const test = TestRunner.getCurrentTest();
  if (test === undefined) return null;
  if (runningTestDeclarations?.test !== test) {
    runningTestDeclarations = {
      test,
      declared: [],
      used: new Set(),
      imported: new Map(),
      failed: new Set(),
    };
  }
  return runningTestDeclarations;
}

function declare(parts: ReadonlyArray<OutsidePart>): void {
  const declarations = testDeclarations();
  if (declarations === null) {
    const named = parts.map(({ file, part }) => `${part} in ${file}`).join(", ");
    throw new Error(
      `declare outside parts inside the test that imports them, never at module scope: ${named}`,
    );
  }
  declarations.declared.push(...parts);
}

export function declareOutsideParts(file: string, parts: ReadonlyArray<string>): string {
  declare(parts.map((part) => ({ file, part })));
  return file;
}

function declaredOutsideParts(): ReadonlyArray<OutsidePart> {
  return testDeclarations()?.declared ?? [];
}

function usage(file: string, part: string): string {
  return `${file}\u0000${part}`;
}

function unusedDeclarations({
  declared,
  used,
  imported,
  failed,
}: TestDeclarations): Map<OutsidePartFailure, string[]> {
  const unused = new Map<OutsidePartFailure, string[]>();
  if (failed.size > 0) return unused;
  const named = new Set<string>();
  for (const { file, part } of declared) {
    const key = usage(file, part);
    if (named.has(key) || used.has(key)) continue;
    named.add(key);
    const record = imported.get(file) ?? failTheRunningTest;
    unused.set(record, [
      ...(unused.get(record) ?? []),
      `${file} declares ${part}, but no import of ${file} in this test uses it`,
    ]);
  }
  return unused;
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

export type OutsidePartFailure = (issues: ReadonlyArray<string>, help?: string | null) => void;

const OUTSIDE_PART_HELP =
  "build a unit test's model from parts the bundle lists, or declare the outside parts a test is about";
const UNUSED_DECLARATION_HELP = "declare only the outside parts a test's files use";

function outsidePartMessage(
  issues: ReadonlyArray<string>,
  help: string | null = OUTSIDE_PART_HELP,
): string {
  return help === null ? issues.join("; ") : `${issues.join("; ")}: ${help}`;
}

function failTheRunningTest(
  issues: ReadonlyArray<string>,
  help: string | null = OUTSIDE_PART_HELP,
): void {
  expect
    .soft(issues)
    .toSatisfy(
      (found: ReadonlyArray<string>) => found.length === 0,
      outsidePartMessage(issues, help),
    );
}

interface CompiledImport {
  readonly context: ImportContext;
  readonly result: ImportResult;
  readonly dropped: ReadonlySet<string>;
}

export class InThreadModelImporter implements IModelImporter {
  async warmCompiler(): Promise<void> {}

  private readonly listings = new Map<string, PinnedLibraryListing>();

  constructor(
    private readonly loader: IPartBundleLoader,
    private readonly connectors: PartConnectorSource = NO_CONNECTOR_RECORDS,
    private readonly mirror: FetchFunction = pinnedMirror,
    private readonly listedFiles: FetchFunction = bundleFiles,
    private readonly readArchive: ReadLibraryArchive = pinnedArchive,
    private readonly recordFailure: OutsidePartFailure = failTheRunningTest,
  ) {}

  declaringOutsideParts(parts: ReadonlyArray<OutsidePart>): InThreadModelImporter {
    declare(parts);
    return this;
  }

  recordingFailures(record: OutsidePartFailure): InThreadModelImporter {
    return new InThreadModelImporter(
      this.loader,
      this.connectors,
      this.mirror,
      this.listedFiles,
      this.readArchive,
      record,
    );
  }

  readingLibraryArchive(read: ReadLibraryArchive): InThreadModelImporter {
    return new InThreadModelImporter(
      this.loader,
      this.connectors,
      this.mirror,
      this.listedFiles,
      read,
      this.recordFailure,
    );
  }

  private readonly pinned = new Map<string, PartConnectorSource>();

  private connectorsFor(fileName: string, context: ImportContext): PartConnectorSource {
    const declared = new Set(
      declaredOutsideParts()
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
    const declaredParts = [...new Set(declaredOutsideParts().map(({ part }) => part))].toSorted();
    const key = `${libraryFiles.sha256}\u0000${declaredParts.join(",")}`;
    let listing = this.listings.get(key);
    if (listing === undefined) {
      listing = new PinnedLibraryListing(
        new LibraryListing(libraryFiles, BUNDLE_URL, this.listedFiles, NO_BYTE_CACHE),
        declaredParts,
        async () => archiveLibrary(await this.readArchive()),
      );
      this.listings.set(key, listing);
    }
    return listing;
  }

  importText(fileName: string, text: string, lod: BundleLod = "standard"): Promise<ImportResult> {
    return keptInItsTest(this.imported(fileName, text, lod), fileName, this.recordFailure);
  }

  private async imported(fileName: string, text: string, lod: BundleLod): Promise<ImportResult> {
    const declarations = testDeclarations();
    const startedIn = TestRunner.getCurrentTest();
    const record: OutsidePartFailure = (issues, help) => {
      if (TestRunner.getCurrentTest() === startedIn) this.recordFailure(issues, help);
    };
    const { context, result, dropped } = await this.compiled(fileName, text, lod).catch(
      (error: unknown) => {
        declarations?.failed.add(fileName);
        const missing = missingTestLibrary(error);
        if (missing !== null) record([`${fileName}: ${missing.message}`], null);
        throw error;
      },
    );
    declarations?.imported.set(fileName, this.recordFailure);
    for (const part of result.partIds) declarations?.used.add(usage(fileName, part));
    const declared = declaredOutsideParts();
    const issues = outsidePartIssues({
      fileName,
      result,
      bundleParts: new Set(context.partIds),
      dropped,
      declared: (part) => declared.some(({ file, part: id }) => file === fileName && id === part),
    });
    if (issues.length > 0) {
      declarations?.failed.add(fileName);
      record(issues);
      throw new Error(outsidePartMessage(issues));
    }
    return result;
  }

  private async compiled(fileName: string, text: string, lod: BundleLod): Promise<CompiledImport> {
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
    return { context, result, dropped: listing === null ? new Set() : await listing.dropped() };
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
