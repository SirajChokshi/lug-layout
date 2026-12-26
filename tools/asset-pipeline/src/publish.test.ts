import { encodePng, THUMBNAIL_PX } from "@brr/catalog/thumbnail";
import {
  CONNECTIVITY_LICENSE,
  CONNECTOR_SOURCE,
  decodeCatalogPack,
  LIBRARY_PARTS_FORMAT,
} from "@brr/schema/bundle";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { deflateSync, gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  attachRollingDiagnostics,
  attachSectionVocabulary,
  MANIFEST_FILE,
  publishBundle,
  ROLLING_DIAGNOSTICS_FILE,
  SECTION_VOCABULARY_FILE,
} from "./publish.ts";
import { CA_LICENSE_LINES } from "./verify/license-audit.ts";

const GLB_MAGIC = 0x46546c67;
const GLB_VERSION = 2;
const GLB_HEADER_BYTES = 12;
const CHUNK_HEADER_BYTES = 8;
const CHUNK_JSON = 0x4e4f534a;
const SHA256_ZERO = "0".repeat(64);

const source = { kind: "github-mirror" as const, repo: "owner/repo", commit: "abc", root: "ldraw" };
const origin = { min: [0, 0, 0], max: [0, 0, 0] };

function compiledManifest() {
  return {
    unit: "LDU",
    upAxis: "+Y",
    lod: "standard",
    source,
    studPrimitives: [
      {
        name: "stud.dat",
        path: "p/stud.dat",
        file: "stud.glb",
        bounds: origin,
        colors: [16],
        studs: 0,
        triangles: 0,
        vertices: 0,
      },
    ],
    colors: [],
    models: [
      {
        name: "scene",
        file: "model-scene.json",
        origin: "generated",
        set: null,
        source: "generated",
        authors: [],
        licenses: [],
        sections: [],
        inlinePartsResolvedToOfficial: [],
        instances: 0,
        lattice: null,
        vehicles: 0,
        trackPieces: 0,
        sha256: SHA256_ZERO,
        cover: { studs: 0, coveredStuds: 0, keptOpenBelow: 0, cells: null },
      },
    ],
    modified: "modified from LDraw",
    disclaimer: "not affiliated",
    catalogParts: [],
    trackCatalog: { n: 16, pieces: [] },
    trackBrushes: [],
    trackShapes: [],
    tablePlane: { depthBelowTopLdu: 4 },
    levelCrossing: { systems: [], ramps: [] },
    pierCourses: { courses: [], stacks: [], caps: [], capStacks: [] },
    compiler: null as { unofficialAllowlist: string[]; cavityProbe: string } | null,
    crosswalk: { file: "crosswalk.json" },
    partTable: { file: "parts.json" },
    creditTable: { file: "credits.json" },
    connectors: { file: "connector-index.json" },
    connectivity: { file: "connectivity-index.json" },
    thumbnails: [] as Array<{ item: string; file: string }>,
  };
}

const BRICK = "ldraw:3001";
const [PART_LICENSE = ""] = CA_LICENSE_LINES;

function connectorRecord(license: string, tier: number) {
  return {
    part: BRICK,
    license,
    faces: {
      gender: [0],
      source: [tier],
      status: [0],
      caps: [0],
      slide: [false],
      group: [""],
      origin: [0, 0, 0],
      axis: [0],
      sectionStart: [0],
      sectionCount: [1],
      sectionCode: [0],
      sectionSize: [6],
      sectionLength: [8],
      piece: [0],
    },
    free: { face: [] as number[], origin: [] as number[], axis: [] as number[] },
    unreadable: [] as string[],
  };
}

function connectorIndex(
  pkg: "connectivity" | "connectors",
  licenses: string[],
  attribution: string[],
) {
  return {
    package: pkg,
    licenses,
    attribution,
    source,
    parts: { [BRICK]: { file: `${pkg}-3001.json` } } as Record<string, { file: string } | null>,
  };
}

function sectionVocabulary() {
  return {
    source: { kind: "github-archive" as const, repo: source.repo, commit: source.commit, root: "" },
    archive: { file: "shadow.tar.gz", sha256: SHA256_ZERO },
    license: CONNECTIVITY_LICENSE,
    attribution: [
      "Section sizes and lengths derived from the LDCad Shadow Library by Roland Melkert",
    ],
    sizes: [
      { gender: "M", shape: "R", size: 6 },
      { gender: "F", shape: "R", size: 6 },
    ],
    lengths: [{ shape: "R", length: 8 }],
  };
}

