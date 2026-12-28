import { ldrawFileText } from "@brr/catalog/ldraw-file-text";
import {
  BundleIndex,
  ConnectorIndexFile,
  ConnectorPackFile,
  LibraryBakeBucket,
  LibraryBakeIndex,
  LibraryConnectorsIndex,
  LibraryFilesFile,
  PartTableFile,
  ShadowLibraryIndex,
  contentAddressedFile,
  contentDigestOf,
  libraryBakeBucket,
  unpackSortedPaths,
} from "@brr/schema/bundle";
import { decode, type Decoded } from "@brr/schema/decode";
import { referencedImports } from "@brr/schema/world";
import {
  contentSha256,
  type IAssetCache,
  type IClubLibraryRepository,
  type IWorldRepository,
} from "@brr/storage";
import { errorText, storageIsFull } from "../edit/error-text.ts";
import type { IEditor } from "../edit/editor.ts";
import type { IModelImporter } from "../import/worker-model-importer.ts";

export type OfflineGroup = "editor" | "world" | "library" | "models";

const GROUPS: ReadonlyArray<{ readonly id: OfflineGroup; readonly title: string }> = [
  { id: "editor", title: "Editor" },
  { id: "world", title: "Saved world and model files" },
  { id: "library", title: "Library at every level of detail" },
  { id: "models", title: "Parts for your models and club library" },
];

const DATA_CACHE = "brr-offline-data";
const DOWNLOADS_AT_ONCE = 8;
const FETCH_TIMEOUT_MS = 60_000;
const WORKER_WAIT_MS = 60_000;
const WORKER_REPLY_MS = 10_000;
const PROGRESS_MS = 200;
const BUNDLE_FILE = /^(?:[^\s"/]+\/)*[^\s"/]+\.[0-9a-f]{16}\.(?:bin|glb|glyph|json|png|wasm)$/u;
const STUDIO_FILE = /\.io$/iu;
const LDRAW_REFERENCE = /^\s*1\s+(?:\S+\s+){13}(.+?)\s*$/u;
const SEARCH_PREFIXES = ["p/8/", "parts/", "p/"] as const;
const utf8 = new TextDecoder();

export interface OfflineMissing {
  readonly id: string;
  readonly group: OfflineGroup;
  readonly name: string;
  readonly reason: string;
}

export interface OfflineReport {
  readonly worldId: string | null;
  readonly worldName: string;
  readonly ready: boolean;
  readonly groups: ReadonlyArray<{
    readonly id: OfflineGroup;
    readonly title: string;
    readonly total: number;
    readonly kept: number;
  }>;
  readonly missing: ReadonlyArray<OfflineMissing>;
  readonly persistent: boolean;
  readonly cancelled?: boolean;
}

export interface OfflinePreparationView {
  readonly phase: "idle" | "checking" | "downloading";
  readonly checked: number;
  readonly downloaded: number;
  readonly report: OfflineReport | null;
  readonly error: string | null;
  readonly cancelling?: boolean;
}

export interface IOfflinePreparation {
  view(): OfflinePreparationView;
  subscribe(listener: () => void): () => void;
  check(): Promise<void>;
  download(): Promise<void>;
  cancel(): void;
}

export interface OfflinePreparationDeps {
  readonly editor: Pick<IEditor, "snapshot" | "saveWorld" | "keepStoredWorld">;
  readonly worlds: Pick<
    IWorldRepository,
    "peek" | "importedFile" | "kits" | "kitArchive" | "readArchive" | "readPlanArchive"
  >;
  readonly assets: Pick<IAssetCache, "get">;
  readonly club: Pick<IClubLibraryRepository, "read" | "bytes">;
  readonly importer: Pick<IModelImporter, "studioSource">;
  readonly bundleBaseUrl: string;
  readonly manifestFile: string;
  readonly libraryBakeBaseUrl: string | null;
  readonly libraryConnectorsBaseUrl: string | null;
  readonly shadowLibraryBaseUrl: string | null;
  readonly ldrawLibraryBaseUrl: string | null;
  readonly registerWorker: (() => Promise<ServiceWorkerRegistration>) | null;
}

interface Wanted {
  readonly url: string;
  readonly group: OfflineGroup;
  readonly keys: readonly string[];
  readonly sha256?: string;
  readonly manifest?: boolean;
}

interface Entry {
  readonly group: OfflineGroup;
  readonly name: string;
  kept: boolean;
  reason: string;
}

interface ShellInfo {
  readonly cache: string;
  readonly shell: readonly string[];
}

function directory(url: string): string {
  return new URL(url.replace(/\/?$/u, "/"), document.baseURI).href;
}

function fileName(url: string): string {
  const path = new URL(url).pathname;
  const name = path.slice(path.lastIndexOf("/") + 1);
  try {
    return decodeURIComponent(name).replace(/\.[0-9a-f]{16}(\.[a-z0-9]+)$/u, "$1");
  } catch {
    return name;
  }
}

async function parallel<T>(items: Iterable<T>, run: (item: T) => Promise<void>): Promise<void> {
  const iterator = items[Symbol.iterator]();
  const lane = async (): Promise<void> => {
    for (let next = iterator.next(); !next.done; next = iterator.next()) {
      await run(next.value);
    }
  };
  await Promise.all(Array.from({ length: DOWNLOADS_AT_ONCE }, lane));
}

function referencedFiles(value: unknown, into: Set<string> = new Set()): Set<string> {
  if (typeof value === "string") {
    if (BUNDLE_FILE.test(value)) into.add(value);
  } else if (Array.isArray(value)) {
    for (const item of value) referencedFiles(item, into);
  } else if (typeof value === "object" && value !== null) {
    for (const item of Object.values(value)) referencedFiles(item, into);
  }
  return into;
}

function normalized(reference: string): string {
  return reference.trim().replaceAll("\\", "/").toLowerCase();
}

function modelReferences(text: string): string[] {
  const found = new Set<string>();
  for (const line of text.split(/\r\n|\r|\n/u)) {
    const reference = LDRAW_REFERENCE.exec(line)?.[1];
    if (reference !== undefined) found.add(normalized(reference));
  }
  return [...found];
}

function embeddedFiles(text: string, into: Map<string, string>): void {
  let name: string | null = null;
  let lines: string[] = [];
  for (const line of text.split(/\r\n|\r|\n/u)) {
    const start = /^\s*0\s+FILE\s+(.+?)\s*$/iu.exec(line)?.[1];
    if (start !== undefined || /^\s*0\s+NOFILE\s*$/iu.test(line)) {
      if (name !== null) into.set(name, lines.join("\n"));
      name = start === undefined ? null : normalized(start);
      lines = [];
    } else if (name !== null) {
      lines.push(line);
    }
  }
  if (name !== null) into.set(name, lines.join("\n"));
}

function resolveLibraryFile(reference: string, files: ReadonlySet<string>): string | null {
  for (const prefix of SEARCH_PREFIXES) {
    const path = `${prefix}${reference}`;
    if (files.has(path)) return path;
  }
  return files.has(reference) ? reference : null;
}

function partId(path: string): string {
  const reference = path.startsWith("parts/")
    ? path.slice("parts/".length)
    : path.startsWith("p/")
      ? path.slice("p/".length)
      : path;
  return `ldraw:${reference.replace(/(\.dat)+$/u, "").replaceAll("/", "-")}`;
}

function shellInfo(value: unknown): ShellInfo | null {
  if (
    typeof value !== "object" ||
    value === null ||
    !("cache" in value) ||
    !("shell" in value) ||
    typeof value.cache !== "string" ||
    !Array.isArray(value.shell)
  ) {
    return null;
  }
  return {
    cache: value.cache,
    shell: value.shell.filter((url): url is string => typeof url === "string"),
  };
}

interface Retention {
  readonly world: string;
  readonly urls: readonly string[];
  readonly replace: boolean;
}

function askWorker(
  worker: ServiceWorker,
  retention?: Retention,
): Promise<ShellInfo | string | null> {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const finish = (value: ShellInfo | string | null): void => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), WORKER_REPLY_MS);
    channel.port1.addEventListener("message", (event: MessageEvent<unknown>) => {
      const data = event.data;
      if (
        typeof data === "object" &&
        data !== null &&
        "error" in data &&
        typeof data.error === "string"
      ) {
        finish(data.error);
      } else {
        finish(shellInfo(data));
      }
    });
    channel.port1.start();
    try {
      worker.postMessage(
        retention === undefined
          ? { prepareOffline: [] }
          : {
              prepareOffline: retention.urls,
              world: retention.world,
              replace: retention.replace,
            },
        [channel.port2],
      );
    } catch (error) {
      finish(errorText(error));
    }
  });
}

