import { LINK_PROGRESS_SHARE } from "@brr/catalog";
import type {
  BlueBrickBundle,
  BlueBrickLayoutRequest,
  FetchFunction,
  ImportWorkerResponse,
  UseCompilerRequest,
} from "@brr/import";
import { IMPORT_PROTOCOL, RpcEndpoint } from "@brr/rpc";
import {
  contentAddressedFile,
  CrosswalkFile,
  LIBRARY_FILES_FORMAT,
  packSortedPaths,
  TrackCatalog,
  TrackShape,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { INDEXED_DB } from "@brr/storage";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { sep } from "node:path";
import { afterEach, expect, it } from "vitest";
import { importWorkerModules } from "./import-worker.module.ts";
import { SharedProgress } from "./shared-progress.test-support.ts";
import { IMPORT_FETCH, IMPORT_WORKER_HOST, PART_LIBRARY_FETCH } from "./tokens.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const pinnedLibraries = [
  new URL("../../../../.cache/ldraw/", import.meta.url),
  new URL("../../../../.cache/ldraw-audit/", import.meta.url),
];
const blueBrickFixtures = new URL("../../../test-fixtures/bluebrick/", import.meta.url);
const BUNDLE_BASE = "https://bundle.test";
const LIBRARY_BASE = "https://library.test";
const LDRAW_PATH = /\/ldraw\/(?<path>.+)$/u;
const LOD = "standard";
const HTTP_NOT_FOUND = 404;
const HTTP_SERVER_ERROR = 500;
const BRICK_PATH = "parts/3001.dat";
const BRICK_ID = "3001.4";
const LAYOUT_TIMEOUT_MS = 60_000;
const COMPILER_KEY = "host-test-compiler";

type LibraryFailureMode = "unanswered" | "unserved";

interface FailingFile {
  readonly path: string;
  readonly mode: LibraryFailureMode;
}

interface Manifest {
  readonly source: BlueBrickBundle["source"];
  readonly crosswalk: { readonly file: string };
  readonly colors: ReadonlyArray<{ readonly code: number }>;
  readonly models: ReadonlyArray<{ readonly name: string; readonly origin: string }>;
  readonly trackCatalog: unknown;
  readonly trackShapes: ReadonlyArray<unknown>;
}

interface PublishedListing {
  readonly file: string;
  readonly sha256: string;
  readonly bytes: Uint8Array;
}

const closing: Array<() => void> = [];

afterEach(() => {
  for (const close of closing.splice(0)) close();
});

async function bundleJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(`${LOD}/${file}`, bundleRoot), "utf8"));
}

async function pinnedText(path: string): Promise<string | null> {
  for (const root of pinnedLibraries) {
    const text = await readFile(new URL(path, root), "utf8").catch(() => null);
    if (text !== null) return text;
  }
  return null;
}

async function pinnedPaths(): Promise<ReadonlyArray<string>> {
  const listed = await Promise.all(
    pinnedLibraries.map((root) => readdir(root, { recursive: true }).catch(() => [])),
  );
  return [...new Set(listed.flat().map((path) => path.split(sep).join("/")))];
}

async function blueBrickBundle(manifest: Manifest): Promise<BlueBrickBundle> {
  const crosswalk = decodedOrThrow(
    decode(CrosswalkFile, await bundleJson(manifest.crosswalk.file)),
    manifest.crosswalk.file,
  );
  return {
    source: manifest.source,
    colors: manifest.colors.map((color) => color.code),
    omrModels: manifest.models.filter((model) => model.origin === "omr").map((model) => model.name),
    bricklinkParts: crosswalk.bricklinkParts,
    aliases: crosswalk.bluebrickParts ?? {},
    track: {
      trackCatalog: decodedOrThrow(decode(TrackCatalog, manifest.trackCatalog), "trackCatalog"),
      trackShapes: manifest.trackShapes.map((shape) =>
        decodedOrThrow(decode(TrackShape, shape), "trackShapes"),
      ),
    },
  };
}

async function listingWithout(manifest: Manifest, left: string): Promise<PublishedListing> {
  const files = (await pinnedPaths()).filter((path) => path !== left).toSorted();
  const bytes = new TextEncoder().encode(
    JSON.stringify({
      format: LIBRARY_FILES_FORMAT,
      source: manifest.source,
      files: packSortedPaths(files),
      texts: {},
    }),
  );
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return { file: contentAddressedFile("library-files.json", sha256), sha256, bytes };
}

