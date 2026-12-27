import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import {
  COMPILER_PROTOCOL,
  decodePlanGlyph,
  SectionVocabularyFile,
  type CompilerGlyphInputs,
  type PlanGlyph,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { reasonOfError } from "@brr/schema/outcome";
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import {
  BrickCompiler,
  type BakedModel,
  type BakeInputs,
  type BakeRequest,
  type CompileLod,
  type CompileOutput,
  type CompileRequest,
  type LibraryFiles,
  type PlacementBakeRequest,
  type RecordFiles,
  type VisibilityBakeRequest,
} from "./brick-compiler.ts";
import { bakeFaces } from "./bake-faces.ts";

const bundleRoot = new URL("../../../tools/asset-pipeline/dist/bundle/standard/", import.meta.url);
const pinnedLibrary = fileURLToPath(new URL("../../../.cache/ldraw/", import.meta.url));
const RECORD_MAGIC = "BRRBAKE4";
const PARTS = ["3001.dat", "3040b.dat", "3626c.dat"];
const COMPILE_TIMEOUT_MS = 60_000;
const STACKED_BESIDE_A_SLOPE = [
  "0 two stacked bricks beside a slope",
  "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 1 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 2 80 0 0 1 0 0 0 1 0 0 0 1 3040b.dat",
  "",
].join("\n");
const BRICK_ON_SLOPE = [
  "0 a slope on a brick",
  "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
  "1 1 0 -24 0 1 0 0 0 1 0 0 0 1 3040b.dat",
  "",
].join("\n");

interface Manifest {
  readonly studPrimitives: ReadonlyArray<{ readonly name: string }>;
  readonly compiler: {
    readonly primitives?: CompileRequest["connectors"]["primitives"];
    readonly sectionVocabulary: { readonly file: string };
    readonly cavityProbe: string;
  };
  readonly tablePlane: { readonly depthBelowTopLdu: number };
}

async function libraryPaths(): Promise<Map<string, string>> {
  const paths = new Map<string, string>();
  for (const entry of await readdir(pinnedLibrary, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    paths.set(relative(pinnedLibrary, path).replaceAll("\\", "/").toLowerCase(), path);
  }
  return paths;
}

async function bundleCompiler(): Promise<{
  manifest: Manifest;
  compiler: BrickCompiler;
  vocabulary: SectionVocabularyFile;
}> {
  const manifest = JSON.parse(
    await readFile(new URL("manifest.json", bundleRoot), "utf8"),
  ) as Manifest;
  const compiler = new BrickCompiler(new WebAssembly.Module(await engineModuleBytes("compiler")));
  const vocabularyFile = new URL(manifest.compiler.sectionVocabulary.file, bundleRoot);
  const vocabulary = decodedOrThrow(
    decode(SectionVocabularyFile, JSON.parse(await readFile(vocabularyFile, "utf8"))),
    vocabularyFile.pathname,
  );
  return { manifest, compiler, vocabulary };
}

interface HeldLibrary extends LibraryFiles {
  readonly files: Map<string, string>;
  readonly absent: Set<string>;
}

async function hold(
  library: HeldLibrary,
  paths: ReadonlyMap<string, string>,
  requested: ReadonlyArray<string>,
): Promise<void> {
  for (const path of requested) {
    const file = paths.get(path);
    if (file === undefined) library.absent.add(path);
    else library.files.set(path, await readFile(file, "utf8"));
  }
}

async function compileAll(
  lod: CompileLod,
  records: boolean,
  glyphs: CompilerGlyphInputs | null = null,
): Promise<CompileOutput> {
  const { manifest, compiler, vocabulary } = await bundleCompiler();
  const paths = await libraryPaths();
  const library: HeldLibrary = { key: "records", files: new Map(), absent: new Set() };
  const request = {
    lod,
    studPrimitives: manifest.studPrimitives.map((primitive) => primitive.name),
    unofficialAllowlist: [],
    connectors: {
      primitives: manifest.compiler.primitives ?? null,
      sectionVocabulary: { sizes: vocabulary.sizes, lengths: vocabulary.lengths },
      cavityProbe: manifest.compiler.cavityProbe,
      infer: [],
      shadowPatchManifest: null,
    },
    parts: PARTS,
    model: "",
    inlineChecks: [],
    records,
    ...(glyphs === null ? {} : { glyphs }),
  };
  let output = compiler.compile(request, library);
  for (;;) {
    const requested = output.parts.flatMap((outcome) =>
      outcome.status === "need" ? outcome.paths : [],
    );
    if (requested.length === 0) return output;
    await hold(library, paths, requested);
    output = compiler.compile(request, library);
  }
}

it(
  "a standard compile asked for records returns each part's bake record beside its GLB",
  async () => {
    const [withRecords, without] = await Promise.all([
      compileAll("standard", true),
      compileAll("standard", false),
    ]);
    for (const [index, outcome] of withRecords.parts.entries()) {
      const plain = without.parts[index];
      if (outcome.status !== "compiled" || plain?.status !== "compiled") {
        throw new Error(`${PARTS[index]} did not compile`);
      }
      expect(new TextDecoder().decode(outcome.record?.subarray(0, RECORD_MAGIC.length))).toBe(
        RECORD_MAGIC,
      );
      expect(outcome.glb).toEqual(plain.glb);
      expect(plain.record).toBeNull();
    }
  },
  COMPILE_TIMEOUT_MS,
);

it(
  "records are refused at any LOD but the standard one the bake reads",
  async () => {
    await expect(compileAll("low", true)).rejects.toThrow("standard LOD");
  },
  COMPILE_TIMEOUT_MS,
);

async function baked(
  compiler: BrickCompiler,
  request: BakeRequest,
  library: HeldLibrary,
  paths: ReadonlyMap<string, string>,
  records: RecordFiles | null,
): Promise<BakedModel> {
  for (;;) {
    const outcome = compiler.bake(request, library, records);
    if (outcome.status === "baked") return outcome;
    if (outcome.status === "failed") throw new Error(outcome.message);
    await hold(library, paths, outcome.paths);
  }
}

it(
  "a placement bake keeps its parts for the cover bake that follows, which frees them, and the two make the whole bake",
  async () => {
    const recorded = await compileAll("standard", true);
    const recordOf = (part: string): Uint8Array => {
      const outcome = recorded.parts[PARTS.indexOf(part)];
      if (outcome?.status !== "compiled" || outcome.record === null) {
        throw new Error(`${part} has no record`);
      }
      return outcome.record;
    };
    const both: RecordFiles = {
      key: "pinned",
      files: new Map([
        ["3001.dat", recordOf("3001.dat")],
        ["3040b.dat", recordOf("3040b.dat")],
      ]),
    };
    const brickOnly: RecordFiles = {
      key: "pinned",
      files: new Map([["3001.dat", recordOf("3001.dat")]]),
    };
    const { manifest, compiler } = await bundleCompiler();
    const paths = await libraryPaths();
    const library: HeldLibrary = { key: "split", files: new Map(), absent: new Set() };
    const inputs: BakeInputs = {
      source: STACKED_BESIDE_A_SLOPE,
      drawn: new Uint8Array([1, 1, 1]),
      studPrimitives: manifest.studPrimitives.map((primitive) => primitive.name),
      unofficialAllowlist: [],
      colors: [],
      tableDepthLdu: manifest.tablePlane.depthBelowTopLdu,
      vehicles: null,
    };
    const request: PlacementBakeRequest = {
      ...inputs,
      faces: bakeFaces(new Uint32Array(3), [null]),
    };
    const placementRequest: PlacementBakeRequest = {
      ...request,
      shard: { from: 0, to: 0, of: 1, visibilityOnly: false },
      keepParts: true,
    };
    const coverRequest: VisibilityBakeRequest = {
      ...inputs,
      shard: { from: 0, to: 1, of: 1, visibilityOnly: true },
    };

    const whole = await baked(compiler, request, library, paths, both);
    const placement = await baked(compiler, placementRequest, library, paths, both);
    const cover = await baked(compiler, coverRequest, library, paths, both);
    const again = await baked(compiler, coverRequest, library, paths, both);
    await baked(compiler, coverRequest, library, paths, brickOnly);
    await baked(compiler, placementRequest, library, paths, both);
    const narrower = await baked(compiler, coverRequest, library, paths, brickOnly);

    expect(whole.studCover.covered).toBeGreaterThan(0);
    expect([placement, cover, again, narrower].map((bake) => bake.resumedParts)).toEqual([
      0, 2, 0, 0,
    ]);
    expect(placement.studCover.covered).toBe(0);
    expect(cover.studCover).toEqual(whole.studCover);
    expect({ ...placement, studCover: cover.studCover }).toEqual({
      ...whole,
      phases: placement.phases,
    });
  },
  COMPILE_TIMEOUT_MS,
);

it(
  "bakes a placement request that carries no connector face segments, as an app from before them sends it, exactly like one whose parts have no faces",
  async () => {
    const { manifest, compiler } = await bundleCompiler();
    const paths = await libraryPaths();
    const library: HeldLibrary = { key: "earlier-app", files: new Map(), absent: new Set() };
    const inputs: BakeInputs = {
      source: STACKED_BESIDE_A_SLOPE,
      drawn: new Uint8Array([1, 1, 1]),
      studPrimitives: manifest.studPrimitives.map((primitive) => primitive.name),
      unofficialAllowlist: [],
      colors: [],
      tableDepthLdu: manifest.tablePlane.depthBelowTopLdu,
      vehicles: null,
    };
    const fromAnEarlierApp: Omit<PlacementBakeRequest, "faces"> = inputs;
    const withoutFaces: PlacementBakeRequest = {
      ...inputs,
      faces: bakeFaces(new Uint32Array(3), [null]),
    };

    const sent = await baked(compiler, withoutFaces, library, paths, null);
    const unsent = await baked(
      compiler,
      fromAnEarlierApp as PlacementBakeRequest,
      library,
      paths,
      null,
    );

    expect(sent.lattice).not.toBeNull();
    expect({ ...unsent, phases: sent.phases }).toEqual(sent);
  },
  COMPILE_TIMEOUT_MS,
);

it(
  "records shape only the bake that carries them, and a narrower set, whether its bake succeeds or is refused, drops the rest until it is sent again",
  async () => {
    const recorded = await compileAll("standard", true);
    const recordOf = (part: string): Uint8Array => {
      const outcome = recorded.parts[PARTS.indexOf(part)];
      if (outcome?.status !== "compiled" || outcome.record === null) {
        throw new Error(`${part} has no record`);
      }
      return outcome.record;
    };
    const both: RecordFiles = {
      key: "pinned",
      files: new Map([
        ["3001.dat", recordOf("3001.dat")],
        ["3040b.dat", recordOf("3040b.dat")],
      ]),
    };
    const brickOnly: RecordFiles = {
      key: "pinned",
      files: new Map([["3001.dat", recordOf("3001.dat")]]),
    };
    const { manifest, compiler } = await bundleCompiler();
    const paths = await libraryPaths();
    const library: HeldLibrary = { key: "bake", files: new Map(), absent: new Set() };
    const request: BakeRequest = {
      source: BRICK_ON_SLOPE,
      drawn: new Uint8Array([1, 1]),
      faces: bakeFaces(new Uint32Array(2), [null]),
      studPrimitives: manifest.studPrimitives.map((primitive) => primitive.name),
      unofficialAllowlist: [],
      colors: [],
      tableDepthLdu: manifest.tablePlane.depthBelowTopLdu,
      vehicles: null,
    };

    const bakes: BakedModel[] = [];
    for (const records of [both, null, brickOnly, both]) {
      bakes.push(await baked(compiler, request, library, paths, records));
    }
    const oneInstanceShort = { ...request, drawn: new Uint8Array([1]) };
    expect(() => compiler.bake(oneInstanceShort, library, brickOnly)).toThrow("drawn");
    bakes.push(await baked(compiler, request, library, paths, both));

    expect(bakes.map((bake) => bake.recordedParts)).toEqual([2, 0, 1, 2, 2]);
    for (const bake of bakes) {
      expect(bake).toEqual({ ...bakes[0], recordedParts: bake.recordedParts, phases: bake.phases });
    }
  },
  COMPILE_TIMEOUT_MS,
);

function readGlyph(bytes: Uint8Array | null): PlanGlyph {
  if (bytes === null) throw new Error("no plan glyph came back");
  const decoded = decodePlanGlyph(bytes);
  if (!decoded.ok) throw new Error(decoded.issues.map((issue) => issue.message).join("; "));
  return decoded.value;
}

it(
  "a compile and a bake asked for plan glyphs return glyphs the schema reads, and a bake from records draws the glyph a compile draws",
  async () => {
    const compiled = await compileAll("standard", true, { colors: [] });
    const outcomeOf = (
      part: string,
    ): { readonly glyph: Uint8Array | null; readonly record: Uint8Array } => {
      const outcome = compiled.parts[PARTS.indexOf(part)];
      if (outcome?.status !== "compiled" || outcome.record === null) {
        throw new Error(`${part} did not compile`);
      }
      return { glyph: outcome.glyph, record: outcome.record };
    };
    const brick = readGlyph(outcomeOf("3001.dat").glyph);
    expect([brick.originX, brick.originZ, brick.width, brick.depth]).toEqual([-16, -8, 32, 16]);
    expect([...brick.colors]).toEqual([16]);
    expect(brick.coverage.every((count) => count === 16)).toBe(true);
    expect([...brick.vertices]).toEqual([0, 0, 128, 0, 128, 64, 0, 64]);

    const records: RecordFiles = {
      key: "pinned",
      files: new Map(["3001.dat", "3040b.dat"].map((part) => [part, outcomeOf(part).record])),
    };
    const { manifest, compiler } = await bundleCompiler();
    const paths = await libraryPaths();
    const library: HeldLibrary = { key: "glyph", files: new Map(), absent: new Set() };
    const request: PlacementBakeRequest = {
      source: STACKED_BESIDE_A_SLOPE,
      drawn: new Uint8Array([1, 1, 1]),
      faces: bakeFaces(new Uint32Array(3), [null]),
      studPrimitives: manifest.studPrimitives.map((primitive) => primitive.name),
      unofficialAllowlist: [],
      colors: [],
      tableDepthLdu: manifest.tablePlane.depthBelowTopLdu,
      vehicles: null,
      glyph: true,
    };
    const fromRecords = await baked(compiler, request, library, paths, records);
    const fromCompiles = await baked(compiler, request, library, paths, null);
    expect(fromRecords.recordedParts).toBe(2);
    expect(fromRecords.glyph).toEqual(fromCompiles.glyph);
    expect([...readGlyph(fromRecords.glyph).colors]).toEqual([1, 2]);
  },
  COMPILE_TIMEOUT_MS,
);

it(
  "plan glyphs are refused at any LOD but the standard one",
  async () => {
    await expect(compileAll("low", false, { colors: [] })).rejects.toThrow("standard LOD");
  },
  COMPILE_TIMEOUT_MS,
);

const blueBrickFixtures = new URL("../../test-fixtures/bluebrick/", import.meta.url);

const CRC32_POLYNOMIAL = 0xedb88320;
const ZIP_ENCRYPTED_FLAG = 1;
const ZIP_STORED = 0;
const ZIP_VERSION = 20;

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? CRC32_POLYNOMIAL ^ (crc >>> 1) : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function studioArchive(name: string, contents: string, encrypted: boolean): Uint8Array {
  const nameBytes = encode(name);
  const data = encode(contents);
  const flags = encrypted ? ZIP_ENCRYPTED_FLAG : 0;
  const crc = crc32(data);
  const local = new DataView(new ArrayBuffer(30));
  local.setUint32(0, 0x04034b50, true);
  local.setUint16(4, ZIP_VERSION, true);
  local.setUint16(6, flags, true);
  local.setUint16(8, ZIP_STORED, true);
  local.setUint32(14, crc, true);
  local.setUint32(18, data.length, true);
  local.setUint32(22, data.length, true);
  local.setUint16(26, nameBytes.length, true);
  const central = new DataView(new ArrayBuffer(46));
  central.setUint32(0, 0x02014b50, true);
  central.setUint16(4, ZIP_VERSION, true);
  central.setUint16(6, ZIP_VERSION, true);
  central.setUint16(8, flags, true);
  central.setUint16(10, ZIP_STORED, true);
  central.setUint32(16, crc, true);
  central.setUint32(20, data.length, true);
  central.setUint32(24, data.length, true);
  central.setUint16(28, nameBytes.length, true);
  const localLength = 30 + nameBytes.length + data.length;
  const centralLength = 46 + nameBytes.length;
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, 1, true);
  end.setUint16(10, 1, true);
  end.setUint32(12, centralLength, true);
  end.setUint32(16, localLength, true);
  const parts = [
    new Uint8Array(local.buffer),
    nameBytes,
    data,
    new Uint8Array(central.buffer),
    nameBytes,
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

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

it("every BlueBrick map in the fixtures comes back through the compiler in the strict BlueBrick schema", async () => {
  const { compiler } = await bundleCompiler();
  const files = (await readdir(blueBrickFixtures)).filter((file) => file.endsWith(".bbm"));
  expect(files.toSorted()).toEqual([
    "club-9v-yard.bbm",
    "club-square.bbm",
    "club-town.bbm",
    "fordyce-2026.bbm",
    "queue.bbm",
    "sample_track01.bbm",
    "synthetic-yard.bbm",
    "tight-corner.bbm",
  ]);
  for (const file of files) {
    const read = compiler.readBlueBrick(await readFile(new URL(file, blueBrickFixtures)));
    if (read.status !== "read") throw new Error(`${file}: ${read.message}`);
    expect({ file, issues: read.map.issues }).toEqual({ file, issues: [] });
  }
  const yard = compiler.readBlueBrick(
    await readFile(new URL("synthetic-yard.bbm", blueBrickFixtures)),
  );
  if (yard.status !== "read") throw new Error(yard.message);
  const track = yard.map.layers[2];
  expect(track?.kind === "brick" && track.bricks[1]?.connections).toEqual([
    { id: "102", link: { layer: 2, brick: 0, connection: 1 } },
    { id: "103", link: { layer: 2, brick: 2, connection: 0 } },
  ]);
});

it("a model the compiler can't read throws its reason, naming the submodels of a loop", async () => {
  const { compiler } = await bundleCompiler();
  const refusal = (source: string) => {
    try {
      compiler.readModel(source);
    } catch (error: unknown) {
      return reasonOfError(error);
    }
    return null;
  };
  const looped = [
    "0 FILE main.ldr",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 a.ldr",
    "0 FILE a.ldr",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 b.ldr",
    "0 FILE b.ldr",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 a.ldr",
  ].join("\n");
  expect([
    refusal(""),
    refusal("Milk 2L\nEggs\n"),
    refusal("0 Shopping\nMilk 2L\nEggs\n"),
    refusal("0 my part\n1 16 0 0 0 1 0 0 0 1 0 0 0 1\n"),
    refusal("3 16 0 0 0 1 0 0 0 1\n"),
    refusal("0 a shopping list\n0 // nothing else\n"),
    refusal(looped),
  ]).toEqual([
    { code: "core:empty-file", subjects: [] },
    { code: "core:not-ldraw", subjects: [], count: 2 },
    { code: "core:not-ldraw", subjects: [], count: 2 },
    { code: "core:damaged-lines", subjects: [], count: 1 },
    { code: "core:damaged-lines", subjects: [], count: 1 },
    { code: "core:no-parts", subjects: [] },
    {
      code: "core:submodel-loop",
      subjects: [
        { kind: "core:section", id: "a.ldr", name: "a.ldr" },
        { kind: "core:section", id: "b.ldr", name: "b.ldr" },
      ],
    },
  ]);
});

it("a Studio file the reader refuses says whether it is empty, cut short, LDraw text or encrypted, and what to do", async () => {
  const { compiler } = await bundleCompiler();
  const encrypted = studioArchive("model.ldr", "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n", true);
  const whole = studioArchive("model.ldr", "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n", false);
  const reasons = [
    new Uint8Array(),
    whole.subarray(0, whole.length / 2),
    encode("0 FILE main.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n"),
    encrypted,
  ].map((bytes) => {
    const read = compiler.readStudio(bytes);
    return read.status === "rejected" ? read.reason : null;
  });
  const copyAgain = [{ code: "core:copy-again", subjects: [] }];
  expect(reasons).toEqual([
    { code: "brick-studio:empty", subjects: [], remedies: copyAgain },
    { code: "brick-studio:incomplete", subjects: [], remedies: copyAgain },
    {
      code: "brick-studio:ldraw-text",
      subjects: [],
      remedies: [{ code: "brick-studio:import-as-ldraw", subjects: [] }],
    },
    {
      code: "brick-studio:encrypted",
      subjects: [],
      remedies: [{ code: "brick-studio:resave", subjects: [] }],
    },
  ]);
});

it("a file the reader refuses comes back with the reader's reason", async () => {
  const { compiler } = await bundleCompiler();
  const yard = await readFile(new URL("synthetic-yard.bbm", blueBrickFixtures), "utf8");
  expect(compiler.readBlueBrick(encode(yard.replace("<Version>9", "<Version>10")))).toEqual({
    status: "rejected",
    kind: "newerVersion",
    message:
      "this map was saved by a newer BlueBrick (data version 10); this reader knows versions up to 9",
  });
  expect(
    compiler.readBlueBrick(encode(yard.replace("<Radius>12</Radius>", "<Radius>twelve</Radius>"))),
  ).toEqual({
    status: "rejected",
    kind: "malformed",
    message:
      'the BlueBrick map is damaged: Map/Layers/Layer[6]/RulerItems/CircularRuler[1]/Radius "twelve" isn\'t a finite decimal',
  });
});

const WASM_PREAMBLE = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
const TYPE_SECTION = 1;
const IMPORT_SECTION = 2;
const FUNCTION_SECTION = 3;
const MEMORY_SECTION = 5;
const EXPORT_SECTION = 7;
const CODE_SECTION = 10;
const DATA_SECTION = 11;
const UNREACHABLE = 0x00;
const FUNCTION_IMPORT = 0x00;
const ACTIVE_DATA_SEGMENT = 0x00;
const PANIC_AT = 32_768;
const FUNCTION_TYPE = 0x60;
const I32 = 0x7f;
const I32_CONST = 0x41;
const END = 0x0b;
const NO_LOCALS = 0;
const FUNCTION_EXPORT = 0x00;
const MEMORY_EXPORT = 0x02;
const MINIMUM_ONLY = 0x00;
const NEARLY_FULL_PAGES = 49_152;
const ONE_PAGE = 1;
const LEB_PAYLOAD_BITS = 7;
const LEB_PAYLOAD = 0x7f;
const LEB_MORE = 0x80;
const LEB_SIGN = 0x40;
const INITIALIZER_TYPE = 0;
const ANSWER_TYPE = 1;
const REQUEST_TYPE = 2;

function unsignedLeb(value: number): number[] {
  const bytes: number[] = [];
  let rest = value;
  do {
    const low = rest & LEB_PAYLOAD;
    rest >>>= LEB_PAYLOAD_BITS;
    bytes.push(rest === 0 ? low : low | LEB_MORE);
  } while (rest !== 0);
  return bytes;
}

function signedLeb(value: number): number[] {
  const bytes: number[] = [];
  let rest = value;
  for (;;) {
    const low = rest & LEB_PAYLOAD;
    rest >>= LEB_PAYLOAD_BITS;
    const last = (rest === 0 && (low & LEB_SIGN) === 0) || (rest === -1 && (low & LEB_SIGN) !== 0);
    bytes.push(last ? low : low | LEB_MORE);
    if (last) return bytes;
  }
}

function section(id: number, items: ReadonlyArray<ReadonlyArray<number>>): number[] {
  const content = [...unsignedLeb(items.length), ...items.flat()];
  return [id, ...unsignedLeb(content.length), ...content];
}

function exported(name: string, kind: number, index: number): number[] {
  const bytes = [...encode(name)];
  return [...unsignedLeb(bytes.length), ...bytes, kind, ...unsignedLeb(index)];
}

function body(...instructions: number[]): number[] {
  const code = [NO_LOCALS, ...instructions, END];
  return [...unsignedLeb(code.length), ...code];
}

function answering(value: number): number[] {
  return body(I32_CONST, ...signedLeb(value));
}

function named(text: string): number[] {
  const bytes = [...encode(text)];
  return [...unsignedLeb(bytes.length), ...bytes];
}

interface StandInHost {
  readonly imports?: ReadonlyArray<readonly [string, string]>;
  readonly panic?: string;
  readonly pages?: number;
}

function standInCompiler(
  protocol: number | null,
  { imports = [], panic, pages = ONE_PAGE }: StandInHost = {},
): WebAssembly.Module {
  const panicked = panic === undefined ? null : [...encode(panic)];
  const functions = [
    { name: "_initialize", type: INITIALIZER_TYPE, code: body() },
    { name: "brr_request", type: REQUEST_TYPE, code: answering(0) },
    { name: "brr_call", type: ANSWER_TYPE, code: panicked ? body(UNREACHABLE) : answering(0) },
    { name: "brr_response", type: ANSWER_TYPE, code: answering(0) },
    ...(protocol === null
      ? []
      : [{ name: "brr_protocol", type: ANSWER_TYPE, code: answering(protocol) }]),
    ...(panicked
      ? [
          { name: "brr_panic_length", type: ANSWER_TYPE, code: answering(panicked.length) },
          { name: "brr_panic_message", type: ANSWER_TYPE, code: answering(PANIC_AT) },
        ]
      : []),
  ];
  return new WebAssembly.Module(
    new Uint8Array([
      ...WASM_PREAMBLE,
      ...section(TYPE_SECTION, [
        [FUNCTION_TYPE, 0, 0],
        [FUNCTION_TYPE, 0, 1, I32],
        [FUNCTION_TYPE, 1, I32, 1, I32],
      ]),
      ...(imports.length === 0
        ? []
        : section(
            IMPORT_SECTION,
            imports.map(([from, name]) => [
              ...named(from),
              ...named(name),
              FUNCTION_IMPORT,
              INITIALIZER_TYPE,
            ]),
          )),
      ...section(
        FUNCTION_SECTION,
        functions.map(({ type }) => [type]),
      ),
      ...section(MEMORY_SECTION, [[MINIMUM_ONLY, ...unsignedLeb(pages)]]),
      ...section(EXPORT_SECTION, [
        exported("memory", MEMORY_EXPORT, 0),
        ...functions.map(({ name }, index) =>
          exported(name, FUNCTION_EXPORT, imports.length + index),
        ),
      ]),
      ...section(
        CODE_SECTION,
        functions.map(({ code }) => code),
      ),
      ...(panicked
        ? section(DATA_SECTION, [
            [
              ACTIVE_DATA_SEGMENT,
              I32_CONST,
              ...signedLeb(PANIC_AT),
              END,
              ...unsignedLeb(panicked.length),
              ...panicked,
            ],
          ])
        : []),
    ]),
  );
}

it("a compiler that speaks another protocol than the app, or states none, is refused by name before any request", () => {
  expect(() => new BrickCompiler(standInCompiler(COMPILER_PROTOCOL))).not.toThrow();
  expect(() => new BrickCompiler(standInCompiler(COMPILER_PROTOCOL + 1))).toThrow(
    `brick-compile speaks protocol ${COMPILER_PROTOCOL + 1}, but this app speaks protocol ${COMPILER_PROTOCOL}`,
  );
  expect(() => new BrickCompiler(standInCompiler(null))).toThrow(
    `brick-compile speaks protocol 0, but this app speaks protocol ${COMPILER_PROTOCOL}`,
  );
});

it("a compiler built for the WASI host, before the host imports changed, is refused by its protocol rather than failing to link", () => {
  const wasiHost = {
    imports: [
      ["wasi_snapshot_preview1", "fd_write"],
      ["wasi_snapshot_preview1", "clock_time_get"],
    ] as const,
  };

  expect(() => new BrickCompiler(standInCompiler(COMPILER_PROTOCOL - 1, wasiHost))).toThrow(
    `brick-compile speaks protocol ${COMPILER_PROTOCOL - 1}, but this app speaks protocol ${COMPILER_PROTOCOL}`,
  );
});

it("a compiler that panics hands the caller its panic message with the trap", () => {
  const message = "index out of bounds: the len is 3 but the index is 7";
  const compiler = new BrickCompiler(standInCompiler(COMPILER_PROTOCOL, { panic: message }));

  expect(() => compiler.readStudio(new Uint8Array())).toThrow(`unreachable: ${message}`);
});

it.each([
  "panicked at library/alloc/src/raw_vec/mod.rs:29:5:\ncapacity overflow",
  "panicked at hashbrown-0.17.1/src/raw.rs:36:40:\nHash table capacity overflow",
  "memory allocation of 1073741824 bytes failed",
])(
  "a compiler that runs out of room (%s) tells the caller the file needs more memory than the importer has",
  (panic) => {
    const compiler = new BrickCompiler(standInCompiler(COMPILER_PROTOCOL, { panic }));

    expect(() => compiler.readStudio(new Uint8Array())).toThrow(
      /^the file needs more memory than the importer has$/u,
    );
  },
);

it("a compiler that stops without a word once its memory is nearly full says the file needs more memory, and one that stops with room to spare keeps the trap", () => {
  const full = new BrickCompiler(
    standInCompiler(COMPILER_PROTOCOL, { panic: "", pages: NEARLY_FULL_PAGES }),
  );
  const roomy = new BrickCompiler(standInCompiler(COMPILER_PROTOCOL, { panic: "" }));

  expect(() => full.readStudio(new Uint8Array())).toThrow(
    /^the file needs more memory than the importer has$/u,
  );
  expect(() => roomy.readStudio(new Uint8Array())).toThrow(/^RuntimeError: unreachable$/u);
});
