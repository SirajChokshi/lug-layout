import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import {
  ASSET_FETCHER,
  BUNDLE_BASE_URL,
  BUNDLE_MANIFEST_FILE,
  LINK_PROGRESS_SHARE,
  NETWORK_ASSET_FETCHER,
  PART_BUNDLE_LOADER,
  catalogModule,
  type ILinkProgressShare,
  type PartConnectors,
} from "@brr/catalog";
import { importTrackContext } from "@brr/catalog/import-track-context";
import { BrickCompiler, type CompileRequest, type PartOutcome } from "@brr/import";
import {
  BundleIndex,
  CONNECTIVITY_SOURCES,
  CONNECTOR_SOURCE,
  ConnectorIndexFile,
  ConnectorRecordFile,
  contentAddressedFile,
  LIBRARY_CONNECTORS_FORMAT,
  LIBRARY_CONNECTORS_INDEX_FILE,
  SectionVocabularyFile,
  ShadowPatchManifest,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import type { FetchFunction, ImportWorkerRequest } from "@brr/import";
import type { RpcPort } from "@brr/rpc";
import { INDEXED_DB } from "@brr/storage";
import type { CompilerVehicles, PrimitiveConnectorTable } from "@brr/schema/bundle";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { IImportWorkerService } from "./import-worker-service.ts";
import { importWorkerModules } from "./import-worker.module.ts";
import { SharedProgress } from "./shared-progress.test-support.ts";
import {
  BAKE_WRITES,
  COMPILER_LOADER,
  IMPORT_CLOCK,
  IMPORT_FETCH,
  IMPORT_WORKER_SERVICE,
  PART_LIBRARY_FETCH,
} from "./tokens.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const pinnedLibrary = new URL("../../../../.cache/ldraw/", import.meta.url);
const pipelineRoot = new URL("../../../../tools/asset-pipeline/", import.meta.url);
const shadowLibraryRoot = new URL("../../../../.cache/ldcad-shadow-library/", import.meta.url);
const shadowPatchesRoot = new URL("shadow-patches/", pipelineRoot);
const nativeExtractor = new URL("../../../../target/release/library-connectors", import.meta.url);
const vocabularyFile = new URL(
  "../../../../tools/asset-pipeline/section-vocabulary.json",
  import.meta.url,
);
const MIRROR_PREFIX = "/mirror/";
const LIBRARY_PREFIX = "/library/";
const SHADOW_LIBRARY_PREFIX = "/shadow-library/";
const shadowLibraryDist = new URL("dist/shadow-library/", pipelineRoot);
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const LOD = "standard";
const TECHNIC_PART = "ldraw:52031";
const UNBUNDLED_PART = "ldraw:3023b";
const INFERRED_PART = "ldraw:45708";
const INFERRED_FILE = "parts/45708.dat";
const INFERRED_FACES = 2;
const PATCHED_FACES = 6;
const OUTSIDE_PINNED_LIBRARY = "brr-renamed-45708.dat";
const ROTATED_REFERENCE = "26047.dat";
const ROTATED_PART = "brr-rotated-26047.dat";
const ROTATION_DEGREES = 37;
const LDRAW_DECIMALS = 1e6;
const COMPILE_ROUNDS = 16;
const SHADOW_NAMESPACE = "shadow:";
const SHADOW_PATCH_NAMESPACE = "shadow-patch:";
const CUSTOM_BRICK = "brr-custom-2x4.dat";
const OFFICIAL_BRICK = "parts/3001.dat";
const OFFICIAL_BRICK_ID = "ldraw:3001";
const runFile = promisify(execFile);

const idlePort: RpcPort = { postMessage: () => undefined, addEventListener: () => undefined };
const COMPILER_KEY = "this checkout's compiler";
let compilerModule: WebAssembly.Module;

function workerContainer(compilerKey = COMPILER_KEY): Container {
  const container = new Container();
  container.load(...importWorkerModules(idlePort));
  container.get(COMPILER_LOADER).use({ module: compilerModule, key: compilerKey });
  return container;
}

function importWorker(
  indexedDb?: IDBFactory,
  fetchUrl?: FetchFunction,
  share: ILinkProgressShare = new SharedProgress(),
): IImportWorkerService {
  const container = workerContainer();
  container.rebind(LINK_PROGRESS_SHARE).toConstantValue(share);
  if (indexedDb !== undefined) container.rebind(INDEXED_DB).toConstantValue(indexedDb);
  if (fetchUrl !== undefined) container.rebind(IMPORT_FETCH).toConstantValue(fetchUrl);
  return container.get(IMPORT_WORKER_SERVICE);
}

const noNetwork: FetchFunction = async () => {
  throw new TypeError("Failed to fetch");
};

let server: Server;
let base = "";

async function published(file: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(`${LOD}/${file}`, bundleRoot), "utf8"));
}

async function publishedRecord(
  partId: string,
  pkg: "connectivity" | "connectors",
): Promise<ConnectorRecordFile | null> {
  const manifest = decodedOrThrow(decode(BundleIndex, await published("manifest.json")), LOD);
  const packageIndex = decodedOrThrow(
    decode(ConnectorIndexFile, await published(manifest[pkg].file)),
    pkg,
  );
  const entry = packageIndex.parts[partId];
  if (!entry) return null;
  return decodedOrThrow(decode(ConnectorRecordFile, await published(entry.file)), entry.file);
}

async function publishedRecords(partId: string): Promise<ConnectorRecordFile[]> {
  const records = [
    await publishedRecord(partId, "connectivity"),
    await publishedRecord(partId, "connectors"),
  ];
  return records.filter((record) => record !== null);
}

let mirrorRoot = MIRROR_PREFIX;

