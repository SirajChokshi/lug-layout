import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { ConnectorRecords, type PartConnectors } from "@brr/catalog/connector-records";
import { parseGlb } from "@brr/catalog/glb";
import { COMPILER_WIRE } from "@brr/schema/compiler-wire";
import { importTrackContext } from "@brr/catalog/import-track-context";
import { modelPartCells, packedSurfaces } from "@brr/catalog/model-part-cells";
import {
  BundleIndex,
  CONNECTOR_SOURCE,
  CONNECTOR_STATUS,
  LIBRARY_BAKE_BUCKETS,
  LIBRARY_BAKE_FORMAT,
  LIBRARY_BAKE_INDEX_FILE,
  ModelFile as ModelFileSchema,
  PinnedOmrErrataFile,
  RollingDiagnosticsFile,
  rollingDiagnosticsFit,
  CompilerFlexibleDonors,
  SectionVocabularyFile,
  ShadowLibraryPin,
  contentAddressedFile,
  decodePlanGlyph,
  isCustomPartId,
  libraryBakeBucket,
  type CompilerVehicles,
  type LibraryBakePart,
  type UnreadBandDiagnostic,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import {
  AXIS_NEG_Y,
  AXIS_POS_Y,
  CAP_FAR,
  CAP_ROOT,
  ConnectorTable,
  GENDER_FEMALE,
  GENDER_MALE,
  MODEL_ROOT,
  ModelConnectors,
  SECTION_ROUND,
  SOURCE_SHADOW,
  STATUS_VERIFIED,
  SnapMating,
  SnapShapes,
} from "@brr/domain";
import type { ModelErratum, ModelFile, NotDrawnSection } from "@brr/schema/bundle";
import { beforeAll, describe, expect, it } from "vitest";
import { BakeCache } from "./bake-cache.ts";
import { BrickCompiler, type BakeRequest, type CompileRequest } from "./brick-compiler.ts";
import type { CustomSource } from "./custom-parts.ts";
import {
  LibraryBakeStore,
  type IPartRecords,
  type RecordOptions,
  type RecordStats,
} from "./library-bake-store.ts";
import { LdrawMirror, type FetchFunction } from "./ldraw-mirror.ts";
import type { ILibraryListing } from "./library-listing.ts";
import {
  ModelImportEngine,
  type IBakeHelper,
  type ImportResult,
  type ModelPiece,
  type PartConnectorSource,
  type PartResolution,
  type PlacedImport,
  type PlacementListener,
} from "./model-import.ts";
import { LayoutModuleTables } from "./layout-module-tables.ts";
import { PlanGlyphCache } from "./plan-glyph-cache.ts";
import { importStudioFile } from "./studio-import.ts";
import { ShadowMirror, type IShadowLibrary } from "./shadow-mirror.ts";
import { NO_BYTE_CACHE, type IByteCache } from "./verified-files.ts";

const bundleRoot = new URL("../../../tools/asset-pipeline/dist/bundle/standard/", import.meta.url);
const pinnedLibrary = new URL("../../../.cache/ldraw/", import.meta.url);
const probeFile = new URL("../test-data/critic-gap.mpd", import.meta.url);
const freightLoadingStationFile = new URL("../test-data/4557-1.mpd", import.meta.url);
const holeProbeFile = new URL("../test-data/critic-gap-3.mpd", import.meta.url);
const customPileFile = new URL("../test-data/custom-pile.ldr", import.meta.url);
const terrainModuleFile = new URL("../test-data/terrain-module.ldr", import.meta.url);
const hoseYardFile = new URL("../test-data/my-hose-yard.mpd", import.meta.url);
const cableYardFile = new URL("../test-data/my-cable-yard.mpd", import.meta.url);
const myWagonInACraneYardFile = new URL(
  "../test-data/my-wagon-in-a-crane-yard.ldr",
  import.meta.url,
);
const TERRAIN_MODULE_FIXTURE_MODEL = "terrain-module";
const fixtureBundleRoot = new URL(
  "../../../tools/asset-pipeline/fixture-bundle/standard/",
  import.meta.url,
);
const jumperScene = new URL("../../../docs/verified-facts/scenes/jumper.ldr", import.meta.url);
const JUMPER_FIXTURE_MODEL = "jumper";
const BAKE_TIMEOUT_MS = 120_000;
const BUNDLE_MODEL_IMPORT_TIMEOUT_MS = 300_000;
const EVERY_BUNDLE_MODEL_OPT_IN = "IMPORT_EVERY_BUNDLE_MODEL";

function bySection(a: { readonly section: string }, b: { readonly section: string }): number {
  return a.section < b.section ? -1 : a.section > b.section ? 1 : 0;
}
const paletteFile = new URL("../../../tools/asset-pipeline/palette.json", import.meta.url);
const shadowLibraryDist = new URL(
  "../../../tools/asset-pipeline/dist/shadow-library/",
  import.meta.url,
);
const shadowLibraryPin = new URL(
  "../../../tools/asset-pipeline/shadow-library.json",
  import.meta.url,
);
const SHADOW_LIBRARY_URL = "https://shadow-library.test/shadow-library";
const omrRoot = new URL("../../../.cache/omr/", import.meta.url);
const tableKernel = new LayoutModuleTables(
  new WebAssembly.Module(await engineModuleBytes("layout")),
);
const fixturesRoot = new URL("../../test-fixtures/", import.meta.url);
const HTTP_NOT_FOUND = 404;
const COLOR_NOT_IN_LDCONFIG = 99_999;
const MAIN_COLOUR = 16;
const RED = 4;
const YELLOW = 14;
const SIXTEENTHS_PER_LDU = 16;

interface PaletteModel {
  readonly name: string;
  readonly origin: string;
  readonly file: string;
}

const paletteModels = (
  JSON.parse(await readFile(paletteFile, "utf8")) as {
    readonly models: ReadonlyArray<PaletteModel>;
  }
).models;
const BRICK_2X4_STUDS = 8;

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
    readonly file: string;
    readonly vehicles?: CompilerVehicles;
    readonly primitives?: CompileRequest["connectors"]["primitives"];
    readonly sectionVocabulary: { readonly file: string; readonly sha256: string };
    readonly flexibleDonors?: { readonly file: string; readonly sha256: string };
    readonly cavityProbe: string;
    readonly axleProbe?: string;
  };
  readonly tablePlane: { readonly depthBelowTopLdu: number };
  readonly models: ReadonlyArray<{
    readonly name: string;
    readonly file: string;
    readonly notDrawn?: ReadonlyArray<NotDrawnSection>;
    readonly errata?: ReadonlyArray<ModelErratum>;
  }>;
  readonly connectors: { readonly file: string };
  readonly connectivity: { readonly file: string };
}

interface BundledModel {
  readonly lattice: {
    readonly phase: readonly [number, number];
    readonly aabb: { readonly min: ReadonlyArray<number>; readonly max: ReadonlyArray<number> };
    readonly framed?: true;
    readonly seatOffset?: readonly [number, number];
  } | null;
  readonly cover: {
    readonly studs: number;
    readonly coveredStuds: number;
    readonly visibleBits: ReadonlyArray<number>;
    readonly cells: {
      readonly origin: readonly [number, number];
      readonly size: readonly [number, number];
      readonly bottomY: number;
      readonly footprint: ReadonlyArray<number>;
      readonly flat: ReadonlyArray<number>;
      readonly columnBottom: ReadonlyArray<number>;
      readonly columnTop: ReadonlyArray<number>;
      readonly footing: {
        readonly instance: ReadonlyArray<number>;
        readonly cell: ReadonlyArray<number>;
      };
      readonly partCells?: {
        readonly cell: ReadonlyArray<number>;
        readonly instance: ReadonlyArray<number>;
        readonly boxes: ReadonlyArray<number>;
        readonly surfaceVertices?: string;
        readonly surfaceIndices?: string;
        readonly surfaceMeshes?: string;
        readonly surfaceInstanceMesh?: string;
        readonly surfaceInstanceMatrix?: string;
        readonly aims?: ReadonlyArray<number>;
      };
      readonly fieldStuds: readonly [number, number] | null;
    } | null;
  };
}

async function bundleManifest(): Promise<Manifest> {
  return JSON.parse(await readFile(new URL("manifest.json", bundleRoot), "utf8")) as Manifest;
}

interface SectionVocabulary {
  readonly sizes: SectionVocabularyFile["sizes"];
  readonly lengths: SectionVocabularyFile["lengths"];
}

async function bundleVocabulary(manifest: Manifest): Promise<SectionVocabulary> {
  const vocabularyFile = new URL(manifest.compiler.sectionVocabulary.file, bundleRoot);
  const vocabulary = decodedOrThrow(
    decode(SectionVocabularyFile, JSON.parse(await readFile(vocabularyFile, "utf8"))),
    vocabularyFile.pathname,
  );
  return { sizes: vocabulary.sizes, lengths: vocabulary.lengths };
}

async function bundleDonors(manifest: Manifest): Promise<CompilerFlexibleDonors | null> {
  const pin = manifest.compiler.flexibleDonors;
  if (pin === undefined) return null;
  const donorsFile = new URL(pin.file, bundleRoot);
  return decodedOrThrow(
    decode(CompilerFlexibleDonors, JSON.parse(await readFile(donorsFile, "utf8"))),
    donorsFile.pathname,
  );
}

function bundleConnectors(manifest: Manifest): ConnectorRecords {
  return new ConnectorRecords(
    async (path) => JSON.parse(await readFile(new URL(path, bundleRoot), "utf8")),
    { connectivity: manifest.connectivity.file, connectors: manifest.connectors.file },
    manifest.compiler.sectionVocabulary.sha256,
  );
}

let compiledCompiler: Promise<WebAssembly.Module> | undefined;

function compilerModule(): Promise<WebAssembly.Module> {
  compiledCompiler ??= engineModuleBytes("compiler").then((bytes) => new WebAssembly.Module(bytes));
  return compiledCompiler;
}

async function bundleCompiler(): Promise<BrickCompiler> {
  return new BrickCompiler(await compilerModule());
}

async function reactorHelpers(count: number): Promise<ReadonlyArray<IBakeHelper>> {
  const module = await compilerModule();
  return Array.from({ length: count }, (): IBakeHelper => {
    const reactor = new BrickCompiler(module);
    return {
      bake: async (request, library, records) => ({
        outcome: reactor.bake(request, library, records),
        cached: false,
        fresh: null,
      }),
    };
  });
}

const crashingHelper: IBakeHelper = {
  bake: async () => {
    throw new Error("the helper's reactor trapped");
  },
};

const silentHelper: IBakeHelper = { bake: () => new Promise(() => undefined) };

const outOfSyncHelper: IBakeHelper = {
  bake: async (_, library) => ({
    outcome: { status: "need", paths: [...library.files.keys()].slice(0, 1) },
    cached: false,
    fresh: null,
  }),
};

interface ImportOptions {
  readonly compiler?: BrickCompiler | undefined;
  readonly helpers?: ReadonlyArray<IBakeHelper>;
  readonly studPrimitives?: ReadonlyArray<string>;
  readonly unofficialAllowlist?: ReadonlyArray<string>;
  readonly shadowLibrary?: IShadowLibrary;
  readonly customFiles?: ReadonlyArray<CustomSource>;
  readonly withoutPrimitiveTable?: boolean;
  readonly glyphs?: PlanGlyphCache;
  readonly bakes?: BakeCache;
  readonly track?: boolean;
  readonly piece?: ModelPiece;
  readonly connectors?: PartConnectorSource;
  readonly studioArchive?: Uint8Array;
  readonly omrErrata?: PinnedOmrErrataFile;
  readonly sourceSha256?: string;
  readonly records?: IPartRecords;
  readonly onPlaced?: PlacementListener;
}

async function importWith(
  fetchUrl: FetchFunction,
  fileName: string,
  text: string,
  {
    compiler,
    helpers = [],
    studPrimitives,
    unofficialAllowlist = [],
    shadowLibrary,
    customFiles = [],
    withoutPrimitiveTable = false,
    glyphs,
    bakes,
    track = false,
    piece,
    connectors,
    studioArchive,
    omrErrata: givenErrata,
    sourceSha256,
    records,
    onPlaced,
  }: ImportOptions = {},
): Promise<ImportResult> {
  const manifest = await bundleManifest();
  const errataRef = decodedOrThrow(decode(BundleIndex, manifest), "manifest.json").omrErrata;
  const omrErrata =
    givenErrata ??
    (errataRef === undefined
      ? null
      : decodedOrThrow(
          decode(
            PinnedOmrErrataFile,
            JSON.parse(await readFile(new URL(errataRef.file, bundleRoot), "utf8")),
          ),
          errataRef.file,
        ));
  const partTable = JSON.parse(
    await readFile(new URL(manifest.partTable.file, bundleRoot), "utf8"),
  ) as { readonly parts: ReadonlyArray<{ readonly id: string }> };
  const sectionVocabulary = await bundleVocabulary(manifest);
  const flexibleDonors = await bundleDonors(manifest);
  const engine = new ModelImportEngine(
    compiler ?? (await bundleCompiler()),
    new LdrawMirror(manifest.source, fetchUrl),
    connectors ?? bundleConnectors(manifest),
    records ?? null,
    () => 0,
    helpers,
    shadowLibrary ?? null,
    glyphs ?? null,
    bakes ?? null,
  );
  const job = {
    fileName,
    text,
    lod: "standard" as const,
    source: manifest.source,
    studPrimitives: studPrimitives ?? manifest.studPrimitives.map((primitive) => primitive.name),
    unofficialAllowlist,
    primitives: withoutPrimitiveTable ? null : (manifest.compiler.primitives ?? null),
    sectionVocabulary,
    flexibleDonors,
    cavityProbe: manifest.compiler.cavityProbe,
    ...(manifest.compiler.axleProbe !== undefined
      ? { axleProbe: manifest.compiler.axleProbe }
      : {}),
    bundlePartIds: partTable.parts.map((part) => part.id),
    ldconfigCodes: manifest.colors.map((color) => color.code),
    colors: manifest.colors.map(({ code, rgb, alpha }) => ({ code, rgb, alpha })),
    tableDepthLdu: manifest.tablePlane.depthBelowTopLdu,
    vehicles: manifest.compiler.vehicles ?? null,
    track: track
      ? importTrackContext(decodedOrThrow(decode(BundleIndex, manifest), "manifest.json"))
      : null,
    omrErrata,
    ...(sourceSha256 === undefined ? {} : { sourceSha256 }),
    ...(piece === undefined ? {} : { piece }),
  };
  if (studioArchive !== undefined) {
    return importStudioFile(
      engine,
      compiler ?? (await bundleCompiler()),
      new LdrawMirror(manifest.source, fetchUrl),
      { kind: "studio", job, bytes: studioArchive, bricklinkParts: {} },
    );
  }
  return engine.importText(job, onPlaced, customFiles);
}

async function pinnedShadowLibrary(): Promise<ShadowMirror> {
  const pin = decodedOrThrow(
    decode(ShadowLibraryPin, JSON.parse(await readFile(shadowLibraryPin, "utf8"))),
    shadowLibraryPin.pathname,
  );
  const served: FetchFunction = (url) =>
    readFile(new URL(url.slice(SHADOW_LIBRARY_URL.length + 1), shadowLibraryDist)).then(
      (bytes) => new Response(bytes),
      () => new Response(null, { status: HTTP_NOT_FOUND }),
    );
  return new ShadowMirror(SHADOW_LIBRARY_URL, pin.index, served, NO_BYTE_CACHE);
}

const MATRIX_FLOATS = 12;
const STUD_RADIUS_LDU = 6;
const STUD_HEIGHT_LDU = 4;
const STUD_CENTRE_LDU = 10;
const BRICK_LDU = 24;

function translation(
  matrices: ArrayLike<number>,
  instance: number,
): ReadonlyArray<number | undefined> {
  const at = instance * MATRIX_FLOATS;
  return [matrices[at + 3], matrices[at + 7], matrices[at + 11]];
}

const OMR_WHOLE_LDU_RESIDUAL = 0.05;
const OMR_IDENTIFICATION_REACH_LDU = Math.sqrt(3) * OMR_WHOLE_LDU_RESIDUAL;
const ROTATION_ENTRIES = [0, 1, 2, 4, 5, 6, 8, 9, 10];

function rotations(matrices: ArrayLike<number>): ReadonlyArray<number> {
  return Array.from({ length: matrices.length / MATRIX_FLOATS }, (_, m) =>
    ROTATION_ENTRIES.map((entry) => matrices[m * MATRIX_FLOATS + entry] ?? Number.NaN),
  ).flat();
}

function translationShift(a: ArrayLike<number>, b: ArrayLike<number>, instance: number): number {
  const [ax, ay, az] = translation(a, instance);
  const [bx, by, bz] = translation(b, instance);
  return Math.max(
    Math.abs((ax ?? 0) - (bx ?? 0)),
    Math.abs((ay ?? 0) - (by ?? 0)),
    Math.abs((az ?? 0) - (bz ?? 0)),
  );
}

const nothingFound: FetchFunction = async () => new Response(null, { status: HTTP_NOT_FOUND });

const PART_ID_PREFIX = "ldraw:";
const PART_EXTENSION = ".dat";

class CompiledRecords implements IPartRecords {
  readonly key = "compiled-records";
  private readonly held = new Map<string, Uint8Array>();
  private served = 0;

  async rollingDiagnostics(): Promise<ReadonlyMap<string, ReadonlyArray<UnreadBandDiagnostic>>> {
    return new Map();
  }

  constructor(
    private readonly compiler: BrickCompiler,
    private readonly sectionVocabulary: SectionVocabulary,
    private readonly cavityProbe: string,
  ) {}

  async lookup(
    partIds: ReadonlyArray<string>,
    options: RecordOptions,
  ): Promise<ReadonlyMap<string, LibraryBakePart>> {
    const library = { key: "records", files: new Map<string, string>(), absent: new Set<string>() };
    const request = {
      lod: "standard" as const,
      studPrimitives: options.studPrimitives,
      unofficialAllowlist: options.unofficialAllowlist,
      connectors: {
        primitives: options.primitives,
        sectionVocabulary: this.sectionVocabulary,
        cavityProbe: this.cavityProbe,
        infer: [],
        shadowPatchManifest: null,
      },
      parts: partIds.map((id) => `${id.slice(PART_ID_PREFIX.length)}${PART_EXTENSION}`),
      model: "",
      inlineChecks: [],
      records: true,
    };
    let output = this.compiler.compile(request, library);
    for (;;) {
      const needed = output.parts.flatMap((outcome) =>
        outcome.status === "need" ? outcome.paths : [],
      );
      if (needed.length === 0) break;
      for (const path of needed) {
        const text = await readFile(new URL(path, pinnedLibrary), "utf8").catch(() => null);
        if (text === null) library.absent.add(path);
        else library.files.set(path, text);
      }
      output = this.compiler.compile(request, library);
    }
    const found = new Map<string, LibraryBakePart>();
    for (const [index, outcome] of output.parts.entries()) {
      const id = partIds[index];
      if (id === undefined || outcome.status !== "compiled" || outcome.record === null) continue;
      const part = { record: `records/${id}.bin`, glb: `standard/${id}.glb` };
      this.held.set(part.record, outcome.record);
      this.held.set(part.glb, outcome.glb);
      found.set(id, part);
    }
    return found;
  }