function activeWorker(registration: ServiceWorkerRegistration): Promise<ServiceWorker | null> {
  if (registration.active !== null) return Promise.resolve(registration.active);
  const worker = registration.installing ?? registration.waiting;
  if (worker === null) return Promise.resolve(null);
  return new Promise((resolve) => {
    const finish = (value: ServiceWorker | null): void => {
      clearTimeout(timer);
      worker.removeEventListener("statechange", changed);
      resolve(value);
    };
    const changed = (): void => {
      if (worker.state === "activated") finish(worker);
      else if (worker.state === "redundant") finish(null);
    };
    const timer = setTimeout(() => finish(null), WORKER_WAIT_MS);
    worker.addEventListener("statechange", changed);
    changed();
  });
}

async function offlineWorker(
  download: boolean,
  register: (() => Promise<ServiceWorkerRegistration>) | null,
): Promise<ServiceWorker | null> {
  if (!("serviceWorker" in navigator)) return null;
  let registration = await navigator.serviceWorker.getRegistration("/");
  if (
    download &&
    register !== null &&
    (registration === undefined || registration.active === null)
  ) {
    registration = await register();
  }
  if (registration === undefined) return null;
  return download ? activeWorker(registration) : registration.active;
}

const FULL_STORAGE = "This browser's storage for the site is full. Free some space and try again.";
const CANCELLED = "Download cancelled. Download again to get the remaining files.";

async function network(run: PreparationRun, url: string, reload = false): Promise<Response> {
  run.requireDownload();
  if (!navigator.onLine) throw new Error("You're offline. Connect to the internet and try again.");
  const response = await fetch(url, {
    signal: AbortSignal.any([AbortSignal.timeout(FETCH_TIMEOUT_MS), run.stopping.signal]),
    ...(reload ? { cache: "reload" as const } : {}),
  });
  if (!response.ok) throw new Error(`The server answered ${response.status}.`);
  return response;
}