const FACE_COLUMNS = [
  "gender",
  "source",
  "status",
  "caps",
  "origin",
  "axis",
  "sectionCount",
  "sectionCode",
  "sectionSize",
  "sectionLength",
  "piece",
] as const;

function expectTableOf(table: PartConnectors, records: ReadonlyArray<ConnectorRecordFile>): void {
  const faceOffsets = records.map((_, i) =>
    records.slice(0, i).reduce((sum, record) => sum + record.faces.gender.length, 0),
  );
  const sectionOffsets = records.map((_, i) =>
    records.slice(0, i).reduce((sum, record) => sum + record.faces.sectionCode.length, 0),
  );
  for (const column of FACE_COLUMNS) {
    expect({ column, values: [...table[column]] }).toEqual({
      column,
      values: records.flatMap((record) => record.faces[column]),
    });
  }
  expect([...table.slide]).toEqual(records.flatMap((record) => record.faces.slide.map(Number)));
  expect(table.group).toEqual(records.flatMap((record) => record.faces.group));
  expect([...table.sectionStart]).toEqual(
    records.flatMap((record, i) =>
      record.faces.sectionStart.map((start) => start + (sectionOffsets[i] ?? 0)),
    ),
  );
  expect([...table.freeFace]).toEqual(
    records.flatMap((record, i) => record.free.face.map((face) => face + (faceOffsets[i] ?? 0))),
  );
  expect([...table.freeOrigin]).toEqual(records.flatMap((record) => record.free.origin));
  expect([...table.freeAxis]).toEqual(records.flatMap((record) => record.free.axis));
  expect(table.unreadable).toEqual(records.flatMap((record) => record.unreadable));
  expect(table.count).toBe(records.reduce((sum, record) => sum + record.faces.gender.length, 0));
}

function served(path: string): URL {
  if (path.startsWith(SHADOW_LIBRARY_PREFIX)) {
    return new URL(path.slice(SHADOW_LIBRARY_PREFIX.length), shadowLibraryDist);
  }
  if (path.startsWith(LIBRARY_PREFIX)) {
    return new URL(path.slice(LIBRARY_PREFIX.length), new URL(`${LOD}/`, bundleRoot));
  }
  if (!path.startsWith(MIRROR_PREFIX)) return new URL(path.slice(1), bundleRoot);
  return new URL(path.slice(mirrorRoot.length), pinnedLibrary);
}

const tampered = new Map<string, unknown>();

