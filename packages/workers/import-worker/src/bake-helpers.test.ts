import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import {
  BakeCache,
  BrickCompiler,
  LdrawMirror,
  ModelImportEngine,
  NO_BYTE_CACHE,
  type FetchFunction,
  type IBakeHelper,
  type IByteCache,
  type ImportResult,
  type RecordFiles,
} from "@brr/import";
import { SectionVocabularyFile, type CompilerVehicles } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { readFile } from "node:fs/promises";
import { MessageChannel } from "node:worker_threads";
import { afterEach, expect, it } from "vitest";
import { serveBakes } from "./bake-helper-host.ts";
import { BakeHelperProxy } from "./bake-helper-proxy.ts";
import type { LoadedCompiler } from "./compiler-loader.ts";

const bundleRoot = new URL(
  "../../../../tools/asset-pipeline/dist/bundle/standard/",
  import.meta.url,
);
const pinnedLibrary = new URL("../../../../.cache/ldraw/", import.meta.url);
const customPileFile = new URL("../../../import/test-data/custom-pile.ldr", import.meta.url);
const terrainModuleFile = new URL("../../../import/test-data/terrain-module.ldr", import.meta.url);
const HELPERS = 2;
const BAKE_TIMEOUT_MS = 120_000;
const HTTP_NOT_FOUND = 404;
const COMPILER_KEY = "brick-compile.wasm";

interface Manifest {
  readonly source: { readonly repo: string; readonly commit: string; readonly root: string };
  readonly partTable: { readonly file: string };
  readonly studPrimitives: ReadonlyArray<{ readonly name: string }>;
  readonly colors: ReadonlyArray<{
    readonly code: number;
    readonly rgb: string;
    readonly alpha: number;
  }>;
  readonly tablePlane: { readonly depthBelowTopLdu: number };
  readonly compiler: {
    readonly file: string;
    readonly vehicles?: CompilerVehicles;
    readonly sectionVocabulary: { readonly file: string };
    readonly cavityProbe: string;
  };
}

const pinnedMirror: FetchFunction = async (url) => {
  const path = /\/ldraw\/(?<path>.+)$/u.exec(url)?.groups?.["path"];
  if (path === undefined) return new Response(null, { status: HTTP_NOT_FOUND });
  return readFile(new URL(path, pinnedLibrary), "utf8").then(
    (text) => new Response(text),
    () => new Response(null, { status: HTTP_NOT_FOUND }),
  );
};

const openPorts: Array<{ close(): void }> = [];
afterEach(() => {
  for (const port of openPorts.splice(0)) port.close();
});

async function importer(manifest: Manifest, module: WebAssembly.Module) {
  const partTable = JSON.parse(
    await readFile(new URL(manifest.partTable.file, bundleRoot), "utf8"),
  ) as { readonly parts: ReadonlyArray<{ readonly id: string }> };
  const vocabularyFile = new URL(manifest.compiler.sectionVocabulary.file, bundleRoot);
  const vocabulary = decodedOrThrow(
    decode(SectionVocabularyFile, JSON.parse(await readFile(vocabularyFile, "utf8"))),
    vocabularyFile.pathname,
  );
  return (
    fileName: string,
    text: string,
    commit: string,
    helpers: ReadonlyArray<IBakeHelper>,
    bakes: BakeCache | null = null,
    localBakeHelpers = 0,
  ) => {
    const source = { ...manifest.source, commit };
    const engine = new ModelImportEngine(
      new BrickCompiler(module),
      new LdrawMirror(source, pinnedMirror),
      { read: async () => ({ kind: "unlisted" }) },
      null,
      () => 0,
      helpers,
      null,
      null,
      bakes,
      undefined,
      localBakeHelpers,
    );
    return engine.importText({
      fileName,
      text,
      lod: "standard",
      source,
      studPrimitives: manifest.studPrimitives.map((primitive) => primitive.name),
      unofficialAllowlist: [],
      primitives: null,
      sectionVocabulary: { sizes: vocabulary.sizes, lengths: vocabulary.lengths },
      cavityProbe: manifest.compiler.cavityProbe,
      bundlePartIds: partTable.parts.map((part) => part.id),
      ldconfigCodes: manifest.colors.map((color) => color.code),
      colors: manifest.colors.map(({ code, rgb, alpha }) => ({ code, rgb, alpha })),
      tableDepthLdu: manifest.tablePlane.depthBelowTopLdu,
      vehicles: manifest.compiler.vehicles ?? null,
      track: null,
    });
  };
}

type CompilerFor = () => Promise<LoadedCompiler>;

function helpersOverPorts(
  compilers: ReadonlyArray<CompilerFor>,
  cache: IByteCache = NO_BYTE_CACHE,
): ReadonlyArray<IBakeHelper> {
  return compilers.map((compilerFor) => {
    const channel = new MessageChannel();
    openPorts.push(channel.port1, channel.port2);
    serveBakes(channel.port2 as unknown as MessagePort, compilerFor, cache);
    return new BakeHelperProxy(channel.port1 as unknown as MessagePort).helper();
  });
}