  async bytes(file: string): Promise<Uint8Array> {
    const bytes = this.held.get(file);
    if (bytes === undefined) throw new Error(`${file} was never looked up`);
    this.served++;
    return bytes;
  }

  stats(): RecordStats {
    return { fetched: this.served, cached: 0, bytes: 0 };
  }
}

function comparable(result: ImportResult): unknown {
  return {
    ...result,
    compiled: result.compiled.map((part) => ({ partId: part.partId, glb: part.glb })),
    report: {
      ...result.report,
      compileRounds: null,
      bakeRounds: null,
      fetched: null,
      records: null,
      timings: null,
    },
  };
}

async function importOutsideTheBundle(
  fileName: string,
  text: string,
  records: IPartRecords | null,
  onPlaced?: PlacementListener,
  compiler?: BrickCompiler,
  listing: ILibraryListing | null = null,
  fetchUrl: FetchFunction = pinnedMirror,
): Promise<ImportResult> {
  const manifest = await bundleManifest();
  const engine = new ModelImportEngine(
    compiler ?? (await bundleCompiler()),
    new LdrawMirror(manifest.source, fetchUrl, undefined, listing),
    bundleConnectors(manifest),
    records,
    () => 0,
    await reactorHelpers(2),
    null,
  );
  return engine.importText(
    {
      fileName,
      text,
      lod: "standard",
      source: manifest.source,
      studPrimitives: manifest.studPrimitives.map((primitive) => primitive.name),
      unofficialAllowlist: [],
      primitives: manifest.compiler.primitives ?? null,
      sectionVocabulary: await bundleVocabulary(manifest),
      cavityProbe: manifest.compiler.cavityProbe,
      bundlePartIds: [],
      ldconfigCodes: manifest.colors.map((color) => color.code),
      colors: manifest.colors.map(({ code, rgb, alpha }) => ({ code, rgb, alpha })),
      tableDepthLdu: manifest.tablePlane.depthBelowTopLdu,
      vehicles: manifest.compiler.vehicles ?? null,
      track: null,
    },
    onPlaced,
  );
}

it(
  "announces placement once, before the result, with every field the result has but the stud cover, the plan glyph and the track read after the bake, and listening changes nothing in the result",
  async () => {
    const text = [
      "0 two stacked bricks beside a plate",
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 1 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 2 80 0 0 1 0 0 0 1 0 0 0 1 3023.dat",
      "",
    ].join("\n");
    const announced: Array<{ readonly placed: PlacedImport; readonly afterResult: boolean }> = [];
    let resolved = false;
    const listened = await importOutsideTheBundle("stacked.ldr", text, null, (placed) =>
      announced.push({ placed, afterResult: resolved }),
    ).then((result) => {
      resolved = true;
      return result;
    });
    const quiet = await importOutsideTheBundle("stacked.ldr", text, null);
    const { bake, report, studio: _studio, track: _track, ...shape } = listened;
    if (!bake) throw new Error("the stacked bricks did not bake");
    const { studCover, glyph, glyphIssue, ...placement } = bake;

    expect(studCover.covered).toBeGreaterThan(0);
    expect({ glyph: glyph instanceof Uint8Array, glyphIssue }).toEqual({
      glyph: true,
      glyphIssue: null,
    });
    expect(comparable(listened)).toEqual(comparable(quiet));
    expect(announced).toEqual([
      {
        placed: {
          ...shape,
          sections: report.sections,
          fileInstanceCount: report.instanceCount,
          refusedConnectorRecords: report.refusedConnectorRecords,
          bake: placement,
        },
        afterResult: false,
      },
    ]);
  },
  BAKE_TIMEOUT_MS,
);

it.each([
  ["10013-1.mpd", new URL("10013-1.mpd", omrRoot)],
  ["my-wagon-in-a-crane-yard.ldr", myWagonInACraneYardFile],
])(
  "a train whose pinned parts bake and draw from records imports exactly as when they compile: %s",
  async (file, url) => {
    const text = await readFile(url, "utf8");

    const manifest = await bundleManifest();
    const compiled = await importOutsideTheBundle(file, text, null);
    const recorded = await importOutsideTheBundle(
      file,
      text,
      new CompiledRecords(
        await bundleCompiler(),
        await bundleVocabulary(manifest),
        manifest.compiler.cavityProbe,
      ),
    );

    expect(compiled.compiled.length).toBeGreaterThan(0);
    expect(compiled.bake?.vehicles.length).toBeGreaterThan(0);
    expect(recorded.report.records?.bakedFromRecords).toBeGreaterThan(0);
    expect(new Set(compiled.compiled.map((part) => part.source))).toEqual(new Set(["import"]));
    expect(recorded.compiled.some((part) => part.source === "library-bake")).toBe(true);
    expect(recorded.report.fetched.requests).toBeLessThan(compiled.report.fetched.requests);
    expect(recorded.report.compileRounds).toBeLessThan(compiled.report.compileRounds);
    expect(recorded.report.compileRounds + recorded.report.bakeRounds).toBeLessThanOrEqual(
      compiled.report.compileRounds + compiled.report.bakeRounds,
    );
    expect(comparable(recorded)).toEqual(comparable(compiled));
  },
  BAKE_TIMEOUT_MS,
);

class PlacementWatchingCompiler extends BrickCompiler {
  readonly placements: string[] = [];

  override bake(...[request, library, records]: Parameters<BrickCompiler["bake"]>) {
    const outcome = super.bake(request, library, records);
    if (request.shard?.visibilityOnly === false) this.placements.push(outcome.status);
    return outcome;
  }
}

async function pinnedListing(): Promise<ILibraryListing> {
  const manifest = await bundleManifest();
  const entries = await readdir(pinnedLibrary, { recursive: true, withFileTypes: true });
  const root = pinnedLibrary.pathname;
  const files = new Set(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => `${entry.parentPath}/${entry.name}`.slice(root.length).replaceAll("//", "/")),
  );
  return { read: async () => ({ source: manifest.source, files, texts: new Map() }) };
}

it(
  "a train on a library that lists its files runs the placement bake once, where an unlisted library has it ask for more files first, and imports the same",
  async () => {
    const file = "10013-1.mpd";
    const text = await readFile(new URL(file, omrRoot), "utf8");
    const manifest = await bundleManifest();
    const records = async () =>
      new CompiledRecords(
        await bundleCompiler(),
        await bundleVocabulary(manifest),
        manifest.compiler.cavityProbe,
      );
    const unlistedCompiler = new PlacementWatchingCompiler(await compilerModule());
    const listedCompiler = new PlacementWatchingCompiler(await compilerModule());

    const unlisted = await importOutsideTheBundle(
      file,
      text,
      await records(),
      undefined,
      unlistedCompiler,
    );
    const listed = await importOutsideTheBundle(
      file,
      text,
      await records(),
      undefined,
      listedCompiler,
      await pinnedListing(),
    );

    expect(unlistedCompiler.placements).toEqual(["need", "baked"]);
    expect(listedCompiler.placements).toEqual(["baked"]);
    expect(listed.bake?.vehicles.length).toBeGreaterThan(0);
    expect(comparable(listed)).toEqual(comparable(unlisted));
  },
  BAKE_TIMEOUT_MS,
);

it.each([
  [
    "a server error",
    async () => new Response(null, { status: 503 }),
    /the part library is busy and didn't send 73092\.dat/u,
  ],
  [
    "a network error",
    async (): Promise<Response> => {
      throw new TypeError("network unavailable");
    },
    /the part library didn't answer for 73092\.dat/u,
  ],
  [
    "a connection dropped while reading the response body",
    async (): Promise<Response> =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("0 partial file\n"));
            controller.error(new TypeError("terminated"));
          },
        }),
      ),
    /the part library didn't answer for 73092\.dat/u,
  ],
] as const)(
  "a custom wagon imports when prefetching its detached magnet fails with %s, and fails when the wagon needs that magnet",
  async (_name, failure, message) => {
    const attached = await readFile(myWagonInACraneYardFile, "utf8");
    const withoutMagnets = attached
      .split("\n")
      .filter((line) => !line.endsWith(" 73092.dat"))
      .join("\n");
    const detached = `${withoutMagnets}\n1 0 2000 -59 2000 1 0 0 0 1 0 0 0 1 73092.dat\n`;
    const manifest = await bundleManifest();
    const records = async () =>
      new CompiledRecords(
        await bundleCompiler(),
        await bundleVocabulary(manifest),
        manifest.compiler.cavityProbe,
      );
    let failedRequests = 0;
    const failing: FetchFunction = async (url) => {
      if (url.endsWith("/73092.dat")) {
        failedRequests++;
        return failure();
      }
      return pinnedMirror(url);
    };

    const expected = await importOutsideTheBundle(
      "my-wagon-with-detached-magnet.ldr",
      detached,
      await records(),
    );
    const imported = await importOutsideTheBundle(
      "my-wagon-with-detached-magnet.ldr",
      detached,
      await records(),
      undefined,
      undefined,
      null,
      failing,
    );
    expect(failedRequests).toBeGreaterThan(0);
    expect(imported.bake?.vehicles.length).toBeGreaterThan(0);
    expect(comparable(imported)).toEqual(comparable(expected));

    await expect(
      importOutsideTheBundle(
        "my-wagon-in-a-crane-yard.ldr",
        attached,
        await records(),
        undefined,
        undefined,
        null,
        failing,
      ),
    ).rejects.toThrow(message);
  },
  BAKE_TIMEOUT_MS,
);

const pinnedMirror: FetchFunction = async (url) => {
  const path = /\/ldraw\/(?<path>.+)$/u.exec(url)?.groups?.["path"];
  if (path === undefined) return new Response(null, { status: HTTP_NOT_FOUND });
  return readFile(new URL(path, pinnedLibrary), "utf8").then(
    (text) => new Response(text),
    () => new Response(null, { status: HTTP_NOT_FOUND }),
  );
};

const CA_LICENSE = "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt";

function customHub(name: string, extra: ReadonlyArray<string>): string {
  return [
    `0 Custom round hub ${name}`,
    `0 Name: ${name}`,
    "0 Author: synthetic test fixture",
    CA_LICENSE,
    "0 BFC CERTIFY CCW",
    "1 16 0 20 0 20 0 0 0 -20 0 0 0 20 box5.dat",
    "0 BFC INVERTNEXT",
    "1 16 0 20 0 6 0 0 0 -16 0 0 0 6 4-4cyli.dat",
    "4 16 -6 20 20 -6 20 -20 -20 20 -20 -20 20 20",
    "4 16 20 20 20 20 20 -20 6 20 -20 6 20 20",
    ...extra,
  ].join("\n");
}

const SLIVER = "3 16 0 20 0 40000000000000000 20 0 0 20 1";

const customParts = new Map([
  ["parts/zz-custom-round-hub.dat", customHub("zz-custom-round-hub.dat", [])],
  [
    "parts/zz-custom-nonfinite.dat",
    customHub("zz-custom-nonfinite.dat", [
      "3 16 0 20 0 1e400 20 0 0 20 1",
      "1 16 0 0 0 NaN 0 0 0 1 0 0 0 1 stud.dat",
    ]),
  ],
  [
    "parts/zz-custom-unparsed.dat",
    customHub("zz-custom-unparsed.dat", ["3 16 0 20 0 abc 20 0 0 20 1"]),
  ],
  ["parts/zz-custom-absurd-sliver.dat", customHub("zz-custom-absurd-sliver.dat", [SLIVER])],
  [
    "parts/zz-custom-composed-beyond.dat",
    customHub("zz-custom-composed-beyond.dat", [
      "1 16 3000000000000 0 0 1 0 0 0 1 0 0 0 1 s/zz-custom-far-sliver.dat",
    ]),
  ],
  [
    "parts/s/zz-custom-far-sliver.dat",
    [
      "0 Custom far sliver",
      "0 Name: s/zz-custom-far-sliver.dat",
      CA_LICENSE,
      "0 BFC CERTIFY CCW",
      "3 16 0 0 0 1 0 0 0 0 1",
    ].join("\n"),
  ],
  [
    "parts/zz-custom-recessed-plate.dat",
    [
      "0 Custom plate with a stud recessed in its middle",
      "0 Name: zz-custom-recessed-plate.dat",
      "0 Author: synthetic test fixture",
      CA_LICENSE,
      "0 BFC CERTIFY CCW",
      "1 16 0 -16 -20 30 0 0 0 1 0 0 0 10 rect.dat",
      "1 16 0 -16 20 30 0 0 0 1 0 0 0 10 rect.dat",
      "1 16 -20 -16 0 10 0 0 0 1 0 0 0 10 rect.dat",
      "1 16 20 -16 0 10 0 0 0 1 0 0 0 10 rect.dat",
      "1 16 0 -8 0 10 0 0 0 1 0 0 0 10 rect.dat",
      "1 16 0 -8 0 1 0 0 0 1 0 0 0 1 stud.dat",
      "1 16 0 0 0 30 0 0 0 -8 0 0 0 30 box5.dat",
    ].join("\n"),
  ],
]);

const customMirror: FetchFunction = async (url) => {
  const path = /\/ldraw\/(?<path>.+)$/u.exec(url)?.groups?.["path"];
  const custom = path === undefined ? undefined : customParts.get(path);
  return custom === undefined ? pinnedMirror(url) : new Response(custom);
};

const malformedModel = [
  "0 FILE malformed-custom.ldr",
  "0 Malformed custom parts beside an official brick and a well-formed custom hub",
  "0 Name: malformed-custom.ldr",
  "0 Author: synthetic test fixture",
  CA_LICENSE,
  "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 1 80 0 0 1 0 0 0 1 0 0 0 1 zz-custom-round-hub.dat",
  "1 2 160 0 0 1 0 0 0 1 0 0 0 1 zz-custom-nonfinite.dat",
  "1 2 240 0 0 1 0 0 0 1 0 0 0 1 zz-custom-unparsed.dat",
  "1 2 320 0 0 1 0 0 0 1 0 0 0 1 zz-custom-absurd-sliver.dat",
  "1 2 400 0 0 1 0 0 0 1 0 0 0 1 zz-custom-composed-beyond.dat",
  "1 1 0 0 120 1 0 0 0 1 0 0 0 1 9997-1 - 3001.dat",
  "0 NOFILE",
  "0 FILE 9997-1 - 3001.dat",
  "0 Brick  2 x  4 copy with an absurd sliver",
  "0 Name: 9997-1 - 3001.dat",
  "0 Author: synthetic test fixture",
  CA_LICENSE,
  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\3001s01.dat",
  SLIVER,
  "0 NOFILE",
].join("\n");

it(
  "refuses each custom part with malformed geometry before drawing it, and imports and bakes the rest of the model",
  async () => {
    const result = await importWith(customMirror, "malformed-custom.mpd", malformedModel);

    expect(
      result.report.parts.map((part) => [
        part.reference,
        part.kind,
        part.kind === "malformed" ? part.findings : [],
      ]),
    ).toEqual([
      ["3001.dat", "bundle", []],
      ["zz-custom-round-hub.dat", "compiled", []],
      [
        "zz-custom-nonfinite.dat",
        "malformed",
        [{ file: "parts/zz-custom-nonfinite.dat", kind: "nonFinite" }],
      ],
      [
        "zz-custom-unparsed.dat",
        "malformed",
        [{ file: "parts/zz-custom-unparsed.dat", kind: "unparsed" }],
      ],
      [
        "zz-custom-absurd-sliver.dat",
        "malformed",
        [{ file: "parts/zz-custom-absurd-sliver.dat", kind: "unresolvable" }],
      ],
      [
        "zz-custom-composed-beyond.dat",
        "malformed",
        [{ file: "parts/zz-custom-composed-beyond.dat", kind: "unresolvable" }],
      ],
      ["9997-1 - 3001.dat", "malformed", [{ file: "9997-1 - 3001.dat", kind: "unresolvable" }]],
    ]);
    expect(result.partIds).toEqual(["ldraw:3001", "ldraw:zz-custom-round-hub"]);
    expect(result.instanceCount).toBe(2);
    expect(result.compiled.map((part) => part.partId)).toEqual(["ldraw:zz-custom-round-hub"]);
    expect(result.report.bakeIssue).toBeNull();
    expect(result.bake?.studCover.studs).toBe(BRICK_2X4_STUDS);
  },
  BAKE_TIMEOUT_MS,
);

it("draws bundle parts and reports, without drawing, a part the library lacks and a colour LDConfig lacks", async () => {
  const text = [
    "0 Import contract",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 not-an-ldraw-part.dat",
    `1 ${COLOR_NOT_IN_LDCONFIG} 0 -48 0 1 0 0 0 1 0 0 0 1 3001.dat`,
  ].join("\n");

  const result = await importWith(nothingFound, "contract.ldr", text);

  expect(result.report.parts).toEqual([
    {
      kind: "bundle",
      reference: "3001.dat",
      official: "3001.dat",
      instances: 2,
      partId: "ldraw:3001",
    },
    {
      kind: "notInLibrary",
      reference: "not-an-ldraw-part.dat",
      official: "not-an-ldraw-part.dat",
      instances: 1,
      definedInline: false,
    },
  ]);
  expect(result.report.unknownColors).toEqual([{ code: COLOR_NOT_IN_LDCONFIG, instances: 1 }]);
  expect(result.instanceCount).toBe(1);
  expect(result.partIds).toEqual(["ldraw:3001"]);
  expect(result.submodels.count).toBe(0);
  expect(Array.from(result.submodels.ofPart)).toEqual([MODEL_ROOT]);
});

it("gives each placement of a sub-file its own sub-model instance and each drawn part its innermost one", async () => {
  const text = [
    "0 FILE main.ldr",
    "0 !LDRAW_ORG Model",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 16 100 0 0 1 0 0 0 1 0 0 0 1 wing.ldr",
    "1 16 -100 0 0 0 0 1 0 1 0 -1 0 0 wing.ldr",
    "0 FILE wing.ldr",
    `1 ${COLOR_NOT_IN_LDCONFIG} 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat`,
    "1 16 0 -24 0 1 0 0 0 1 0 0 0 1 cab.ldr",
    "0 FILE cab.ldr",
    "1 4 20 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
  ].join("\n");

  const { instanceCount, submodels, partTransforms } = await importWith(
    nothingFound,
    "wings.mpd",
    text,
  );

  expect(instanceCount).toBe(3);
  expect(submodels.count).toBe(4);
  expect(Array.from(submodels.parent)).toEqual([MODEL_ROOT, 0, MODEL_ROOT, 2]);
  expect(Array.from(submodels.ofPart)).toEqual([MODEL_ROOT, 1, 3]);
  expect([0, 1, 2, 3].map((i) => translation(submodels.matrices, i))).toEqual([
    [100, 0, 0],
    [100, 24, 0],
    [-100, 0, 0],
    [-100, 24, 0],
  ]);
  expect(translation(partTransforms, 2)).toEqual([-100, 24, 20]);
});

const MICRO_LDU = 1e6;

