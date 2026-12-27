import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative } from "node:path";
import {
  libraryReferences,
  modelStructure,
  parseLdraw,
  snapIncludeReferences,
  splitMultiPart,
} from "./ldraw/parse.ts";
import { byCodePoints } from "./code-point-order.ts";
import { fetchWithRetry, NETWORK, type RetryingFetch } from "./fetch-retry.ts";
import { pinnedDownloader } from "./github-archive-fallback.ts";
import { beingWritten, writeFileAtomically } from "./write-file-atomically.ts";
import {
  auditClosure,
  bundleClosure,
  SEARCH_DIRECTORIES,
  type AuditClosureFiles,
  type BundleClosureRoots,
  type ClosureFiles,
  type LdrawFiles,
} from "./ldraw-closure.ts";
import type {
  CatalogLocation,
  CatalogSource,
  CatalogSourceUse,
  OmrErrata,
  OmrErratum,
  OmrLibraryPin,
  Palette,
  PaletteModel,
} from "@brr/schema/bundle";

export interface ConnectivityLock {
  readonly source: Palette["source"];
  readonly files: Readonly<Record<string, string>>;
}

export interface AuditLock {
  readonly files: Readonly<Record<string, string>>;
  readonly absentParts: ReadonlyArray<string>;
  readonly connectivity: ConnectivityLock;
}

interface CatalogSourceLock {
  readonly use: CatalogSourceUse;
  readonly source: CatalogLocation;
  readonly files: Readonly<Record<string, string>>;
}

export type CatalogLock = Readonly<Record<string, CatalogSourceLock>>;

export interface InputLock {
  readonly source: Palette["source"];
  readonly files: Readonly<Record<string, string>>;
  readonly connectivity?: ConnectivityLock;
  readonly audit?: AuditLock;
  readonly catalog?: CatalogLock;
}

const RESTORE_CONCURRENCY = 16;
const NOT_FOUND = 404;

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function downloadUrl(source: CatalogLocation, path: string): string {
  const { repo, commit, root } = source;
  if (source.kind === "github-archive")
    return `https://codeload.github.com/${repo}/tar.gz/${commit}`;
  return ["https://raw.githubusercontent.com", repo, commit, root, path]
    .filter((segment) => segment !== "")
    .join("/");
}

export async function download(
  source: CatalogLocation,
  path: string,
  network: RetryingFetch = NETWORK,
): Promise<Uint8Array | undefined> {
  const url = downloadUrl(source, path);
  const { status, bytes } = await fetchWithRetry(url, network);
  if (status === NOT_FOUND) return undefined;
  if (bytes === null) throw new Error(`GET ${url} failed with ${status}`);
  return bytes;
}

function libraryReference(path: string): string {
  const directory = SEARCH_DIRECTORIES.find((prefix) => path.startsWith(prefix));
  return directory === undefined ? path : path.slice(directory.length);
}

function networkFiles(source: CatalogLocation, network: RetryingFetch = NETWORK): LdrawFiles {
  return {
    async read(paths) {
      const found = new Map<string, Uint8Array>();
      const pending = [...new Set(paths)];
      const worker = async (): Promise<void> => {
        for (let path = pending.shift(); path !== undefined; path = pending.shift()) {
          const bytes = await download(source, path, network);
          if (bytes !== undefined) found.set(path, bytes);
        }
      };
      await Promise.all(Array.from({ length: RESTORE_CONCURRENCY }, worker));
      return found;
    },
  };
}

export interface PinnedClosure {
  readonly closure: InputLock;
  readonly connectivity: ConnectivityLock;
}

export interface UserFile {
  readonly path: string;
  readonly source: string;
}

