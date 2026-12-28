import { createHash } from "node:crypto";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { contentSha256 } from "@brr/storage";
import type { ImportContext, IPartBundleLoader } from "@brr/catalog";
import { ldrawFileText } from "@brr/catalog/ldraw-file-text";
import type { StagedModelTable } from "@brr/domain";
import {
  blueBrickLayout,
  blueBrickParts,
  BrickCompiler,
  LdrawMirror,
  LibraryConnectorStore,
  LibraryListing,
  ModelImportEngine,
  NO_BYTE_CACHE,
  correctedPinnedOmr,
  framedLayoutParts,
  ShadowMirror,
  withoutByteOrderMark,
  layoutParts,
  PartFileCount,
  type BlueBrickLayout,
  type BlueBrickPartPlacements,
  type BlueBrickPartTarget,
  type BundlePartsListener,
  type FetchFunction,
  type ImportJob,
  type ImportProgressListener,
  type PlacementListener,
  type ILibraryListing,
  type ImportResult,
  type ListedFiles,
  type LayoutFileInput,
  type LayoutFramePiece,
  type LayoutFrames,
  type LayoutPart,
  type ModelPiece,
  type PartConnectorSource,
  type RollingDiagnosticsRows,
  type StudioSource,
} from "@brr/import";
import type {
  AssembledFileText,
  BundleLod,
  ChosenFileText,
  RecordedIdentification,
} from "@brr/schema/bundle";
import { readdir, readFile } from "node:fs/promises";
import { expect, TestRunner } from "vitest";
import { ImportCancelled } from "./import-cancelled.ts";
import {
  archiveLibrary,
  missingTestLibrary,
  pinnedArchive,
  type ReadLibraryArchive,
} from "./ldraw-library-archive.test-support.ts";
import { blueBrickBundle, type IModelImporter } from "./worker-model-importer.ts";
import { LearnedPierRequests } from "./learned-pier-requests.ts";
import type { IImportWorkerPool, ImportRun } from "./import-worker-pool.ts";
import { layoutKernelForTests } from "../layout/layout-module.test-support.ts";
import type { ModelTableRunner } from "../layout/model-tables.ts";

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
const LEAKED_IMPORT_HELP = "await every import a test starts";