function platformAndFigures(platformX: number, brickX: number): string {
  return [
    "0 FILE platform-and-figures.mpd",
    "0 !LDRAW_ORG Model",
    `1 7 ${platformX} 0 0 1 0 0 0 1 0 0 0 1 platform.ldr`,
    `1 4 ${platformX - 30} -24 10 1 0 0 0 1 0 0 0 1 figure.ldr`,
    `1 1 ${platformX + 30} -24 10 1 0 0 0 1 0 0 0 1 figure.ldr`,
    `1 2 ${brickX} -16 0 1 0 0 0 1 0 0 0 1 3005.dat`,
    "0 FILE platform.ldr",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 3958.dat",
    "0 FILE figure.ldr",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 3005.dat",
    "1 14 0 -24 0 1 0 0 0 1 0 0 0 1 3062b.dat",
  ].join("\n");
}

function frameOf(result: ImportResult) {
  const { bake } = result;
  return {
    phase: [bake?.lattice?.phaseX, bake?.lattice?.phaseZ],
    seatOffset: bake?.lattice?.seatOffset,
    framed: bake?.lattice?.framed,
    restY: bake?.cells?.restY,
  };
}

function referencesOf({ report, instanceReference }: ImportResult) {
  return Array.from(instanceReference, (part) => report.parts[part]?.reference);
}

function rows(transforms: Float64Array, instances: ReadonlyArray<number>): number[] {
  return instances.flatMap((instance) => [
    ...transforms.subarray(instance * MATRIX_FLOATS, (instance + 1) * MATRIX_FLOATS),
  ]);
}

describe.each([
  { file: "on its studs", platformX: 0, brickX: 70, seatOffset: [0, 0] },
  {
    file: "0.4 LDU off its studs, past the dust bound, with a loose brick 0.5 LDU off",
    platformX: 0.4,
    brickX: 70.5,
    seatOffset: [-0.4, 0],
  },
])("a piece of a user's model $file", ({ platformX, brickX, seatOffset }) => {
  it("bakes in the whole model's frame: the same lattice, seat and rest plane, only its own parts where the seated model puts them, and the studs the rest of the model covered shown again", async () => {
    const name = "platform-and-figures.mpd";
    const text = platformAndFigures(platformX, brickX);
    const pieceOf = (instances: ReadonlyArray<number>) =>
      importWith(pinnedMirror, name, text, { piece: { instances, drawn: 6 } });
    const whole = await importWith(pinnedMirror, name, text);
    const platform = await pieceOf([0]);
    const figure = await pieceOf([3, 4]);
    const brick = await pieceOf([5]);
    const refused = importWith(pinnedMirror, name, text, { piece: { instances: [0], drawn: 5 } });

    expect({
      wholeSeat: whole.bake?.lattice?.seatOffset.map((ldu) => Math.round(ldu * MICRO_LDU) + 0),
      frames: [platform, figure, brick].map(frameOf),
      counts: [platform, figure, brick].map((piece) => piece.instanceCount),
      references: [platform, figure, brick].map(referencesOf),
      rows: [platform, figure, brick].map((piece) => Array.from(piece.partTransforms)),
      figureNames: figure.submodels.names,
      figureHolders: Array.from(figure.submodels.ofPart),
      figureWidth: Math.round(
        ((figure.bake?.lattice?.aabbMax[0] ?? 0) - (figure.bake?.lattice?.aabbMin[0] ?? 0)) *
          MICRO_LDU,
      ),
      covered: [whole, platform].map((result) => result.bake?.studCover.covered),
      platformStuds: platform.bake?.studCover.studs,
    }).toEqual({
      wholeSeat: seatOffset.map((ldu) => ldu * MICRO_LDU),
      frames: [frameOf(whole), frameOf(whole), frameOf(whole)],
      counts: [1, 2, 1],
      references: [["3958.dat"], ["3005.dat", "3062b.dat"], ["3005.dat"]],
      rows: [[0], [3, 4], [5]].map((instances) => rows(whole.partTransforms, instances)),
      figureNames: whole.submodels.names,
      figureHolders: [2, 2],
      figureWidth: 20 * MICRO_LDU,
      covered: [2, 0],
      platformStuds: 36,
    });
    await expect(refused).rejects.toThrow(
      "the piece names 5 drawn instances, but the file draws 6",
    );
  }, 240_000);
});

const MY_CRANE_ARM_ON_A_BRICK = [
  "0 FILE my-crane-arm-on-a-brick.ldr",
  "0 !LDRAW_ORG Model",
  "1 1 216.937 -20 26.937 0 -0.983 0.184 -1 0 0 0 -0.184 -0.983 2780.dat",
  "1 72 216.937 0 26.937 -1 0 0 0 1 0 0 0 -1 18654.dat",
  "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
].join("\n");
const CRANE_ARM = 1;

it("takes my crane arm out of a model that keeps it as authored beside its turned pin, landing it on the whole model's row at x 216.937", async () => {
  const name = "my-crane-arm-on-a-brick.ldr";
  const whole = await importWith(pinnedMirror, name, MY_CRANE_ARM_ON_A_BRICK);
  const arm = await importWith(pinnedMirror, name, MY_CRANE_ARM_ON_A_BRICK, {
    piece: { instances: [CRANE_ARM], drawn: whole.instanceCount },
  });

  expect({
    wholeArmX: translation(whole.partTransforms, CRANE_ARM)[0],
    piece: Array.from(arm.partTransforms),
  }).toEqual({
    wholeArmX: 216.937,
    piece: rows(whole.partTransforms, [CRANE_ARM]),
  });
}, 240_000);

const myFuelPumpFile = new URL("../test-data/my-fuel-pump.ldr", import.meta.url);
const FUEL_PUMP_FIRST_PART_LINE = 5;
const BASE_BRICKS = 2;

async function myPumpOnABase(): Promise<string> {
  const pump = (await readFile(myFuelPumpFile, "utf8"))
    .split("\n")
    .slice(FUEL_PUMP_FIRST_PART_LINE);
  return [
    "0 FILE my-pump-on-a-base.mpd",
    "0 My pump on a base",
    "0 Name: my-pump-on-a-base.mpd",
    "0 Author: Brick Railroad tests",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 my base.ldr",
    "1 16 0 -24 0 1 0 0 0 1 0 0 0 1 my pump.ldr",
    "0 NOFILE",
    "0 FILE my base.ldr",
    "0 My base",
    "1 7 -10 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 7 30 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "0 NOFILE",
    "0 FILE my pump.ldr",
    "0 My pump",
    ...pump,
    "0 NOFILE",
    "",
  ].join("\n");
}

it("lists a user's own LSynth hose with the piece that draws it and with no other piece, so a model taken apart counts the hose once", async () => {
  const name = "my-pump-on-a-base.mpd";
  const text = await myPumpOnABase();
  const whole = await importWith(pinnedMirror, name, text);
  const drawn = whole.instanceCount;
  const pieceOf = (instances: ReadonlyArray<number>) =>
    importWith(pinnedMirror, name, text, { piece: { instances, drawn } });
  const base = await pieceOf(Array.from({ length: BASE_BRICKS }, (_, at) => at));
  const pump = await pieceOf(
    Array.from({ length: drawn - BASE_BRICKS }, (_, at) => at + BASE_BRICKS),
  );

  expect({ hoses: whole.lsynth.length, base: base.lsynth, pump: pump.lsynth }).toEqual({
    hoses: 1,
    base: [],
    pump: whole.lsynth,
  });
}, 240_000);

const WAITING_FIGURE_PARTS = [
  "1 1 0 -28 0 1 0 0 0 1 0 0 0 1 3816.dat",
  "1 1 0 -28 0 1 0 0 0 1 0 0 0 1 3817.dat",
  "1 1 0 -40 0 1 0 0 0 1 0 0 0 1 3815.dat",
  "1 4 0 -72 0 1 0 0 0 1 0 0 0 1 973.dat",
  "1 14 0 -96 0 1 0 0 0 1 0 0 0 1 3626b.dat",
];

const WAITING_FIGURE = [
  "0 FILE my-waiting-figure.mpd",
  "0 !LDRAW_ORG Model",
  "1 7 0 0 0 1 0 0 0 1 0 0 0 1 stand.ldr",
  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 figure.ldr",
  "0 FILE stand.ldr",
  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "0 FILE figure.ldr",
  ...WAITING_FIGURE_PARTS,
].join("\n");

it("bakes a piece of a user's model on its own seat exactly as the same parts saved as a file of their own, while the set-frame piece keeps the model's frame", async () => {
  const name = "my-waiting-figure.mpd";
  const figure = [1, 2, 3, 4, 5];
  const whole = await importWith(pinnedMirror, name, WAITING_FIGURE);
  const own = await importWith(pinnedMirror, name, WAITING_FIGURE, {
    piece: { instances: figure, drawn: 6, seat: "own" },
  });
  const set = await importWith(pinnedMirror, name, WAITING_FIGURE, {
    piece: { instances: figure, drawn: 6 },
  });
  const alone = await importWith(pinnedMirror, "my-figure.ldr", WAITING_FIGURE_PARTS.join("\n"));

  expect(frameOf(alone)).not.toEqual(frameOf(whole));
  expect({
    ownFrame: frameOf(own),
    setFrame: frameOf(set),
    ownRows: Array.from(own.partTransforms),
    ownCover: own.bake?.studCover,
    ownCells: own.bake?.cells,
    counts: [own.instanceCount, set.instanceCount],
  }).toEqual({
    ownFrame: frameOf(alone),
    setFrame: frameOf(whole),
    ownRows: Array.from(alone.partTransforms),
    ownCover: alone.bake?.studCover,
    ownCells: alone.bake?.cells,
    counts: [5, 5],
  });
}, 240_000);