export function bundleRoots(
  palette: Palette,
  modelSources: ReadonlyArray<string>,
  studPrimitives: ReadonlyArray<string>,
  probeParts: ReadonlyArray<string>,
  userFiles: ReadonlyArray<UserFile>,
  libraryParts: ReadonlyArray<string>,
): BundleClosureRoots {
  return {
    config: palette.config,
    references: [
      ...new Set([
        ...palette.parts.map((part) => `${part.id}.dat`),
        ...studPrimitives,
        ...probeParts.map(libraryReference),
        ...modelSources.flatMap((source) => {
          const structure = modelStructure(source);
          return [...structure.parts, ...structure.inlinePartReferences];
        }),
        ...userFiles.flatMap(({ source }) => libraryReferences(source)),
        ...libraryParts,
      ]),
    ],
  };
}

export function auditSeeds(palette: Palette): string[] {
  return palette.audit.flatMap((group) => group.parts.map((part) => `${part}.dat`));
}

async function storeAll(
  directory: string,
  files: ReadonlyMap<string, Uint8Array>,
): Promise<Record<string, string>> {
  const pinned: Record<string, string> = {};
  for (const [path, bytes] of files) await storeInto(directory, pinned, path, bytes);
  return sortedRecord(pinned);
}

export async function fetchClosure(
  palette: Palette,
  roots: BundleClosureRoots,
  outDirectory: string,
  connectivityDirectory: string,
  patches: LdrawFiles,
): Promise<PinnedClosure> {
  const closure = await bundleClosure(
    roots,
    networkFiles(palette.source),
    networkFiles(palette.connectivitySource),
    patches,
  );
  return {
    closure: { source: palette.source, files: await storeAll(outDirectory, closure.files) },
    connectivity: {
      source: palette.connectivitySource,
      files: await storeAll(connectivityDirectory, closure.connectivity),
    },
  };
}

function sortedRecord(files: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).toSorted(([a], [b]) => byCodePoints(a, b)));
}

async function storeInto(
  directory: string,
  files: Record<string, string>,
  path: string,
  bytes: Uint8Array,
): Promise<void> {
  const target = join(directory, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, bytes);
  files[path] = sha256(bytes);
}

export async function fetchAuditInputs(
  palette: Palette,
  auditDirectory: string,
  connectivityDirectory: string,
  vocabularySnaps: ReadonlyArray<string>,
): Promise<AuditLock> {
  const audit = await auditClosure(
    auditSeeds(palette),
    vocabularySnaps,
    networkFiles(palette.source),
    networkFiles(palette.connectivitySource),
  );
  return {
    files: await storeAll(auditDirectory, audit.files),
    absentParts: audit.absentParts,
    connectivity: {
      source: palette.connectivitySource,
      files: await storeAll(connectivityDirectory, audit.connectivity),
    },
  };
}

function sameSource(a: CatalogLocation, b: CatalogLocation): boolean {
  return a.kind === b.kind && a.repo === b.repo && a.commit === b.commit && a.root === b.root;
}

async function unpinnedIncludes(
  connectivity: Readonly<Record<string, string>>,
  library: Readonly<Record<string, string>>,
  directory: string,
): Promise<string[]> {
  const problems: string[] = [];
  for (const path of Object.keys(connectivity)) {
    const text = await readFile(join(directory, path), "utf8").catch(() => undefined);
    if (text === undefined) continue;
    for (const reference of snapIncludeReferences(parseLdraw(text))) {
      if (SEARCH_DIRECTORIES.some((folder) => Object.hasOwn(library, folder + reference))) continue;
      problems.push(
        `${path} includes ${reference}, which the pinned closure leaves out; run fetch-ldraw`,
      );
    }
  }
  return problems;
}

export async function verifyConnectivity(
  lock: ConnectivityLock,
  source: Palette["source"],
  directory: string,
  library: Readonly<Record<string, string>>,
): Promise<string[]> {
  const stale = sameSource(lock.source, source)
    ? []
    : [
        `ldraw.lock.json pins LDCad connectivity from ${lock.source.repo}@${lock.source.commit}, but the palette names ${source.repo}@${source.commit}; run fetch-ldraw`,
      ];
  return [
    ...stale,
    ...(await hashProblems(lock.files, directory)),
    ...(await unpinnedIncludes(lock.files, library, directory)),
  ];
}