class PreparationRun {
  readonly entries = new Map<string, Entry>();
  private readonly running = new Map<string, Promise<Uint8Array | null>>();
  readonly dataUrls = new Set<string>();
  readonly stopping = new AbortController();
  worker: ServiceWorker | null = null;
  shell: ShellInfo | null = null;
  checked = 0;
  downloaded = 0;
  cancelled = false;
  stopped: string | null = null;

  private constructor(
    readonly deps: OfflinePreparationDeps,
    readonly download: boolean,
    private readonly data: Cache,
    private readonly cached: Set<string>,
    private readonly progress: () => void,
  ) {}

  static async open(
    deps: OfflinePreparationDeps,
    download: boolean,
    progress: () => void,
  ): Promise<PreparationRun> {
    const data = await caches.open(DATA_CACHE);
    const cached = new Set((await data.keys()).map((request) => request.url));
    return new PreparationRun(deps, download, data, cached, progress);
  }

  cancel(): void {
    this.cancelled = true;
    this.stop(CANCELLED);
  }

  stop(reason: string): void {
    this.stopped ??= reason;
    this.stopping.abort();
  }

  requireDownload(): void {
    if (this.stopped !== null) throw new Error(this.stopped);
  }

  failure(error: unknown): string {
    if (storageIsFull(error)) this.stop(FULL_STORAGE);
    return this.stopped ?? errorText(error);
  }

  mark(id: string, group: OfflineGroup, name: string, kept: boolean, reason = ""): void {
    this.entries.set(id, { group, name, kept, reason });
  }

  private async valid(wanted: Wanted, bytes: Uint8Array): Promise<boolean> {
    if (wanted.manifest === true) {
      try {
        return decode(BundleIndex, JSON.parse(utf8.decode(bytes))).ok;
      } catch {
        return false;
      }
    }
    const digest = wanted.sha256 ?? contentDigestOf(new URL(wanted.url).pathname);
    if (digest === null) return true;
    return (await contentSha256(bytes)).startsWith(digest);
  }

  private async stored(wanted: Wanted): Promise<Uint8Array | null> {
    if (this.cached.has(wanted.url)) {
      const response = await this.data.match(wanted.url);
      if (response !== undefined && response.type !== "opaque") {
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (await this.valid(wanted, bytes)) return bytes;
      }
      if (this.download) await this.data.delete(wanted.url);
      this.cached.delete(wanted.url);
    }
    return (await this.asset(wanted)) ?? null;
  }

  private async asset(wanted: Wanted): Promise<Uint8Array | undefined> {
    for (const key of wanted.keys) {
      const bytes = await this.deps.assets.get(key).catch(() => undefined);
      if (bytes !== undefined && (await this.valid(wanted, bytes))) return bytes;
    }
    return undefined;
  }

  async bytes(wanted: Wanted): Promise<Uint8Array | null> {
    const running = this.running.get(wanted.url);
    if (running !== undefined) return running;
    const known = this.entries.get(wanted.url);
    if (known !== undefined) {
      if (!known.kept) return null;
      return this.stored(wanted);
    }
    const loading = this.load(wanted).finally(() => this.running.delete(wanted.url));
    this.running.set(wanted.url, loading);
    return loading;
  }

  async ensure(wanted: Wanted): Promise<boolean> {
    const running = this.running.get(wanted.url);
    if (running !== undefined) return (await running) !== null;
    const known = this.entries.get(wanted.url);
    if (known !== undefined) return known.kept;
    return (await this.bytes(wanted)) !== null;
  }

  private async load(wanted: Wanted): Promise<Uint8Array | null> {
    const name = fileName(wanted.url);
    this.mark(wanted.url, wanted.group, name, false, "Not downloaded yet.");
    const entry = this.entries.get(wanted.url);
    if (entry === undefined) return null;
    try {
      if (this.cancelled) throw new Error(CANCELLED);
      let bytes = await this.stored(wanted);
      if (bytes !== null && !this.cached.has(wanted.url)) {
        this.requireDownload();
        await this.data.put(wanted.url, new Response(new Uint8Array(bytes), { status: 200 }));
        this.cached.add(wanted.url);
      }
      if (bytes === null && this.download) {
        const response = await network(this, wanted.url);
        bytes = new Uint8Array(await response.arrayBuffer());
        if (!(await this.valid(wanted, bytes))) {
          throw new Error("The downloaded file is damaged. Try again.");
        }
        if (this.stopped !== null) throw new Error(this.stopped);
        const headers = new Headers();
        const type = response.headers.get("content-type");
        if (type !== null) headers.set("content-type", type);
        await this.data.put(
          wanted.url,
          new Response(new Uint8Array(bytes), { status: 200, headers }),
        );
        this.cached.add(wanted.url);
        this.downloaded++;
      }
      if (bytes !== null) {
        entry.kept = true;
        entry.reason = "";
        if (this.cached.has(wanted.url)) this.dataUrls.add(wanted.url);
      } else if (this.stopped !== null) {
        entry.reason = this.stopped;
      }
      return bytes;
    } catch (error) {
      entry.kept = false;
      entry.reason = this.failure(error);
      return null;
    } finally {
      this.checked++;
      this.progress();
    }
  }