function submodelFile(mpd: string, name: string): string {
  const lines = mpd.split(/\r?\n/u);
  const start = lines.findIndex((line) => line.trim().toLowerCase() === `0 file ${name}`);
  const end = lines.findIndex((line, at) => at > start && /^0 FILE /iu.test(line.trim()));
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

it("bakes a set's minifig on its own seat exactly as the same sub-model, where the set puts it, saved as a file of its own", async () => {
  const mpd = await readFile(new URL("2150-1.mpd", omrRoot), "utf8");
  const minifig = "2150 - minifig 2.ldr";
  const whole = await importWith(pinnedMirror, "2150-1.mpd", mpd);
  const submodel = whole.submodels.names.findIndex((name) => name.toLowerCase() === minifig);
  const instances = Array.from(whole.submodels.ofPart).flatMap((holder, instance) =>
    holder === submodel ? [instance] : [],
  );
  const own = await importWith(pinnedMirror, "2150-1.mpd", mpd, {
    piece: { instances, drawn: whole.instanceCount, seat: "own" },
  });
  const alone = await importWith(
    pinnedMirror,
    "minifig-2-alone.mpd",
    [
      "0 FILE minifig-2-alone.mpd",
      "0 !LDRAW_ORG Model",
      `1 16 0 -48 -140 1 0 0 0 1 0 0 0 1 ${minifig}`,
      submodelFile(mpd, minifig),
    ].join("\n"),
  );

  expect(instances.length).toBeGreaterThan(0);
  expect(frameOf(alone)).not.toEqual(frameOf(whole));
  expect({
    frame: frameOf(own),
    rows: Array.from(own.partTransforms),
    cover: own.bake?.studCover,
    cells: own.bake?.cells,
  }).toEqual({
    frame: frameOf(alone),
    rows: Array.from(alone.partTransforms),
    cover: alone.bake?.studCover,
    cells: alone.bake?.cells,
  });
}, 240_000);

it("identifies a user's own model's authoring dust as it does an official OMR file's, whatever its print, and keeps a fraction beyond the dust bound as authored", async () => {
  const text = [
    "0 FILE dusty.ldr",
    "0 !LDRAW_ORG Model",
    "1 16 40.02 0 0 1 0 0 0 1 0 0 0 1 cab.ldr",
    "1 4 10.02 0 3.13 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 0 0 4.4 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 0.25 -24 4.1 1 0 0 0 1 0 0 0 1 3001.dat",
    "0 FILE cab.ldr",
    "1 4 0 -24 0.01 1 0 0 0 1 0 0 0 1 3003.dat",
  ].join("\n");

  const { submodels, partTransforms } = await importWith(nothingFound, "dusty.mpd", text);

  expect(translation(submodels.matrices, 0)).toEqual([40, 0, 0]);
  expect([0, 1, 2, 3].map((i) => translation(partTransforms, i))).toEqual([
    [40, 24, 0],
    [10, 0, -3],
    [0, 0, -4.4],
    [0, 24, -4],
  ]);
});

it("identifies a turned sub-model's own stud mate 20,000 LDU from the origin from partTransforms, which single-precision render matrices lose", async () => {
  const text = [
    "0 FILE far.ldr",
    "0 !LDRAW_ORG Model",
    "1 16 20000.0625 0 0 0.866025 0 0.5 0 1 0 -0.5 0 0.866025 tower.ldr",
    "0 FILE tower.ldr",
    "1 4 100 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 4 100 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
  ].join("\n");
  const shapes = new SnapShapes();
  const mating = new SnapMating(shapes);
  const stud = shapes.intern(
    CAP_ROOT,
    false,
    [SECTION_ROUND],
    [STUD_RADIUS_LDU],
    [STUD_HEIGHT_LDU],
  );
  const receptor = shapes.intern(
    CAP_FAR,
    false,
    [SECTION_ROUND],
    [STUD_RADIUS_LDU],
    [STUD_HEIGHT_LDU],
  );
  const brick = new ConnectorTable(
    Uint16Array.of(stud, receptor),
    Uint8Array.of(GENDER_MALE, GENDER_FEMALE),
    Uint8Array.of(SOURCE_SHADOW, SOURCE_SHADOW),
    Uint8Array.of(STATUS_VERIFIED, STATUS_VERIFIED),
    Int32Array.from(
      [STUD_CENTRE_LDU, BRICK_LDU, STUD_CENTRE_LDU, STUD_CENTRE_LDU, 0, STUD_CENTRE_LDU],
      (ldu) => ldu * SIXTEENTHS_PER_LDU,
    ),
    Int8Array.of(AXIS_POS_Y, AXIS_NEG_Y),
    new Float64Array(6),
    new Uint16Array(2),
    new Float64Array(6),
    [],
  );

  const result = await importWith(nothingFound, "far.mpd", text);
  const identified = (matrices: Float64Array): ReadonlyArray<number> => {
    const connectors = ModelConnectors.fromParts(
      [brick],
      {
        count: result.instanceCount,
        partIndex: result.partIndex,
        matrices,
        submodels: result.submodels,
      },
      { kernel: tableKernel, shapes: mating.shapes },
    );
    return [connectors.count, connectors.internalMates, connectors.offLattice];
  };

  expect(identified(result.partTransforms)).toEqual([0, 1, 2]);
  expect(identified(Float64Array.from(result.matrices))).toEqual([0, 0, 4]);
});

it("keeps the printed place of a user's own track piece that a turned leg leaves off the whole grid, as it does for official track, and still tidies a brick beside it", async () => {
  const official = await readFile(new URL("parts/74746.dat", pinnedLibrary), "utf8");
  const result = await importWith(
    pinnedMirror,
    "my-yard.mpd",
    [
      "0 FILE my-yard.ldr",
      "0 My yard",
      "0 !LDRAW_ORG Model",
      "1 16 706.146652 0 -0.02 1 0 0 0 1 0 0 0 1 my-straight.dat",
      "1 16 706.146652 0 799.98 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 4 40.02 0 1600 1 0 0 0 1 0 0 0 1 3001.dat",
      "",
      "0 FILE my-straight.dat",
      "0 My straight",
      "0 Name: my-straight.dat",
      "0 Author: me",
      "0 !LDRAW_ORG Unofficial_Part",
      ...official.split(/\r?\n/u).filter((line) => /^[1-5] /u.test(line)),
    ].join("\r\n"),
    { track: true },
  );
  const placesX = Array.from(result.partTransforms).filter((_, at) => at % MATRIX_FLOATS === 3);
  expect(result.track.pieces).toHaveLength(1);
  expect(placesX).toEqual([706.146652, 706.146652, 40]);
});

it("has a bundle record for every palette model", async () => {
  const manifest = await bundleManifest();
  expect(manifest.models.map((model) => model.name).toSorted()).toEqual(
    paletteModels.map((model) => model.name).toSorted(),
  );
});

describe.runIf(process.env[EVERY_BUNDLE_MODEL_OPT_IN] === "1")(
  "every bundle model, imported",
  () => {
    let compiler: BrickCompiler | undefined;

    beforeAll(async () => {
      compiler = await bundleCompiler();
    });

    it("decodes every served model file, whose shapes' unread bands each name the rolling diagnostics row at their index for the same part", async () => {
      const raw: unknown = JSON.parse(await readFile(new URL("manifest.json", bundleRoot), "utf8"));
      const manifest = decodedOrThrow(decode(BundleIndex, raw), "manifest.json");
      const ref = manifest.rollingDiagnostics;
      if (ref === undefined) throw new Error("the bundle names no rolling diagnostics");
      const bytes = await readFile(new URL(ref.file, bundleRoot));
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(ref.sha256);
      const diagnostics = decodedOrThrow(
        decode(RollingDiagnosticsFile, JSON.parse(bytes.toString("utf8"))),
        ref.file,
      );
      let named = 0;
      const mismatched: string[] = [];
      for (const entry of manifest.models) {
        const text = await readFile(new URL(entry.file, bundleRoot), "utf8");
        const model = decodedOrThrow(decode(ModelFileSchema, JSON.parse(text)), entry.file);
        for (const shape of model.shapes) {
          const bands = shape.rolling?.unread ?? [];
          if (bands.length === 0) continue;
          if (!rollingDiagnosticsFit(bands, diagnostics.parts[shape.id] ?? [])) {
            mismatched.push(shape.id);
          }
          named += bands.length;
        }
      }
      expect(mismatched).toEqual([]);
      expect(named).toBeGreaterThan(0);
    });

    async function importedAndRecorded(model: (typeof paletteModels)[number]) {
      const manifest = await bundleManifest();
      const entry = manifest.models.find((bundled) => bundled.name === model.name);
      expect(entry).toBeDefined();
      const root = model.origin === "omr" ? omrRoot : fixturesRoot;
      const result = await importWith(
        pinnedMirror,
        model.file,
        await readFile(new URL(model.file, root), "utf8"),
        { compiler, track: true },
      );
      expect(result.report.omrErrata ?? []).toEqual(entry?.errata ?? []);
      const record = JSON.parse(
        await readFile(new URL(entry?.file ?? "", bundleRoot), "utf8"),
      ) as ModelFile;
      const shipped = Array.from(
        result.partIndex,
        (part) => !isCustomPartId(result.partIds[part] ?? ""),
      );
      const added = Array.from(result.partIndex).flatMap((part, instance) =>
        shipped[instance]
          ? []
          : [{ partId: result.partIds[part] ?? "", color: result.ldrawColor[instance] ?? 0 }],
      );
      const imported = {
        parent: Array.from(result.submodels.parent),
        names: result.submodels.names,
        matrices: Array.from(result.submodels.matrices),
        ofPart: Array.from(result.submodels.ofPart).filter((_, instance) => shipped[instance]),
        partTransforms: Array.from(result.partTransforms).filter(
          (_, at) => shipped[Math.floor(at / MATRIX_FLOATS)],
        ),
      };
      const derived = result.track.pieces.map((piece) => piece.part);
      return { imported, record, added, custom: drawnCustomParts(result), entry, derived };
    }

    function expectOnlyTheFilesCustomPartsAdded({
      added,
      custom,
      entry,
    }: Awaited<ReturnType<typeof importedAndRecorded>>): void {
      const notDrawn = (entry?.notDrawn ?? []).flatMap((section) =>
        section.kind === "customPart"
          ? [
              {
                section: section.section.toLowerCase(),
                instances: section.instances ?? 0,
                colors: (section.colors ?? [])
                  .flatMap(({ color, instances }) => Array.from({ length: instances }, () => color))
                  .toSorted(),
              },
            ]
          : [],
      );
      const drawn = custom.map((part) => {
        const colors = added
          .filter(({ partId }) => partId === part.partId)
          .map(({ color }) => color)
          .toSorted();
        return { section: part.reference, instances: colors.length, colors };
      });

      expect(drawn.toSorted(bySection)).toEqual(notDrawn.toSorted(bySection));
      expect(added).toHaveLength(notDrawn.reduce((sum, { instances }) => sum + instances, 0));
      for (const part of custom) {
        expect(part.partId).toMatch(customIdPattern(part.reference));
        expect(["mpd", "inlineDiffers"]).toContain(part.origin);
        expect(drawn.find(({ section }) => section === part.reference)?.instances).toBe(
          part.instances,
        );
      }
    }

    it.each(paletteModels.filter((model) => model.origin === "omr"))(
      "$name imports with its bake's named sub-model tree and rotations, positions within the OMR identification's reach of its identified record, and no track piece derived at import, which the bake doesn't carry",
      async (model) => {
        const imports = await importedAndRecorded(model);
        const { imported, record } = imports;
        const depth = (submodel: number): number =>
          submodel === MODEL_ROOT ? 0 : 1 + depth(record.submodels.parent[submodel] ?? MODEL_ROOT);

        expectOnlyTheFilesCustomPartsAdded(imports);
        expect(imports.derived).toEqual([]);
        expect(record.authoredIdentification).toBeDefined();
        expect({
          parent: imported.parent,
          names: imported.names,
          ofPart: imported.ofPart,
        }).toEqual({
          parent: record.submodels.parent,
          names: record.submodels.names,
          ofPart: record.submodels.ofPart,
        });
        expect(rotations(imported.matrices)).toEqual(rotations(record.submodels.matrices));
        expect(rotations(imported.partTransforms)).toEqual(rotations(record.partTransforms));
        expect(
          imported.ofPart.flatMap((holder, instance) =>
            translationShift(imported.partTransforms, record.partTransforms, instance) >
            (depth(holder) + 1) * OMR_IDENTIFICATION_REACH_LDU
              ? [instance]
              : [],
          ),
        ).toEqual([]);
      },
      BUNDLE_MODEL_IMPORT_TIMEOUT_MS,
    );
  },
);

const CC_BY_4 = "Licensed under CC BY 4.0 : see CAreadme.txt";
const NON_CA = "Not redistributable : see NonCAreadme.txt";
const UNOFFICIAL_PART = "0 !LDRAW_ORG Unofficial_Part";
const TRIANGLE = "3 16 0 0 0 20 0 0 0 0 20";
const OTHER_TRIANGLE = "3 16 0 0 0 40 0 0 0 0 40";
const LIBRARY_UNOFFICIAL = "parts/library-unofficial.dat";
const STUD_PITCH_LDU = 20;
const CUSTOM_SPACING_LDU = 4 * STUD_PITCH_LDU;
const GEOMETRY_LINE = /^(?:[1-5] |0 BFC (?!CERTIFY))/u;
const STUD_REFERENCE = / stud\.dat$/u;

type CustomPart = Extract<PartResolution, { kind: "custom" }>;

function customIdPattern(name: string): RegExp {
  return new RegExp(`^custom:[0-9a-f]{12}/${name.replaceAll(".", "\\.")}$`, "u");
}

function customHeader(name: string, license: string | null): string[] {
  return [
    `0 ${name} written for the import tests`,
    `0 Name: ${name}`,
    "0 Author: lug-layout tests [James Jessiman]",
    ...(license === null ? [] : [`0 !LICENSE ${license}`]),
    "0 BFC CERTIFY CCW",
  ];
}

function customFile(name: string, license: string | null, body: ReadonlyArray<string>): string[] {
  return [`0 FILE ${name}`, ...customHeader(name, license), ...body, "0 NOFILE"];
}

function modelOf(references: ReadonlyArray<string>, files: ReadonlyArray<string[]>): string {
  return [
    "0 FILE custom-parts.ldr",
    "0 Custom parts import test",
    "0 Name: custom-parts.ldr",
    "0 Author: lug-layout tests",
    "0 !LDRAW_ORG Model",
    ...references.map(
      (reference, i) => `1 4 ${i * CUSTOM_SPACING_LDU} 0 0 1 0 0 0 1 0 0 0 1 ${reference}`,
    ),
    "0 NOFILE",
    ...files.flat(),
    "",
  ].join("\n");
}

function drawnCustomParts(result: ImportResult): ReadonlyArray<CustomPart> {
  return result.report.parts.flatMap((part) => (part.kind === "custom" ? [part] : []));
}

async function pinnedGeometry(path: string): Promise<ReadonlyArray<string>> {
  const text = await readFile(new URL(path, pinnedLibrary), "utf8");
  return text.split(/\r?\n/u).filter((line) => GEOMETRY_LINE.test(line));
}

it("draws custom parts from the file as custom whatever their LDRAW_ORG, keeps an inline copy's measured difference, reports loose model geometry, and draws a copy whose quads only start elsewhere", async () => {
  const result = await importWith(
    pinnedMirror,
    "critic-gap.mpd",
    await readFile(probeFile, "utf8"),
  );
  const parts = result.report.parts;

  expect(parts.map((part) => [part.reference, part.kind, part.instances])).toEqual([
    ["3001.dat", "bundle", 1],
    ["mycustom.dat", "custom", 1],
    ["mycustom2.dat", "custom", 1],
    ["9999-1 - 3001.dat", "custom", 1],
    ["9998-1 - 3001.dat", "bundle", 1],
  ]);
  const custom = drawnCustomParts(result);
  const customIds = ["mycustom.dat", "mycustom2.dat", "9999-1 - 3001.dat"].map((name) =>
    expect.stringMatching(customIdPattern(name)),
  );
  expect(custom.map((part) => part.partId)).toEqual(customIds);
  expect(custom.map((part) => [part.origin, part.header.ldrawOrg, part.header.license])).toEqual([
    ["mpd", null, CC_BY_4],
    ["mpd", "Unofficial_Part", CC_BY_4],
    ["inlineDiffers", "Unofficial_Part", CC_BY_4],
  ]);
  expect(custom[2]).toMatchObject({
    official: "3001.dat",
    difference: { colorsMatch: false, inlineColors: [RED, YELLOW], officialColors: [MAIN_COLOUR] },
  });
  expect(parts[4]).toMatchObject({ official: "3001.dat", partId: "ldraw:3001" });
  expect(result.report.looseGeometry).toEqual([
    { section: "critic-gap.ldr", triangles: 0, quads: 1, occurrences: 1 },
  ]);
  expect(result.instanceCount).toBe(5);
  expect(result.partIds).toEqual(["ldraw:3001", ...customIds]);
  expect(result.compiled.map((part) => part.partId)).toEqual(customIds);
  expect(result.report.bakeIssue).toBeNull();
});

it("draws an inline copy with a hole in a large face as custom, keeping the measured hole", async () => {
  const result = await importWith(
    pinnedMirror,
    "critic-gap-3.mpd",
    await readFile(holeProbeFile, "utf8"),
  );
  const parts = result.report.parts;

  expect(parts.map((part) => [part.reference, part.kind, part.instances])).toEqual([
    ["9996-1 - 3001.dat", "custom", 1],
    ["3001.dat", "bundle", 1],
  ]);
  const hole = parts[0]?.kind === "custom" ? parts[0].difference : null;
  expect(hole?.colorsMatch && !hole.surfaceWithinWeld).toBe(true);
  expect(hole && hole.maxMeasuredDistanceLdu > hole.weldEpsilonLdu).toBe(true);
  expect(result.instanceCount).toBe(2);
});

const mirrorWithAnUnofficialPart: FetchFunction = async (url) =>
  url.endsWith(`/${LIBRARY_UNOFFICIAL}`)
    ? new Response(
        [...customHeader("library-unofficial.dat", CC_BY_4), UNOFFICIAL_PART, TRIANGLE].join("\n"),
      )
    : pinnedMirror(url);

it("keeps the unofficial allowlist for a part reached through the library, used directly or from a custom part", async () => {
  const text = modelOf(
    ["library-unofficial.dat", "reaches-library.dat"],
    [
      customFile("reaches-library.dat", CC_BY_4, [
        "1 16 0 0 0 1 0 0 0 1 0 0 0 1 library-unofficial.dat",
      ]),
    ],
  );

  const refused = await importWith(mirrorWithAnUnofficialPart, "custom-parts.mpd", text);
  const allowed = await importWith(mirrorWithAnUnofficialPart, "custom-parts.mpd", text, {
    unofficialAllowlist: [LIBRARY_UNOFFICIAL],
  });

  expect(refused.report.parts).toMatchObject([
    { reference: "library-unofficial.dat", kind: "rejected", gate: "unofficial" },
    {
      reference: "reaches-library.dat",
      kind: "customRefused",
      gate: "unofficial",
      path: LIBRARY_UNOFFICIAL,
    },
  ]);
  expect(allowed.report.parts.map((part) => part.kind)).toEqual(["compiled", "custom"]);
});

it("draws a custom part whatever licence it names, or none, and whatever licence its own sub-file names", async () => {
  const result = await importWith(
    pinnedMirror,
    "custom-parts.mpd",
    modelOf(
      ["unlicensed.dat", "unofficial-nonca.dat", "licensed-top.dat"],
      [
        customFile("unlicensed.dat", null, [TRIANGLE]),
        customFile("unofficial-nonca.dat", NON_CA, [UNOFFICIAL_PART, TRIANGLE]),
        customFile("licensed-top.dat", CC_BY_4, ["1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\inner.dat"]),
        customFile("s/inner.dat", NON_CA, [TRIANGLE]),
      ],
    ),
  );

  expect(result.report.parts.map((part) => [part.reference, part.kind])).toEqual([
    ["unlicensed.dat", "custom"],
    ["unofficial-nonca.dat", "custom"],
    ["licensed-top.dat", "custom"],
  ]);
  expect(drawnCustomParts(result).map((part) => part.header.license)).toEqual([
    null,
    NON_CA,
    CC_BY_4,
  ]);
  expect(result.instanceCount).toBe(3);
  expect(result.compiled).toHaveLength(3);
});

function shadowingSubfile(triangle: string): string {
  return modelOf(
    ["shadowing.dat"],
    [
      customFile("shadowing.dat", CC_BY_4, ["1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\3001s01.dat"]),
      customFile("s/3001s01.dat", CC_BY_4, [triangle]),
    ],
  );
}

it("leaves out and reports a custom part or a library file with no faces and no studs, so it takes up no room in the model, and draws one that is only studs", async () => {
  const result = await importWith(
    pinnedMirror,
    "custom-parts.mpd",
    modelOf(
      ["3001.dat", "only-stud.dat", "only-line.dat", "only-header.dat", "4-4edge.dat"],
      [
        customFile("only-stud.dat", null, ["1 16 0 0 0 1 0 0 0 1 0 0 0 1 stud.dat"]),
        customFile("only-line.dat", null, ["2 24 -40 0 0 40 0 0"]),
        customFile("only-header.dat", null, []),
      ],
    ),
  );

  expect(result.report.parts).toMatchObject([
    { reference: "3001.dat", kind: "bundle" },
    { reference: "only-stud.dat", kind: "custom" },
    { reference: "only-line.dat", kind: "customRefused", gate: "empty" },
    { reference: "only-header.dat", kind: "customRefused", gate: "empty" },
    { reference: "4-4edge.dat", kind: "failed", message: "it has no faces and no studs" },
  ]);
  expect(result.partIds).toEqual([
    "ldraw:3001",
    expect.stringMatching(customIdPattern("only-stud.dat")),
  ]);
  expect(result.bake?.studCover.studs).toBe(BRICK_2X4_STUDS + 1);
  const stud = await readFile(new URL("p/stud.dat", pinnedLibrary), "utf8");
  const wall = stud
    .split(/\r?\n/)
    .map((line) => line.trim().split(/\s+/))
    .find((fields) => fields[0] === "1" && fields[14] === "4-4cyli.dat");
  expect(wall).toBeDefined();
  const studRadius = Number(wall?.[5]);
  expect(result.bake?.lattice?.aabbMax[0]).toBe(CUSTOM_SPACING_LDU + studRadius);
});

it("compiles a custom part from the file's own sub-file over the library file of that name, and names it after every file it reaches", async () => {
  const first = await importWith(pinnedMirror, "custom-parts.mpd", shadowingSubfile(TRIANGLE));
  const second = await importWith(
    pinnedMirror,
    "custom-parts.mpd",
    shadowingSubfile(OTHER_TRIANGLE),
  );

  const [one] = drawnCustomParts(first);
  const [other] = drawnCustomParts(second);
  expect(first.bake?.studCover.studs).toBe(0);
  expect(one?.partId).toMatch(customIdPattern("shadowing.dat"));
  expect(other?.partId).toMatch(customIdPattern("shadowing.dat"));
  expect(other?.partId).not.toBe(one?.partId);
});

const ZIP_CRC32_POLYNOMIAL = 0xedb88320;
const ZIP_VERSION = 20;

function zipCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? ZIP_CRC32_POLYNOMIAL ^ (crc >>> 1) : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function studioArchiveOf(model: Uint8Array): Uint8Array {
  const name = new TextEncoder().encode("modelv2.ldr");
  const crc = zipCrc32(model);
  const local = new DataView(new ArrayBuffer(30));
  local.setUint32(0, 0x04034b50, true);
  local.setUint16(4, ZIP_VERSION, true);
  local.setUint32(14, crc, true);
  local.setUint32(18, model.length, true);
  local.setUint32(22, model.length, true);
  local.setUint16(26, name.length, true);
  const central = new DataView(new ArrayBuffer(46));
  central.setUint32(0, 0x02014b50, true);
  central.setUint16(4, ZIP_VERSION, true);
  central.setUint16(6, ZIP_VERSION, true);
  central.setUint32(16, crc, true);
  central.setUint32(20, model.length, true);
  central.setUint32(24, model.length, true);
  central.setUint16(28, name.length, true);
  const localLength = 30 + name.length + model.length;
  const centralLength = 46 + name.length;
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, 1, true);
  end.setUint16(10, 1, true);
  end.setUint32(12, centralLength, true);
  end.setUint32(16, localLength, true);
  const parts = [
    new Uint8Array(local.buffer),
    name,
    model,
    new Uint8Array(central.buffer),
    name,
    new Uint8Array(end.buffer),
  ];
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

it("matches pinned OMR errata on the import's original bytes, not on text that lost invalid bytes", async () => {
  const pinned = new TextEncoder().encode(
    "0 pinned \uFFFD\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n",
  );
  const copy = new Uint8Array([...pinned.slice(0, 9), 0xff, ...pinned.slice(12)]);
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  const text = decoder.decode(copy);
  expect(text).toBe(decoder.decode(pinned));
  const sha256 = createHash("sha256").update(pinned).digest("hex");
  const errata: ModelErratum = {
    line: 2,
    from: "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    to: "1 4 20 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    summary: "Move the brick.",
  };
  const omrErrata = { files: { [sha256]: [errata] }, models: { [sha256]: "pinned" } };

  const official = await importWith(pinnedMirror, "pinned.ldr", text, {
    omrErrata,
    sourceSha256: sha256,
  });
  expect(official.report.omrErrata).toEqual([errata]);

  const copied = await importWith(pinnedMirror, "my-copy.ldr", text, {
    omrErrata,
    sourceSha256: createHash("sha256").update(copy).digest("hex"),
  });
  expect(copied.report.omrErrata).toBeUndefined();

  const unknown = await importWith(pinnedMirror, "my-copy.ldr", text, { omrErrata });
  expect(unknown.report.omrErrata).toBeUndefined();
});

it("leaves a Studio archive unpatched even when the model read from it matches a pinned OMR file", async () => {
  const model = new Uint8Array(await readFile(new URL("10016-1.mpd", omrRoot)));
  const archive = studioArchiveOf(model);
  const extracted = new TextDecoder().decode(model).replaceAll("\r\n", "\n");
  const sha256 = createHash("sha256").update(extracted).digest("hex");
  const errata: ModelErratum = {
    line: 122,
    from: "1 0 140 0 0.31 1 0 0 0 1 0 0 0 1 10016 - train car - wheels.ldr",
    to: "1 0 139 0 0.05 1 0 0 0 1 0 0 0 1 10016 - train car - wheels.ldr",
    summary: "Seat the bogie on its base.",
  };
  const omrErrata = { files: { [sha256]: [errata] }, models: { [sha256]: "10016-1" } };

  const asText = await importWith(pinnedMirror, "10016-1.mpd", extracted, { omrErrata });
  expect(asText.report.omrErrata).toEqual([errata]);

  const studio = await importWith(pinnedMirror, "my-10016-1.io", "", {
    studioArchive: archive,
    omrErrata,
  });
  expect(studio.studio?.convertedLines).toBe(0);
  expect(studio.report.omrErrata).toBeUndefined();
  expect(Array.from(studio.partTransforms)).not.toEqual(Array.from(asText.partTransforms));
});

const FILE_ORANGE = 500;
const ORANGE = 0xe8761b;
const GREEN = 0x22aa22;

function colouredSign(value: number): string {
  return modelOf(
    ["sign.dat", "3001.dat"],
    [
      customFile("sign.dat", CC_BY_4, [
        `3 ${FILE_ORANGE} 0 0 0 20 0 0 0 0 20`,
        `3 ${COLOR_NOT_IN_LDCONFIG} 0 -8 0 20 -8 0 0 -8 20`,
      ]),
    ],
  ).replace(
    "0 !LDRAW_ORG Model",
    `0 !COLOUR My_Colour CODE ${FILE_ORANGE} VALUE #${value.toString(16)} EDGE #333333`,
  );
}

function faceColors({ compiled }: ImportResult): ReadonlyArray<number> {
  return compiled.flatMap(({ glb, partId }) =>
    parseGlb(glb.slice().buffer, partId).document.meshes.flatMap(({ primitives }) =>
      primitives.map(({ extras }) => extras.ldrawColor),
    ),
  );
}

it("draws the faces of a file's own part in the colour the file defines, draws a face in a colour nobody defines in the part's own colour and names it, and gives the part another id where a file defines the colour differently", async () => {
  const orange = await importWith(pinnedMirror, "custom-parts.mpd", colouredSign(ORANGE));
  const green = await importWith(pinnedMirror, "custom-parts.mpd", colouredSign(GREEN));

  expect([orange, green].map((result) => result.instanceCount)).toEqual([2, 2]);
  expect(faceColors(orange)).toEqual([MAIN_COLOUR, 0x2000000 + ORANGE]);
  expect(faceColors(green)).toEqual([MAIN_COLOUR, 0x2000000 + GREEN]);
  expect(drawnCustomParts(orange)).toMatchObject([{ unknownColors: [COLOR_NOT_IN_LDCONFIG] }]);
  expect(orange.report.fileColors).toMatchObject([
    { code: FILE_ORANGE, drawnAs: 0x2000000 + ORANGE, instances: 1 },
  ]);
  expect(drawnCustomParts(green)[0]?.partId).not.toBe(drawnCustomParts(orange)[0]?.partId);
});

it("draws a file's own part in the colour the file defines beside a part that refers to itself, which it leaves out and reports as it does in a file that defines no colour", async () => {
  const loop = customFile("3068b.dat", null, ["1 16 0 0 0 1 0 0 0 1 0 0 0 1 3068b.dat"]).join("\n");
  const coloured = colouredSign(ORANGE).replace(
    "sign.dat\n",
    "sign.dat\n1 4 0 0 200 1 0 0 0 1 0 0 0 1 3068b.dat\n",
  );
  const result = await importWith(pinnedMirror, "custom-parts.mpd", `${coloured}\n${loop}`);

  expect(result.report.parts).toMatchObject([
    { reference: "sign.dat", kind: "custom" },
    { reference: "3068b.dat", kind: "failed" },
    { reference: "3001.dat", kind: "bundle" },
  ]);
  expect(faceColors(result)).toEqual([MAIN_COLOUR, 0x2000000 + ORANGE]);
});

const PRINTED_PART = [
  ...customHeader("printed.dat", CC_BY_4),
  "1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\printed-s01.dat",
];
const PRINTED_SUBPART = [...customHeader("s/printed-s01.dat", CC_BY_4), TRIANGLE];
const HOUSE = ["0 FILE house.ldr", "1 4 0 0 0 1 0 0 0 1 0 0 0 1 printed.dat"];
const PRINTED_SECTIONS = [
  "0 FILE printed.dat",
  ...PRINTED_PART,
  "0 FILE s/printed-s01.dat",
  ...PRINTED_SUBPART,
];
const SHED = ["0 FILE shed.ldr", "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat"];
const PRINTED_PART_WRITTEN = {
  "last in a file that ends with a line break": [...HOUSE, ...PRINTED_SECTIONS, ""].join("\n"),
  "last in a file that ends without one": [...HOUSE, ...PRINTED_SECTIONS].join("\n"),
  "before another model": [...HOUSE, ...PRINTED_SECTIONS, ...SHED, ""].join("\n"),
  "after another model": [...HOUSE, ...SHED, ...PRINTED_SECTIONS, "", ""].join("\n"),
  "ended by NOFILE": [
    ...HOUSE,
    "0 FILE printed.dat",
    ...PRINTED_PART,
    "0 NOFILE",
    "0 FILE s/printed-s01.dat",
    ...PRINTED_SUBPART,
    "0 NOFILE",
    "",
  ].join("\n"),
  "with Windows line endings": [...HOUSE, ...PRINTED_SECTIONS, ""].join("\r\n"),
};

it("gives a custom part one id wherever its section sits in a file, however the file ends its lines and sections, and as a Studio CustomParts file", async () => {
  const written = await Promise.all(
    Object.values(PRINTED_PART_WRITTEN).map((text) => importWith(pinnedMirror, "house.mpd", text)),
  );
  const studio = await importWith(pinnedMirror, "house.io", HOUSE.slice(1).join("\n"), {
    customFiles: [
      { name: "printed.dat", text: `${PRINTED_PART.join("\r\n")}\r\n` },
      { name: "s/printed-s01.dat", text: PRINTED_SUBPART.join("\n") },
    ],
  });

  const ids = [...written, studio].map((result) =>
    drawnCustomParts(result).map((part) => part.partId),
  );
  const [first] = ids;
  expect(first).toEqual([expect.stringMatching(customIdPattern("printed.dat"))]);
  expect(ids).toEqual(ids.map(() => first));
});

const WAGON_ON_UNEVEN_WHEELS = [
  "0 FILE my-wagon.ldr",
  "1 0 0 -79 0 1 0 0 0 1 0 0 0 1 4093b.dat",
  "1 0 120 -46 0 0 0 1 0 1 0 -1 0 0 my-wheelset.dat",
  "1 0 -120 -46 0 0 0 1 0 1 0 -1 0 0 my-wheelset.dat",
  "0 NOFILE",
  ...customFile("my-wheelset.dat", CC_BY_4, [
    "1 16 -44 0 0 0 88 0 2.5 0 0 0 0 2.5 4-4cyli.dat",
    "1 16 -52 0 0 1 0 0 0 1 0 0 0 1 my-near-wheel.dat",
    "1 16 54 0 0 -1 0 0 0 1 0 0 0 -1 my-far-wheel.dat",
  ]),
  ...customFile("my-near-wheel.dat", CC_BY_4, [
    UNOFFICIAL_PART,
    "1 16 0 0 0 0 6 0 21 0 0 0 0 21 4-4cyli.dat",
    "1 16 6 0 0 0 2 0 29 0 0 0 0 29 4-4cyli.dat",
  ]),
  ...customFile("my-far-wheel.dat", CC_BY_4, [
    UNOFFICIAL_PART,
    "1 16 2 0 0 0 6 0 21 0 0 0 0 21 4-4cyli.dat",
    "1 16 8 0 0 0 2 0 29 0 0 0 0 29 4-4cyli.dat",
  ]),
  "",
].join("\n");

it(
  "names a custom part by its own file in the reason a train won't run, in the placement announced before the result and in the report",
  async () => {
    const announced: Array<string | null> = [];
    const result = await importOutsideTheBundle(
      "my-wagon.mpd",
      WAGON_ON_UNEVEN_WHEELS,
      null,
      (placed) => announced.push(placed.bake.vehicleIssue),
    );

    const reason =
      "my-wheelset.dat has a wheelset profile, but its two wheel mouldings are not placed as mirror images about its centre";
    expect({
      announced,
      reported: result.report.vehicleIssue,
      baked: result.bake?.vehicleIssue,
    }).toEqual({ announced: [reason], reported: reason, baked: reason });
  },
  BAKE_TIMEOUT_MS,
);

function studioPart(
  name: string,
  license: string | null,
  body: ReadonlyArray<string>,
): CustomSource {
  return { name, text: [...customHeader(name, license), ...body].join("\n") };
}

it("draws a Studio CustomParts file from its own sub-part as custom, under its Studio name even where the library has a part of that name, whatever licence it names", async () => {
  const result = await importWith(
    pinnedMirror,
    "custom-parts.io",
    [
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 studiobrick.dat",
      "1 2 80 0 0 1 0 0 0 1 0 0 0 1 unlicensed.dat",
      "1 14 160 0 0 1 0 0 0 1 0 0 0 1 3003.dat",
      "1 1 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "",
    ].join("\n"),
    {
      customFiles: [
        studioPart("studiobrick.dat", CC_BY_4, [
          "1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\studiobricks01.dat",
        ]),
        studioPart("s/studiobricks01.dat", CC_BY_4, [TRIANGLE]),
        studioPart("unlicensed.dat", null, [TRIANGLE]),
        studioPart("3003.dat", CC_BY_4, [OTHER_TRIANGLE]),
      ],
    },
  );

  expect(result.report.parts).toMatchObject([
    { reference: "studiobrick.dat", kind: "custom", origin: "studio" },
    { reference: "unlicensed.dat", kind: "custom", origin: "studio" },
    { reference: "3003.dat", kind: "custom", origin: "studio" },
    { reference: "3001.dat", kind: "bundle" },
  ]);
  expect(result.instanceCount).toBe(4);
});

function memoryByteCache(): IByteCache {
  const stored = new Map<string, Uint8Array>();
  return {
    get: async (key) => stored.get(key),
    put: async (key, bytes) => {
      stored.set(key, bytes.slice());
    },
  };
}

function glyphSize(glyph: Uint8Array | null | undefined): ReadonlyArray<number> {
  if (!glyph) throw new Error("the import baked no plan glyph");
  const decoded = decodePlanGlyph(glyph);
  if (!decoded.ok) throw new Error(decoded.issues.map((issue) => issue.message).join("; "));
  return [decoded.value.width, decoded.value.depth];
}

it(
  "bakes a user file's plan glyph from its own custom part's geometry, and takes it from the cache for the same content but not once the custom part changes",
  async () => {
    const [brick, twoByTwo] = await Promise.all([
      pinnedGeometry("parts/3001.dat"),
      pinnedGeometry("parts/3003.dat"),
    ]);
    const glyphs = new PlanGlyphCache("brick-compile.wasm", memoryByteCache());
    const studio = (body: ReadonlyArray<string>) =>
      importWith(pinnedMirror, "custom-brick.io", "1 4 0 0 0 1 0 0 0 1 0 0 0 1 studiobrick.dat\n", {
        glyphs,
        customFiles: [studioPart("studiobrick.dat", CC_BY_4, body)],
      });

    const official = await importWith(
      pinnedMirror,
      "brick.ldr",
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n",
    );
    const first = await studio(brick);
    const again = await studio(brick);
    const changed = await studio(twoByTwo);

    expect(first.report.parts).toMatchObject([{ kind: "custom", origin: "studio" }]);
    expect(glyphSize(official.bake?.glyph)).toEqual([32, 16]);
    expect(first.bake?.glyph).toEqual(official.bake?.glyph);
    expect([first, again, changed].map((result) => result.report.glyphFromCache)).toEqual([
      false,
      true,
      false,
    ]);
    expect(again.bake?.glyph).toEqual(first.bake?.glyph);
    expect(glyphSize(changed.bake?.glyph)).toEqual([16, 16]);
  },
  BAKE_TIMEOUT_MS,
);

it(
  "bakes afresh, the same as with no cache, when the bake cache hands back bytes that aren't a bake reply",
  async () => {
    const text = [
      "0 a brick on a plate beside a slope",
      "1 4 0 -8 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3034.dat",
      "1 1 60 0 0 1 0 0 0 1 0 0 0 1 3040b.dat",
      "",
    ].join("\n");
    const unreadable: IByteCache = {
      get: async () => new Uint8Array([0, 0, 0, 9, 1, 2]),
      put: async () => undefined,
    };

    const plain = await importWith(pinnedMirror, "brick-on-plate.ldr", text);
    const cached = await importWith(pinnedMirror, "brick-on-plate.ldr", text, {
      bakes: new BakeCache("brick-compile.wasm", unreadable),
    });

    expect(plain.bake?.studCover.studs).toBeGreaterThan(0);
    expect(cached.report.bakeShards).toBeGreaterThan(0);
    expect(cached.report.bakeShardsFromCache).toBe(0);
    expect(cached.bake).toEqual(plain.bake);
  },
  BAKE_TIMEOUT_MS,
);

const BRICK_ON_PLATE = [
  "0 a brick on a plate beside a slope",
  "1 4 0 -8 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3034.dat",
  "1 1 60 0 0 1 0 0 0 1 0 0 0 1 3040b.dat",
  "",
].join("\n");
const RECORDED_COMPILE_MS = 2_000;
const HELPERS_HELD_MS = 8_000;
const ONE_LDU_SIXTEENTHS = 16;
const TABLE_STEP_LDU = 8;

function memoryCache(): { readonly cache: IByteCache; readonly store: Map<string, Uint8Array> } {
  const store = new Map<string, Uint8Array>();
  return {
    store,
    cache: {
      get: async (key) => store.get(key),
      put: async (key, bytes) => {
        store.set(key, bytes);
      },
    },
  };
}

function recordingCompileMs(reply: Uint8Array, compileMs: number): Uint8Array {
  const headerLength = new DataView(reply.buffer, reply.byteOffset).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(reply.subarray(4, 4 + headerLength)));
  const json = new TextEncoder().encode(
    JSON.stringify({ ...header, phases: { ...header.phases, compileMs } }),
  );
  const rest = reply.subarray(4 + headerLength);
  const rewritten = new Uint8Array(4 + json.length + rest.length);
  new DataView(rewritten.buffer).setUint32(0, json.length, true);
  rewritten.set(json, 4);
  rewritten.set(rest, 4 + json.length);
  return rewritten;
}