export async function fetchCatalogSources(
  sources: ReadonlyArray<CatalogSource>,
  catalogDirectory: string,
): Promise<CatalogLock> {
  const lock: Record<string, CatalogSourceLock> = {};
  for (const { name, use, source, files } of sources) {
    const pinned: Record<string, string> = {};
    for (const path of files) {
      const bytes = await download(source, path);
      if (!bytes) throw new Error(`catalog source ${name}: ${path} is missing from ${source.repo}`);
      await storeInto(catalogSourceDirectory(catalogDirectory, name), pinned, path, bytes);
    }
    lock[name] = { use, source, files: sortedRecord(pinned) };
  }
  return lock;
}

export function catalogSourceDirectory(catalogDirectory: string, name: string): string {
  return join(catalogDirectory, name);
}

export async function verifyCatalogSources(
  catalog: CatalogLock,
  catalogDirectory: string,
  use: CatalogSourceUse,
): Promise<string[]> {
  const problems: string[] = [];
  for (const [name, entry] of Object.entries(catalog)) {
    if (entry.use !== use) continue;
    problems.push(
      ...(await hashProblems(entry.files, catalogSourceDirectory(catalogDirectory, name))),
    );
  }
  return problems;
}

export async function hashProblems(
  files: Readonly<Record<string, string>>,
  directory: string,
): Promise<string[]> {
  const problems: string[] = [];
  for (const [path, expected] of Object.entries(files)) {
    let bytes: Uint8Array;
    try {
      bytes = await readFile(join(directory, path));
    } catch {
      problems.push(`missing ${join(directory, path)}`);
      continue;
    }
    if (sha256(bytes) !== expected) problems.push(`hash mismatch ${join(directory, path)}`);
  }
  return problems;
}

export interface RestoreResult {
  readonly present: number;
  readonly downloaded: number;
  readonly pruned: number;
}

async function hasPinnedBytes(path: string, expected: string): Promise<boolean> {
  try {
    return sha256(await readFile(path)) === expected;
  } catch {
    return false;
  }
}

export async function restoreFiles(
  source: CatalogLocation,
  files: Readonly<Record<string, string>>,
  directory: string,
  network: RetryingFetch = NETWORK,
): Promise<RestoreResult> {
  const pending = Object.entries(files);
  const remaining = new Set(Object.keys(files));
  const downloadPinned = pinnedDownloader(
    source,
    () => [...remaining],
    network,
    (path) => download(source, path, network),
  );
  let present = 0;
  let downloaded = 0;
  const worker = async (): Promise<void> => {
    for (let entry = pending.shift(); entry !== undefined; entry = pending.shift()) {
      const [path, expected] = entry;
      const target = join(directory, path);
      if (await hasPinnedBytes(target, expected)) {
        present += 1;
        remaining.delete(path);
        continue;
      }
      const bytes = await downloadPinned.read(path, expected);
      if (!bytes)
        throw new Error(`pinned file ${path} is missing from ${source.repo}@${source.commit}`);
      if (sha256(bytes) !== expected) throw new Error(`hash mismatch ${path} from ${source.repo}`);
      await writeFileAtomically(target, bytes);
      remaining.delete(path);
      downloaded += 1;
    }
  };
  const workers = Array.from({ length: RESTORE_CONCURRENCY }, worker);
  try {
    await Promise.all(workers);
  } catch (error) {
    pending.length = 0;
    throw error;
  } finally {
    await Promise.allSettled(workers);
    await downloadPinned.close();
  }
  const unpinned = (await listFiles(directory)).filter(
    (path) => !(path in files) && !beingWritten(basename(path)),
  );
  await Promise.all(unpinned.map((path) => rm(join(directory, path))));
  return { present, downloaded, pruned: unpinned.length };
}