async function png(size: number): Promise<Buffer> {
  const blank = new Uint8Array(size * size * 4);
  return Buffer.from(await encodePng(size, size, blank, async (bytes) => deflateSync(bytes)));
}

const THUMBNAIL_PNG = await png(THUMBNAIL_PX);
const HALF_SIZE_PNG = await png(THUMBNAIL_PX / 2);

function crosswalkFile() {
  return {
    format: 1,
    sources: {},
    parts: {
      "ldraw:3001": {
        rebrickable: "3001",
        bricklink: "3001",
        via: { rebrickable: "rebrickable-api", bricklink: "rebrickable-api" },
      },
    },
    colors: { "4": { name: "Red", rebrickable: 4, bricklink: 5 } },
    bricklinkParts: { "3001": ["ldraw:3001"] },
    bricklinkPartVariants: {},
    bricklinkColors: { "5": [4] },
  };
}

function studGltf() {
  return {
    asset: { version: "2.0", generator: "brick-compile" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: "p/stud.dat" }],
    meshes: [{ name: "p/stud.dat", primitives: [] }],
    accessors: [],
    bufferViews: [],
    buffers: [{ byteLength: 0 }],
    extras: {
      unit: "LDU",
      upAxis: "+Y",
      ldraw: {
        file: "p/stud.dat",
        name: "stud.dat",
        title: "Stud",
        author: "James Jessiman",
        license: null,
        ldrawOrg: null,
        note: "modified from LDraw",
      },
      sources: [],
      studs: [],
      bounds: origin,
    },
  };
}

function modelFile() {
  return {
    name: "scene",
    file: "scene.ldr",
    source: "generated",
    retrieved: "2026-11-17T00:00:00Z",
    sha256: SHA256_ZERO,
    sections: [],
    inlinePartsResolvedToOfficial: [],
    parts: [] as string[],
    shapes: [] as unknown[],
    lattice: null,
    vehicles: [],
    cover: { studs: 0, coveredStuds: 0, keptOpenBelow: 0, visibleBits: [], cells: null },
    instances: { part: [], color: [], matrix: [] },
    partTransforms: [],
    submodels: { parent: [], matrices: [], ofPart: [], names: [] },
  };
}

function glb(document: unknown): Buffer {
  const text = JSON.stringify(document);
  const json = Buffer.from(text.padEnd(Math.ceil(text.length / 4) * 4, " "));
  const header = Buffer.alloc(GLB_HEADER_BYTES + CHUNK_HEADER_BYTES);
  header.writeUInt32LE(GLB_MAGIC, 0);
  header.writeUInt32LE(GLB_VERSION, 4);
  header.writeUInt32LE(header.length + json.length, 8);
  header.writeUInt32LE(json.length, GLB_HEADER_BYTES);
  header.writeUInt32LE(CHUNK_JSON, GLB_HEADER_BYTES + 4);
  return Buffer.concat([header, json]);
}

function glbJson(bytes: Uint8Array): unknown {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = GLB_HEADER_BYTES + CHUNK_HEADER_BYTES;
  const end = start + view.getUint32(GLB_HEADER_BYTES, true);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(start, end)));
}

interface CompiledBundle {
  readonly manifest: ReturnType<typeof compiledManifest>;
  readonly gltf: ReturnType<typeof studGltf>;
  readonly model: ReturnType<typeof modelFile>;
  readonly crosswalk: ReturnType<typeof crosswalkFile>;
  readonly parts: Array<Record<string, unknown>>;
  readonly connectivityIndex: ReturnType<typeof connectorIndex>;
  readonly connectivityRecord: ReturnType<typeof connectorRecord>;
  readonly connectorIndex: ReturnType<typeof connectorIndex>;
  readonly connectorRecord: ReturnType<typeof connectorRecord>;
  readonly files: Map<string, Buffer>;
  readonly diagnostics: { stepsPerLdu: number; parts: Record<string, unknown[]> };
  vocabulary: ReturnType<typeof sectionVocabulary> | null;
  readonly afterAttach: Array<(directory: string) => Promise<void>>;
}

const inputs = { ldraw: source, omr: source, lockSha256: SHA256_ZERO, paletteSha256: SHA256_ZERO };
const directories: string[] = [];