  async json<T>(wanted: Wanted, read: (input: unknown) => Decoded<T>): Promise<T | null> {
    const value = await this.rawJson(wanted);
    if (value === undefined) return null;
    const decoded = read(value);
    if (decoded.ok) return decoded.value;
    this.invalidate(wanted.url, "This file couldn't be read. Try downloading it again.");
    return null;
  }

  async rawJson(wanted: Wanted): Promise<unknown> {
    const bytes = await this.bytes(wanted);
    if (bytes === null) return undefined;
    try {
      return JSON.parse(utf8.decode(bytes)) as unknown;
    } catch {
      this.invalidate(wanted.url, "This file couldn't be read. Try downloading it again.");
      return undefined;
    }
  }

  private invalidate(url: string, reason: string): void {
    const entry = this.entries.get(url);
    if (entry !== undefined) {
      entry.kept = false;
      entry.reason = reason;
    }
    void this.data.delete(url).catch(() => false);
  }

  async verify(): Promise<void> {
    const removed = (url: string): void => {
      const entry = this.entries.get(url);
      if (entry !== undefined && entry.kept) {
        entry.kept = false;
        entry.reason = "The browser removed this file. Download it again.";
      }
    };
    const keys = new Set((await this.data.keys()).map((request) => request.url));
    for (const url of this.dataUrls) {
      if (!keys.has(url)) removed(url);
    }
    if (this.shell !== null) {
      const shell = (await caches.has(this.shell.cache))
        ? new Set(
            (await (await caches.open(this.shell.cache)).keys()).map((request) => request.url),
          )
        : new Set<string>();
      for (const url of this.shell.shell) {
        if (!shell.has(url)) removed(url);
      }
    }
  }
}

interface ModelText {
  readonly name: string;
  readonly text: string;
  readonly embedded: ReadonlyMap<string, string>;
}

function pinned(
  base: string,
  prefix: string,
  pin: { readonly file: string; readonly sha256: string },
): Wanted {
  const file = contentAddressedFile(pin.file, pin.sha256);
  return external(base, prefix, file, pin.sha256);
}

function external(base: string, prefix: string, file: string, sha256?: string): Wanted {
  return {
    url: new URL(file, directory(base)).href,
    group: "models",
    keys: [`${prefix}${file}`],
    ...(sha256 === undefined ? {} : { sha256 }),
  };
}

async function prepareEditor(run: PreparationRun): Promise<void> {
  try {
    if (typeof caches === "undefined" || !("serviceWorker" in navigator)) {
      throw new Error("This browser can't keep the editor for offline use.");
    }
    run.worker = await offlineWorker(run.download, run.deps.registerWorker);
    if (run.worker === null) {
      throw new Error("The editor hasn't been saved for offline use yet.");
    }
    const info = await askWorker(run.worker);
    if (typeof info === "string") throw new Error(info);
    if (info === null) throw new Error("The editor didn't answer. Reload the page and try again.");
    run.shell = info;
    const cache = await caches.open(info.cache);
    const kept = new Set((await cache.keys()).map((request) => request.url));
    await parallel(info.shell, async (url) => {
      const name = url.endsWith("/index.html") ? "Editor page" : fileName(url);
      if (kept.has(url)) {
        run.mark(url, "editor", name, true);
        return;
      }
      run.mark(url, "editor", name, false, "Not downloaded yet.");
      if (!run.download) return;
      try {
        const response = await network(run, url, true);
        run.requireDownload();
        await cache.put(url, response);
        run.mark(url, "editor", name, true);
        run.downloaded++;
      } catch (error) {
        run.mark(url, "editor", name, false, run.failure(error));
      }
    });
  } catch (error) {
    run.mark("editor", "editor", "Editor", false, errorText(error));
  }
}

interface WorldFilesRead {
  readonly models: ReadonlyArray<{ readonly name: string; readonly bytes: Uint8Array }>;
  readonly fingerprint: string;
}

async function readWorld(run: PreparationRun, id: string | null): Promise<WorldFilesRead> {
  const { deps } = run;
  const models: { name: string; bytes: Uint8Array }[] = [];
  if (id === null) {
    run.mark("world", "world", "Saved world", false, "This world isn't saved in this browser.");
    return { models, fingerprint: "" };
  }
  const stored = await deps.worlds.peek(id);
  if (!stored.ok) {
    run.mark("world", "world", "Saved world", false, "The saved world couldn't be read.");
    return { models, fingerprint: "" };
  }
  const { manifest, shards } = stored.value;
  const snapshot = deps.editor.snapshot();
  const unsaved =
    snapshot.world?.id === id &&
    (snapshot.unsavedEdits || snapshot.world.save === "failed" || snapshot.world.save === "saving");
  run.mark(
    "world",
    "world",
    manifest.name,
    !unsaved,
    unsaved ? "This world has changes that aren't saved yet." : "",
  );
  const imports = referencedImports(shards, manifest.consists ?? [], manifest.models ?? []);
  for (const sha256 of imports) {
    const file = await deps.worlds.importedFile(sha256);
    if (file === undefined) {
      run.mark(
        `import:${sha256}`,
        "world",
        "Imported model",
        false,
        "The model file is missing from this browser. Import the original file again.",
      );
      continue;
    }
    const valid = (await contentSha256(file.bytes)) === sha256;
    run.mark(
      `import:${sha256}`,
      "world",
      file.name,
      valid,
      valid ? "" : "The saved model file is damaged. Import the original file again.",
    );
    if (valid) models.push(file);
  }
  const underlay = manifest.underlay?.image;
  if (underlay !== undefined) {
    const file = await deps.worlds.importedFile(underlay);
    run.mark(
      `underlay:${underlay}`,
      "world",
      file?.name ?? "Underlay image",
      file !== undefined,
      file === undefined ? "The underlay image is missing. Add the image again." : "",
    );
  }
  return {
    models,
    fingerprint: JSON.stringify([[...imports].toSorted(), underlay ?? null]),
  };
}