export async function verifyAuditInputs(
  audit: AuditLock,
  auditDirectory: string,
  connectivityDirectory: string,
): Promise<string[]> {
  return [
    ...(await hashProblems(audit.files, auditDirectory)),
    ...(await hashProblems(audit.connectivity.files, connectivityDirectory)),
    ...(await unpinnedIncludes(audit.connectivity.files, audit.files, connectivityDirectory)),
  ];
}

async function listFiles(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => relative(directory, join(entry.parentPath, entry.name)).replaceAll("\\", "/"));
}

export async function verifyClosure(lock: InputLock, directory: string): Promise<string[]> {
  const problems: string[] = [];
  const present = new Set(await listFiles(directory));
  for (const [path, expected] of Object.entries(lock.files)) {
    if (!present.has(path)) {
      problems.push(`missing ${path}`);
      continue;
    }
    const actual = sha256(await readFile(join(directory, path)));
    if (actual !== expected) problems.push(`hash mismatch ${path}`);
    present.delete(path);
  }
  for (const extra of present) problems.push(`unpinned file ${extra}`);
  return problems;
}

export interface ModelRoots {
  readonly omr: string;
  readonly generated: string;
}

export function modelPath(model: PaletteModel, roots: ModelRoots): string {
  switch (model.origin) {
    case "omr":
      return join(roots.omr, model.file);
    case "generated":
      return join(roots.generated, model.file);
    default: {
      const unknown: never = model.origin;
      throw new Error(`unknown model origin ${String(unknown)}`);
    }
  }
}

export function omrFiles(
  models: ReadonlyArray<PaletteModel>,
  errata: OmrErrata,
): Record<string, string> {
  return Object.fromEntries([
    ...errata.errata.map((e) => [e.file, e.sha256]),
    ...models.filter((model) => model.origin === "omr").map((m) => [m.file, m.sha256]),
  ]);
}

export async function verifyModels(
  models: ReadonlyArray<PaletteModel>,
  roots: ModelRoots,
): Promise<string[]> {
  const problems: string[] = [];
  for (const model of models) {
    const path = modelPath(model, roots);
    const actual = await readFile(path).then(sha256, () => undefined);
    if (actual === undefined) problems.push(`missing ${path}`);
    else if (actual !== model.sha256) problems.push(`hash mismatch ${path}`);
  }
  return problems;
}

function evidenceLines(erratum: OmrErratum): ReadonlyArray<{ line: number; text: string }> {
  switch (erratum.evidence.kind) {
    case "mirror-twin":
      return [erratum.evidence.twin];
    case "wall-course":
      return erratum.evidence.course;
    case "connector-seat":
      return [erratum.evidence.misses, erratum.evidence.seat];
    case "inventory-colour":
    case "inventory-part":
      return [];
    default: {
      const unknown: never = erratum.evidence;
      throw new Error(`unknown erratum evidence ${String(unknown)}`);
    }
  }
}

interface PinnedOmrFile {
  readonly file: string;
  readonly sha256: string;
  readonly path: string;
  readonly pinner: string;
}

function pinnedOmrFile(
  erratum: OmrErratum,
  models: ReadonlyArray<PaletteModel>,
  roots: ModelRoots,
  library: OmrLibraryPin | null,
): PinnedOmrFile | null {
  const model = models.find((m) => m.name === erratum.model && m.origin === "omr");
  if (model) {
    return {
      file: model.file,
      sha256: model.sha256,
      path: modelPath(model, roots),
      pinner: "palette",
    };
  }
  const libraryFile = `${erratum.model}.mpd`;
  const listed = library?.files[libraryFile];
  if (listed === undefined) return null;
  return {
    file: libraryFile,
    sha256: listed.sha256,
    path: join(roots.omr, libraryFile),
    pinner: "OMR library",
  };
}