function servedFetch(
  requested: string[],
  listing: PublishedListing | null,
  failing: FailingFile | null,
): FetchFunction {
  return async (url) => {
    requested.push(url);
    if (url.startsWith(BUNDLE_BASE)) {
      const file = url.slice(BUNDLE_BASE.length).replace(/^\/+/u, "");
      if (listing !== null && file === listing.file) return new Response(listing.bytes.slice());
      const bytes = await readFile(new URL(file, bundleRoot)).catch(() => null);
      return bytes === null ? new Response(null, { status: HTTP_NOT_FOUND }) : new Response(bytes);
    }
    const path = LDRAW_PATH.exec(decodeURIComponent(new URL(url).pathname))?.groups?.["path"];
    if (failing !== null && path === failing.path) {
      if (failing.mode === "unanswered") throw new TypeError(`no answer for ${url}`);
      return new Response(null, { status: HTTP_SERVER_ERROR });
    }
    const text = path === undefined ? null : await pinnedText(path);
    return text === null ? new Response(null, { status: HTTP_NOT_FOUND }) : new Response(text);
  };
}

async function servingWorker(fetchUrl: FetchFunction) {
  const channel = new MessageChannel();
  const container = new Container();
  container.load(...importWorkerModules(channel.port1));
  container.rebind(LINK_PROGRESS_SHARE).toConstantValue(new SharedProgress());
  container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  container.rebind(IMPORT_FETCH).toConstantValue(fetchUrl);
  container.rebind(PART_LIBRARY_FETCH).toConstantValue(fetchUrl);
  container.get(IMPORT_WORKER_HOST).serve();
  const caller = new RpcEndpoint<BlueBrickLayoutRequest | UseCompilerRequest, ImportWorkerResponse>(
    channel.port2,
    IMPORT_PROTOCOL,
  );
  channel.port1.start();
  channel.port2.start();
  const module = await WebAssembly.compile(await engineModuleBytes("compiler"));
  caller.post({ kind: "useCompiler", module, key: COMPILER_KEY });
  closing.push(() => {
    channel.port1.close();
    channel.port2.close();
  });
  return caller;
}

async function layoutRequest(
  manifest: Manifest,
  listing: PublishedListing | null,
): Promise<BlueBrickLayoutRequest> {
  return {
    kind: "blueBrickLayout",
    ldrawLibraryUrl: LIBRARY_BASE,
    ...(listing === null
      ? {}
      : {
          libraryFiles: { url: BUNDLE_BASE, pin: { file: listing.file, sha256: listing.sha256 } },
        }),
    bytes: new Uint8Array(await readFile(new URL("club-town.bbm", blueBrickFixtures))),
    bundle: await blueBrickBundle(manifest),
  };
}

it(
  "lays a BlueBrick map against the pinned library listing its request names, so a part the listing leaves out is never fetched and maps as not in the library",
  async () => {
    const manifest = (await bundleJson("manifest.json")) as Manifest;
    const listing = await listingWithout(manifest, BRICK_PATH);
    const requested: string[] = [];
    const caller = await servingWorker(servedFetch(requested, listing, null));

    const reply = await caller.request(await layoutRequest(manifest, listing));

    if (reply.kind !== "blueBrickLayout") throw new Error(`the layout failed: ${reply.kind}`);
    expect(reply.layout.mapping.find(({ id }) => id === BRICK_ID)?.outcome).toEqual({
      kind: "notInLibrary",
    });
    expect(requested).toContain(`${BUNDLE_BASE}/${listing.file}`);
    expect(requested.filter((url) => url.endsWith(`/${BRICK_PATH}`))).toEqual([]);
    expect(
      reply.layout.parts.filter(({ entry }) => reply.layout.mapping[entry]?.id === BRICK_ID),
    ).toEqual([]);
  },
  LAYOUT_TIMEOUT_MS,
);

it.each([
  [
    "unanswered",
    "the part library didn't answer for 3001.dat",
    { kind: "unanswered", part: "3001.dat" },
  ],
  [
    "unserved",
    "the part library didn't serve 3001.dat",
    { kind: "unserved", part: "3001.dat", status: HTTP_SERVER_ERROR },
  ],
] as const)(
  "replies to a BlueBrick map whose part the library left %s with that library failure, naming the part",
  async (mode, message, libraryFailure) => {
    const manifest = (await bundleJson("manifest.json")) as Manifest;
    const caller = await servingWorker(servedFetch([], null, { path: BRICK_PATH, mode }));

    const reply = await caller.request(await layoutRequest(manifest, null));

    expect(reply).toEqual({
      kind: "failed",
      message,
      libraryFailure,
    });
  },
  LAYOUT_TIMEOUT_MS,
);