it(
  "tells of a model's placement before its studs are checked the first time, and gives the whole model at once when that check is kept",
  async () => {
    const bakes = new BakeCache("compiler", memoryCache().cache);
    const read = async () => {
      let announced = 0;
      const { bake, report } = await importWith(
        pinnedMirror,
        "brick-on-plate.ldr",
        BRICK_ON_PLATE,
        {
          bakes,
          onPlaced: () => announced++,
        },
      );
      return { announced, bake, baked: report.bakeShards - report.bakeShardsFromCache };
    };
    const first = await read();
    const again = await read();

    expect(first).toMatchObject({ announced: 1, baked: first.bake ? 2 : 0 });
    expect(again).toEqual({ announced: 0, bake: first.bake, baked: 0 });
  },
  BAKE_TIMEOUT_MS,
);

it(
  "gives bake helpers that missed the cache the bake time a reopen's cached primary shards recorded, so they aren't cut short",
  async () => {
    const module = await compilerModule();
    const { cache, store } = memoryCache();
    const helpersAfter = (held: Promise<void>): ReadonlyArray<IBakeHelper> =>
      Array.from({ length: 2 }, (): IBakeHelper => {
        const reactor = new BrickCompiler(module);
        return {
          bake: async (request, library, records) => {
            await held;
            return { outcome: reactor.bake(request, library, records), cached: false, fresh: null };
          },
        };
      });
    const first = await importWith(pinnedMirror, "brick-on-plate.ldr", BRICK_ON_PLATE, {
      compiler: new BrickCompiler(module),
      helpers: helpersAfter(Promise.resolve()),
      bakes: new BakeCache("compiler", cache),
    });
    for (const [key, reply] of store)
      store.set(key, recordingCompileMs(reply, RECORDED_COMPILE_MS));
    const keptByTheFirst = store.size;
    const held = new Promise<void>((resolve) => setTimeout(resolve, HELPERS_HELD_MS));

    const reopened = await importWith(pinnedMirror, "brick-on-plate.ldr", BRICK_ON_PLATE, {
      compiler: new BrickCompiler(module),
      helpers: helpersAfter(held),
      bakes: new BakeCache("compiler", cache),
    });

    expect({
      firstHelpersFailed: first.report.bakeHelpersFailed,
      shards: reopened.report.bakeShards,
      fromCache: reopened.report.bakeShardsFromCache,
      helpersFailed: reopened.report.bakeHelpersFailed,
    }).toEqual({ firstHelpersFailed: 0, shards: 4, fromCache: keptByTheFirst, helpersFailed: 0 });
    expect(reopened.bake).toEqual(first.bake);
  },
  BAKE_TIMEOUT_MS,
);

it(
  "misses the bake cache when the pinned library, the library bake records offered, one connector face or one header input differs",
  async () => {
    const module = await compilerModule();
    const asked: Array<Parameters<BrickCompiler["bakeWithReply"]>> = [];
    class AskedCompiler extends BrickCompiler {
      override bakeWithReply(
        ...args: Parameters<BrickCompiler["bakeWithReply"]>
      ): ReturnType<BrickCompiler["bakeWithReply"]> {
        asked.push(args);
        return super.bakeWithReply(...args);
      }
    }
    await importWith(pinnedMirror, "brick-on-plate.ldr", BRICK_ON_PLATE, {
      compiler: new AskedCompiler(module),
      bakes: new BakeCache("compiler", memoryCache().cache),
    });
    const placement = asked.find(([request]) => request.faces !== undefined);
    if (!placement) throw new Error("the import asked for no placement bake");
    const [request, library, offered] = placement;
    if (request.faces === undefined) throw new Error("a placement bake carries its faces");
    const records = offered ?? { key: "records", files: new Map<string, Uint8Array>() };
    const sixteenths = request.faces.sixteenths.slice();
    sixteenths[0] = (sixteenths[0] ?? 0) + ONE_LDU_SIXTEENTHS;
    const variants: Record<string, Parameters<BrickCompiler["bakeWithReply"]>> = {
      same: [request, library, records],
      library: [request, { ...library, key: `${library.key}+` }, records],
      records: [request, library, { ...records, key: `${records.key}+` }],
      face: [{ ...request, faces: { ...request.faces, sixteenths } }, library, records],
      header: [
        { ...request, tableDepthLdu: request.tableDepthLdu + TABLE_STEP_LDU },
        library,
        records,
      ],
    };
    const compiler = new BrickCompiler(module);
    const bakes = new BakeCache("compiler", memoryCache().cache);
    const primed = await bakes.bake(compiler, request, library, records);
    if (primed.fresh === null) throw new Error("the placement didn't bake");
    await bakes.keep(primed.fresh);

    const fromCache: Record<string, boolean> = {};
    for (const [name, [varied, variedLibrary, variedRecords]] of Object.entries(variants)) {
      fromCache[name] = (
        await bakes.bake(compiler, varied, variedLibrary, variedRecords ?? null)
      ).cached;
    }

    expect(fromCache).toEqual({
      same: true,
      library: false,
      records: false,
      face: false,
      header: false,
    });
  },
  BAKE_TIMEOUT_MS,
);

function movedConnectors(
  source: PartConnectorSource,
  partId: string,
  sixteenthsInX: number,
): PartConnectorSource {
  return {
    read: async (id) => {
      const load = await source.read(id);
      if (id !== partId || load.kind !== "loaded") return load;
      const origin = Int32Array.from(load.connectors.origin);
      for (let at = 0; at < origin.length; at += 3) origin[at] = (origin[at] ?? 0) + sixteenthsInX;
      return { kind: "loaded", connectors: { ...load.connectors, origin } };
    },
  };
}

it(
  "draws a plan glyph again once the connector records move the model's seat, instead of taking the glyph cached for its old seat",
  async () => {
    const glyphs = new PlanGlyphCache("brick-compile.wasm", memoryByteCache());
    const tile = "1 15 0 0 0 1 0 0 0 1 0 0 0 1 3068b.dat\n";
    const records = bundleConnectors(await bundleManifest());
    const first = await importWith(pinnedMirror, "my-tile.ldr", tile, {
      glyphs,
      connectors: records,
    });
    const moved = await importWith(pinnedMirror, "my-tile.ldr", tile, {
      glyphs,
      connectors: movedConnectors(records, "ldraw:3068b", 4),
    });

    expect([first, moved].map(({ bake }) => bake?.lattice?.seatOffset)).toEqual([
      [0, 0],
      [-0.25, 0],
    ]);
    expect(moved.report.glyphFromCache).toBe(false);
  },
  BAKE_TIMEOUT_MS,
);