async function publish(edit: (bundle: CompiledBundle) => void) {
  const directory = await mkdtemp(join(tmpdir(), "brr-publish-"));
  directories.push(directory);
  const bundle: CompiledBundle = {
    manifest: compiledManifest(),
    gltf: studGltf(),
    model: modelFile(),
    crosswalk: crosswalkFile(),
    parts: [],
    connectivityIndex: connectorIndex(
      "connectivity",
      [CONNECTIVITY_LICENSE],
      ["LDCad Shadow Library by Roland Melkert"],
    ),
    connectivityRecord: connectorRecord(CONNECTIVITY_LICENSE, CONNECTOR_SOURCE.shadow),
    connectorIndex: connectorIndex("connectors", [PART_LICENSE], []),
    connectorRecord: connectorRecord(PART_LICENSE, CONNECTOR_SOURCE.primitive),
    files: new Map<string, Buffer>(),
    diagnostics: { stepsPerLdu: 16, parts: {} },
    vocabulary: null,
    afterAttach: [],
  };
  edit(bundle);
  const connectorFiles = {
    "connectivity-index.json": bundle.connectivityIndex,
    "connectivity-3001.json": bundle.connectivityRecord,
    "connector-index.json": bundle.connectorIndex,
    "connectors-3001.json": bundle.connectorRecord,
  };
  for (const [name, value] of Object.entries(connectorFiles)) {
    await writeFile(join(directory, name), JSON.stringify(value));
  }
  await writeFile(join(directory, MANIFEST_FILE), JSON.stringify(bundle.manifest));
  await writeFile(join(directory, "stud.glb"), glb(bundle.gltf));
  await writeFile(join(directory, "model-scene.json"), JSON.stringify(bundle.model));
  await writeFile(join(directory, "crosswalk.json"), JSON.stringify(bundle.crosswalk));
  await writeFile(join(directory, "parts.json"), JSON.stringify({ parts: bundle.parts }));
  await writeFile(join(directory, "credits.json"), JSON.stringify({ credits: [] }));
  await writeFile(join(directory, ROLLING_DIAGNOSTICS_FILE), JSON.stringify(bundle.diagnostics));
  for (const [name, bytes] of bundle.files) {
    await mkdir(dirname(join(directory, name)), { recursive: true });
    await writeFile(join(directory, name), bytes);
  }
  if (bundle.vocabulary !== null) {
    const committed = await mkdtemp(join(tmpdir(), "brr-vocabulary-"));
    directories.push(committed);
    const vocabularyPath = join(committed, SECTION_VOCABULARY_FILE);
    await writeFile(vocabularyPath, `${JSON.stringify(bundle.vocabulary, null, 2)}\n`);
    await attachSectionVocabulary(directory, vocabularyPath);
  }
  await attachRollingDiagnostics(directory);
  for (const tamper of bundle.afterAttach) await tamper(directory);
  return { directory, published: await publishBundle(directory, inputs) };
}

function withCompiler(bundle: CompiledBundle): ReturnType<typeof sectionVocabulary> {
  bundle.manifest.compiler = {
    unofficialAllowlist: [],
    cavityProbe: "p/stud.dat",
  };
  const vocabulary = sectionVocabulary();
  bundle.vocabulary = vocabulary;
  return vocabulary;
}

async function editJson(path: string, edit: (value: Record<string, unknown>) => void) {
  const value: Record<string, unknown> = JSON.parse(await readFile(path, "utf8"));
  edit(value);
  await writeFile(path, JSON.stringify(value));
}

function withThumbnail(bytes: Buffer) {
  return ({ manifest, files }: CompiledBundle) => {
    manifest.thumbnails.push({ item: "ldraw:3811@2", file: "thumb/ldraw-3811-2.png" });
    files.set("thumb/ldraw-3811-2.png", bytes);
  };
}

const WHEEL = "ldraw:3941";
const WHEEL_RAW = {
  from: { numerator: "-31", denominator: "2" },
  to: { numerator: "-13", denominator: "1" },
};
const WHEEL_ROWS = [
  { reason: "arcs", axis: 1, at: [0, 0], from: -248, to: -208, raw: WHEEL_RAW },
  { reason: "unoriented", raw: WHEEL_RAW },
];

function withRollingWheel() {
  return (bundle: CompiledBundle) => {
    const part = {
      id: WHEEL,
      path: "parts/3941.dat",
      role: "detail",
      file: "3941.glb",
      title: "Brick 2 x 2 Round",
      ldrawCategory: "Brick",
      keywords: [],
      author: "James Jessiman",
      license: null,
      bounds: origin,
      colors: [16],
      studs: 0,
      triangles: 0,
      vertices: 0,
    };
    const gltf = studGltf();
    const rolling = {
      stepsPerLdu: 16,
      surfaces: [],
      unread: [{ reason: "arcs", axis: 1 }, { reason: "unoriented" }],
    };
    bundle.parts.push(part);
    bundle.files.set(part.file, glb({ ...gltf, extras: { ...gltf.extras, rolling } }));
    bundle.diagnostics.parts[WHEEL] = WHEEL_ROWS;
  };
}