function reactors(module: WebAssembly.Module, count: number): ReadonlyArray<CompilerFor> {
  return Array.from({ length: count }, () => {
    const loaded = Promise.resolve({ compiler: new BrickCompiler(module), key: COMPILER_KEY });
    return () => loaded;
  });
}

function reactorsHeldUntil(
  module: WebAssembly.Module,
  count: number,
  requests: number,
): ReadonlyArray<CompilerFor> {
  return Array.from({ length: count }, () => {
    const { promise: held, resolve: release } = Promise.withResolvers<LoadedCompiler>();
    let asked = 0;
    return () => {
      asked++;
      if (asked === requests) release({ compiler: new BrickCompiler(module), key: COMPILER_KEY });
      return held;
    };
  });
}

const unloadable: CompilerFor = () => Promise.reject(new Error("GET compiler failed with 503"));

async function bundleInputs() {
  const manifest = JSON.parse(
    await readFile(new URL("manifest.json", bundleRoot), "utf8"),
  ) as Manifest;
  const module = new WebAssembly.Module(await engineModuleBytes("compiler"));
  return { manifest, module, importText: await importer(manifest, module) };
}

it(
  "bakes a custom file over helper ports the same as on one reactor, import after import and across libraries",
  async () => {
    const { manifest, module, importText } = await bundleInputs();
    const text = await readFile(customPileFile, "utf8");
    const helpers = helpersOverPorts(reactors(module, HELPERS));
    const otherLibrary = `${manifest.source.commit}-again`;

    const alone = await importText("custom-pile.ldr", text, manifest.source.commit, []);
    const imports: ImportResult[] = [];
    for (const commit of [manifest.source.commit, manifest.source.commit, otherLibrary]) {
      imports.push(await importText("custom-pile.ldr", text, commit, helpers));
    }

    expect(alone.bake?.studCover.covered).toBeGreaterThan(0);
    for (const helped of imports) {
      expect(helped.report.bakeHelpersFailed).toBe(0);
      expect(helped.bake).toEqual(alone.bake);
    }
  },
  BAKE_TIMEOUT_MS,
);

function memoryByteCache(): IByteCache {
  const stored = new Map<string, Uint8Array>();
  return {
    get: async (key) => stored.get(key),
    put: async (key, bytes) => {
      stored.set(key, bytes.slice());
    },
  };
}

it(
  "takes every shard of a custom file, its helpers' too, from the cache they share with the primary when the file is imported again on fresh reactors, identical to baking it",
  async () => {
    const { manifest, module, importText } = await bundleInputs();
    const text = await readFile(customPileFile, "utf8");
    const cache = memoryByteCache();
    const imported = () =>
      importText(
        "custom-pile.ldr",
        text,
        manifest.source.commit,
        helpersOverPorts(reactors(module, HELPERS), cache),
        new BakeCache(COMPILER_KEY, cache),
      );

    const first = await imported();
    const again = await imported();

    expect([first, again].map((result) => result.report.bakeHelpersFailed)).toEqual([0, 0]);
    expect(first.report.bakeShardsFromCache).toBe(0);
    expect(again.report.bakeShards).toBe(first.report.bakeShards);
    expect(again.report.bakeShardsFromCache).toBe(again.report.bakeShards);
    expect(again.bake).toEqual(first.bake);
  },
  BAKE_TIMEOUT_MS,
);

it(
  "shares saved bakes of a custom file between a worker with helpers and a worker that bakes the same shards itself",
  async () => {
    const { manifest, module, importText } = await bundleInputs();
    const text = await readFile(terrainModuleFile, "utf8");
    const cache = memoryByteCache();
    const helped = () =>
      importText(
        "terrain-module.ldr",
        text,
        manifest.source.commit,
        helpersOverPorts(reactors(module, HELPERS), cache),
        new BakeCache(COMPILER_KEY, cache),
      );
    const local = () =>
      importText(
        "terrain-module.ldr",
        text,
        manifest.source.commit,
        [],
        new BakeCache(COMPILER_KEY, cache),
        HELPERS,
      );

    const first = await helped();
    const parallel = await local();
    expect(parallel.report.bakeShards).toBe(first.report.bakeShards);
    expect(parallel.report.bakeShardsFromCache).toBe(first.report.bakeShards);
    expect(parallel.report.bakeHelpersFailed).toBe(0);
    expect(parallel.bake).toEqual(first.bake);

    const otherCache = memoryByteCache();
    const cold = await importText(
      "terrain-module.ldr",
      text,
      manifest.source.commit,
      [],
      new BakeCache(COMPILER_KEY, otherCache),
      HELPERS,
    );
    const reopened = await importText(
      "terrain-module.ldr",
      text,
      manifest.source.commit,
      helpersOverPorts(reactors(module, HELPERS), otherCache),
      new BakeCache(COMPILER_KEY, otherCache),
    );
    expect(cold.report.bakeShardsFromCache).toBe(0);
    expect(reopened.report.bakeShardsFromCache).toBe(cold.report.bakeShards);
    expect(reopened.bake).toEqual(cold.bake);
  },
  BAKE_TIMEOUT_MS,
);