async function readClub(
  run: PreparationRun,
): Promise<ReadonlyArray<{ readonly name: string; readonly bytes: Uint8Array }>> {
  const models: { name: string; bytes: Uint8Array }[] = [];
  try {
    const club = await run.deps.club.read();
    if (!club.ok) {
      run.mark("club", "models", "Club library", false, "The club library couldn't be read.");
    } else if (club.value !== null) {
      for (const entry of club.value.entries) {
        const bytes = await run.deps.club.bytes(entry.sha256);
        const id = `club:${entry.sha256}`;
        run.mark(
          id,
          "models",
          entry.path,
          bytes !== null,
          bytes === null ? "This club file is missing. Open the club folder again." : "",
        );
        if (bytes !== null && entry.kind === "model") models.push({ name: entry.path, bytes });
        if (bytes !== null && entry.kind === "kit") {
          await addKit(run, id, entry.path, bytes, models);
        }
      }
    }
  } catch (error) {
    run.mark("club", "models", "Club library", false, errorText(error));
  }
  for (const kit of await run.deps.worlds.kits()) {
    const id = `kit:${kit.id}`;
    const bytes = await run.deps.worlds.kitArchive(kit.id);
    if (bytes === undefined) {
      run.mark(id, "models", kit.name, false, "This saved kit is missing from this browser.");
    } else {
      await addKit(run, id, kit.name, bytes, models);
    }
  }
  return models;
}

async function addKit(
  run: PreparationRun,
  id: string,
  name: string,
  bytes: Uint8Array,
  models: { name: string; bytes: Uint8Array }[],
): Promise<void> {
  const archive = await run.deps.worlds.readArchive(bytes);
  if (!archive.ok) {
    const plan = await run.deps.worlds.readPlanArchive(bytes);
    if (plan.ok) {
      models.push(...plan.value.imports);
      run.mark(id, "models", name, true);
      return;
    }
    run.mark(id, "models", name, false, "This kit couldn't be read. Add the kit again.");
    return;
  }
  models.push(...archive.value.imports);
  run.mark(id, "models", name, true);
}

interface LibraryRead {
  readonly standard: BundleIndex | null;
  readonly bundled: ReadonlySet<string>;
  readonly bundleConnectors: ReadonlySet<string>;
  readonly customSources: ReadonlyArray<{ readonly name: string; readonly bytes: Uint8Array }>;
}