export async function verifyOmrErrata(
  errata: OmrErrata,
  models: ReadonlyArray<PaletteModel>,
  roots: ModelRoots,
  library: OmrLibraryPin | null = null,
): Promise<string[]> {
  const problems: string[] = [];
  for (const erratum of errata.errata) {
    const at = `${erratum.model} line ${erratum.line}`;
    const model = pinnedOmrFile(erratum, models, roots, library);
    if (!model) {
      problems.push(
        `erratum for ${at}: no OMR model ${erratum.model} in the palette or the OMR library`,
      );
      continue;
    }
    if (model.file !== erratum.file || model.sha256 !== erratum.sha256) {
      problems.push(
        `erratum for ${at} pins ${erratum.file} ${erratum.sha256}, but the ${model.pinner} pins ${model.file} ${model.sha256}; re-check it against the new file`,
      );
      continue;
    }
    const bytes = await readFile(model.path).catch(() => undefined);
    if (!bytes) {
      problems.push(`erratum for ${at}: ${model.file} is missing`);
      continue;
    }
    if (sha256(bytes) !== erratum.sha256) {
      problems.push(`erratum for ${at}: ${model.file} no longer hashes to ${erratum.sha256}`);
      continue;
    }
    const lines = new TextDecoder("latin1").decode(bytes).split("\n");
    for (const { line, text } of [
      { line: erratum.line, text: erratum.from },
      ...evidenceLines(erratum),
    ]) {
      const found = lines[line - 1]?.replace(/\r$/u, "");
      if (found !== text) {
        problems.push(
          `erratum for ${at}: line ${line} reads ${JSON.stringify(found)}, not ${JSON.stringify(text)}`,
        );
      }
    }
  }
  return problems;
}

function distinct(values: ReadonlyArray<string>): string {
  return [...new Set(values.filter((value) => value !== ""))].toSorted().join("; ");
}

export async function renderModelAttribution(
  models: ReadonlyArray<PaletteModel>,
  roots: ModelRoots,
  errata: OmrErrata,
): Promise<string> {
  const rows: string[] = [];
  for (const model of models) {
    const headers = modelStructure(await readFile(modelPath(model, roots), "utf8")).modelSections;
    rows.push(
      `| ${model.name} | ${headers.length} | ${distinct(headers.map((h) => h.author))} | ${distinct(headers.map((h) => h.license))} | ${model.source} (retrieved ${model.retrieved}) |`,
    );
  }
  return [
    "## Models",
    "",
    "Model files pinned by SHA-256 in `tools/asset-pipeline/palette.json` (shipped in the part bundle) and `tools/asset-pipeline/fixture-models.json` (baked only into the test fixture bundle). OMR models are files from the LDraw Official Model Repository, restored unmodified into `.cache/omr` by `restore-ldraw` and baked with the line errata listed under *Modified from OMR*; the generated scenes are committed under `docs/verified-facts/scenes`. Authors and licenses are collected from every submodel the model reaches.",
    "",
    "| Model | Sections | Authors | Licenses | Source |",
    "|---|---|---|---|---|",
    ...rows,
    "",
    "### Modified from OMR",
    "",
    "The bake applies these line errata from `tools/asset-pipeline/omr-errata.json` to the OMR files above, and the import applies each to an imported file whose bytes are exactly the pinned file, including More sets files named here that the palette doesn't carry. Each is pinned to the file's SHA-256. A geometry erratum is proved from the model's own geometry; a colour or part erratum, from the set's pinned Rebrickable inventory, which lists that colour or that related part where the file's pair was never produced. `verify-ldraw` and the bake fail if a pin or a line no longer matches, and `inventory-errata --check` fails if the inventories now give other errata.",
    "",
    "| Model | Line | From | To | Evidence |",
    "|---|---|---|---|---|",
    ...errata.errata.map(
      (e) => `| ${e.model} | ${e.line} | \`${e.from}\` | \`${e.to}\` | ${e.evidence.summary} |`,
    ),
    "",
  ].join("\n");
}