it(
  "bakes a user's tile afresh when its connector records move its seat, rather than taking the shards a bake cache holds for its old seat",
  async () => {
    const tile = "1 15 0 0 0 1 0 0 0 1 0 0 0 1 3068b.dat\n";
    const records = bundleConnectors(await bundleManifest());
    const moved = movedConnectors(records, "ldraw:3068b", 4);
    const { cache } = memoryCache();
    const first = await importWith(pinnedMirror, "my-tile.ldr", tile, {
      connectors: records,
      bakes: new BakeCache("compiler", cache),
    });
    const fresh = await importWith(pinnedMirror, "my-tile.ldr", tile, { connectors: moved });
    const reseated = await importWith(pinnedMirror, "my-tile.ldr", tile, {
      connectors: moved,
      bakes: new BakeCache("compiler", cache),
    });

    expect([first, reseated].map(({ bake }) => bake?.lattice?.seatOffset)).toEqual([
      [0, 0],
      [-0.25, 0],
    ]);
    expect(reseated.report.bakeShards).toBe(2);
    expect(reseated.report.bakeShardsFromCache).toBe(0);
    expect(reseated.bake).toEqual(fresh.bake);
  },
  BAKE_TIMEOUT_MS,
);

it("refuses a Studio custom part whose own files refer to each other in a loop, rather than closing the loop with the library part of that name", async () => {
  const result = await importWith(
    pinnedMirror,
    "loop.io",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3003.dat\n",
    {
      customFiles: [
        studioPart("3003.dat", CC_BY_4, ["1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\loop.dat"]),
        studioPart("s/loop.dat", CC_BY_4, [TRIANGLE, "1 16 0 -24 0 1 0 0 0 1 0 0 0 1 3003.dat"]),
      ],
    },
  );

  expect(result.report.parts).toMatchObject([
    { reference: "3003.dat", kind: "customRefused", origin: "studio", gate: "tooDeep" },
  ]);
  expect(result.instanceCount).toBe(0);
});

async function ownStudBrick(): Promise<ReadonlyArray<string[]>> {
  const [brick, lower, stud] = await Promise.all([
    pinnedGeometry("parts/3001.dat"),
    pinnedGeometry("parts/s/3001s01.dat"),
    pinnedGeometry("p/stud.dat"),
  ]);
  const walls = brick.filter((line) => !line.startsWith("1 "));
  const studs = lower.map((line) => line.replace(STUD_REFERENCE, " own-stud.dat"));
  return [
    customFile("own-stud-brick.dat", CC_BY_4, [...walls, ...studs]),
    customFile("own-stud.dat", CC_BY_4, stud),
  ];
}

const MIXED_STUDS = [
  "stud.dat",
  "stud2a.dat",
  "stud3a.dat",
  "stud10.dat",
  "stud15.dat",
  "stud.dat",
  "stud.dat",
  "stud.dat",
];
const BRICK_STUD_X_LDU = [-30, -10, 10, 30];
const BRICK_STUD_Z_LDU = [-10, 10];
const PLACED_X_TOKEN = 2;
const PLACED_Z_TOKEN = 4;

interface MixedStudBrick {
  readonly file: string[];
  readonly studs: ReadonlyArray<{ readonly primitive: string; readonly slot: string }>;
}

async function mixedStudBrick(): Promise<MixedStudBrick> {
  const [brick, lower] = await Promise.all([
    pinnedGeometry("parts/3001.dat"),
    pinnedGeometry("parts/s/3001s01.dat"),
  ]);
  const walls = brick.filter((line) => !line.startsWith("1 "));
  const studs: Array<{ readonly primitive: string; readonly slot: string }> = [];
  const body = lower.map((line) => {
    if (!STUD_REFERENCE.test(line)) return line;
    const primitive = MIXED_STUDS[studs.length] ?? "stud.dat";
    const tokens = line.split(" ");
    studs.push({
      primitive,
      slot: upwardStud(Number(tokens[PLACED_X_TOKEN]), Number(tokens[PLACED_Z_TOKEN])),
    });
    return line.replace(STUD_REFERENCE, ` ${primitive}`);
  });
  return { file: customFile("mixed-stud-brick.dat", CC_BY_4, [...walls, ...body]), studs };
}

async function customBricks(): Promise<string> {
  return modelOf(
    ["stud-brick.dat", "own-stud-brick.dat", "mixed-stud-brick.dat", "nonca-brick.dat"],
    [
      customFile("stud-brick.dat", CC_BY_4, await pinnedGeometry("parts/3001.dat")),
      ...(await ownStudBrick()),
      (await mixedStudBrick()).file,
      customFile("nonca-brick.dat", NON_CA, await pinnedGeometry("parts/3001.dat")),
    ],
  );
}

function upwardStud(ldrawX: number, ldrawZ: number): string {
  return `${ldrawX * SIXTEENTHS_PER_LDU} 0 ${-ldrawZ * SIXTEENTHS_PER_LDU} ${AXIS_POS_Y}`;
}

const BRICK_STUDS = BRICK_STUD_X_LDU.flatMap((x) =>
  BRICK_STUD_Z_LDU.map((z) => upwardStud(x, z)),
).toSorted();

function maleSlots(connectors: PartConnectors, source: number): ReadonlyArray<string> {
  const slots: string[] = [];
  for (let face = 0; face < connectors.count; face++) {
    if (connectors.gender[face] !== GENDER_MALE || connectors.source[face] !== source) continue;
    const at = face * 3;
    slots.push(
      `${[0, 1, 2].map((k) => connectors.origin[at + k]).join(" ")} ${connectors.axis[face]}`,
    );
  }
  return slots.toSorted();
}

function connectorsOf(result: ImportResult, part: CustomPart | undefined): PartConnectors {
  const connectors = part && result.connectors[result.partIds.indexOf(part.partId)];
  if (!connectors) throw new Error(`${part?.reference ?? "a custom part"} has no connector table`);
  return connectors;
}

const STUD_SOURCE: Readonly<Record<string, number>> = {
  "stud.dat": CONNECTOR_SOURCE.shadow,
  "stud2a.dat": CONNECTOR_SOURCE.shadow,
  "stud10.dat": CONNECTOR_SOURCE.shadow,
  "stud15.dat": CONNECTOR_SOURCE.shadow,
  "stud3a.dat": CONNECTOR_SOURCE.primitive,
};

function boxSeatsOf(connectors: PartConnectors) {
  const seats: Array<{
    gender: number;
    group: string;
    source: number;
    status: number;
    origin: number[];
    axis: number;
    roll: number;
  }> = [];
  for (let face = 0; face < connectors.count; face++) {
    const start = connectors.sectionStart[face] ?? 0;
    if (connectors.sectionCode[start] !== COMPILER_WIRE.section.box) continue;
    seats.push({
      gender: connectors.gender[face] ?? -1,
      group: connectors.group[face] ?? "",
      source: connectors.source[face] ?? -1,
      status: connectors.status[face] ?? -1,
      origin: Array.from(connectors.origin.subarray(face * 3, face * 3 + 3)),
      axis: connectors.axis[face] ?? -1,
      roll: connectors.sectionSize[start] ?? -1,
    });
  }
  return seats;
}

it("reads the box seats a builder writes into a door copy and a pane copy embedded in their own file", async () => {
  const own = "3 16 0 12 0 2 12 0 0 12 2";
  const door = await pinnedGeometry("parts/4181.dat");
  const pane = await pinnedGeometry("parts/4183.dat");
  const result = await importWith(
    pinnedMirror,
    "my-coach.mpd",
    modelOf(
      ["my-coach-door.dat", "my-coach-pane.dat"],
      [
        customFile("my-coach-door.dat", CC_BY_4, [
          "0 !LDCAD SNAP_GEN [group=myCoachWindow] [gender=F] [bounding=box 5 32 24] [match=group] [pos=4 36 30] [mirror=corZ]",
          ...door,
          own,
        ]),
        customFile("my-coach-pane.dat", CC_BY_4, [
          "0 !LDCAD SNAP_GEN [group=myCoachWindow] [gender=M] [bounding=box 2 32 20] [match=group] [pos=4 36 30]",
          ...pane,
          own,
        ]),
      ],
    ),
    { shadowLibrary: await pinnedShadowLibrary() },
  );
  expect(result.report.parts.map((part) => [part.reference, part.kind])).toEqual([
    ["my-coach-door.dat", "custom"],
    ["my-coach-pane.dat", "custom"],
  ]);
  const [doorPart, panePart] = drawnCustomParts(result);
  const authored = {
    group: "myCoachWindow",
    source: CONNECTOR_SOURCE.shadow,
    status: CONNECTOR_STATUS.unverified,
    origin: [64, -576, -480],
    roll: 0,
  };
  expect(
    boxSeatsOf(connectorsOf(result, doorPart)).filter((s) => s.group === authored.group),
  ).toEqual([{ ...authored, gender: GENDER_FEMALE, axis: 2, roll: 8 }]);
  expect(boxSeatsOf(connectorsOf(result, panePart))).toEqual([
    { ...authored, gender: GENDER_MALE, axis: 3 },
  ]);
});

it("keeps a builder's own right train door and its half-turned glass joined by their box seat when the identification would move them apart", async () => {
  const text = [
    "0 FILE my-right-coach-window.mpd",
    "1 4 0.25 0 0 1 0 0 0 1 0 0 0 1 4182.dat",
    "1 16 0.5 0 0 1 0 0 0 1 0 0 0 1 my-glass-holder.ldr",
    "0 FILE my-glass-holder.ldr",
    "1 43 -0.25 0 60 -1 0 0 0 1 0 0 0 -1 4183.dat",
  ].join("\n");

  const { partTransforms } = await importWith(pinnedMirror, "my-right-coach-window.mpd", text, {
    shadowLibrary: await pinnedShadowLibrary(),
  });

  const [doorX] = translation(partTransforms, 0);
  const [glassX] = translation(partTransforms, 1);
  expect(glassX).toBe(doorX);
});

it("reads custom parts' connectors at import in tier order, each stud from the shadow library where it has a snap, else the primitive table, else geometry, all flagged unverified, whatever licence the part names", async () => {
  const axleHousing = [
    "0 FILE my-axle-housing.dat",
    "0 my-axle-housing.dat",
    "0 Name: my-axle-housing.dat",
    "0 Author: lug-layout tests",
    "0 BFC CERTIFY CCW",
    "1 16 0 0 -18 1 0 0 0 0 -1 0 1 0 peghole.dat",
    "1 16 0 0 18 1 0 0 0 0 1 0 -1 0 peghole.dat",
    "1 16 0 0 -16 1 0 0 0 0 -1 0 32 0 axlehole.dat",
    "0 NOFILE",
    "",
  ].join("\n");
  const bricks = (await customBricks()).replace(
    "0 NOFILE\n",
    "1 4 0 0 200 1 0 0 0 1 0 0 0 1 my-axle-housing.dat\n0 NOFILE\n",
  );
  const result = await importWith(pinnedMirror, "custom-bricks.mpd", bricks + axleHousing, {
    shadowLibrary: await pinnedShadowLibrary(),
  });
  const [studBrick, ownStuds, mixedStuds, nonCaBrick, axlePart] = drawnCustomParts(result);
  const axle = connectorsOf(result, axlePart);
  expect(
    Array.from({ length: axle.count }, (_, face) => face)
      .filter((face) => axle.source[face] === CONNECTOR_SOURCE.inferred)
      .map((face) => {
        const start = axle.sectionStart[face] ?? 0;
        const end = start + (axle.sectionCount[face] ?? 0);
        return Array.from(axle.sectionCode.slice(start, end));
      }),
  ).toEqual(
    Array.from({ length: 2 }, () => [
      COMPILER_WIRE.section.round,
      COMPILER_WIRE.section.axle,
      COMPILER_WIRE.section.round,
    ]),
  );
  const shadow = connectorsOf(result, studBrick);
  const nonCa = connectorsOf(result, nonCaBrick);
  const inferred = connectorsOf(result, ownStuds);
  const mixed = connectorsOf(result, mixedStuds);
  const { studs } = await mixedStudBrick();
  const mixedFrom = (source: number) =>
    studs
      .filter(({ primitive }) => STUD_SOURCE[primitive] === source)
      .map(({ slot }) => slot)
      .toSorted();

  expect(result.report.parts.map((part) => [part.reference, part.kind])).toEqual([
    ["stud-brick.dat", "custom"],
    ["own-stud-brick.dat", "custom"],
    ["mixed-stud-brick.dat", "custom"],
    ["nonca-brick.dat", "custom"],
    ["my-axle-housing.dat", "custom"],
  ]);
  expect(maleSlots(shadow, CONNECTOR_SOURCE.shadow)).toEqual(BRICK_STUDS);
  expect(maleSlots(nonCa, CONNECTOR_SOURCE.shadow)).toEqual(BRICK_STUDS);
  expect(maleSlots(inferred, CONNECTOR_SOURCE.shadow)).toEqual([]);
  expect(maleSlots(inferred, CONNECTOR_SOURCE.inferred)).toEqual(BRICK_STUDS);
  for (const source of [
    CONNECTOR_SOURCE.shadow,
    CONNECTOR_SOURCE.primitive,
    CONNECTOR_SOURCE.inferred,
  ]) {
    expect(maleSlots(mixed, source)).toEqual(mixedFrom(source));
  }
  expect(mixedStuds?.connectors?.bySource.primitive).toBe(
    mixedFrom(CONNECTOR_SOURCE.primitive).length,
  );
  for (const table of [shadow, inferred, mixed, nonCa]) {
    expect(new Set(table.status)).toEqual(new Set([CONNECTOR_STATUS.unverified]));
  }
  expect(result.report.refusedConnectorRecords).toEqual([]);
  expect(result.report.withoutConnectorRecords).toEqual([]);
});

const UNREADABLE_SHADOW_LIBRARY: IShadowLibrary = {
  manifest: async () => {
    throw new Error("GET shadow-library.json failed with 503");
  },
  probe: async () => {
    throw new Error("the import probed an unreadable shadow library");
  },
  stats: () => ({ fetched: 0, cached: 0, bytes: 0 }),
};
const UNREADABLE_REASON =
  "the pinned shadow library could not be read: GET shadow-library.json failed with 503";

const CUSTOM_BRICK_IDS = [
  "stud-brick.dat",
  "own-stud-brick.dat",
  "mixed-stud-brick.dat",
  "nonca-brick.dat",
].map((name) => expect.stringMatching(customIdPattern(name)));

interface WithoutTables {
  readonly when: string;
  readonly shadowLibrary: "none" | "pinned" | "unreadable";
  readonly withoutPrimitiveTable: boolean;
  readonly refused: boolean;
}

it.each<WithoutTables>([
  {
    when: "without a shadow library, listing them as without records",
    shadowLibrary: "none",
    withoutPrimitiveTable: false,
    refused: false,
  },
  {
    when: "without a primitive table, listing them as without records",
    shadowLibrary: "pinned",
    withoutPrimitiveTable: true,
    refused: false,
  },
  {
    when: "when the shadow library cannot be read, saying why",
    shadowLibrary: "unreadable",
    withoutPrimitiveTable: false,
    refused: true,
  },
])("draws custom parts with no connector table $when", async (setup) => {
  const shadowLibrary = {
    none: undefined,
    pinned: await pinnedShadowLibrary(),
    unreadable: UNREADABLE_SHADOW_LIBRARY,
  }[setup.shadowLibrary];
  const result = await importWith(pinnedMirror, "custom-bricks.mpd", await customBricks(), {
    ...(shadowLibrary === undefined ? {} : { shadowLibrary }),
    withoutPrimitiveTable: setup.withoutPrimitiveTable,
  });

  expect(drawnCustomParts(result).map((part) => part.connectors)).toEqual([null, null, null, null]);
  expect(result.partIds).toEqual(CUSTOM_BRICK_IDS);
  expect(result.connectors).toEqual([null, null, null, null]);
  expect(result.report.withoutConnectorRecords).toEqual(setup.refused ? [] : CUSTOM_BRICK_IDS);
  expect(result.report.refusedConnectorRecords).toEqual(
    setup.refused
      ? CUSTOM_BRICK_IDS.map((partId) => ({ partId, reason: UNREADABLE_REASON, unread: true }))
      : [],
  );
});

type Layout = ReadonlyArray<readonly [string, number, number]>;

function seatedOn(references: Layout): string {
  return references
    .map(([reference, x, y]) => `1 4 ${x} ${y} 0 1 0 0 0 1 0 0 0 1 ${reference}`)
    .join("\n");
}

async function matesIn(result: ImportResult): Promise<number> {
  const shapes = new SnapShapes();
  const tables = result.connectors.map((connectors, index) =>
    connectors === null
      ? null
      : ConnectorTable.fromColumns(connectors, shapes, result.partIds[index] ?? ""),
  );
  return ModelConnectors.fromParts(
    tables,
    {
      count: result.instanceCount,
      partIndex: result.partIndex,
      matrices: result.partTransforms,
      submodels: result.submodels,
    },
    { kernel: tableKernel, shapes },
  ).internalMates;
}

function onBaseplate(brick: string): Layout {
  return [
    ["3867.dat", 0, 0],
    [brick, 0, -BRICK_LDU],
  ];
}

function underABrick(brick: string): Layout {
  return [
    [brick, 0, 0],
    ["3001.dat", 0, -BRICK_LDU],
  ];
}

it("seats custom bricks, whatever licence they name, on a bundle baseplate and takes a brick on their inferred studs exactly as official 3001 does", async () => {
  const shadowLibrary = await pinnedShadowLibrary();
  const custom = async (layout: Layout) =>
    importWith(
      pinnedMirror,
      "seated.mpd",
      [
        "0 FILE seated.ldr",
        "0 !LDRAW_ORG Model",
        seatedOn(layout),
        "0 NOFILE",
        ...customFile("stud-brick.dat", CC_BY_4, await pinnedGeometry("parts/3001.dat")),
        ...customFile("nonca-brick.dat", NON_CA, await pinnedGeometry("parts/3001.dat")),
        ...(await ownStudBrick()).flat(),
        "",
      ].join("\n"),
      { shadowLibrary },
    );
  const official = await matesIn(await custom(onBaseplate("3001.dat")));
  const stacked = await matesIn(await custom(underABrick("3001.dat")));

  expect(official).toBeGreaterThan(0);
  expect(stacked).toBeGreaterThan(0);
  expect(await matesIn(await custom(onBaseplate("stud-brick.dat")))).toBe(official);
  expect(await matesIn(await custom(onBaseplate("nonca-brick.dat")))).toBe(official);
  expect(await matesIn(await custom(underABrick("own-stud-brick.dat")))).toBe(stacked);
});

const CUSTOM_JUMPER_BENCH = [
  "0 Bench of two jumpers under a tile, built for the lattice test",
  "0 Name: custom-jumper-bench.ldr",
  "0 Author: lug-layout tests",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 4 -30 0 0 1 0 0 0 1 0 0 0 1 3794b.dat",
  "1 4 10 0 0 1 0 0 0 1 0 0 0 1 3794b.dat",
  "1 15 0 -8 0 1 0 0 0 1 0 0 0 1 2431.dat",
];

const CUSTOM_TABLE_ON_ROUND_PLATES = [
  "0 Table standing on four 1 x 1 round plates, built for the lattice test",
  "0 Name: custom-table-on-round-plates.ldr",
  "0 Author: lug-layout tests",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 4 -10 0 -10 1 0 0 0 1 0 0 0 1 6141.dat",
  "1 4 10 0 -10 1 0 0 0 1 0 0 0 1 6141.dat",
  "1 4 -10 0 10 1 0 0 0 1 0 0 0 1 6141.dat",
  "1 4 10 0 10 1 0 0 0 1 0 0 0 1 6141.dat",
  "1 15 0 -8 0 1 0 0 0 1 0 0 0 1 3022.dat",
];