it(
  "bakes two files with different parts and libraries at once over the same helper ports as each bakes alone, in as many rounds",
  async () => {
    const { manifest, module, importText } = await bundleInputs();
    const pile = await readFile(customPileFile, "utf8");
    const terrain = await readFile(terrainModuleFile, "utf8");
    const otherLibrary = `${manifest.source.commit}-other`;
    const helpers = helpersOverPorts(reactorsHeldUntil(module, HELPERS, 2));

    const pileAlone = await importText("custom-pile.ldr", pile, manifest.source.commit, []);
    const terrainAlone = await importText("terrain-module.ldr", terrain, otherLibrary, []);
    const [pileHelped, terrainHelped] = await Promise.all([
      importText("custom-pile.ldr", pile, manifest.source.commit, helpers),
      importText("terrain-module.ldr", terrain, otherLibrary, helpers),
    ]);

    expect(pileHelped.report.bakeHelpersFailed).toBe(0);
    expect(terrainHelped.report.bakeHelpersFailed).toBe(0);
    expect(pileHelped.report.bakeRounds).toBe(pileAlone.report.bakeRounds);
    expect(terrainHelped.report.bakeRounds).toBe(terrainAlone.report.bakeRounds);
    expect(pileHelped.bake).toEqual(pileAlone.bake);
    expect(terrainHelped.bake).toEqual(terrainAlone.bake);
  },
  BAKE_TIMEOUT_MS,
);

it(
  "bakes a custom file the same when a helper's compiler fails to load, and counts that helper failed",
  async () => {
    const { manifest, module, importText } = await bundleInputs();
    const text = await readFile(customPileFile, "utf8");
    const helpers = helpersOverPorts([...reactors(module, 1), unloadable]);

    const alone = await importText("custom-pile.ldr", text, manifest.source.commit, []);
    const helped = await importText("custom-pile.ldr", text, manifest.source.commit, helpers);

    expect(helped.report.bakeHelpersFailed).toBe(1);
    expect(helped.bake).toEqual(alone.bake);
  },
  BAKE_TIMEOUT_MS,
);

it("rejects a pending bake when the helper's end of the port closes", async () => {
  const channel = new MessageChannel();
  openPorts.push(channel.port1, channel.port2);
  const helper = new BakeHelperProxy(channel.port1 as unknown as MessagePort).helper();
  const request: Parameters<IBakeHelper["bake"]>[0] = {
    source: "",
    drawn: new Uint8Array(),
    studPrimitives: [],
    unofficialAllowlist: [],
    colors: [],
    tableDepthLdu: 0,
    vehicles: null,
    shard: { from: 0, to: 1, of: 1, visibilityOnly: true },
  };

  const pending = helper.bake(
    request,
    { key: "unused", files: new Map(), absent: new Set() },
    null,
  );
  channel.port2.close();

  await expect(pending).rejects.toThrow("port closed");
});

it("a helper bakes from exactly the records each request offers, resending one it dropped", async () => {
  const offered: Array<ReadonlyMap<string, Uint8Array> | null> = [];
  const recording = {
    useFlexibleDonors: () => undefined,
    donorTable: () => null,
    bakeWithReply: (_request: unknown, _library: unknown, records: RecordFiles | null) => {
      offered.push(records === null ? null : new Map(records.files));
      return { outcome: { status: "failed", message: "not baked" }, reply: new Uint8Array() };
    },
  } as unknown as BrickCompiler;
  const [helper] = helpersOverPorts([
    () => Promise.resolve({ compiler: recording, key: COMPILER_KEY }),
  ]);
  if (helper === undefined) throw new Error("no helper");
  const brick = new Uint8Array([1]);
  const slope = new Uint8Array([2]);
  const both: RecordFiles = {
    key: "pinned",
    files: new Map([
      ["3001.dat", brick],
      ["3040b.dat", slope],
    ]),
  };
  const brickOnly: RecordFiles = { key: "pinned", files: new Map([["3001.dat", brick]]) };
  const library = { key: "library", files: new Map(), absent: new Set<string>() };
  const request: Parameters<IBakeHelper["bake"]>[0] = {
    source: "",
    drawn: new Uint8Array(),
    studPrimitives: [],
    unofficialAllowlist: [],
    colors: [],
    tableDepthLdu: 0,
    vehicles: null,
    shard: { from: 0, to: 1, of: 1, visibilityOnly: true },
  };

  for (const records of [both, null, brickOnly, both]) {
    await helper.bake(request, library, records);
  }

  expect(offered).toEqual([both.files, null, brickOnly.files, both.files]);
});