export async function renderAttribution(lock: InputLock, directory: string): Promise<string> {
  const rows: string[] = [];
  for (const path of Object.keys(lock.files)) {
    const { header } = parseLdraw(await readFile(join(directory, path), "utf8"));
    const license = header.license === "" ? "(no !LICENSE line)" : header.license;
    rows.push(`| \`${path}\` | ${header.title} | ${header.author} | ${license} |`);
  }
  const { repo, commit, root } = lock.source;
  return [
    "# Test fixture attribution",
    "",
    "The LDraw files listed below are unmodified copies from the LDraw parts library, fetched from the",
    `GitHub mirror \`${repo}\` at commit \`${commit}\` (\`${root}\`) and pinned by SHA-256 in`,
    "`tools/asset-pipeline/ldraw.lock.json`. They aren't committed: `pnpm --filter @brr/asset-pipeline",
    "restore-ldraw` downloads them into `.cache/ldraw` and checks every hash. LDraw parts are © their",
    "authors and redistributed under the license named in each file's `!LICENSE` header. See",
    "https://www.ldraw.org/ for the library.",
    "",
    "LEGO® is a trademark of the LEGO Group, which does not sponsor, authorize or endorse this project.",
    "",
    "| File | Title | Author | License |",
    "|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}

const HISTORY_META = "!HISTORY";
const TEST_DATA_EXTENSIONS = [".mpd", ".ldr"];

function isTestData(name: string): boolean {
  return TEST_DATA_EXTENSIONS.some((extension) => name.endsWith(extension));
}

export async function readUserFiles(repoRoot: string, directory: string): Promise<UserFile[]> {
  const names = (await readdir(join(repoRoot, directory))).filter(isTestData).toSorted();
  return Promise.all(
    names.map(async (name) => {
      const path = join(directory, name);
      return { path, source: await readFile(join(repoRoot, path), "utf8") };
    }),
  );
}

export function pinsReference(lock: InputLock, reference: string): boolean {
  return SEARCH_DIRECTORIES.some((directory) => `${directory}${reference}` in lock.files);
}

function unreachablePin(name: string, path: string): string {
  return `${name}: no input reaches ${path}`;
}

function pinDrift(
  name: string,
  pinned: Readonly<Record<string, string>>,
  fresh: ReadonlyMap<string, Uint8Array>,
): string[] {
  const hashes = new Map([...fresh].map(([path, bytes]) => [path, sha256(bytes)] as const));
  const changes: string[] = [];
  for (const path of [...hashes.keys()].toSorted(byCodePoints)) {
    const before = pinned[path];
    if (before === undefined) changes.push(`${name}: a fresh fetch would add ${path}`);
    else if (before !== hashes.get(path))
      changes.push(`${name}: a fresh fetch would change ${path}`);
  }
  for (const path of Object.keys(pinned).toSorted(byCodePoints)) {
    if (!hashes.has(path))
      changes.push(`${unreachablePin(name, path)}, so a fresh fetch would drop it`);
  }
  return changes;
}

function listDrift(
  name: string,
  pinned: ReadonlyArray<string>,
  fresh: ReadonlyArray<string>,
): string[] {
  const before = new Set(pinned);
  const after = new Set(fresh);
  return [
    ...fresh
      .filter((item) => !before.has(item))
      .map((item) => `${name}: a fresh fetch would add ${item}`),
    ...pinned
      .filter((item) => !after.has(item))
      .map((item) => `${name}: a fresh fetch would drop ${item}`),
  ];
}

function sourceDrift(
  name: string,
  pinned: CatalogLocation | undefined,
  fresh: CatalogLocation,
): string[] {
  if (pinned !== undefined && sameSource(pinned, fresh)) return [];
  return [`${name}: a fresh fetch would pin ${fresh.repo}@${fresh.commit}`];
}

function catalogDrift(pinned: CatalogLock, sources: ReadonlyArray<CatalogSource>): string[] {
  const changes: string[] = [];
  for (const { name, use, source, files } of sources) {
    const entry = pinned[name];
    const label = `ldraw.lock.json catalog.${name}`;
    if (entry === undefined) {
      changes.push(`${label}: a fresh fetch would add it`);
      continue;
    }
    if (entry.use !== use) changes.push(`${label}: a fresh fetch would set use ${use}`);
    changes.push(...sourceDrift(label, entry.source, source));
    changes.push(...listDrift(`${label} files`, Object.keys(entry.files), files));
  }
  const named = new Set(sources.map(({ name }) => name));
  for (const name of Object.keys(pinned)) {
    if (!named.has(name))
      changes.push(`ldraw.lock.json catalog.${name}: a fresh fetch would drop it`);
  }
  return changes;
}

export function lockDrift(
  lock: InputLock,
  palette: Pick<Palette, "source" | "connectivitySource" | "catalogSources">,
  bundle: ClosureFiles,
  audit: AuditClosureFiles,
): string[] {
  return [
    ...sourceDrift("ldraw.lock.json source", lock.source, palette.source),
    ...pinDrift("ldraw.lock.json files", lock.files, bundle.files),
    ...sourceDrift(
      "ldraw.lock.json connectivity",
      lock.connectivity?.source,
      palette.connectivitySource,
    ),
    ...pinDrift(
      "ldraw.lock.json connectivity",
      lock.connectivity?.files ?? {},
      bundle.connectivity,
    ),
    ...pinDrift("ldraw.lock.json audit", lock.audit?.files ?? {}, audit.files),
    ...listDrift(
      "ldraw.lock.json audit absentParts",
      lock.audit?.absentParts ?? [],
      audit.absentParts,
    ),
    ...sourceDrift(
      "ldraw.lock.json audit connectivity",
      lock.audit?.connectivity.source,
      palette.connectivitySource,
    ),
    ...pinDrift(
      "ldraw.lock.json audit connectivity",
      lock.audit?.connectivity.files ?? {},
      audit.connectivity,
    ),
    ...catalogDrift(lock.catalog ?? {}, palette.catalogSources),
  ];
}

const PIN_SECTIONS: ReadonlyArray<
  readonly [string, (lock: InputLock) => Readonly<Record<string, string>>]
> = [
  ["ldraw.lock.json files", (lock) => lock.files],
  ["ldraw.lock.json connectivity", (lock) => lock.connectivity?.files ?? {}],
  ["ldraw.lock.json audit", (lock) => lock.audit?.files ?? {}],
  ["ldraw.lock.json audit connectivity", (lock) => lock.audit?.connectivity.files ?? {}],
];

export function droppedPins(previous: InputLock, next: InputLock): string[] {
  return PIN_SECTIONS.flatMap(([name, pins]) => {
    const kept = pins(next);
    return Object.keys(pins(previous))
      .filter((path) => kept[path] === undefined)
      .toSorted(byCodePoints)
      .map((path) => `${unreachablePin(name, path)}, so fetch-ldraw dropped it`);
  });
}

export async function renderTestDataAttribution(
  repoRoot: string,
  directories: ReadonlyArray<string>,
): Promise<string> {
  const rows: string[] = [];
  for (const directory of directories) {
    const names = (await readdir(join(repoRoot, directory))).filter(isTestData);
    for (const name of names.toSorted()) {
      const path = join(directory, name);
      for (const section of splitMultiPart(await readFile(join(repoRoot, path), "utf8"))) {
        const { header, lines } = parseLdraw(section.source);
        const history = lines.flatMap((line) =>
          line.kind === "meta" && line.tokens[0] === HISTORY_META
            ? [line.tokens.slice(1).join(" ")]
            : [],
        );
        const license = header.license === "" ? "(no !LICENSE line)" : header.license;
        rows.push(
          `| \`${path}\` | \`${section.name}\` | ${header.author} | ${license} | ${history.join("; ")} |`,
        );
      }
    }
  }
  return [
    "## Test data",
    "",
    "Committed LDraw test inputs, one row per section. Sections modified from LDraw library parts keep the part's author and license and say what changed in `!HISTORY`.",
    "",
    "| File | Section | Author | License | History |",
    "|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}