const CUSTOM_JUMPER_BESIDE_A_PLATE = [
  "0 Jumper beside a 1 x 1 plate, whose two studs tie, built for the lattice test",
  "0 Name: custom-jumper-beside-a-plate.ldr",
  "0 Author: lug-layout tests",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3794b.dat",
  "1 15 10 0 20 1 0 0 0 1 0 0 0 1 3024.dat",
];

const HINGE_INSTANCE = 5;

const CUSTOM_JUMPER_ROW_BESIDE_A_HINGE = [
  "0 Row of jumpers beside a locking hinge plate whose anti-studs share their frame, built for the lattice test",
  "0 Name: custom-jumper-row-beside-a-hinge.ldr",
  "0 Author: lug-layout tests",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 4 -70 0 0 1 0 0 0 1 0 0 0 1 3794b.dat",
  "1 4 -30 0 0 1 0 0 0 1 0 0 0 1 3794b.dat",
  "1 4 10 0 0 1 0 0 0 1 0 0 0 1 3794b.dat",
  "1 4 50 0 0 1 0 0 0 1 0 0 0 1 3794b.dat",
  "1 4 90 0 0 1 0 0 0 1 0 0 0 1 3794b.dat",
  "1 7 10 0 -60 1 0 0 0 1 0 0 0 1 44568.dat",
];

async function importedPhase(name: string, lines: ReadonlyArray<string>) {
  const { bake } = await importWith(pinnedMirror, name, [...lines, ""].join("\n"));
  return bake?.lattice ? [bake.lattice.phaseX, bake.lattice.phaseZ] : null;
}