beforeAll(async () => {
  compilerModule = await WebAssembly.compile(await engineModuleBytes("compiler"));
  server = createServer((request, response) => {
    const path = decodeURIComponent(request.url ?? "/");
    const replaced = tampered.get(path);
    if (replaced !== undefined) {
      response.writeHead(HTTP_OK).end(JSON.stringify(replaced));
      return;
    }
    readFile(served(path)).then(
      (bytes) => response.writeHead(HTTP_OK).end(bytes),
      () => response.writeHead(HTTP_NOT_FOUND).end(),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

async function bundleLoader() {
  const container = new Container();
  await container.load(catalogModule);
  container.bind(ASSET_FETCHER).toService(NETWORK_ASSET_FETCHER);
  container.bind(BUNDLE_BASE_URL).toConstantValue(base);
  container.bind(BUNDLE_MANIFEST_FILE).toConstantValue("manifest.json");
  container.bind(LINK_PROGRESS_SHARE).toConstantValue(new SharedProgress());
  return container.get(PART_BUNDLE_LOADER);
}

it("hands the import path the committed section vocabulary, pinned by its SHA-256, that the bundle's tier 4 records were inferred with", async () => {
  const context = await (await bundleLoader()).importContext(LOD);
  const committed = decodedOrThrow(
    decode(SectionVocabularyFile, JSON.parse(await readFile(vocabularyFile, "utf8"))),
    vocabularyFile.pathname,
  );
  expect(context.sectionVocabulary).toEqual({
    sha256: createHash("sha256")
      .update(await readFile(vocabularyFile))
      .digest("hex"),
    vocabulary: { sizes: committed.sizes, lengths: committed.lengths },
  });
});

it("gives a bundle part the same connector table from the catalog loader as when an import fetches it as a pinned part, keeps that table for a later worker with no network, and shares the import's download progress", async () => {
  const loader = await bundleLoader();
  const context = await loader.importContext(LOD);
  const { repo, commit, root } = context.source;
  mirrorRoot = `${MIRROR_PREFIX}${[repo, commit, root].filter((segment) => segment !== "").join("/")}/`;

  const fromCatalog = await loader.loadPartConnectors(LOD, TECHNIC_PART);
  const progress = new SharedProgress();
  const indexedDb = new IDBFactory();
  const request: ImportWorkerRequest = {
    kind: "import",
    ticket: 1,
    bundleBaseUrl: base,
    connectorIndexes: context.connectorIndexes,
    connectorVocabulary: context.sectionVocabulary.sha256,
    ldrawLibraryUrl: new URL(MIRROR_PREFIX, base).href,
    input: {
      kind: "ldraw",
      job: {
        fileName: "pair.ldr",
        text: [
          "1 4 0 0 0 1 0 0 0 1 0 0 0 1 52031.dat",
          "1 4 0 -80 0 1 0 0 0 1 0 0 0 1 3023b.dat",
        ].join("\n"),
        lod: LOD,
        source: context.source,
        studPrimitives: context.studPrimitiveNames,
        unofficialAllowlist: context.unofficialAllowlist,
        primitives: context.primitives,
        sectionVocabulary: context.sectionVocabulary.vocabulary,
        cavityProbe: context.cavityProbe,
        bundlePartIds: context.partIds.filter((partId) => partId !== TECHNIC_PART),
        ldconfigCodes: context.ldconfigCodes,
        colors: context.compilerColors,
        tableDepthLdu: context.tableDepthLdu,
        vehicles: context.vehicles,
        track: null,
      },
    },
  };
  const imported = await importWorker(indexedDb, undefined, progress).run(request);

  const records = await publishedRecords(TECHNIC_PART);
  const [tier1, rest] = records;
  expect(tier1?.faces.source.every((source) => CONNECTIVITY_SOURCES.includes(source))).toBe(true);
  expect(rest?.faces.source.some((source) => !CONNECTIVITY_SOURCES.includes(source))).toBe(true);
  expect(records.some((record) => record.free.face.length > 0)).toBe(true);
  expect(fromCatalog).not.toBeNull();
  if (fromCatalog) expectTableOf(fromCatalog, records);

  const technic = imported.partIds.indexOf(TECHNIC_PART);
  const unbundled = imported.partIds.indexOf(UNBUNDLED_PART);
  expect(imported.report.parts.map(({ kind, reference }) => [reference, kind])).toEqual([
    ["52031.dat", "compiled"],
    ["3023b.dat", "compiled"],
  ]);
  expect(imported.connectors[technic]).toEqual(fromCatalog);
  expect(imported.connectors[unbundled]).toBeNull();
  expect(imported.report.withoutConnectorRecords).toEqual([UNBUNDLED_PART]);
  expect(progress.shared).toBeGreaterThan(0);

  await expect
    .poll(async () => {
      const later = await importWorker(indexedDb, noNetwork).run(request);
      const at = later.partIds.indexOf(TECHNIC_PART);
      return later.connectors[at];
    })
    .toEqual(fromCatalog);
});

it("reads the bundle's connector files from this device in a later worker that can't reach the bundle, and gives the part the same connector table", async () => {
  const loader = await bundleLoader();
  const context = await loader.importContext(LOD);
  const { repo, commit, root } = context.source;
  mirrorRoot = `${MIRROR_PREFIX}${[repo, commit, root].filter((segment) => segment !== "").join("/")}/`;
  const request: ImportWorkerRequest = {
    kind: "import",
    ticket: 1,
    bundleBaseUrl: base,
    connectorIndexes: context.connectorIndexes,
    ...(context.connectorPacks === null ? {} : { connectorPacks: context.connectorPacks }),
    connectorVocabulary: context.sectionVocabulary.sha256,
    ldrawLibraryUrl: new URL(MIRROR_PREFIX, base).href,
    input: {
      kind: "ldraw",
      job: {
        fileName: "arm.ldr",
        text: "1 4 0 0 0 1 0 0 0 1 0 0 0 1 52031.dat",
        lod: LOD,
        source: context.source,
        studPrimitives: context.studPrimitiveNames,
        unofficialAllowlist: context.unofficialAllowlist,
        primitives: context.primitives,
        sectionVocabulary: context.sectionVocabulary.vocabulary,
        cavityProbe: context.cavityProbe,
        bundlePartIds: context.partIds.filter((partId) => partId !== TECHNIC_PART),
        ldconfigCodes: context.ldconfigCodes,
        colors: context.compilerColors,
        tableDepthLdu: context.tableDepthLdu,
        vehicles: context.vehicles,
        track: null,
      },
    },
  };
  const indexedDb = new IDBFactory();
  const askedOfTheBundle: string[] = [];
  const bundleUnreachable: FetchFunction = async (url) => {
    const { pathname } = new URL(url);
    if (pathname.startsWith(MIRROR_PREFIX)) return fetch(url);
    askedOfTheBundle.push(pathname);
    throw new TypeError("Failed to fetch");
  };

  const first = await importWorker(indexedDb).run(request);
  const later = await importWorker(indexedDb, bundleUnreachable).run(request);

  expect(first.connectors[first.partIds.indexOf(TECHNIC_PART)]).toEqual(
    await loader.loadPartConnectors(LOD, TECHNIC_PART),
  );
  expect(later.connectors).toEqual(first.connectors);
  expect(later.report.refusedConnectorRecords).toEqual([]);
  expect(askedOfTheBundle).toEqual([]);
});

it("counts the files a builder's import fetches from its first request, the library bake's index, before it asks the LDraw library for any file, and ends with every one counted", async () => {
  const loader = await bundleLoader();
  const context = await loader.importContext(LOD);
  const { repo, commit, root } = context.source;
  mirrorRoot = `${MIRROR_PREFIX}${[repo, commit, root].filter((segment) => segment !== "").join("/")}/`;
  const timeline: string[] = [];
  const counts: Array<readonly [number, number]> = [];
  const logged: FetchFunction = (url) => {
    timeline.push(
      url.includes(MIRROR_PREFIX)
        ? "LDraw file"
        : url.includes("/library-bake/")
          ? "library bake index"
          : "other file",
    );
    return fetch(url);
  };

  await importWorker(undefined, logged).run(
    {
      kind: "import",
      ticket: 1,
      bundleBaseUrl: base,
      connectorIndexes: context.connectorIndexes,
      connectorVocabulary: context.sectionVocabulary.sha256,
      ldrawLibraryUrl: new URL(MIRROR_PREFIX, base).href,
      libraryBake: {
        url: new URL("library-bake/", base).href,
        pin: { file: "library-bake.json", sha256: "0".repeat(64) },
      },
      input: {
        kind: "ldraw",
        job: {
          fileName: "my-signal-box.ldr",
          text: [
            "1 4 0 0 0 1 0 0 0 1 0 0 0 1 52031.dat",
            "1 4 0 -80 0 1 0 0 0 1 0 0 0 1 3023b.dat",
          ].join("\n"),
          lod: LOD,
          source: context.source,
          studPrimitives: context.studPrimitiveNames,
          unofficialAllowlist: context.unofficialAllowlist,
          primitives: context.primitives,
          sectionVocabulary: context.sectionVocabulary.vocabulary,
          cavityProbe: context.cavityProbe,
          bundlePartIds: context.partIds.filter((partId) => partId !== TECHNIC_PART),
          ldconfigCodes: context.ldconfigCodes,
          colors: context.compilerColors,
          tableDepthLdu: context.tableDepthLdu,
          vehicles: context.vehicles,
          track: null,
        },
      },
    },
    undefined,
    (resolved, total) => {
      timeline.push("count");
      counts.push([resolved, total]);
    },
  );
  const [resolved, total] = counts.at(-1) ?? [0, 0];

  expect({
    firstEvent: timeline[0],
    askedTheIndex: timeline.includes("library bake index"),
    allCounted: total > 0 && resolved === total,
  }).toEqual({
    firstEvent: "count",
    askedTheIndex: true,
    allCounted: true,
  });
});

it("gives a part the bundle's connector packages don't list the record a pinned library publication lists for it, fetched beside the bundle's and kept in the asset cache for a later worker that can't reach the publication, and still reports a part neither lists", async () => {
  const loader = await bundleLoader();
  const context = await loader.importContext(LOD);
  const { repo, commit, root } = context.source;
  mirrorRoot = `${MIRROR_PREFIX}${[repo, commit, root].filter((segment) => segment !== "").join("/")}/`;
  const fromCatalog = await loader.loadPartConnectors(LOD, TECHNIC_PART);
  const manifest = decodedOrThrow(decode(BundleIndex, await published("manifest.json")), LOD);
  const connectivity = decodedOrThrow(
    decode(ConnectorIndexFile, await published(manifest.connectivity.file)),
    manifest.connectivity.file,
  );
  const libraryIndex = {
    format: LIBRARY_CONNECTORS_FORMAT,
    ldraw: context.source,
    shadow: { ...connectivity.source, kind: "github-archive" },
    sectionVocabulary: context.sectionVocabulary.sha256,
    connectivity: { file: manifest.connectivity.file },
    connectors: { file: manifest.connectors.file },
  };
  const libraryText = JSON.stringify(libraryIndex);
  const pin = {
    file: LIBRARY_CONNECTORS_INDEX_FILE,
    sha256: createHash("sha256").update(libraryText).digest("hex"),
  };
  tampered.set(`${LIBRARY_PREFIX}${contentAddressedFile(pin.file, pin.sha256)}`, libraryIndex);
  for (const path of [context.connectorIndexes.connectivity, context.connectorIndexes.connectors]) {
    const packageIndex = decodedOrThrow(
      decode(ConnectorIndexFile, JSON.parse(await readFile(new URL(path, bundleRoot), "utf8"))),
      path,
    );
    const { [TECHNIC_PART]: _withdrawn, ...parts } = packageIndex.parts;
    tampered.set(`/${path}`, { ...packageIndex, parts });
  }
  try {
    const request = (withLibrary: boolean): ImportWorkerRequest => ({
      kind: "import",
      ticket: 1,
      bundleBaseUrl: base,
      connectorIndexes: context.connectorIndexes,
      connectorVocabulary: context.sectionVocabulary.sha256,
      ldrawLibraryUrl: new URL(MIRROR_PREFIX, base).href,
      ...(withLibrary
        ? { libraryConnectors: { url: new URL(LIBRARY_PREFIX, base).href, pin } }
        : {}),
      input: {
        kind: "ldraw",
        job: {
          fileName: "pair.ldr",
          text: [
            "1 4 0 0 0 1 0 0 0 1 0 0 0 1 52031.dat",
            "1 4 0 -80 0 1 0 0 0 1 0 0 0 1 3023b.dat",
          ].join("\n"),
          lod: LOD,
          source: context.source,
          studPrimitives: context.studPrimitiveNames,
          unofficialAllowlist: context.unofficialAllowlist,
          primitives: context.primitives,
          sectionVocabulary: context.sectionVocabulary.vocabulary,
          cavityProbe: context.cavityProbe,
          bundlePartIds: context.partIds.filter((partId) => partId !== TECHNIC_PART),
          ldconfigCodes: context.ldconfigCodes,
          colors: context.compilerColors,
          tableDepthLdu: context.tableDepthLdu,
          vehicles: context.vehicles,
          track: null,
        },
      },
    });

    const indexedDb = new IDBFactory();
    const withoutLibrary = await importWorker().run(request(false));
    const withLibrary = await importWorker(indexedDb).run(request(true));
    const publicationUnreachable: FetchFunction = async (url) => {
      if (new URL(url).pathname.startsWith(LIBRARY_PREFIX)) throw new TypeError("Failed to fetch");
      return fetch(url);
    };
    const later = await importWorker(indexedDb, publicationUnreachable).run(request(true));

    const technic = withLibrary.partIds.indexOf(TECHNIC_PART);
    const unbundled = withLibrary.partIds.indexOf(UNBUNDLED_PART);
    expect(withoutLibrary.connectors).toEqual([null, null]);
    expect(withoutLibrary.report.withoutConnectorRecords.toSorted()).toEqual(
      [TECHNIC_PART, UNBUNDLED_PART].toSorted(),
    );
    expect(fromCatalog).not.toBeNull();
    expect(withLibrary.connectors[technic]).toEqual(fromCatalog);
    expect(withLibrary.connectors[unbundled]).toBeNull();
    expect(withLibrary.report.withoutConnectorRecords).toEqual([UNBUNDLED_PART]);
    expect(withLibrary.report.refusedConnectorRecords).toEqual([]);
    expect(later.connectors).toEqual(withLibrary.connectors);
    expect(later.report.refusedConnectorRecords).toEqual([]);
  } finally {
    tampered.clear();
  }
});

async function pinnedFile(path: string): Promise<string | null> {
  return readFile(new URL(path, pinnedLibrary), "utf8").catch(() => null);
}

type ShadowFiles = "pinned shadow" | "no shadow";

async function libraryFile(path: string, shadow: ShadowFiles): Promise<string | null> {
  if (path.startsWith(SHADOW_NAMESPACE)) {
    if (shadow === "no shadow") return null;
    const shadowPath = path.slice(SHADOW_NAMESPACE.length);
    return readFile(new URL(shadowPath, shadowLibraryRoot), "utf8").catch(() => null);
  }
  if (path.startsWith(SHADOW_PATCH_NAMESPACE)) {
    const patchPath = path.slice(SHADOW_PATCH_NAMESPACE.length);
    return readFile(new URL(patchPath, shadowPatchesRoot), "utf8").catch(() => null);
  }
  return pinnedFile(path);
}

async function shadowPatchManifest(): Promise<ShadowPatchManifest> {
  const path = new URL("manifest.json", shadowPatchesRoot);
  return decodedOrThrow(
    decode(ShadowPatchManifest, JSON.parse(await readFile(path, "utf8"))),
    path.pathname,
  );
}

async function customBrick(): Promise<string> {
  const official = await pinnedFile(OFFICIAL_BRICK);
  if (official === null) throw new Error(`${OFFICIAL_BRICK} is not in the pinned library`);
  const geometry = official
    .split("\n")
    .filter((line) => line.startsWith("1 ") || line.startsWith("4 "));
  return [
    "0 A custom 2 x 4 brick with 3001's geometry",
    `0 Name: ${CUSTOM_BRICK}`,
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "0 BFC CERTIFY CCW",
    ...geometry,
    "",
  ].join("\n");
}

async function inferredAtImport(
  part: string,
  files: Map<string, string>,
  shadow: ShadowFiles = "pinned shadow",
): Promise<PartOutcome | undefined> {
  const context = await (await bundleLoader()).importContext(LOD);
  const compiler = new BrickCompiler(compilerModule);
  const absent = new Set<string>();
  const request: CompileRequest = {
    lod: LOD,
    studPrimitives: context.studPrimitiveNames,
    unofficialAllowlist: context.unofficialAllowlist,
    connectors: {
      primitives: context.primitives,
      sectionVocabulary: context.sectionVocabulary.vocabulary,
      cavityProbe: context.cavityProbe,
      infer: [part],
      shadowPatchManifest: await shadowPatchManifest(),
    },
    parts: [part],
    model: "",
    inlineChecks: [],
  };
  let outcome: PartOutcome | undefined;
  for (let round = 0; round < COMPILE_ROUNDS; round++) {
    [outcome] = compiler.compile(request, { key: part, files, absent }).parts;
    if (outcome?.status !== "need") break;
    for (const path of outcome.paths) {
      const text = await libraryFile(path, shadow);
      if (text === null) absent.add(path);
      else files.set(path, text);
    }
  }
  return outcome;
}

it("infers tier 4 at import for a part outside the pinned library with the bundle's section vocabulary, face for face what the bundle bake published for the same geometry", async () => {
  const context = await (await bundleLoader()).importContext(LOD);
  const geometry = await pinnedFile(INFERRED_FILE);
  if (geometry === null) throw new Error(`${INFERRED_FILE} is not in the pinned library`);
  const outcome = await inferredAtImport(
    OUTSIDE_PINNED_LIBRARY,
    new Map([[`parts/${OUTSIDE_PINNED_LIBRARY}`, geometry]]),
  );

  const records = await publishedRecords(INFERRED_PART);
  expect(records.map((record) => record.faces.source)).toEqual([
    Array.from({ length: PATCHED_FACES }, () => CONNECTOR_SOURCE.patch),
    Array.from({ length: INFERRED_FACES }, () => CONNECTOR_SOURCE.inferred),
  ]);
  const [, bundled] = records;
  expect(bundled?.sectionVocabulary).toBe(context.sectionVocabulary.sha256);
  expect(outcome?.status === "compiled" ? outcome.connectors : outcome).toEqual({
    connectivity: null,
    connectors: { ...bundled, part: OUTSIDE_PINNED_LIBRARY, sectionVocabulary: undefined },
  });
});

it("refuses, and reports, a bundle part whose connector record was inferred with another section vocabulary", async () => {
  const loader = await bundleLoader();
  const context = await loader.importContext(LOD);
  const manifest = decodedOrThrow(decode(BundleIndex, await published("manifest.json")), LOD);
  const index = decodedOrThrow(
    decode(ConnectorIndexFile, await published(manifest.connectors.file)),
    manifest.connectors.file,
  );
  const entry = index.parts[TECHNIC_PART];
  if (!entry) throw new Error(`${TECHNIC_PART} has no connector record`);
  const otherVocabulary = "0".repeat(context.sectionVocabulary.sha256.length);
  tampered.set(`/${LOD}/${entry.file}`, {
    ...((await published(entry.file)) as object),
    sectionVocabulary: otherVocabulary,
  });
  try {
    const { repo, commit, root } = context.source;
    mirrorRoot = `${MIRROR_PREFIX}${[repo, commit, root].filter((segment) => segment !== "").join("/")}/`;
    const imported = await importWorker().run({
      kind: "import",
      ticket: 1,
      bundleBaseUrl: base,
      connectorIndexes: context.connectorIndexes,
      connectorVocabulary: context.sectionVocabulary.sha256,
      ldrawLibraryUrl: new URL(MIRROR_PREFIX, base).href,
      input: {
        kind: "ldraw",
        job: {
          fileName: "technic.ldr",
          text: "1 4 0 0 0 1 0 0 0 1 0 0 0 1 52031.dat",
          lod: LOD,
          source: context.source,
          studPrimitives: context.studPrimitiveNames,
          unofficialAllowlist: context.unofficialAllowlist,
          primitives: context.primitives,
          sectionVocabulary: context.sectionVocabulary.vocabulary,
          cavityProbe: context.cavityProbe,
          bundlePartIds: context.partIds,
          ldconfigCodes: context.ldconfigCodes,
          colors: context.compilerColors,
          tableDepthLdu: context.tableDepthLdu,
          vehicles: context.vehicles,
          track: null,
        },
      },
    });
    expect(imported.partIds).toEqual([TECHNIC_PART]);
    expect(imported.connectors).toEqual([null]);
    expect(imported.report.withoutConnectorRecords).toEqual([]);
    expect(imported.report.refusedConnectorRecords).toEqual([
      {
        partId: TECHNIC_PART,
        reason: `${TECHNIC_PART}'s connector record was inferred with section vocabulary ${otherVocabulary}, not ${context.sectionVocabulary.sha256}`,
      },
    ]);
  } finally {
    tampered.clear();
  }
});

function ldrawDecimal(value: number): number {
  return Math.round(value * LDRAW_DECIMALS) / LDRAW_DECIMALS;
}

function rotatedAboutY(reference: string, degrees: number, name: string): string {
  const radians = (degrees * Math.PI) / 180;
  const [cos, sin] = [ldrawDecimal(Math.cos(radians)), ldrawDecimal(Math.sin(radians))];
  return [
    `0 ${reference} turned ${degrees} degrees about y`,
    `0 Name: ${name}`,
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "0 BFC CERTIFY CCW",
    `1 16 0 0 0 ${cos} 0 ${sin} 0 1 0 ${-sin} 0 ${cos} ${reference}`,
    "",
  ].join("\n");
}

it("infers at import, face for face, what the native extractor infers for a part whose arc seams fall off the lattice", async () => {
  const files = new Map([
    [`parts/${ROTATED_PART}`, rotatedAboutY(ROTATED_REFERENCE, ROTATION_DEGREES, ROTATED_PART)],
  ]);
  const outcome = await inferredAtImport(ROTATED_PART, files, "no shadow");
  const root = await mkdtemp(join(tmpdir(), "brr-arc-seams-"));
  try {
    for (const [path, text] of files) {
      await mkdir(dirname(join(root, "ldraw", path)), { recursive: true });
      await writeFile(join(root, "ldraw", path), text);
    }
    await mkdir(join(root, "shadow"));
    const pipeline = (file: string): string => fileURLToPath(new URL(file, pipelineRoot));
    await runFile(fileURLToPath(nativeExtractor), [
      "--ldraw",
      join(root, "ldraw"),
      "--shadow",
      join(root, "shadow"),
      "--patches",
      pipeline("shadow-patches"),
      "--primitives",
      pipeline("primitive-connectors.json"),
      "--inferred",
      pipeline("inferred-connectors.json"),
      "--vocabulary",
      pipeline("section-vocabulary.json"),
      "--out",
      join(root, "out"),
      "--shard",
      "0/1",
    ]);
    const nativeRecord = async (pkg: string): Promise<ConnectorRecordFile | null> => {
      const file = join(root, "out", pkg, ROTATED_PART.replace(/\.dat$/u, ".json"));
      const text = await readFile(file, "utf8").catch(() => null);
      if (text === null) return null;
      const record = decodedOrThrow(decode(ConnectorRecordFile, JSON.parse(text)), file);
      return { ...record, part: ROTATED_PART };
    };
    const native = await nativeRecord("connectors");
    expect(native?.faces.source.every((source) => source === CONNECTOR_SOURCE.inferred)).toBe(true);
    expect(outcome?.status === "compiled" ? outcome.connectors : outcome).toEqual({
      connectivity: await nativeRecord("connectivity"),
      connectors: native,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("infers at import, for a custom brick with 3001's geometry, official 3001's published connectivity and connectors records", async () => {
  const outcome = await inferredAtImport(
    CUSTOM_BRICK,
    new Map([[`parts/${CUSTOM_BRICK}`, await customBrick()]]),
  );
  const connectivity = await publishedRecord(OFFICIAL_BRICK_ID, "connectivity");
  const connectors = await publishedRecord(OFFICIAL_BRICK_ID, "connectors");

  expect(new Set(connectivity?.faces.source)).toEqual(new Set([CONNECTOR_SOURCE.shadow]));
  expect(outcome?.status === "compiled" ? outcome.connectors : outcome).toEqual({
    connectivity: connectivity && { ...connectivity, part: CUSTOM_BRICK },
    connectors: connectors && { ...connectors, part: CUSTOM_BRICK, sectionVocabulary: undefined },
  });
});

it("reads a custom part's shadow files through the shadow library the request names, and keeps them and the file's plan glyph in the asset cache for a later worker that can't reach it", async () => {
  const context = await (await bundleLoader()).importContext(LOD);
  const { repo, commit, root } = context.source;
  mirrorRoot = `${MIRROR_PREFIX}${[repo, commit, root].filter((segment) => segment !== "").join("/")}/`;
  if (context.shadowLibrary === null) throw new Error("the bundle manifest pins no shadow library");
  const request: ImportWorkerRequest = {
    kind: "import",
    ticket: 1,
    bundleBaseUrl: base,
    connectorIndexes: context.connectorIndexes,
    connectorVocabulary: context.sectionVocabulary.sha256,
    ldrawLibraryUrl: new URL(MIRROR_PREFIX, base).href,
    shadowLibrary: { url: new URL(SHADOW_LIBRARY_PREFIX, base).href, pin: context.shadowLibrary },
    input: {
      kind: "ldraw",
      job: {
        fileName: "custom.mpd",
        text: [
          "0 FILE custom.ldr",
          "0 !LDRAW_ORG Model",
          `1 4 0 0 0 1 0 0 0 1 0 0 0 1 ${CUSTOM_BRICK}`,
          "0 NOFILE",
          `0 FILE ${CUSTOM_BRICK}`,
          await customBrick(),
          "0 NOFILE",
        ].join("\n"),
        lod: LOD,
        source: context.source,
        studPrimitives: context.studPrimitiveNames,
        unofficialAllowlist: context.unofficialAllowlist,
        primitives: context.primitives,
        sectionVocabulary: context.sectionVocabulary.vocabulary,
        cavityProbe: context.cavityProbe,
        bundlePartIds: context.partIds,
        ldconfigCodes: context.ldconfigCodes,
        colors: context.compilerColors,
        tableDepthLdu: context.tableDepthLdu,
        vehicles: context.vehicles,
        track: null,
      },
    },
  };
  const shadowLibraryUnreachable: FetchFunction = async (url) => {
    if (new URL(url).pathname.startsWith(SHADOW_LIBRARY_PREFIX)) {
      throw new TypeError("Failed to fetch");
    }
    return fetch(url);
  };

  const indexedDb = new IDBFactory();
  const first = await importWorker(indexedDb).run(request);
  const later = await importWorker(indexedDb, shadowLibraryUnreachable).run(request);

  const [table] = first.connectors;
  expect(first.report.parts.map((part) => part.kind)).toEqual(["custom"]);
  expect(table?.source).toContain(CONNECTOR_SOURCE.shadow);
  expect(later.connectors).toEqual(first.connectors);
  expect([first, later].map((result) => result.report.glyphFromCache)).toEqual([false, true]);
  expect(first.bake?.glyph).toBeInstanceOf(Uint8Array);
  expect(later.bake?.glyph).toEqual(first.bake?.glyph);
});

const standardBundleRoot = new URL(
  "../../../../tools/asset-pipeline/dist/bundle/standard/",
  import.meta.url,
);
const probeFile = new URL("../../../import/test-data/critic-gap-3.mpd", import.meta.url);
const LIBRARY_URL = "https://library.example/mirror";
const BUNDLE_URL = "https://bundle.example/standard/";

interface Manifest {
  readonly source: { readonly repo: string; readonly commit: string; readonly root: string };
  readonly partTable: { readonly file: string };
  readonly studPrimitives: ReadonlyArray<{ readonly name: string }>;
  readonly colors: ReadonlyArray<{
    readonly code: number;
    readonly rgb: string;
    readonly alpha: number;
  }>;
  readonly compiler: {
    readonly vehicles?: CompilerVehicles;
    readonly primitives?: PrimitiveConnectorTable;
    readonly sectionVocabulary: { readonly file: string; readonly sha256: string };
    readonly cavityProbe: string;
  };
  readonly tablePlane: { readonly depthBelowTopLdu: number };
  readonly connectivity: { readonly file: string };
  readonly connectors: { readonly file: string };
}

async function readManifest(): Promise<Manifest> {
  return JSON.parse(
    await readFile(new URL("manifest.json", standardBundleRoot), "utf8"),
  ) as Manifest;
}

function servedFrom(manifest: Manifest, requested: string[]): FetchFunction {
  const libraryPrefix = `${LIBRARY_URL}/${manifest.source.repo}/${manifest.source.commit}/${manifest.source.root}/`;
  return async (url) => {
    requested.push(url);
    if (url.startsWith(BUNDLE_URL)) {
      return readFile(new URL(url.slice(BUNDLE_URL.length), standardBundleRoot)).then(
        (bytes) => new Response(bytes),
        () => new Response(null, { status: HTTP_NOT_FOUND }),
      );
    }
    if (!url.startsWith(libraryPrefix)) return new Response(null, { status: HTTP_NOT_FOUND });
    const path = url.slice(libraryPrefix.length).split("/").map(decodeURIComponent).join("/");
    return readFile(new URL(path, pinnedLibrary), "utf8").then(
      (text) => new Response(text),
      () => new Response(null, { status: HTTP_NOT_FOUND }),
    );
  };
}

async function probeRequests(): Promise<{
  readonly manifest: Manifest;
  readonly request: (text: string) => ImportWorkerRequest;
}> {
  const manifest = await readManifest();
  const partTable = JSON.parse(
    await readFile(new URL(manifest.partTable.file, standardBundleRoot), "utf8"),
  ) as { readonly parts: ReadonlyArray<{ readonly id: string }> };
  const standardVocabularyFile = new URL(
    manifest.compiler.sectionVocabulary.file,
    standardBundleRoot,
  );
  const vocabulary = decodedOrThrow(
    decode(SectionVocabularyFile, JSON.parse(await readFile(standardVocabularyFile, "utf8"))),
    standardVocabularyFile.pathname,
  );
  const request = (text: string): ImportWorkerRequest => ({
    kind: "import",
    ticket: 1,
    bundleBaseUrl: BUNDLE_URL,
    connectorIndexes: {
      connectivity: manifest.connectivity.file,
      connectors: manifest.connectors.file,
    },
    connectorVocabulary: manifest.compiler.sectionVocabulary.sha256,
    ldrawLibraryUrl: LIBRARY_URL,
    input: {
      kind: "ldraw",
      job: {
        fileName: "critic-gap-3.mpd",
        text,
        lod: "standard",
        source: manifest.source,
        studPrimitives: manifest.studPrimitives.map((primitive) => primitive.name),
        unofficialAllowlist: [],
        bundlePartIds: partTable.parts.map((part) => part.id),
        ldconfigCodes: manifest.colors.map((color) => color.code),
        colors: manifest.colors.map(({ code, rgb, alpha }) => ({ code, rgb, alpha })),
        vehicles: manifest.compiler.vehicles ?? null,
        track: null,
        tableDepthLdu: manifest.tablePlane.depthBelowTopLdu,
        primitives: manifest.compiler.primitives ?? null,
        sectionVocabulary: { sizes: vocabulary.sizes, lengths: vocabulary.lengths },
        cavityProbe: manifest.compiler.cavityProbe,
      },
    },
  });
  return { manifest, request };
}

it("imports with the compiler posted to the worker, the LDraw library the request names and the worker clock, and fetches no compiler", async () => {
  const { manifest, request } = await probeRequests();
  const bucketReads: string[] = [];
  const libraryReads: string[] = [];
  let clockReads = 0;
  const container = workerContainer();
  container.rebind(IMPORT_FETCH).toConstantValue(servedFrom(manifest, bucketReads));
  container.rebind(PART_LIBRARY_FETCH).toConstantValue(servedFrom(manifest, libraryReads));
  container.rebind(IMPORT_CLOCK).toConstantValue(() => {
    clockReads++;
    return 0;
  });
  const service = container.get(IMPORT_WORKER_SERVICE);
  const text = await readFile(probeFile, "utf8");

  const first = await service.run(request(text));
  await service.run(request(text));

  const libraryRoot = `${LIBRARY_URL}/${manifest.source.repo}/${manifest.source.commit}/${manifest.source.root}/`;
  const libraryFolders = libraryReads
    .filter((url) => url.startsWith(libraryRoot))
    .map((url) => url.slice(libraryRoot.length).split("/")[0]);

  expect(clockReads).toBeGreaterThan(0);
  expect(first.report.fetched.found).toBeGreaterThan(0);
  expect({
    libraryFolders: [...new Set(libraryFolders)].toSorted(),
    libraryReadsElsewhere: libraryReads.filter((url) => !url.startsWith(libraryRoot)),
    bucketReadsOfTheLibrary: bucketReads.filter((url) => url.startsWith(`${LIBRARY_URL}/`)),
    bucketReadsElsewhere: bucketReads.filter((url) => !url.startsWith(BUNDLE_URL)),
    compilerReads: [...bucketReads, ...libraryReads].filter((url) => url.endsWith(".wasm")),
  }).toEqual({
    libraryFolders: expect.arrayContaining(["p", "parts"]),
    libraryReadsElsewhere: [],
    bucketReadsOfTheLibrary: [],
    bucketReadsElsewhere: [],
    compilerReads: [],
  });
});

it("compiles the railway wheelsets once for every import of one worker, and gives each the same track", async () => {
  const { manifest, request } = await probeRequests();
  const track = importTrackContext(
    decodedOrThrow(decode(BundleIndex, await published("manifest.json")), LOD),
  );
  const wheels = new Set(track?.railwayWheelsets.map(({ reference }) => `${reference}.dat`));
  const container = workerContainer();
  container.rebind(IMPORT_FETCH).toConstantValue(servedFrom(manifest, []));
  container.rebind(PART_LIBRARY_FETCH).toConstantValue(servedFrom(manifest, []));
  const { compiler } = await container.get(COMPILER_LOADER).load();
  const compile = vi.spyOn(compiler, "compile");
  const wheelsetCompiles = () =>
    compile.mock.calls.filter(([{ parts }]) => parts.some((part) => wheels.has(part))).length;
  const service = container.get(IMPORT_WORKER_SERVICE);
  const { input, ...sources } = request(await readFile(probeFile, "utf8"));
  if (input.kind !== "ldraw") throw new Error("the probe isn't an LDraw file");
  const tracked = { ...sources, input: { ...input, job: { ...input.job, track } } };

  const first = await service.run(tracked);
  const compiledFirst = wheelsetCompiles();
  const second = await service.run(tracked);

  expect(compiledFirst).toBeGreaterThan(0);
  expect(wheelsetCompiles()).toBe(compiledFirst);
  expect(second.track).toEqual(first.track);
}, 120_000);

it("holds a custom model's bake replies in the worker until its pool is idle, then a later worker reopening the file takes every bake shard from the cache, identical to the first bake, while another compiler or a changed file bakes afresh", async () => {
  const { manifest, request } = await probeRequests();
  const text = await readFile(probeFile, "utf8");
  const moved = text.replace("1 4 100 0 0 ", "1 4 120 0 0 ");
  const indexedDb = new IDBFactory();
  const worker = (compilerKey = COMPILER_KEY) => {
    const container = workerContainer(compilerKey);
    container.rebind(INDEXED_DB).toConstantValue(indexedDb);
    container.rebind(IMPORT_FETCH).toConstantValue(servedFrom(manifest, []));
    container.rebind(PART_LIBRARY_FETCH).toConstantValue(servedFrom(manifest, []));
    return { service: container.get(IMPORT_WORKER_SERVICE), writes: container.get(BAKE_WRITES) };
  };

  const opening = worker();
  const first = await opening.service.run(request(text));
  const again = await opening.service.run(request(text));
  const beforeIdle = await worker().service.run(request(text));
  await opening.writes.flush();
  const reopened = await worker().service.run(request(text));
  const otherCompiler = await worker("another build's compiler").service.run(request(text));
  const changed = await worker().service.run(request(moved));

  expect(moved).not.toBe(text);
  expect(first.report.bakeShards).toBeGreaterThan(0);
  expect(first.report.bakeShardsFromCache).toBe(0);
  expect(again.report.bakeShardsFromCache).toBe(again.report.bakeShards);
  expect(beforeIdle.report.bakeShardsFromCache).toBe(0);
  expect(reopened.report.bakeShardsFromCache).toBe(reopened.report.bakeShards);
  expect(reopened.bake).toEqual(first.bake);
  expect(otherCompiler.report.bakeShardsFromCache).toBe(0);
  expect(otherCompiler.bake).toEqual(first.bake);
  expect(changed.report.bakeShardsFromCache).toBe(0);
  expect(changed.bake?.lattice).not.toEqual(first.bake?.lattice);
});