async function prepareLibrary(run: PreparationRun): Promise<LibraryRead> {
  const { deps } = run;
  const base = directory(deps.bundleBaseUrl);
  let standard: BundleIndex | null = null;
  const bundled = new Set<string>();
  const bundleConnectors = new Set<string>();
  const customSources: { name: string; bytes: Uint8Array }[] = [];

  const wanted = (lod: string, file: string): Wanted => ({
    url: new URL(`${lod}/${file}`, base).href,
    group: "library",
    keys: [`${lod}/${file}`, `bundle-connectors/${new URL(`${lod}/${file}`, base).href}`],
  });

  for (const lod of ["standard", "far"] as const) {
    const manifest = { ...wanted(lod, deps.manifestFile), manifest: true };
    const index = await run.json(manifest, (input) => decode(BundleIndex, input));
    if (index === null) continue;
    if (lod === "far") {
      const parts = await run.json(wanted(lod, index.partTable.file), (input) =>
        decode(PartTableFile, input),
      );
      const far = new Set<string>([
        ...index.studPrimitives.map((primitive) => primitive.file),
        ...(parts?.parts ?? []).map((part) => part.file),
        ...index.models.flatMap((model) => (model.farMesh ? [model.farMesh.file] : [])),
        ...(index.meshPacks ?? []).map((pack) => pack.file),
      ]);
      await parallel(far, async (file) => {
        await run.ensure(wanted(lod, file));
      });
      continue;
    }
    standard = index;
    const seen = new Set<string>();
    const packed = new Set<string>();
    if (index.catalogPack !== undefined) {
      for (const part of index.catalogParts) {
        packed.add(part.shape.file);
        if (part.glyph !== undefined) packed.add(part.glyph.file);
      }
    }
    if (index.connectorPacks !== undefined) {
      for (const ref of [index.connectorPacks.connectivity, index.connectorPacks.connectors]) {
        const pack = await run.json(wanted(lod, ref.file), (input) =>
          decode(ConnectorPackFile, input),
        );
        if (pack !== null) {
          for (const file of Object.keys(pack.files)) packed.add(file);
          if (lod === "standard") {
            for (const connector of [index.connectivity, index.connectors]) {
              const content = pack.files[connector.file];
              if (content === undefined) continue;
              const decoded = decode(ConnectorIndexFile, content);
              if (decoded.ok) {
                for (const id of Object.keys(decoded.value.parts)) bundleConnectors.add(id);
              }
            }
          }
        }
      }
    }
    for (const file of packed) seen.add(file);
    let frontier = [...referencedFiles(index)];
    while (frontier.length > 0) {
      const next = new Set<string>();
      const current = frontier.filter((file) => !seen.has(file));
      for (const file of current) seen.add(file);
      await parallel(current, async (file) => {
        const item = wanted(lod, file);
        if (!file.endsWith(".json")) {
          await run.ensure(item);
          return;
        }
        const value = await run.rawJson(item);
        if (value !== undefined) {
          referencedFiles(value, next);
          if (
            typeof value === "object" &&
            value !== null &&
            "undrawnSource" in value &&
            typeof value.undrawnSource === "string"
          ) {
            customSources.push({
              name: fileName(item.url).replace(/\.json$/u, ".mpd"),
              bytes: new TextEncoder().encode(value.undrawnSource),
            });
          }
        }
      });
      frontier = [...next].filter((file) => !seen.has(file));
    }
    if (lod === "standard") {
      const parts = await run.json(wanted(lod, index.partTable.file), (input) =>
        decode(PartTableFile, input),
      );
      for (const part of parts?.parts ?? []) bundled.add(part.id);
      for (const ref of [index.connectivity, index.connectors]) {
        if (packed.has(ref.file)) continue;
        const connectors = await run.json(wanted(lod, ref.file), (input) =>
          decode(ConnectorIndexFile, input),
        );
        for (const id of Object.keys(connectors?.parts ?? {})) bundleConnectors.add(id);
      }
    }
  }
  return { standard, bundled, bundleConnectors, customSources };
}

async function modelText(
  run: PreparationRun,
  file: { readonly name: string; readonly bytes: Uint8Array },
): Promise<ModelText | null> {
  const embedded = new Map<string, string>();
  try {
    if (STUDIO_FILE.test(file.name)) {
      const source = await run.deps.importer.studioSource(file.name, file.bytes.slice());
      for (const custom of source.customFiles) embedded.set(normalized(custom.name), custom.text);
      embeddedFiles(source.ldraw, embedded);
      return { name: file.name, text: source.ldraw, embedded };
    }
    const text = ldrawFileText(file.bytes);
    embeddedFiles(text, embedded);
    return { name: file.name, text, embedded };
  } catch (error) {
    run.mark(`read:${file.name}`, "models", file.name, false, errorText(error));
    return null;
  }
}