it(
  "phases a model by its studs where they seat on a stud field and by the receptors it stands on where only those do: a round plate and a custom table on round plates keep their studs; a studless tile, a jumper, a custom bench of jumpers and a custom jumper beside a plate, whose studs tie, take their receptors",
  async () => {
    expect({
      roundPlate: await importedPhase("round-plate.ldr", ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 6141.dat"]),
      table: await importedPhase("custom-table-on-round-plates.ldr", CUSTOM_TABLE_ON_ROUND_PLATES),
      tile: await importedPhase("tile.ldr", ["1 15 0 0 0 1 0 0 0 1 0 0 0 1 3069b.dat"]),
      jumper: await importedPhase("jumper.ldr", ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3794b.dat"]),
      bench: await importedPhase("custom-jumper-bench.ldr", CUSTOM_JUMPER_BENCH),
      jumperBesideAPlate: await importedPhase(
        "custom-jumper-beside-a-plate.ldr",
        CUSTOM_JUMPER_BESIDE_A_PLATE,
      ),
    }).toEqual({
      roundPlate: [0, 0],
      table: [10, 10],
      tile: [10, 0],
      jumper: [10, 0],
      bench: [0, 0],
      jumperBesideAPlate: [10, 0],
    });
  },
  BAKE_TIMEOUT_MS,
);

const CUSTOM_BENCH_BESIDE_A_CURVED_WEDGE = [
  "0 Bench of two jumpers under a tile, beside a 4 x 4 curved wedge, built for the lattice test",
  "0 Name: custom-bench-beside-a-curved-wedge.ldr",
  "0 Author: lug-layout tests",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  ...CUSTOM_JUMPER_BENCH.slice(4),
  "1 1 90 -8 0 1 0 0 0 1 0 0 0 1 45677.dat",
];

const CUSTOM_BENCH_BESIDE_A_NOTCHED_CORNER = [
  "0 Bench of two jumpers under a tile, beside a corner round brick with a stud notch, built for the lattice test",
  "0 Name: custom-bench-beside-a-notched-corner.ldr",
  "0 Author: lug-layout tests",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  ...CUSTOM_JUMPER_BENCH.slice(4),
  "1 1 100 -16 0 1 0 0 0 1 0 0 0 1 3063b.dat",
];

it(
  "seats a stud by the connector records of the receptor it enters where the drawn cavity is tighter than the stud, and by the circle a faceted round wall approximates where no receptor is: a studless corner panel, a custom bench beside a curved wedge and a custom bench beside a corner round brick take their receptor frames, as the pipeline bakes them",
  async () => {
    expect({
      cornerPanel: await importedPhase("corner-panel.ldr", [
        "1 4 0 0 0 1 0 0 0 1 0 0 0 1 91501.dat",
      ]),
      besideACurvedWedge: await importedPhase(
        "custom-bench-beside-a-curved-wedge.ldr",
        CUSTOM_BENCH_BESIDE_A_CURVED_WEDGE,
      ),
      besideANotchedCorner: await importedPhase(
        "custom-bench-beside-a-notched-corner.ldr",
        CUSTOM_BENCH_BESIDE_A_NOTCHED_CORNER,
      ),
    }).toEqual({
      cornerPanel: [0, 0],
      besideACurvedWedge: [0, 0],
      besideANotchedCorner: [0, 0],
    });
  },
  BAKE_TIMEOUT_MS,
);

it(
  "reports each stud of the frame it refused that a part reaches into: a custom row of jumpers beside a locking hinge keeps the jumpers' stud frame, and the refusal of its anti-studs' frame names the hinge",
  async () => {
    const { bake } = await importWith(
      pinnedMirror,
      "custom-jumper-row-beside-a-hinge.ldr",
      [...CUSTOM_JUMPER_ROW_BESIDE_A_HINGE, ""].join("\n"),
    );
    const refused = bake?.seatRefusals.find(({ phase }) => phase[0] === 0 && phase[1] === 0);

    expect(bake?.lattice ? [bake.lattice.phaseX, bake.lattice.phaseZ] : null).toEqual([10, 0]);
    expect(refused?.intrusions.length).toBeGreaterThan(0);
    expect(new Set(refused?.intrusions.map(({ instance }) => instance))).toEqual(
      new Set([HINGE_INSTANCE]),
    );
    expect(refused?.intrusions.every(({ depth }) => depth > 0)).toBe(true);
  },
  BAKE_TIMEOUT_MS,
);

it(
  "bakes a generated jumper to the lattice the pipeline baked for it, framed on both paths by the anti-studs it stands on rather than its centre stud",
  async () => {
    const manifest = JSON.parse(
      await readFile(new URL("manifest.json", fixtureBundleRoot), "utf8"),
    ) as Manifest;
    const entry = manifest.models.find((model) => model.name === JUMPER_FIXTURE_MODEL);
    if (!entry) throw new Error(`the fixture bundle has no ${JUMPER_FIXTURE_MODEL}`);
    const bundled = JSON.parse(
      await readFile(new URL(entry.file, fixtureBundleRoot), "utf8"),
    ) as BundledModel;

    const { bake } = await importWith(
      pinnedMirror,
      "jumper.ldr",
      await readFile(jumperScene, "utf8"),
    );

    expect(bundled.lattice?.phase).toEqual([10, 0]);
    expect(bake?.lattice).toEqual({
      phaseX: bundled.lattice?.phase[0],
      phaseZ: bundled.lattice?.phase[1],
      aabbMin: bundled.lattice?.aabb.min,
      aabbMax: bundled.lattice?.aabb.max,
      framed: bundled.lattice?.framed === true,
      seatOffset: bundled.lattice?.seatOffset ?? [0, 0],
    });
  },
  BAKE_TIMEOUT_MS,
);

const OFF_GRID_FIGURE = [
  "1 6 -5.4707 -96 0 0 0 -1 0 1 0 1 0 0 3901.dat",
  "1 14 -5.4707 -96 0 0 0 -1 0 1 0 1 0 0 3626bp03.dat",
  "1 1 -5.4707 -72 0 0 0 -1 0 1 0 1 0 0 973.dat",
  "1 2 -5.4707 -40 0 0 0 -1 0 1 0 1 0 0 3815.dat",
  "1 1 -5.4707 -64 15.5 0 0 -1 -0.17 0.99 0 0.99 0.17 0 3819.dat",
  "1 1 -5.4707 -64 -15.5 0 0 -1 0.17 0.99 0 0.99 -0.17 0 3818.dat",
  "1 14 4.5293 -46.13 23.66 0 -0.71 -0.71 -0.17 0.7 -0.7 0.99 0.12 -0.12 3820.dat",
  "1 14 4.5293 -46.13 -23.66 0 -0.71 -0.71 0.17 0.7 -0.7 0.99 -0.12 0.12 3820.dat",
  "1 2 -5.4707 -28 0 0 0 -1 0 1 0 1 0 0 3817.dat",
  "1 2 -5.4707 -28 0 0 0 -1 0 1 0 1 0 0 3816.dat",
  "",
].join("\n");

function coverSeen({ bake }: ImportResult) {
  return {
    seatOffset: bake?.lattice?.seatOffset,
    visibleBits: [...(bake?.studCover.visibleBits ?? [])],
    covered: bake?.studCover.covered,
    columnTop: [...(bake?.cells?.columnTop ?? [])],
    footprint: [...(bake?.cells?.footprint ?? [])],
  };
}

it(
  "bakes a seated model's visibility shards in its seat frame, so helper reactors give the same stud cover and cells as one compiler",
  async () => {
    const asked: Array<BakeRequest["seatOffset"]> = [];
    const helpers = (await reactorHelpers(2)).map((helper): IBakeHelper => ({
      bake: (request, library, records) => {
        asked.push(request.seatOffset);
        return helper.bake(request, library, records);
      },
    }));
    const alone = await importWith(pinnedMirror, "my-figure.ldr", OFF_GRID_FIGURE);
    const helped = await importWith(pinnedMirror, "my-figure.ldr", OFF_GRID_FIGURE, { helpers });
    const seatOffset = coverSeen(alone).seatOffset;

    expect(seatOffset?.[0]).not.toBe(0);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((offset) => isDeepStrictEqual(offset, seatOffset))).toBe(true);
    expect(coverSeen(helped)).toEqual(coverSeen(alone));
  },
  BAKE_TIMEOUT_MS,
);

it.each([0, 2])(
  "bakes an imported file to the same lattice, stud cover, footprint, columns and instance footing as the pipeline's own bake of that file, with %i helper reactors",
  async (helperReactors) => {
    const manifest = JSON.parse(
      await readFile(new URL("manifest.json", fixtureBundleRoot), "utf8"),
    ) as Manifest;
    const entry = manifest.models.find((model) => model.name === TERRAIN_MODULE_FIXTURE_MODEL);
    if (!entry) throw new Error(`the fixture bundle has no ${TERRAIN_MODULE_FIXTURE_MODEL}`);
    const bundled = JSON.parse(
      await readFile(new URL(entry.file, fixtureBundleRoot), "utf8"),
    ) as BundledModel;

    const { bake } = await importWith(
      pinnedMirror,
      "terrain-module.ldr",
      await readFile(terrainModuleFile, "utf8"),
      { helpers: await reactorHelpers(helperReactors) },
    );

    const cells = bundled.cover.cells;
    expect(bundled.lattice).not.toBeNull();
    expect(cells).not.toBeNull();
    expect(bake?.lattice).toEqual({
      phaseX: bundled.lattice?.phase[0],
      phaseZ: bundled.lattice?.phase[1],
      aabbMin: bundled.lattice?.aabb.min,
      aabbMax: bundled.lattice?.aabb.max,
      framed: bundled.lattice?.framed === true,
      seatOffset: bundled.lattice?.seatOffset ?? [0, 0],
    });
    expect(bake?.studCover.studs).toBe(bundled.cover.studs);
    expect(bake?.studCover.covered).toBe(bundled.cover.coveredStuds);
    expect([...(bake?.studCover.visibleBits ?? [])]).toEqual(bundled.cover.visibleBits);
    if (cells === null) throw new Error("the bundled model has no cells");
    const { partCells, ...columns } = cells;
    expect(
      bake?.cells && {
        origin: [bake.cells.originX, bake.cells.originZ],
        size: [bake.cells.width, bake.cells.depth],
        bottomY: bake.cells.restY,
        footprint: [...bake.cells.footprint],
        flat: [...bake.cells.flat],
        unenclosed: [...bake.cells.unenclosed],
        columnBottom: [...bake.cells.columnBottom],
        columnTop: [...bake.cells.columnTop],
        footing: {
          instance: [...bake.cells.footing.instance],
          cell: [...bake.cells.footing.cell],
        },
        fieldStuds: bake.cells.fieldStuds,
      },
    ).toEqual(columns);
    expect(partCells?.surfaceVertices).toBeDefined();
    expect(bake?.cells?.partCells).toEqual(
      partCells &&
        modelPartCells(
          partCells.cell,
          partCells.instance,
          partCells.boxes,
          cells.size[0] * cells.size[1],
          "the bundled model",
          packedSurfaces(partCells, cells.size[0]),
          partCells.aims ?? [],
        ),
    );
  },
  BAKE_TIMEOUT_MS,
);

it(
  "imports a user's LDCad hose, cable and band as one element each, drawn along their paths",
  async () => {
    const text = await readFile(hoseYardFile, "utf8");
    const imported = await importWith(pinnedMirror, "my-hose-yard.mpd", text);

    expect(imported.instanceCount).toBe(8);
    expect(imported.partIds.filter((id) => id.startsWith("custom:"))).toHaveLength(3);
    expect(imported.partIds).not.toEqual(expect.arrayContaining(["ldraw:box4o8a"]));
    expect(
      imported.lsynth.map((line) => [line.label, line.count, line.unverified ?? false]),
    ).toEqual([
      ["Curved LDCad hose saved without fallback geometry", 1, true],
      ["Curved LDCad cable whose fallback is a mesh", 1, false],
      ["Looped LDCad rubber band saved without fallback geometry", 1, true],
    ]);
    expect(imported.report.flexiblePaths.map((path) => path.unverified)).toEqual([
      true,
      false,
      true,
    ]);
    expect(imported.report.looseGeometry).toEqual([]);
  },
  BAKE_TIMEOUT_MS,
);

it(
  "lists a path's end cap once as its own part beside one hose element",
  async () => {
    const text = await readFile(cableYardFile, "utf8");
    const imported = await importWith(pinnedMirror, "my-cable-yard.mpd", text);
    const caps = Array.from(imported.partIndex).filter(
      (part) => imported.partIds[part] === "ldraw:3005",
    );

    expect(caps).toHaveLength(1);
    expect(imported.lsynth.map((line) => [line.label, line.count])).toEqual([
      ["Twisted yard cable", 1],
    ]);
  },
  BAKE_TIMEOUT_MS,
);

it(
  "reports a flexible path's colour that neither the file nor LDConfig defines and draws it under no other code",
  async () => {
    const text = [
      "0 FILE yard.ldr",
      "0 Yard",
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 16 0 -40 0 1 0 0 0 1 0 0 0 1 my-hose.ldr",
      "0 FILE my-hose.ldr",
      "0 My hose",
      "0 !LDCAD CONTENT [type=path] [looped=false]",
      "0 !LDCAD PATH_POINT [type=bezier] [posOri=0 0 0 0 -1 0 1 0 0 0 0 1] [prevCPDist=10] [nextCPDist=10]",
      "0 !LDCAD PATH_POINT [type=bezier] [posOri=100 0 0 0 -1 0 1 0 0 0 0 1] [prevCPDist=10] [nextCPDist=10]",
      `0 !LDCAD PATH_SKIN [donCol=${COLOR_NOT_IN_LDCONFIG}] [donPart=ldcRigid3mmHoseSeg.dat] [donPlace=deform]`,
      "",
    ].join("\n");
    const imported = await importWith(pinnedMirror, "yard.ldr", text);

    expect(imported.report.unknownColors).toEqual([{ code: COLOR_NOT_IN_LDCONFIG, instances: 1 }]);
    expect(imported.partIds).toEqual(["ldraw:3001"]);
    expect(imported.instanceCount).toBe(1);
    expect(imported.lsynth).toEqual([]);
  },
  BAKE_TIMEOUT_MS,
);

it(
  "bakes a custom file the same when helpers crash, never answer or ask for files the primary holds, with the primary baking their slices",
  async () => {
    const text = await readFile(customPileFile, "utf8");
    const alone = await importWith(pinnedMirror, "custom-pile.ldr", text);
    const failing = await importWith(pinnedMirror, "custom-pile.ldr", text, {
      helpers: [...(await reactorHelpers(1)), crashingHelper, silentHelper, outOfSyncHelper],
    });

    expect(alone.bake?.studCover.covered).toBeGreaterThan(0);
    expect(alone.bake?.studCover.covered).toBeLessThan(alone.bake?.studCover.studs ?? 0);
    expect(alone.report.bakeHelpersFailed).toBe(0);
    expect(failing.report.bakeHelpersFailed).toBe(3);
    expect(failing.bake).toEqual(alone.bake);
  },
  BAKE_TIMEOUT_MS,
);

it(
  "raises no unhandled rejection when a helper crashes while the primary still waits on its bake cache",
  async () => {
    const unhandled: unknown[] = [];
    const record = (reason: unknown): void => {
      unhandled.push(reason);
    };
    const slowToRead: IByteCache = {
      get: () => new Promise((resolve) => setImmediate(() => resolve(undefined))),
      put: async () => undefined,
    };
    process.on("unhandledRejection", record);
    try {
      const { report, bake } = await importWith(
        pinnedMirror,
        "brick-on-plate.ldr",
        BRICK_ON_PLATE,
        {
          helpers: [crashingHelper],
          bakes: new BakeCache("compiler", slowToRead),
        },
      );

      expect(bake).not.toBeNull();
      expect(report.bakeHelpersFailed).toBe(1);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", record);
    }
  },
  BAKE_TIMEOUT_MS,
);

it(
  "bakes footing for each of an imported file's own instances where its underside seats on a stud, so a wall keeps its cell and the track end's joiner reaching into it stands on nothing there",
  async () => {
    const result = await importWith(
      pinnedMirror,
      "custom-run-and-wall.ldr",
      [
        "0 Custom run with a wall at its far end",
        "0 Name: custom-run-and-wall.ldr",
        "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
        "1 16 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
        "1 16 320 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
        "1 4 490 -16 50 1 0 0 0 1 0 0 0 1 3005.dat",
        "1 4 580 -16 0 1 0 0 0 1 0 0 0 1 3001.dat",
        "1 4 580 -40 0 1 0 0 0 1 0 0 0 1 3001.dat",
        "",
      ].join("\n"),
    );
    const footing = result.bake?.cells?.footing;
    if (!footing) throw new Error("the run and wall bake no cells");
    const cellsOf = (instance: number) =>
      [...footing.cell].filter((_, k) => footing.instance[k] === instance);
    const partOf = (instance: number) => result.partIds[result.partIndex[instance] ?? -1];

    expect([0, 1, 2, 3, 4].map(partOf)).toEqual([
      "ldraw:74746",
      "ldraw:74746",
      "ldraw:3005",
      "ldraw:3001",
      "ldraw:3001",
    ]);
    const [wall] = cellsOf(2);
    expect(cellsOf(2)).toHaveLength(1);
    expect(cellsOf(1)).not.toContain(wall);
    expect(cellsOf(3)).toHaveLength(8);
    expect(cellsOf(4)).toEqual([]);
  },
  BAKE_TIMEOUT_MS,
);

function band(from: number, to: number, radii: readonly [number, number]) {
  return {
    source: "measured",
    axis: 0,
    at: [0, 0],
    from: from * SIXTEENTHS_PER_LDU,
    to: to * SIXTEENTHS_PER_LDU,
    radii: radii.map((radius) => radius * SIXTEENTHS_PER_LDU),
  };
}

function steps(ldu: number): number {
  return ldu * SIXTEENTHS_PER_LDU;
}

function wheel(
  tread: readonly [number, number, readonly [number, number]],
  flange: readonly [number, number, number],
) {
  return {
    tread: { from: steps(tread[0]), to: steps(tread[1]), radii: tread[2].map(steps) },
    flange: { from: steps(flange[0]), to: steps(flange[1]), radius: steps(flange[2]) },
  };
}

it(
  "measures the whole outward profile of a wheelset the bundle doesn't hold when the import compiles it, and finds its two flanged wheels in it",
  async () => {
    const result = await importWith(
      pinnedMirror,
      "wheelset.ldr",
      "0 Wheelset outside the bundle\n1 0 0 0 0 1 0 0 0 1 0 0 0 1 70720c01.dat\n",
    );

    const [compiled] = result.compiled;
    if (!compiled) throw new Error("the import compiled no part");
    const { rolling } = parseGlb(compiled.glb.slice().buffer, compiled.partId).document.extras;
    expect(rolling?.surfaces).toEqual([
      band(-56, -53.5, [0, 2.5]),
      band(-53.5, -52, [2.5, 2.5]),
      band(-52, -49, [6.25, 6.25]),
      band(-52, -46.5, [20.5, 21]),
      band(-52, -42, [2.375, 2.375]),
      band(-46.5, -44, [21, 29]),
      band(-45, -42, [6.25, 6.25]),
      band(-44, -42, [29, 29]),
      band(-42, 42, [2.5, 2.5]),
      band(42, 44, [29, 29]),
      band(42, 45, [6.25, 6.25]),
      band(42, 52, [2.375, 2.375]),
      band(44, 46.5, [29, 21]),
      band(46.5, 52, [21, 20.5]),
      band(49, 52, [6.25, 6.25]),
      band(52, 53.5, [2.5, 2.5]),
      band(53.5, 56, [2.5, 0]),
    ]);
    expect(rolling?.unread).toEqual([]);
    expect(rolling?.wheelsets).toEqual([
      {
        axis: 0,
        at: [0, 0],
        centreHalves: 0,
        wheels: [
          wheel([-52, -46.5, [20.5, 21]], [-44, -42, 29]),
          wheel([46.5, 52, [21, 20.5]], [42, 44, 29]),
        ],
      },
    ]);
  },
  BAKE_TIMEOUT_MS,
);

it(
  "reads the top surface of a part the bundle doesn't hold when the import compiles it",
  async () => {
    const result = await importWith(
      customMirror,
      "recessed.ldr",
      "0 A plate with a recessed stud\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 zz-custom-recessed-plate.dat\n",
    );

    const [compiled] = result.compiled;
    if (!compiled) throw new Error("the import compiled no part");
    const { topSurface } = parseGlb(compiled.glb.slice().buffer, compiled.partId).document.extras;
    expect(topSurface).toEqual({
      stepsPerLdu: SIXTEENTHS_PER_LDU,
      top: 16 * SIXTEENTHS_PER_LDU,
      origin: [-30 * SIXTEENTHS_PER_LDU, -30 * SIXTEENTHS_PER_LDU],
      size: [3, 3],
      cells: ["fff", "fpf", "fff"],
    });
  },
  BAKE_TIMEOUT_MS,
);

it("reports, without drawing, a part when the stud primitives draw no ring to measure roundness by", async () => {
  const result = await importWith(
    pinnedMirror,
    "wheelset.ldr",
    "1 0 0 0 0 1 0 0 0 1 0 0 0 1 70720c01.dat\n",
    { studPrimitives: ["not-a-stud.dat"] },
  );

  expect(result.report.parts).toEqual([
    {
      kind: "failed",
      reference: "70720c01.dat",
      official: "70720c01.dat",
      instances: 1,
      message: "the stud primitives draw no closed round ring to measure roundness by",
    },
  ]);
  expect(result.compiled).toEqual([]);
});

const HUB_FAR_APART_LDU = 10_000_000;
const FACET_HALF_LDU = 1_000_000;
const VAST_SIDE_LDU = 171_798_691_840;
const SIDE_JUST_BEYOND_WASM32_LDU = 231_700;
const SIDE_JUST_WITHIN_WASM32_LDU = 231_680;
const BRICKS_APART_LDU = 1_000_000;
const STUD_LDU = 20;
const HALF_BRICK_2X4_LDU = 40;
const HALF_BRICK_2X2_LDU = 20;
const HALF_BRICK_DEPTH_LDU = 20;

function square(side: number): ReadonlyArray<string> {
  return [`4 16 0 0 0 ${side} 0 0 ${side} 0 ${side} 0 0 ${side}`];
}

function customPart(name: string, lines: ReadonlyArray<string>): string {
  return [`0 Custom ${name}`, `0 Name: ${name}`, CA_LICENSE, "0 BFC CERTIFY CCW", ...lines].join(
    "\n",
  );
}

const largeCustomParts = new Map([
  [
    "parts/zz-custom-oversized-facet.dat",
    customHub("zz-custom-oversized-facet.dat", [
      `3 16 -${FACET_HALF_LDU} 40 -${FACET_HALF_LDU} 0 40 ${FACET_HALF_LDU} ${FACET_HALF_LDU} 40 -${FACET_HALF_LDU}`,
    ]),
  ],
  [
    "parts/zz-custom-far-hubs.dat",
    customPart("zz-custom-far-hubs.dat", [
      "1 16 0 0 0 1 0 0 0 1 0 0 0 1 zz-custom-round-hub.dat",
      `1 16 ${HUB_FAR_APART_LDU} 0 ${HUB_FAR_APART_LDU} 1 0 0 0 1 0 0 0 1 zz-custom-round-hub.dat`,
    ]),
  ],
  [
    "parts/zz-custom-vast-square.dat",
    customPart("zz-custom-vast-square.dat", square(VAST_SIDE_LDU)),
  ],
  [
    "parts/zz-custom-square-within-wasm32.dat",
    customPart("zz-custom-square-within-wasm32.dat", square(SIDE_JUST_WITHIN_WASM32_LDU)),
  ],
  ["parts/square.dat", customPart("square.dat", square(SIDE_JUST_BEYOND_WASM32_LDU))],
]);

const largeCustomMirror: FetchFunction = async (url) => {
  const path = /\/ldraw\/(?<path>.+)$/u.exec(url)?.groups?.["path"];
  const custom = path === undefined ? undefined : largeCustomParts.get(path);
  return custom === undefined ? customMirror(url) : new Response(custom);
};

function tooLarge(
  name: string,
  extentLdu: number,
  cause: "beyondAddressSpace" | "memoryUnavailable",
  because: string,
) {
  const cells = Math.floor(extentLdu / STUD_LDU) + 1;
  return {
    kind: "tooLarge",
    reference: name,
    official: name,
    instances: 1,
    cause,
    message: `parts/${name} spans ${extentLdu} × ${extentLdu} LDU, and a stud cover of ${cells} × ${cells} cells ${because}`,
  };
}

const BEYOND_WASM32 = "needs more memory than the 32-bit WASM compiler can address";
const MEMORY_UNAVAILABLE = "needs more memory than this machine could reserve";

it(
  "reports, without drawing, custom parts whose stud cover a 32-bit compiler cannot address, and imports the rest exactly as without them",
  async () => {
    const kept = [
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 1 80 0 0 1 0 0 0 1 0 0 0 1 zz-custom-round-hub.dat",
    ];
    const large = [
      "1 2 160 0 0 1 0 0 0 1 0 0 0 1 zz-custom-oversized-facet.dat",
      "1 2 240 0 0 1 0 0 0 1 0 0 0 1 zz-custom-far-hubs.dat",
      "1 2 320 0 0 1 0 0 0 1 0 0 0 1 zz-custom-vast-square.dat",
      "1 2 400 0 0 1 0 0 0 1 0 0 0 1 zz-custom-square-within-wasm32.dat",
    ];

    const control = await importWith(largeCustomMirror, "control.ldr", kept.join("\n"));
    const result = await importWith(largeCustomMirror, "large.ldr", [...kept, ...large].join("\n"));

    expect(result.report.parts.slice(2)).toEqual([
      tooLarge(
        "zz-custom-oversized-facet.dat",
        2 * FACET_HALF_LDU,
        "beyondAddressSpace",
        BEYOND_WASM32,
      ),
      tooLarge(
        "zz-custom-far-hubs.dat",
        HUB_FAR_APART_LDU + 2 * HALF_BRICK_2X2_LDU,
        "beyondAddressSpace",
        BEYOND_WASM32,
      ),
      tooLarge("zz-custom-vast-square.dat", VAST_SIDE_LDU, "beyondAddressSpace", BEYOND_WASM32),
      tooLarge(
        "zz-custom-square-within-wasm32.dat",
        SIDE_JUST_WITHIN_WASM32_LDU,
        "memoryUnavailable",
        MEMORY_UNAVAILABLE,
      ),
    ]);
    expect(result.report.parts.slice(0, 2)).toEqual(control.report.parts);
    expect(result.partIds).toEqual(control.partIds);
    expect(result.instanceCount).toBe(control.instanceCount);
    expect(result.report.bakeIssue).toBeNull();
    expect(result.bake).toEqual(control.bake);
  },
  BAKE_TIMEOUT_MS,
);

it("refuses a part whose stud cover the 32-bit WASM compiler cannot address with the message the native compiler gives", async () => {
  const result = await importWith(
    largeCustomMirror,
    "square.ldr",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 square.dat\n",
  );

  expect(result.report.parts).toEqual([
    {
      kind: "tooLarge",
      reference: "square.dat",
      official: "square.dat",
      instances: 1,
      cause: "beyondAddressSpace",
      message:
        "parts/square.dat spans 231700 × 231700 LDU, and a stud cover of 11586 × 11586 cells needs more memory than the 32-bit WASM compiler can address",
    },
  ]);
});

it(
  "fails the bake softly, naming both parts and how far apart they are, when their stud cover a 32-bit compiler cannot address",
  async () => {
    const text = [
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      `1 4 ${BRICKS_APART_LDU} 0 ${BRICKS_APART_LDU} 1 0 0 0 1 0 0 0 1 3003.dat`,
    ].join("\n");
    const cellsApart = BRICKS_APART_LDU / STUD_LDU;

    const result = await importWith(pinnedMirror, "far-apart.ldr", text);

    expect(result.instanceCount).toBe(2);
    expect(result.bake).toBeNull();
    expect(result.report.bakeIssue).toEqual({
      code: "core:bake-failed",
      subjects: [],
      detail: `the drawn parts span ${BRICKS_APART_LDU + HALF_BRICK_2X4_LDU + HALF_BRICK_2X2_LDU} LDU from 3001.dat to 3003.dat along x and ${BRICKS_APART_LDU + HALF_BRICK_DEPTH_LDU + HALF_BRICK_2X2_LDU} LDU from 3003.dat to 3001.dat along z, and a stud cover of ${cellsApart + 3} × ${cellsApart + 2} cells ${BEYOND_WASM32}`,
    });
  },
  BAKE_TIMEOUT_MS,
);

it("refuses a user's file whose only part the library doesn't have as one that draws nothing, and lists that part", async () => {
  const result = await importWith(
    nothingFound,
    "my-own-part-only.ldr",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 my-own-part.dat",
  );

  expect({
    bake: result.bake,
    bakeIssue: result.report.bakeIssue,
    parts: result.report.parts.map((part) => [part.kind, part.reference]),
  }).toEqual({
    bake: null,
    bakeIssue: { code: "core:nothing-drawn", subjects: [] },
    parts: [["notInLibrary", "my-own-part.dat"]],
  });
});

const MY_STAMPED_PARTS = [
  "0 FILE my-stamped-parts.ldr",
  "0 My stamped parts",
  "0 Name: my-stamped-parts.ldr",
  "0 Author: Siraj Chokshi's part-title check (lug-layout)",
  `0 !LICENSE ${CC_BY_4}`,
  "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 14 0 -24 -20 1 0 0 0 1 0 0 0 1 my-ribbed-tile.dat",
  "1 1 0 -24 20 1 0 0 0 1 0 0 0 1 my-untitled-plate.dat",
  "0 NOFILE",
  "0 FILE my-ribbed-tile.dat",
  "0 !LEOCAD PART NAME my-ribbed-tile.dat",
  "0 Ribbed Tile  1 x  2 of my own",
  "0 Name: my-ribbed-tile.dat",
  "0 Author: Siraj Chokshi's part-title check (lug-layout)",
  "0 !LDRAW_ORG Unofficial_Part",
  `0 !LICENSE ${CC_BY_4}`,
  "0 BFC CERTIFY CCW",
  "4 16 -20 -8 -10 -20 -8 10 20 -8 10 20 -8 -10",
  "4 16 -20 -8 10 -20 0 10 20 0 10 20 -8 10",
  "4 16 20 -8 -10 20 0 -10 -20 0 -10 -20 -8 -10",
  "0 NOFILE",
  "0 FILE my-untitled-plate.dat",
  "0 !LEOCAD PART NAME my-untitled-plate.dat",
  "0 Author: Siraj Chokshi's part-title check (lug-layout)",
  "0 !LDRAW_ORG Unofficial_Part",
  `0 !LICENSE ${CC_BY_4}`,
  "0 BFC CERTIFY CCW",
  "0 // a plate cut to fit, with no title line",
  "4 16 -20 -8 -10 -20 -8 10 20 -8 10 20 -8 -10",
  "4 16 -20 -8 10 -20 0 10 20 0 10 20 -8 10",
  "4 16 20 -8 -10 20 0 -10 -20 0 -10 -20 -8 -10",
  "0 NOFILE",
  "",
].join("\n");

function customPartTitles(result: ImportResult): string[][] {
  return drawnCustomParts(result).map((part) => [part.reference, part.header.title]);
}

it(
  "titles a custom part by its title line past a meta stamped on line 1, never by a meta or a comment, and by its file name when it has no title line: my own stamped parts and the LSynth string ls60 in the pinned 4557-1.mpd",
  async () => {
    const mine = await importWith(pinnedMirror, "my-stamped-parts.mpd", MY_STAMPED_PARTS);
    const freightLoadingStation = await importWith(
      pinnedMirror,
      "4557-1.mpd",
      await readFile(freightLoadingStationFile, "utf8"),
    );
    expect({
      mine: customPartTitles(mine),
      freightLoadingStation: customPartTitles(freightLoadingStation),
    }).toEqual({
      mine: [
        ["my-ribbed-tile.dat", "Ribbed Tile 1 x 2 of my own"],
        ["my-untitled-plate.dat", "my-untitled-plate.dat"],
      ],
      freightLoadingStation: [["4557 - ls60.dat", "4557 - LS60.dat"]],
    });
  },
  BAKE_TIMEOUT_MS,
);

const SERVED_BAKE_URL = "https://records.test/library-bake/";

async function servedBake(ids: ReadonlyArray<string>): Promise<LibraryBakeStore> {
  const manifest = await bundleManifest();
  const options: RecordOptions = {
    source: manifest.source,
    studPrimitives: manifest.studPrimitives.map((primitive) => primitive.name),
    unofficialAllowlist: [],
    primitives: manifest.compiler.primitives ?? null,
  };
  const compiled = new CompiledRecords(
    await bundleCompiler(),
    await bundleVocabulary(manifest),
    manifest.compiler.cavityProbe,
  );
  const files = new Map<string, Uint8Array>();
  const add = (file: string, bytes: Uint8Array): string => {
    const name = contentAddressedFile(file, createHash("sha256").update(bytes).digest("hex"));
    files.set(name, bytes);
    return name;
  };
  const buckets: Array<Record<string, LibraryBakePart>> = Array.from(
    { length: LIBRARY_BAKE_BUCKETS },
    () => ({}),
  );
  for (const [id, part] of await compiled.lookup(ids, options)) {
    const bucket = buckets[libraryBakeBucket(id)];
    if (bucket === undefined) continue;
    bucket[id] = {
      record: add(part.record, await compiled.bytes(part.record)),
      glb: add(part.glb, await compiled.bytes(part.glb)),
    };
  }
  const index = new TextEncoder().encode(
    JSON.stringify({
      format: LIBRARY_BAKE_FORMAT,
      source: { kind: "github-mirror", ...manifest.source },
      options: {
        studPrimitives: options.studPrimitives,
        unofficialAllowlist: [],
        primitives: options.primitives,
      },
      licenses: [],
      buckets: buckets.map((parts, bucket) =>
        add(
          `buckets/${String(bucket).padStart(3, "0")}.json`,
          new TextEncoder().encode(JSON.stringify({ bucket, parts })),
        ),
      ),
      failed: {},
    }),
  );
  add(LIBRARY_BAKE_INDEX_FILE, index);
  return new LibraryBakeStore(
    SERVED_BAKE_URL,
    { file: LIBRARY_BAKE_INDEX_FILE, sha256: createHash("sha256").update(index).digest("hex") },
    async (url) => {
      const bytes = files.get(url.slice(SERVED_BAKE_URL.length));
      return bytes === undefined
        ? new Response(null, { status: HTTP_NOT_FOUND })
        : new Response(bytes.slice());
    },
    NO_BYTE_CACHE,
  );
}

it(
  "bakes bundled parts from library-bake records it hasn't loaded yet, reading none of their LDraw files, into the model their LDraw files compile to",
  async () => {
    const text = [
      "0 A model of bundled parts only",
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 1 -10 -24 0 1 0 0 0 1 0 0 0 1 3003.dat",
      "1 14 0 24 0 1 0 0 0 1 0 0 0 1 3020.dat",
      "1 15 30 -8 0 1 0 0 0 1 0 0 0 1 3068b.dat",
      "",
    ].join("\n");
    const ids = ["ldraw:3001", "ldraw:3003", "ldraw:3020", "ldraw:3068b"];
    const fromLdraw = await importWith(pinnedMirror, "bundled-only.ldr", text);
    const read: string[] = [];
    const fromRecords = await importWith(
      async (url) => {
        read.push(url);
        return pinnedMirror(url);
      },
      "bundled-only.ldr",
      text,
      { records: await servedBake(ids) },
    );

    const stems = ids.map((id) => id.slice("ldraw:".length));
    const ownFile = (url: string): boolean =>
      stems.some((stem) => url.endsWith(`/parts/${stem}.dat`) || url.includes(`/parts/s/${stem}s`));

    expect({
      bakedFromRecords: fromRecords.report.records?.bakedFromRecords,
      bundledPartFilesRead: read.filter(ownFile),
    }).toEqual({ bakedFromRecords: ids.length, bundledPartFilesRead: [] });
    expect(comparable(fromRecords)).toEqual(comparable(fromLdraw));
  },
  BAKE_TIMEOUT_MS,
);