interface RunningImport {
  readonly test: unknown;
  readonly file: string;
  readonly record: OutsidePartFailure;
  readonly background: boolean;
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

export function checkOutsidePartDeclarations(): void {
  const leaked = leakedImports(TestRunner.getCurrentTest());
  for (const [record, issues] of leaked) record(issues, LEAKED_IMPORT_HELP);
  const declarations = runningTestDeclarations;
  runningTestDeclarations = null;
  if (declarations === null || leaked.size > 0) return;
  for (const [record, issues] of unusedDeclarations(declarations)) {
    record(issues, UNUSED_DECLARATION_HELP);
  }
}

export async function settleBackgroundPierImports(): Promise<void> {
  const test = TestRunner.getCurrentTest();
  for (;;) {
    const pending: Promise<unknown>[] = [];
    for (const [running, entry] of runningImports) {
      if (entry.test === test && entry.background) pending.push(running);
    }
    if (pending.length === 0) return;
    await Promise.allSettled(pending);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

function keptInItsTest<T>(
  running: Promise<T>,
  file: string,
  record: OutsidePartFailure,
  background = false,
): Promise<T> {
  runningImports.set(running, { test: TestRunner.getCurrentTest(), file, record, background });
  const settled = (): void => {
    runningImports.delete(running);
  };
  running.then(settled, settled);
  return running;
}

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
  readonly served: ListedFiles;
  readonly dropped: ReadonlySet<string>;
  readonly declared: ReadonlySet<string>;
}

type LibraryScope = "declared closure" | "whole library";

const DECLARED_CLOSURE: LibraryScope = "declared closure";
const WHOLE_LIBRARY: LibraryScope = "whole library";

class PinnedLibraryListing implements ILibraryListing {
  private servedRead: Promise<ServedLibrary> | null = null;

  constructor(
    private readonly listing: ILibraryListing,
    private readonly declaredParts: ReadonlyArray<string>,
    private readonly readLibrary: () => Promise<URL>,
    private readonly scope: LibraryScope,
    private readonly roots: ReadonlyArray<URL>,
  ) {}

  private served(): Promise<ServedLibrary> {
    this.servedRead ??= (async () => {
      const [listed, pinned] = await Promise.all([this.listing.read(), pinnedPaths(this.roots)]);
      const declared =
        this.scope === WHOLE_LIBRARY
          ? new Set([...listed.files].filter((path) => !pinned.has(path)))
          : await unpinnedClosure(this.declaredParts, listed.files, pinned, this.readLibrary);
      const servable = (path: string) => pinned.has(path) || declared.has(path);
      const files = [...listed.files];
      return {
        served: { ...listed, files: new Set(files.filter(servable)) },
        dropped: new Set(files.filter((path) => !servable(path))),
        declared,
      };
    })();
    return this.servedRead;
  }

  async read(): Promise<ListedFiles> {
    return (await this.served()).served;
  }

  async dropped(): Promise<ReadonlySet<string>> {
    return (await this.served()).dropped;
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
const SHADOW_URL = "https://shadow.test/";
const shadowRoot = new URL(
  "../../../../tools/asset-pipeline/dist/shadow-library/",
  import.meta.url,
);

const shadowFiles: FetchFunction = async (url) =>
  readFile(new URL(url.slice(SHADOW_URL.length), shadowRoot)).then(
    (bytes) => new Response(bytes),
    () => new Response(null, { status: HTTP_NOT_FOUND }),
  );

function servedShadow(context: ImportContext): ShadowMirror | null {
  return context.shadowLibrary === null
    ? null
    : new ShadowMirror(SHADOW_URL, context.shadowLibrary, shadowFiles, NO_BYTE_CACHE);
}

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
  "a declared part reads its pinned record from tools/asset-pipeline/dist/library-connectors: run pnpm --filter @brr/asset-pipeline library-connectors:records, which pnpm test runs first";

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
  readonly bundled: Set<string>;
  readonly imported: Map<string, OutsidePartFailure>;
  readonly failed: Set<string>;
}

let runningTestDeclarations: TestDeclarations | null = null;

function freshDeclarations(test: unknown): TestDeclarations {
  return {
    test,
    declared: [],
    used: new Set(),
    bundled: new Set(),
    imported: new Map(),
    failed: new Set(),
  };
}

const RUNS_UNDER_VITEST = process.env["VITEST"] === "true";
const outsideVitest = freshDeclarations(null);

function testDeclarations(): TestDeclarations | null {
  const test = TestRunner.getCurrentTest();
  if (test === undefined) return RUNS_UNDER_VITEST ? null : outsideVitest;
  if (runningTestDeclarations?.test !== test) runningTestDeclarations = freshDeclarations(test);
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

export const UNCORRECTED_SET_OUTSIDE_PARTS: Readonly<Record<string, ReadonlyArray<string>>> = {
  "2150-1": ["ldraw:73435"],
};

const PINNED_SET_FILE = /^(?<set>\d+(?:-\d+)?)\.mpd$/u;

function declaredOutsideParts(): ReadonlyArray<OutsidePart> {
  return testDeclarations()?.declared ?? [];
}

function usage(file: string, part: string): string {
  return `${file}\u0000${part}`;
}

function unusedDeclarations({
  declared,
  used,
  bundled,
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
      bundled.has(key)
        ? `${file} declares ${part}, which the part bundle lists`
        : `${file} declares ${part}, but no import of ${file} in this test uses it`,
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
  readonly allowUnread: boolean;
}

function outsidePartIssues({
  fileName,
  result,
  bundleParts,
  dropped,
  declared,
  allowUnread,
}: ImportedParts): ReadonlyArray<string> {
  const outside = [...new Set(result.partIds)]
    .filter((id) => id.startsWith(LDRAW_NAMESPACE) && !bundleParts.has(id) && !declared(id))
    .map((id) => `${fileName} uses ${id}, which the part bundle doesn't list`);
  const refused = result.report.refusedConnectorRecords
    .filter(({ unread }) => !(allowUnread && unread === true))
    .map(({ partId, reason }) =>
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

let compiledCompilerRead: Promise<WebAssembly.Module> | null = null;

function compiledCompiler(): Promise<WebAssembly.Module> {
  compiledCompilerRead ??= engineModuleBytes("compiler").then((bytes) =>
    WebAssembly.compile(bytes),
  );
  return compiledCompilerRead;
}

interface CompiledImport {
  readonly context: ImportContext;
  readonly result: ImportResult;
  readonly dropped: ReadonlySet<string>;
}

type PieceJob = Pick<ImportJob, "piece" | "recordedIdentification" | "sourceSha256">;

export class InThreadModelImporter implements IModelImporter {
  private readonly cancels = new Set<(reason: ImportCancelled) => void>();
  private readonly piers = new LearnedPierRequests();
  private queued: Promise<unknown> = Promise.resolve();

  async warmCompiler(): Promise<void> {}

  compilerIdentity(): Promise<string | null> {
    return engineModuleBytes("compiler").then((bytes) =>
      createHash("sha256").update(bytes).digest("hex"),
    );
  }

  async prefetchRecords(): Promise<void> {}

  private readonly listings = new Map<string, PinnedLibraryListing>();

  cancelImports(): void {
    for (const cancel of this.cancels) cancel(new ImportCancelled());
    this.cancels.clear();
    this.queued = Promise.resolve();
  }

  private cancellable<T>(work: Promise<T>): Promise<T> {
    const { promise: cancelled, reject } = Promise.withResolvers<never>();
    this.cancels.add(reject);
    return Promise.race([work, cancelled]).finally(() => this.cancels.delete(reject));
  }

  constructor(
    private readonly loader: IPartBundleLoader,
    private readonly connectors: PartConnectorSource = NO_CONNECTOR_RECORDS,
    private readonly mirror: FetchFunction = pinnedMirror,
    private readonly listedFiles: FetchFunction = bundleFiles,
    private readonly readArchive: ReadLibraryArchive = pinnedArchive,
    private readonly recordFailure: OutsidePartFailure = failTheRunningTest,
    private readonly scope: LibraryScope = DECLARED_CLOSURE,
    private readonly roots: ReadonlyArray<URL> = pinnedLibraries,
  ) {}

  declaringOutsideParts(parts: ReadonlyArray<OutsidePart>): InThreadModelImporter {
    declare(parts);
    return this;
  }

  private allowUnread = false;

  allowingUnreadConnectors(): this {
    this.allowUnread = true;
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
      this.scope,
      this.roots,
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
      this.scope,
      this.roots,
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
        this.scope,
        this.roots,
      );
      this.listings.set(key, listing);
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
    const job = {
      piece,
      ...(recorded === undefined ? {} : { recordedIdentification: recorded }),
    };
    return keptInItsTest(
      this.cancellable(
        contentSha256(bytes).then((sourceSha256) =>
          this.imported(fileName, ldrawFileText(bytes), lod, { ...job, sourceSha256 }),
        ),
      ),
      fileName,
      this.recordFailure,
    );
  }

  importText(
    fileName: string,
    text: string,
    lod: BundleLod = "standard",
    _onPlaced?: PlacementListener,
    onProgress?: ImportProgressListener,
    _onBundleParts?: BundlePartsListener,
    sourceSha256?: string,
  ): Promise<ImportResult> {
    return keptInItsTest(
      this.cancellable(
        this.imported(
          fileName,
          text,
          lod,
          sourceSha256 === undefined ? {} : { sourceSha256 },
          onProgress,
        ),
      ),
      fileName,
      this.recordFailure,
      fileName.startsWith("track-pier-") && text.startsWith("0 Track pier "),
    );
  }

  private async imported(
    fileName: string,
    text: string,
    lod: BundleLod,
    piece: PieceJob,
    onProgress?: ImportProgressListener,
  ): Promise<ImportResult> {
    const declarations = testDeclarations();
    const startedIn = TestRunner.getCurrentTest();
    const record: OutsidePartFailure = (issues, help) => {
      if (TestRunner.getCurrentTest() === startedIn) this.recordFailure(issues, help);
    };
    const { context, result, dropped } = await this.compiled(
      fileName,
      text,
      lod,
      piece,
      onProgress,
    ).catch((error: unknown) => {
      declarations?.failed.add(fileName);
      const missing = missingTestLibrary(error);
      if (missing !== null) record([`${fileName}: ${missing.message}`], null);
      throw error;
    });
    declarations?.imported.set(fileName, this.recordFailure);
    const bundleParts = new Set(context.partIds);
    for (const part of result.partIds) {
      const uses = bundleParts.has(part) ? declarations?.bundled : declarations?.used;
      uses?.add(usage(fileName, part));
    }
    const declared = declaredOutsideParts();
    const pinnedSet = PINNED_SET_FILE.exec(fileName)?.groups?.["set"];
    const pinnedOutside =
      piece.recordedIdentification === undefined || pinnedSet === undefined
        ? []
        : (UNCORRECTED_SET_OUTSIDE_PARTS[pinnedSet] ?? []);
    const issues = outsidePartIssues({
      fileName,
      result,
      bundleParts,
      dropped,
      allowUnread: this.allowUnread,
      declared: (part) =>
        pinnedOutside.includes(part) ||
        declared.some(({ file, part: id }) => file === fileName && id === part),
    });
    if (issues.length > 0) {
      declarations?.failed.add(fileName);
      record(issues);
      throw new Error(outsidePartMessage(issues));
    }
    return result;
  }

  private compiled(
    fileName: string,
    text: string,
    lod: BundleLod,
    piece: PieceJob,
    onProgress: ImportProgressListener | undefined,
  ): Promise<CompiledImport> {
    const turn = this.queued.then(() => this.compileNow(fileName, text, lod, piece, onProgress));
    this.queued = turn.catch(() => undefined);
    return turn;
  }

  private async compileNow(
    fileName: string,
    text: string,
    lod: BundleLod,
    piece: PieceJob,
    onProgress: ImportProgressListener | undefined,
  ): Promise<CompiledImport> {
    const context = await this.loader.importContext(lod);
    const listing = this.listing(context);
    const mirror = new LdrawMirror(
      context.source,
      listing === null ? this.mirror : listing.mirror(this.mirror),
      undefined,
      listing,
    );
    mirror.countFilesIn(new PartFileCount(onProgress));
    const engine = new ModelImportEngine(
      await this.compiler(),
      mirror,
      this.connectorsFor(fileName, context),
      null,
      () => 0,
      [],
      servedShadow(context),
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
      flexibleDonors: context.flexibleDonors,
      cavityProbe: context.cavityProbe,
      ...(context.axleProbe !== undefined ? { axleProbe: context.axleProbe } : {}),
      bundlePartIds: context.partIds,
      ldconfigCodes: context.ldconfigCodes,
      colors: context.compilerColors,
      tableDepthLdu: context.tableDepthLdu,
      vehicles: context.vehicles,
      track: this.piers.track(context.track),
      omrErrata: context.omrErrata,
      ...piece,
    });
    this.piers.learn(result.pierCourses);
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

  async assemblePartFiles(
    files: ReadonlyArray<ChosenFileText>,
  ): Promise<ReadonlyArray<AssembledFileText>> {
    return (await this.compiler()).assemblePartFiles(files);
  }

  async layoutParts(
    fileName: string,
    text: string,
    sourceSha256?: string,
  ): Promise<ReadonlyArray<LayoutPart>> {
    const context = await this.loader.importContext("standard");
    const corrected = await correctedPinnedOmr(text, context.omrErrata, sourceSha256);
    const compiler = await this.compiler();
    return framedLayoutParts(
      compiler,
      layoutParts(compiler, fileName, corrected?.text ?? withoutByteOrderMark(text)),
    );
  }

  async writeLayout(layout: LayoutFileInput): Promise<string> {
    return (await this.compiler()).writeLayout(layout);
  }

  async layoutFrames(pieces: ReadonlyArray<LayoutFramePiece>): Promise<LayoutFrames> {
    return (await this.compiler()).layoutFrames(pieces);
  }

  async blueBrickLayout(bytes: Uint8Array): Promise<BlueBrickLayout> {
    const bundle = await blueBrickBundle(this.loader);
    return blueBrickLayout(
      await this.compiler(),
      new LdrawMirror(bundle.source, this.mirror),
      bytes,
      bundle,
    );
  }

  async blueBrickParts(
    bytes: Uint8Array,
    targets: ReadonlyArray<BlueBrickPartTarget>,
  ): Promise<BlueBrickPartPlacements> {
    return blueBrickParts(await this.compiler(), bytes, targets);
  }

  private retainedCompiler: Promise<BrickCompiler> | null = null;

  retainingCompiler(): InThreadModelImporter {
    this.retainedCompiler ??= compiledCompiler().then((module) => new BrickCompiler(module));
    return this;
  }

  private async compiler(): Promise<BrickCompiler> {
    return this.retainedCompiler ?? new BrickCompiler(await compiledCompiler());
  }
}

export function wholeLibraryImporter(
  loader: IPartBundleLoader,
  connectors: PartConnectorSource = NO_CONNECTOR_RECORDS,
): InThreadModelImporter {
  return new InThreadModelImporter(
    loader,
    connectors,
    pinnedMirror,
    bundleFiles,
    pinnedArchive,
    failTheRunningTest,
    WHOLE_LIBRARY,
  );
}

export function importerWithArchivedFiles(
  loader: IPartBundleLoader,
  connectors: PartConnectorSource,
): InThreadModelImporter {
  return new InThreadModelImporter(loader, connectors);
}

export function starterImporter(
  loader: IPartBundleLoader,
  connectors: PartConnectorSource,
): InThreadModelImporter {
  return new InThreadModelImporter(
    loader,
    connectors,
    starterMirror,
    bundleFiles,
    pinnedArchive,
    failTheRunningTest,
    DECLARED_CLOSURE,
    starterLibraries,
  );
}

export class RetiringWorkerPool implements IImportWorkerPool {
  private compiler: BrickCompiler | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private running: ((reason: ImportCancelled) => void) | null = null;
  retired = 0;
  held: string | null = null;
  readonly known: Array<ReadonlyArray<string>> = [];
  private readonly modelTables: ModelTableRunner = {
    modelTable: async (staged) => (await this.tableKernel).modelTable(staged),
  };
  private readonly tableKernel = layoutKernelForTests();

  constructor(
    private readonly loader: IPartBundleLoader,
    private readonly connectors: PartConnectorSource,
  ) {}

  openRecords(): void {}

  async prefetchRecords(): Promise<void> {}

  run(
    request: ImportRun,
    _transfer: Transferable[],
    onPlaced?: PlacementListener,
  ): Promise<ImportResult> {
    const turn = this.queue.then(() => this.alone(request, onPlaced));
    this.queue = turn.catch(() => undefined);
    return turn;
  }

  cancelImports(): void {
    const running = this.running;
    if (running === null) return;
    this.running = null;
    this.compiler = null;
    this.retired += 1;
    running(new ImportCancelled());
  }

  compilerIdentity(): Promise<string | null> {
    return engineModuleBytes("compiler").then((bytes) =>
      createHash("sha256").update(bytes).digest("hex"),
    );
  }

  async assemblePartFiles({
    files,
  }: {
    readonly files: ReadonlyArray<ChosenFileText>;
  }): Promise<ReadonlyArray<AssembledFileText>> {
    this.compiler ??= new BrickCompiler(await compiledCompiler());
    return this.compiler.assemblePartFiles(files);
  }

  async writeLayout({ layout }: { readonly layout: LayoutFileInput }): Promise<string> {
    this.compiler ??= new BrickCompiler(await compiledCompiler());
    return this.compiler.writeLayout(layout);
  }

  async layoutFrames(pieces: ReadonlyArray<LayoutFramePiece>): Promise<LayoutFrames> {
    this.compiler ??= new BrickCompiler(await compiledCompiler());
    return this.compiler.layoutFrames(pieces);
  }

  modelTable(staged: StagedModelTable): Promise<Uint32Array> {
    return this.modelTables.modelTable(staged);
  }

  private async alone(
    request: ImportRun,
    onPlaced: PlacementListener | undefined,
  ): Promise<ImportResult> {
    const { input } = request;
    if (input.kind !== "ldraw") throw new Error("this pool imports LDraw files only");
    const context = await this.loader.importContext(input.job.lod);
    this.compiler ??= new BrickCompiler(await compiledCompiler());
    const engine = new ModelImportEngine(
      this.compiler,
      new LdrawMirror(context.source, pinnedMirror),
      this.connectors,
      null,
      () => 0,
      [],
      servedShadow(context),
    );
    this.known.push(input.job.track?.pierCourses?.courses.map((course) => course.part) ?? []);
    const { promise: cancelled, reject } = Promise.withResolvers<never>();
    this.running = reject;
    try {
      const work = engine.importText(input.job, onPlaced);
      return await Promise.race([
        input.job.fileName === this.held ? work.then(() => cancelled) : work,
        cancelled,
      ]);
    } finally {
      this.running = null;
    }
  }

  rollingDiagnostics(): Promise<RollingDiagnosticsRows> {
    return Promise.reject(new Error("unused"));
  }
  layoutParts(): Promise<ReadonlyArray<LayoutPart>> {
    return Promise.reject(new Error("unused"));
  }
  studioSource(): Promise<StudioSource> {
    return Promise.reject(new Error("unused"));
  }
  blueBrickLayout(): Promise<BlueBrickLayout> {
    return Promise.reject(new Error("unused"));
  }
  blueBrickParts(): Promise<BlueBrickPartPlacements> {
    return Promise.reject(new Error("unused"));
  }
  thumbnail(): Promise<string> {
    return Promise.reject(new Error("unused"));
  }
  warmCompiler(): void {}
}