async function prepareModels(
  run: PreparationRun,
  library: LibraryRead,
  files: ReadonlyArray<{ readonly name: string; readonly bytes: Uint8Array }>,
): Promise<void> {
  const { deps } = run;
  const index = library.standard;
  if (index === null || index.compiler === null || files.length === 0) return;
  const compiler = index.compiler;
  const bundle = directory(deps.bundleBaseUrl);

  const listingWanted =
    compiler.libraryFiles === undefined
      ? null
      : {
          url: new URL(`standard/${compiler.libraryFiles.file}`, bundle).href,
          group: "models" as const,
          keys: [`standard/${compiler.libraryFiles.file}`],
          sha256: compiler.libraryFiles.sha256,
        };
  const listing =
    listingWanted === null
      ? null
      : await run.json(listingWanted, (input) => decode(LibraryFilesFile, input));
  const listed = new Set(listing === null ? [] : unpackSortedPaths(listing.files));
  const shipped = listing?.texts ?? {};

  const bakeBase = deps.libraryBakeBaseUrl;
  const bake =
    bakeBase !== null && compiler.libraryBake !== undefined
      ? await run.json(pinned(bakeBase, "library-bake/", compiler.libraryBake), (input) =>
          decode(LibraryBakeIndex, input),
        )
      : null;

  const connectorBase = deps.libraryConnectorsBaseUrl;
  let connectorIndexes: Promise<ConnectorIndexFile[]> | null = null;
  const loadConnectorIndexes = (): Promise<ConnectorIndexFile[]> => {
    connectorIndexes ??= (async () => {
      if (connectorBase === null || compiler.libraryConnectors === undefined) return [];
      const top = await run.json(
        pinned(connectorBase, "library-connectors/", compiler.libraryConnectors),
        (input) => decode(LibraryConnectorsIndex, input),
      );
      if (top === null) return [];
      const loaded: ConnectorIndexFile[] = [];
      for (const ref of [top.connectivity, top.connectors]) {
        const connectors = await run.json(
          external(connectorBase, "library-connectors/", ref.file),
          (input) => decode(ConnectorIndexFile, input),
        );
        if (connectors !== null) loaded.push(connectors);
      }
      return loaded;
    })();
    return connectorIndexes;
  };

  const shadowBase = deps.shadowLibraryBaseUrl;
  let shadow: Promise<ShadowLibraryIndex | null> | null = null;
  const loadShadow = (): Promise<ShadowLibraryIndex | null> => {
    shadow ??= (async () => {
      if (shadowBase === null || compiler.shadowLibrary === undefined) return null;
      const loaded = await run.json(
        pinned(shadowBase, "shadow-library/", compiler.shadowLibrary),
        (input) => decode(ShadowLibraryIndex, input),
      );
      if (loaded !== null) {
        await run.ensure(external(shadowBase, "shadow-library/", loaded.patchManifest.file));
      }
      return loaded;
    })();
    return shadow;
  };

  const ldrawBase = directory(deps.ldrawLibraryBaseUrl ?? "https://raw.githubusercontent.com/");
  const rawWanted = (path: string): Wanted => {
    const pinnedPath = [index.source.repo, index.source.commit, index.source.root, path]
      .filter((segment) => segment !== "")
      .join("/");
    const url = `${ldrawBase}${pinnedPath.split("/").map(encodeURIComponent).join("/")}`;
    return {
      url,
      group: "models",
      keys: [`ldraw-file/${pinnedPath}`, `ldraw-library/${url}`],
    };
  };

  const roots = new Set<string>();
  const custom = new Set<string>();
  for (const file of files) {
    const model = await modelText(run, file);
    if (model === null) continue;
    const visited = new Set<string>();
    const walk = (text: string, isCustom: boolean): void => {
      for (const reference of modelReferences(text)) {
        const inner = model.embedded.get(reference);
        if (inner !== undefined) {
          const visit = `${reference}:${String(isCustom)}`;
          if (visited.has(visit)) continue;
          visited.add(visit);
          walk(inner, isCustom || reference.endsWith(".dat"));
          continue;
        }
        const path = resolveLibraryFile(reference, listed);
        if (path === null) continue;
        roots.add(path);
        if (isCustom) custom.add(path);
      }
    };
    walk(model.text, file.name.toLowerCase().endsWith(".dat"));
    for (const customText of model.embedded.values()) {
      if (STUDIO_FILE.test(file.name)) walk(customText, true);
    }
  }
  const buckets = new Map<number, Promise<LibraryBakeBucket | null>>();
  const bucket = (number: number): Promise<LibraryBakeBucket | null> => {
    let loading = buckets.get(number);
    if (loading === undefined) {
      const file = bake?.buckets[number];
      loading =
        file === undefined || bakeBase === null
          ? Promise.resolve(null)
          : run.json(external(bakeBase, "library-bake/", file), (input) =>
              decode(LibraryBakeBucket, input),
            );
      buckets.set(number, loading);
    }
    return loading;
  };

  const rawSeen = new Set<string>();
  const rawClosure = async (start: Iterable<string>, withShadow: boolean): Promise<void> => {
    let frontier = [...start];
    while (frontier.length > 0) {
      const next = new Set<string>();
      const current = frontier.filter((path) => {
        const key = `${path}:${String(withShadow)}`;
        if (rawSeen.has(key)) return false;
        rawSeen.add(key);
        return true;
      });
      await parallel(current, async (path) => {
        let text: string | null = shipped[path] ?? null;
        if (text === null) {
          const bytes = await run.bytes(rawWanted(path));
          text = bytes === null ? null : utf8.decode(bytes);
        }
        if (withShadow && shadowBase !== null) {
          const shadows = await loadShadow();
          const shadowFile = shadows?.shadow[path];
          const patchFile = shadows?.patches[path];
          if (shadowFile !== undefined) {
            await run.ensure(external(shadowBase, "shadow-library/", shadowFile));
          }
          if (patchFile !== undefined) {
            await run.ensure(external(shadowBase, "shadow-library/", patchFile));
          }
        }
        if (text !== null) {
          for (const reference of modelReferences(text)) {
            const child = resolveLibraryFile(reference, listed);
            if (child !== null) next.add(child);
          }
        }
      });
      frontier = [...next];
    }
  };

  const fallback = new Set<string>();
  await parallel(roots, async (path) => {
    const id = partId(path);
    const records = bake === null ? null : await bucket(libraryBakeBucket(id));
    const record = records?.parts[id];
    if (record !== undefined && bakeBase !== null) {
      await run.ensure(external(bakeBase, "library-bake/", record.record));
      if (!library.bundled.has(id)) {
        await run.ensure(external(bakeBase, "library-bake/", record.glb));
      }
      if (record.glyph !== undefined) {
        await run.ensure(external(bakeBase, "library-bake/", record.glyph));
      }
    } else {
      fallback.add(path);
    }
    if (!library.bundleConnectors.has(id) && connectorBase !== null) {
      const indexes = await loadConnectorIndexes();
      for (const connectors of indexes) {
        const ref = connectors.parts[id];
        if (ref !== undefined && ref !== null) {
          await run.ensure(external(connectorBase, "library-connectors/", ref.file));
        }
      }
    }
  });

  await rawClosure(fallback, false);
  if (custom.size > 0) await rawClosure(custom, true);
}