const LIBRARY_PARTS = "library-parts.json";
const OMR_SETS = "omr-sets.json";
const MODEL_GLYPH = "model-scene.glyph";
const GLYPH_MAGIC = "BRRGLYF1";
const EMPTY_GLYPH_BYTES = 38;
const GLYPH_PIXELS_PER_STUD = 8;
const GLYPH_SAMPLES_PER_PIXEL_SIDE = 4;

function emptyGlyph(): Buffer {
  const bytes = Buffer.alloc(EMPTY_GLYPH_BYTES);
  bytes.write(GLYPH_MAGIC, 0, "latin1");
  bytes.writeUInt8(GLYPH_PIXELS_PER_STUD, GLYPH_MAGIC.length);
  bytes.writeUInt8(GLYPH_SAMPLES_PER_PIXEL_SIDE, GLYPH_MAGIC.length + 1);
  return bytes;
}

function withModelGlyph(bytes: Buffer) {
  return ({ manifest, files }: CompiledBundle) => {
    for (const model of manifest.models) Object.assign(model, { glyph: { file: MODEL_GLYPH } });
    files.set(MODEL_GLYPH, bytes);
  };
}

function withCatalogPart({ manifest, parts, files }: CompiledBundle): void {
  const part = {
    id: BRICK,
    path: "parts/3001.dat",
    role: "ground",
    file: "3001.glb",
    title: "Brick 2 x 4",
    ldrawCategory: "Brick",
    keywords: [],
    author: "James Jessiman",
    license: null,
    bounds: origin,
    colors: [16],
    studs: 0,
    triangles: 0,
    vertices: 0,
    glyph: { file: "3001.glyph" },
  };
  parts.push(part);
  Object.assign(manifest, {
    catalogParts: [{ ...part, shape: { file: "shape-ldraw_3001.json" } }],
  });
  const shape = { id: part.id, title: part.title, role: part.role, file: part.file };
  files.set(part.file, glb(studGltf()));
  files.set(part.glyph.file, emptyGlyph());
  files.set(
    "shape-ldraw_3001.json",
    Buffer.from(JSON.stringify({ ...shape, bounds: origin, studs: [] })),
  );
}

function withLibraryParts(colors: ReadonlyArray<number>) {
  return ({ manifest, files }: CompiledBundle) => {
    Object.assign(manifest, { libraryParts: { file: LIBRARY_PARTS } });
    const parts = {
      id: ["3001"],
      title: ["Brick 2 x 4"],
      otherWords: [""],
      category: [0],
      keywords: [[]],
      rebrickable: ["3001"],
      group: [0],
      uses: [12],
      colorCount: [2],
      colors,
      inventoryCount: [3],
    };
    const file = {
      format: LIBRARY_PARTS_FORMAT,
      sources: {},
      categories: ["Brick"],
      groups: ["Bricks"],
      parts,
    };
    files.set(LIBRARY_PARTS, Buffer.from(JSON.stringify(file)));
  };
}

function withOmrSets(modelSet: number) {
  return ({ manifest, files }: CompiledBundle) => {
    Object.assign(manifest, { omrSets: { file: OMR_SETS } });
    const file = {
      format: 1,
      source: { kind: "github-mirror", repo: "anteloc/ldraw-lib", commit: "c", root: "models" },
      baseUrl: "https://raw.githubusercontent.com/anteloc/ldraw-lib/c/models/",
      sources: {},
      themes: [["Train"]],
      sets: { number: ["4551-1"], name: ["Crocodile"], year: [1991], theme: [0], parts: [314] },
      models: {
        file: ["4551-1.mpd"],
        variant: [""],
        sha256: ["a".repeat(64)],
        bytes: [1],
        set: [modelSet],
        shape: [null],
      },
      palette: {
        file: [],
        variant: [],
        set: [],
        sha256: [],
        shape: [],
        name: [],
        year: [],
        theme: [],
      },
    };
    files.set(OMR_SETS, Buffer.from(JSON.stringify(file)));
  };
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe("publishBundle", () => {
  it("publishes a bundle whose every key is declared", async () => {
    await expect(publish(() => undefined)).resolves.toMatchObject({ published: { files: 13 } });
  });

  it("points each connector index at the content-addressed record of its part", async () => {
    const { directory } = await publish(() => undefined);
    const manifest = JSON.parse(await readFile(join(directory, MANIFEST_FILE), "utf8"));
    for (const [pkg, written] of [
      ["connectivity", connectorRecord(CONNECTIVITY_LICENSE, CONNECTOR_SOURCE.shadow)],
      ["connectors", connectorRecord(PART_LICENSE, CONNECTOR_SOURCE.primitive)],
    ] as const) {
      const index = JSON.parse(await readFile(join(directory, manifest[pkg].file), "utf8"));
      const { file } = index.parts[BRICK];
      expect(file).toMatch(new RegExp(`^${pkg}-3001\\.[0-9a-f]{16}\\.json$`, "u"));
      expect(JSON.parse(await readFile(join(directory, file), "utf8"))).toEqual(written);
    }
  });

  it("publishes a connectors package whatever licence its records name", async () => {
    const otherLicense = "Not redistributable : see NonCAreadme.txt";
    await expect(
      publish(({ connectorIndex: index, connectorRecord: record }: CompiledBundle) => {
        index.licenses = [otherLicense];
        record.license = otherLicense;
      }),
    ).resolves.toMatchObject({ published: { files: 13 } });
  });

  it.each([
    {
      file: "a tier 1 face in the connectors package",
      edit: ({ connectorRecord: record }: CompiledBundle) => {
        record.faces.source[0] = CONNECTOR_SOURCE.shadow;
      },
      refusal: `ldraw:3001's connector record carries 1 tier 1 faces, which belong only in the ${CONNECTIVITY_LICENSE} connectivity package`,
    },
    {
      file: "a primitive face in the connectivity package",
      edit: ({ connectivityRecord: record }: CompiledBundle) => {
        record.faces.source[0] = CONNECTOR_SOURCE.primitive;
      },
      refusal: "ldraw:3001's connectivity record carries 1 faces from outside tier 1",
    },
    {
      file: "a connectivity package under another licence",
      edit: ({ connectivityIndex: index, connectivityRecord: record }: CompiledBundle) => {
        index.licenses = [PART_LICENSE];
        record.license = PART_LICENSE;
      },
      refusal: `the connectivity package declares ["${PART_LICENSE}"], not only ${CONNECTIVITY_LICENSE}`,
    },
    {
      file: "a connectivity package without attribution",
      edit: ({ connectivityIndex: index }: CompiledBundle) => {
        index.attribution = [];
      },
      refusal: "the connectivity package names no attribution",
    },
    {
      file: "a record filed under another part",
      edit: ({ connectorIndex: index }: CompiledBundle) => {
        index.parts = { "ldraw:3002": index.parts[BRICK] ?? null };
      },
      refusal: "the connectors index files ldraw:3001 under ldraw:3002",
    },
  ])("refuses $file", async ({ edit, refusal }) => {
    await expect(publish(edit)).rejects.toThrow(refusal);
  });

  it("packs each connector package's published index and records, as published, into one content-addressed file the manifest names", async () => {
    const { directory } = await publish(() => undefined);
    const manifest = JSON.parse(await readFile(join(directory, MANIFEST_FILE), "utf8"));
    const read = async (file: string) => JSON.parse(await readFile(join(directory, file), "utf8"));
    for (const pkg of ["connectivity", "connectors"] as const) {
      const indexFile: string = manifest[pkg].file;
      const packFile: string = manifest.connectorPacks[pkg].file;
      const index = await read(indexFile);
      const recordFile: string = index.parts[BRICK].file;

      expect(packFile).toMatch(new RegExp(`^${pkg}-pack\\.[0-9a-f]{16}\\.json$`, "u"));
      expect(await read(packFile)).toEqual({
        package: pkg,
        files: { [indexFile]: index, [recordFile]: await read(recordFile) },
      });
    }
  });

  it("packs every catalog part's shape and plan glyph, as published, into one gzipped content-addressed file the manifest names", async () => {
    const { directory } = await publish(withCatalogPart);
    const manifest = JSON.parse(await readFile(join(directory, MANIFEST_FILE), "utf8"));
    const [{ shape, glyph }] = manifest.catalogParts;
    const packFile: string = manifest.catalogPack.file;
    const pack = decodeCatalogPack(
      new Uint8Array(gunzipSync(await readFile(join(directory, packFile)))),
    );
    const published = async (file: string) => new Uint8Array(await readFile(join(directory, file)));

    expect(packFile).toMatch(/^catalog-pack\.[0-9a-f]{16}\.bin$/u);
    expect(shape.file).toMatch(/^shape-ldraw_3001\.[0-9a-f]{16}\.json$/u);
    expect(pack.ok && [...pack.value]).toEqual([
      [shape.file, await published(shape.file)],
      [glyph.file, await published(glyph.file)],
    ]);
  });

  it("packs a catalog part's mesh, without the records its GLB carries, into a gzipped content-addressed file the manifest names, and still publishes the whole GLB", async () => {
    const { directory } = await publish(withCatalogPart);
    const manifest = JSON.parse(await readFile(join(directory, MANIFEST_FILE), "utf8"));
    const [part] = manifest.catalogParts;
    const pack = manifest.meshPacks.find(({ atStart }: { atStart?: boolean }) => atStart);
    const files = decodeCatalogPack(
      new Uint8Array(gunzipSync(await readFile(join(directory, pack.file)))),
    );
    const { extras, ...mesh } = studGltf();

    expect(pack.file).toMatch(/^mesh-pack-start\.[0-9a-f]{16}\.bin$/u);
    expect(pack.meshes).toEqual([part.file]);
    expect(files.ok && [...files.value].map(([name, bytes]) => [name, glbJson(bytes)])).toEqual([
      [part.file, mesh],
    ]);
    expect(glbJson(await readFile(join(directory, part.file)))).toMatchObject({ extras });
  });

  it("points every record at the content-addressed GLB of its parts", async () => {
    const { directory } = await publish((bundle) => {
      const part = {
        id: "ldraw:3001",
        path: "parts/3001.dat",
        role: "detail",
        file: "3001.glb",
        title: "Brick 2 x 4",
        ldrawCategory: "Brick",
        keywords: [],
        author: "James Jessiman",
        license: null,
        bounds: origin,
        colors: [16],
        studs: 0,
        triangles: 0,
        vertices: 0,
      };
      const shape = { id: part.id, title: part.title, role: part.role, file: part.file };
      bundle.parts.push(part);
      bundle.files.set(part.file, glb(studGltf()));
      bundle.model.parts.push(part.id);
      bundle.model.shapes.push({ ...shape, bounds: origin, studs: [] });
    });
    const names = await readdir(directory);
    const manifest = JSON.parse(await readFile(join(directory, MANIFEST_FILE), "utf8"));
    const model = JSON.parse(await readFile(join(directory, manifest.models[0].file), "utf8"));
    const table = JSON.parse(await readFile(join(directory, manifest.partTable.file), "utf8"));
    const addressed = names.find((name) => /^3001\.[0-9a-f]{16}\.glb$/u.test(name));
    expect(addressed).toBeDefined();
    expect(model.shapes[0].file).toBe(addressed);
    expect(table.parts[0].file).toBe(addressed);
  });

  it("publishes every served unread band's whole row in a content-addressed rolling diagnostics file the manifest names with its SHA-256", async () => {
    const { directory } = await publish(withRollingWheel());
    const manifest = JSON.parse(await readFile(join(directory, MANIFEST_FILE), "utf8"));
    const bytes = await readFile(join(directory, manifest.rollingDiagnostics.file));
    expect(manifest.rollingDiagnostics.file).toMatch(/^rolling-diagnostics\.[0-9a-f]{16}\.json$/u);
    expect(manifest.rollingDiagnostics.sha256).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
    expect(JSON.parse(bytes.toString("utf8")).parts[WHEEL]).toEqual(WHEEL_ROWS);
  });

  it.each([
    [
      "rows in another order than the served bands",
      "ldraw:3941's 2 rows don't match its 2 served unread bands index by index",
      (bundle: CompiledBundle) => {
        bundle.diagnostics.parts[WHEEL] = WHEEL_ROWS.toReversed();
      },
    ],
    [
      "a row fewer than the served bands",
      "ldraw:3941's 1 rows don't match its 2 served unread bands index by index",
      (bundle: CompiledBundle) => {
        bundle.diagnostics.parts[WHEEL] = WHEEL_ROWS.slice(1);
      },
    ],
    [
      "served bands with no rows",
      "ldraw:3941 serves 2 unread bands but has no rows",
      (bundle: CompiledBundle) => {
        delete bundle.diagnostics.parts[WHEEL];
      },
    ],
    [
      "rows for a part the bundle doesn't have",
      "ldraw:3002 has rows but the bundle has no such part",
      (bundle: CompiledBundle) => {
        bundle.diagnostics.parts["ldraw:3002"] = WHEEL_ROWS;
      },
    ],
    [
      "a diagnostics file that differs from the SHA-256 the manifest names",
      "but the manifest references",
      (bundle: CompiledBundle) => {
        bundle.afterAttach.push((directory) =>
          editJson(join(directory, ROLLING_DIAGNOSTICS_FILE), (value) => {
            value["parts"] = {};
          }),
        );
      },
    ],
    [
      "a manifest that names no rolling diagnostics",
      "names no rolling diagnostics",
      (bundle: CompiledBundle) => {
        bundle.afterAttach.push((directory) =>
          editJson(join(directory, MANIFEST_FILE), (manifest) => {
            delete manifest["rollingDiagnostics"];
          }),
        );
      },
    ],
  ])("refuses %s", async (_case, message, edit) => {
    await expect(
      publish((bundle) => {
        withRollingWheel()(bundle);
        edit(bundle);
      }),
    ).rejects.toThrow(message);
  });

  it("publishes the section vocabulary byte for byte as its own content-addressed asset, which the manifest references with its SHA-256", async () => {
    const { directory, published } = await publish(withCompiler);
    expect(published.files).toBe(14);
    const manifest = JSON.parse(await readFile(join(directory, MANIFEST_FILE), "utf8"));
    const { file, sha256 } = manifest.compiler.sectionVocabulary;
    expect(file).toMatch(/^section-vocabulary\.[0-9a-f]{16}\.json$/u);
    const written = `${JSON.stringify(sectionVocabulary(), null, 2)}\n`;
    expect((await readFile(join(directory, file))).toString("utf8")).toBe(written);
    expect(sha256).toBe(createHash("sha256").update(written).digest("hex"));
    const index = JSON.parse(await readFile(join(directory, manifest.connectors.file), "utf8"));
    const record = JSON.parse(await readFile(join(directory, index.parts[BRICK].file), "utf8"));
    expect([index.sectionVocabulary, record.sectionVocabulary]).toEqual([sha256, sha256]);
    const tier1 = JSON.parse(await readFile(join(directory, manifest.connectivity.file), "utf8"));
    expect(tier1.sectionVocabulary).toBeUndefined();
  });

  it.each([
    {
      file: "a section vocabulary under another licence",
      edit: (bundle: CompiledBundle) => {
        withCompiler(bundle).license = PART_LICENSE;
      },
      refusal: `section-vocabulary.json: the section vocabulary is licensed ${PART_LICENSE}, not ${CONNECTIVITY_LICENSE}`,
    },
    {
      file: "a section vocabulary without attribution",
      edit: (bundle: CompiledBundle) => {
        withCompiler(bundle).attribution = [];
      },
      refusal: "section-vocabulary.json: the section vocabulary names no attribution",
    },
    {
      file: "a section vocabulary derived from another shadow commit than the connectivity package",
      edit: (bundle: CompiledBundle) => {
        withCompiler(bundle).source.commit = "def";
      },
      refusal:
        "section-vocabulary.json: the section vocabulary is derived from owner/repo@def, but the connectivity package from owner/repo@abc",
    },
    {
      file: "a connector record inferred with another section vocabulary",
      edit: (bundle: CompiledBundle) => {
        withCompiler(bundle);
        bundle.afterAttach.push((directory) =>
          editJson(join(directory, "connectors-3001.json"), (record) => {
            record["sectionVocabulary"] = SHA256_ZERO;
          }),
        );
      },
      refusal: `ldraw:3001's connectors record was inferred with section vocabulary ${SHA256_ZERO}, not the manifest's`,
    },
    {
      file: "a connectivity record that names a section vocabulary",
      edit: (bundle: CompiledBundle) => {
        withCompiler(bundle);
        Object.assign(bundle.connectivityRecord, { sectionVocabulary: SHA256_ZERO });
      },
      refusal:
        "ldraw:3001's connectivity record names a section vocabulary, but tier 1 is not inferred",
    },
    {
      file: "a connectors index that names no section vocabulary",
      edit: (bundle: CompiledBundle) => {
        withCompiler(bundle);
        bundle.afterAttach.push((directory) =>
          editJson(join(directory, "connector-index.json"), (index) => {
            delete index["sectionVocabulary"];
          }),
        );
      },
      refusal:
        "the connectors index was inferred with section vocabulary (none), not the manifest's",
    },
    {
      file: "a section vocabulary whose bytes are not the ones the manifest's SHA-256 names",
      edit: (bundle: CompiledBundle) => {
        withCompiler(bundle);
        bundle.afterAttach.push((directory) =>
          editJson(join(directory, SECTION_VOCABULARY_FILE), () => undefined),
        );
      },
      refusal: "but the manifest references",
    },
  ])("refuses $file", async ({ edit, refusal }) => {
    await expect(publish(edit)).rejects.toThrow(refusal);
  });

  it.each([
    {
      file: "the manifest",
      edit: ({ manifest }: CompiledBundle) => {
        Object.assign(manifest.models[0] ?? {}, { vehicleCount: 0 });
      },
      refusal: "manifest.json: no schema declares $.models[].vehicleCount",
    },
    {
      file: "a GLB's JSON chunk",
      edit: ({ gltf }: CompiledBundle) => {
        Object.assign(gltf.extras.ldraw, { authorEmail: "" });
      },
      refusal: "stud.glb: no schema declares $.extras.ldraw.authorEmail",
    },
    {
      file: "a model file",
      edit: ({ model }: CompiledBundle) => {
        Object.assign(model.instances, { scale: [] });
      },
      refusal: "model-scene.json: no schema declares $.instances.scale",
    },
    {
      file: "the crosswalk",
      edit: ({ crosswalk }: CompiledBundle) => {
        Object.assign(crosswalk.parts["ldraw:3001"] ?? {}, { popularity: 9 });
      },
      refusal: "crosswalk.json: no schema declares $.parts.ldraw:3001.popularity",
    },
  ])("refuses an undeclared key nested in $file", async ({ edit, refusal }) => {
    await expect(publish(edit)).rejects.toThrow(refusal);
  });

  it("publishes each thumbnail in thumb/ under its content address", async () => {
    const { directory, published } = await publish(withThumbnail(THUMBNAIL_PNG));
    expect(published.files).toBe(14);
    const manifest = JSON.parse(await readFile(join(directory, MANIFEST_FILE), "utf8"));
    const [thumbnail] = manifest.thumbnails;
    expect(thumbnail.item).toBe("ldraw:3811@2");
    expect(thumbnail.file).toMatch(/^thumb\/ldraw-3811-2\.[0-9a-f]{16}\.png$/u);
    expect(await readFile(join(directory, thumbnail.file))).toEqual(THUMBNAIL_PNG);
  });

  it("publishes each model's plan glyph under its content address, which the manifest names", async () => {
    const { directory, published } = await publish(withModelGlyph(emptyGlyph()));
    expect(published.files).toBe(14);
    const manifest = JSON.parse(await readFile(join(directory, MANIFEST_FILE), "utf8"));
    const [model] = manifest.models;
    expect(model.glyph.file).toMatch(/^model-scene\.[0-9a-f]{16}\.glyph$/u);
    expect(await readFile(join(directory, model.glyph.file))).toEqual(emptyGlyph());
  });

  it("publishes the library part index under its content address", async () => {
    const { directory, published } = await publish(withLibraryParts([4, 1]));
    expect(published.files).toBe(14);
    const manifest = JSON.parse(await readFile(join(directory, MANIFEST_FILE), "utf8"));
    expect(manifest.libraryParts.file).toMatch(/^library-parts\.[0-9a-f]{16}\.json$/u);
    const index = JSON.parse(await readFile(join(directory, manifest.libraryParts.file), "utf8"));
    expect(index.parts.colors).toEqual([4, 1]);
  });

  it.each([
    {
      file: "a library part index whose colours disagree with its colour counts",
      edit: withLibraryParts([4]),
      refusal: "library part columns are inconsistent",
    },
    {
      file: "an OMR set index whose model names a set it doesn't list",
      edit: withOmrSets(1),
      refusal: "OMR set columns are inconsistent",
    },
    {
      file: "a thumbnail of the wrong size",
      edit: withThumbnail(HALF_SIZE_PNG),
      refusal: `thumb/ldraw-3811-2.png is 56×56, not ${THUMBNAIL_PX}×${THUMBNAIL_PX}`,
    },
    {
      file: "a thumbnail that is not a PNG",
      edit: withThumbnail(Buffer.from("not an image, just some text bytes")),
      refusal: "thumb/ldraw-3811-2.png is not a PNG file",
    },
    {
      file: "a plan glyph cut short",
      edit: withModelGlyph(emptyGlyph().subarray(0, EMPTY_GLYPH_BYTES - 1)),
      refusal: `${MODEL_GLYPH}: $: the plan glyph ends early`,
    },
    {
      file: "an unreferenced file in a subdirectory",
      edit: ({ files }: CompiledBundle) => {
        files.set("thumb/stray.png", THUMBNAIL_PNG);
      },
      refusal: "has files the manifest does not reference: thumb/stray.png",
    },
  ])("refuses $file", async ({ edit, refusal }) => {
    await expect(publish(edit)).rejects.toThrow(refusal);
  });
});