export class OfflinePreparation implements IOfflinePreparation {
  private state: OfflinePreparationView = {
    phase: "idle",
    checked: 0,
    downloaded: 0,
    report: null,
    error: null,
  };
  private readonly listeners = new Set<() => void>();
  private active: Promise<void> | null = null;
  private current: PreparationRun | null = null;
  private cancelRequested = false;

  constructor(private readonly deps: OfflinePreparationDeps) {}

  view(): OfflinePreparationView {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  check(): Promise<void> {
    return this.active ?? this.start(false);
  }

  async download(): Promise<void> {
    if (this.active !== null) {
      if (this.state.phase === "downloading") return this.active;
      await this.active;
    }
    return this.start(true);
  }

  cancel(): void {
    if (this.active === null || this.state.phase !== "downloading") return;
    this.cancelRequested = true;
    this.current?.cancel();
    this.update({ cancelling: true });
  }

  private update(change: Partial<OfflinePreparationView>): void {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  private start(download: boolean): Promise<void> {
    const previous = this.state.report;
    this.cancelRequested = false;
    this.current = null;
    this.update({
      phase: download ? "downloading" : "checking",
      checked: 0,
      downloaded: 0,
      error: null,
      cancelling: false,
      report: previous?.worldId === this.deps.editor.snapshot().world?.id ? previous : null,
    });
    const active = this.execute(download)
      .then((report) => this.update({ phase: "idle", report, cancelling: false }))
      .catch((error: unknown) =>
        this.update({ phase: "idle", report: null, error: errorText(error), cancelling: false }),
      )
      .finally(() => {
        this.active = null;
        this.current = null;
      });
    this.active = active;
    return active;
  }

  private async execute(download: boolean): Promise<OfflineReport> {
    const { editor } = this.deps;
    const initial = editor.snapshot();
    const id = initial.world?.id ?? null;
    if (download) {
      await editor.keepStoredWorld();
      const current = editor.snapshot();
      if (
        current.world !== null &&
        (!current.readOnly || current.status === "stopped") &&
        (current.unsavedEdits || current.world.save !== "saved")
      ) {
        await editor.saveWorld();
      }
      await navigator.storage?.persist?.().catch(() => false);
    }
    if (typeof caches === "undefined") {
      throw new Error("This browser can't keep files for offline use.");
    }
    let last = 0;
    const run: PreparationRun = await PreparationRun.open(this.deps, download, () => {
      const now = performance.now();
      if (now - last < PROGRESS_MS) return;
      last = now;
      this.update({ checked: run.checked, downloaded: run.downloaded });
    });

    this.current = run;
    if (this.cancelRequested) run.cancel();

    await prepareEditor(run);
    const world = await readWorld(run, id);
    const club = await readClub(run);
    const library = await prepareLibrary(run);
    await prepareModels(run, library, [...world.models, ...club, ...library.customSources]);

    if (run.cancelled) {
      run.mark("download-cancelled", "library", "Download", false, CANCELLED);
    } else if (run.stopped !== null) {
      run.mark("storage-full", "library", "Device storage", false, run.stopped);
    }

    if (run.worker !== null) {
      const complete = [...run.entries.values()].every((entry) => entry.kept);
      const retained = await askWorker(run.worker, {
        world: id ?? "",
        urls: [...run.dataUrls],
        replace: complete,
      });
      if (retained === null || typeof retained === "string") {
        run.mark(
          "retention",
          "editor",
          "Keeping files for offline use",
          false,
          retained ?? "The editor didn't confirm that these files will be kept. Try again.",
        );
      } else if (run.shell !== null && retained.cache !== run.shell.cache) {
        run.mark(
          "retention",
          "editor",
          "Keeping files for offline use",
          false,
          "The editor was updated during this download. Check again.",
        );
      }
    }
    await run.verify();

    const after = editor.snapshot();
    if ((after.world?.id ?? null) !== id) {
      run.mark(
        "world-changed",
        "world",
        "Open world",
        false,
        "You opened another world. Check this world again.",
      );
    } else if (id !== null) {
      const latest = await readWorld(run, id);
      if (latest.fingerprint !== world.fingerprint) {
        run.mark(
          "world-changed",
          "world",
          after.world?.name ?? "Saved world",
          false,
          "The world's models changed during this check. Check again to include the changes.",
        );
      }
    }

    const entries = [...run.entries.entries()];
    const missing = entries.flatMap(([key, entry]) =>
      entry.kept ? [] : [{ id: key, group: entry.group, name: entry.name, reason: entry.reason }],
    );
    const groups = GROUPS.map(({ id: group, title }) => {
      const members = entries.filter(([, entry]) => entry.group === group);
      return {
        id: group,
        title,
        total: members.length,
        kept: members.filter(([, entry]) => entry.kept).length,
      };
    }).filter((group) => group.total > 0);
    const persistent = (await navigator.storage?.persisted?.().catch(() => false)) ?? false;
    if (run.cancelled && !missing.some((item) => item.id === "download-cancelled")) {
      missing.push({
        id: "download-cancelled",
        group: "library",
        name: "Download",
        reason: CANCELLED,
      });
    }
    return {
      worldId: id,
      worldName: initial.world?.name ?? "",
      ready: missing.length === 0,
      groups,
      missing,
      persistent,
      ...(run.cancelled ? { cancelled: true } : {}),
    };
  }
}
