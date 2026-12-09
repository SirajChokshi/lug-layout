import { partConnectors, type PartConnectors } from "@brr/catalog/connector-records";
import {
  ConnectorTable,
  SnapShapes,
  STAGED_FACE_WORDS,
  STAGED_SECTION_FLOATS,
  STAGED_SHAPE_WORDS,
  stageFaces,
  stageShapes,
  stagedFaceCount,
  stagedShapeCounts,
  stagedShapeWords,
  type FaceColumns,
  type KernelShapes,
} from "@brr/domain";
import { ConnectorIndexFile, ConnectorRecordFile } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { spawnSync } from "node:child_process";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import * as v from "valibot";
import { BUNDLE_DATA_DIRECTORIES, BUNDLE_DATA_FILES } from "./bundle-data.ts";

const toolRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = join(toolRoot, "..", "..");
const bundleRoot = join(toolRoot, "dist", "bundle", "standard");
const outRoot = join(repoRoot, ".cache", "part-faces");
const nativeOut = join(outRoot, "native.json");
const CUSTOM_MODELS = [
  "packages/import/test-data/terrain-module.ldr",
  "packages/import/test-data/my-container-and-tank-wagons.ldr",
  "packages/import/test-data/my-wagon-in-a-crane-yard.ldr",
  "packages/import/test-data/technic-bricks-and-loose-pins.ldr",
] as const;
const PACKAGES = ["connectivity", "connectors"] as const;
const MISMATCHES_SHOWN = 10;
const ORIGIN_INTS = 3;
const X = 0;
const Z = 2;

type Package = (typeof PACKAGES)[number];

const Whole = v.pipe(v.number(), v.integer());
const Face = v.tuple([
  Whole,
  Whole,
  Whole,
  v.tuple([Whole, Whole, Whole]),
  Whole,
  v.boolean(),
  v.string(),
  v.array(v.tuple([Whole, v.number(), v.number()])),
]);
type Face = v.InferOutput<typeof Face>;
const NativeRecords = v.object({
  records: v.array(
    v.object({
      part: v.string(),
      origin: v.picklist(["bundle", "model"]),
      package: v.picklist(PACKAGES),
      record: v.unknown(),
      faces: v.array(Face),
    }),
  ),
});
type NativeRecord = v.InferOutput<typeof NativeRecords>["records"][number];

type Swap = (columns: PartConnectors) => PartConnectors;

const CONTROLS: ReadonlyArray<readonly [string, Swap]> = [
  [
    "origin x and z swapped",
    (columns) => {
      const origin = Int32Array.from(columns.origin);
      for (let i = 0; i < columns.count; i++) {
        const at = i * ORIGIN_INTS;
        origin[at + X] = columns.origin[at + Z] ?? 0;
        origin[at + Z] = columns.origin[at + X] ?? 0;
      }
      return { ...columns, origin };
    },
  ],
  [
    "caps and slide swapped",
    (columns) => ({ ...columns, caps: columns.slide, slide: columns.caps }),
  ],
];

function runNative(): void {
  const args = [
    "run",
    "--release",
    "--quiet",
    "-p",
    "brick-compile-cli",
    "--bin",
    "part-faces",
    "--",
    "--ldraw",
    join(repoRoot, ".cache", "ldraw"),
    "--shadow",
    join(repoRoot, ".cache", "ldcad-shadow-bundle"),
    "--patches",
    join(repoRoot, BUNDLE_DATA_DIRECTORIES.shadowPatches),
    "--primitives",
    join(repoRoot, BUNDLE_DATA_FILES.primitiveConnectors),
    "--inferred",
    join(repoRoot, BUNDLE_DATA_FILES.inferredConnectors),
    "--vocabulary",
    join(repoRoot, BUNDLE_DATA_FILES.sectionVocabulary),
    "--bundle",
    bundleRoot,
    ...CUSTOM_MODELS.flatMap((model) => ["--model", join(repoRoot, model)]),
    "--out",
    nativeOut,
  ];
  const result = spawnSync("cargo", args, { cwd: repoRoot, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`cargo ${args.join(" ")} exited with ${result.status}`);
}

async function json(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

async function bundleRecords(): Promise<Map<string, ConnectorRecordFile>> {
  const manifest = await json(join(bundleRoot, "manifest.json"));
  const records = new Map<string, ConnectorRecordFile>();
  for (const name of PACKAGES) {
    const indexFile = (manifest as Record<Package, { file: string }>)[name].file;
    const index = decodedOrThrow(
      decode(ConnectorIndexFile, await json(join(bundleRoot, indexFile))),
      indexFile,
    );
    const directory = dirname(join(bundleRoot, indexFile));
    for (const [part, entry] of Object.entries(index.parts)) {
      if (entry === null || !part.startsWith("ldraw:")) continue;
      const path = join(directory, entry.file);
      records.set(
        `${part} ${name}`,
        decodedOrThrow(decode(ConnectorRecordFile, await json(path)), path),
      );
    }
  }
  return records;
}

interface StagedShape {
  readonly caps: number;
  readonly slide: boolean;
  readonly group: string;
  readonly sections: Array<[number, number, number]>;
}

function stagedShapeTable(shapes: KernelShapes): StagedShape[] {
  const counts = stagedShapeCounts(shapes, 0);
  const words = new Uint32Array(stagedShapeWords(counts));
  const floats = new Float64Array(counts.sections * STAGED_SECTION_FLOATS);
  stageShapes(shapes, 0, counts, words, 0, floats, 0);
  const table: StagedShape[] = [];
  let code = counts.shapes * STAGED_SHAPE_WORDS;
  let unit = code + counts.sections;
  let float = 0;
  for (let s = 0; s < counts.shapes; s++) {
    const head = s * STAGED_SHAPE_WORDS;
    const sectionCount = words[head + 2] ?? 0;
    const groupUnits = words[head + 3] ?? 0;
    const group = String.fromCharCode(...words.subarray(unit, unit + groupUnits));
    unit += groupUnits;
    const sections: Array<[number, number, number]> = [];
    for (let k = 0; k < sectionCount; k++) {
      sections.push([words[code++] ?? 0, floats[float++] ?? 0, floats[float++] ?? 0]);
    }
    table.push({ caps: words[head] ?? 0, slide: words[head + 1] === 1, group, sections });
  }
  return table;
}

function stagedFaces(faces: FaceColumns, shapes: KernelShapes): Face[] {
  const table = stagedShapeTable(shapes);
  const words = new Uint32Array(stagedFaceCount(faces) * STAGED_FACE_WORDS);
  stageFaces(faces, words, 0);
  const staged: Face[] = [];
  for (let at = 0; at < words.length; at += STAGED_FACE_WORDS) {
    const named = words[at + 1] ?? 0;
    const shape = table[named];
    if (shape === undefined) {
      throw new Error(`a staged face names snap shape ${named}, past the ${table.length} staged`);
    }
    staged.push([
      words[at] ?? 0,
      words[at + 2] ?? 0,
      words[at + 3] ?? 0,
      [(words[at + 4] ?? 0) | 0, (words[at + 5] ?? 0) | 0, (words[at + 6] ?? 0) | 0],
      shape.caps,
      shape.slide,
      shape.group,
      shape.sections,
    ]);
  }
  return staged;
}

function typescriptFaces(record: ConnectorRecordFile, swap: Swap | null): Face[] {
  const shapes = new SnapShapes();
  const columns = partConnectors([record]);
  const table = ConnectorTable.fromColumns(swap ? swap(columns) : columns, shapes, record.part);
  return stagedFaces(table, shapes);
}

function firstDifference(a: ReadonlyArray<Face>, b: ReadonlyArray<Face>): number {
  const length = Math.max(a.length, b.length);
  for (let k = 0; k < length; k++) if (!isDeepStrictEqual(a[k], b[k])) return k;
  return -1;
}

interface Compared {
  readonly key: string;
  readonly record: ConnectorRecordFile;
  readonly native: ReadonlyArray<Face>;
}

function mismatches(compared: ReadonlyArray<Compared>, swap: Swap | null): string[] {
  const found: string[] = [];
  for (const { key, record, native } of compared) {
    const ours = typescriptFaces(record, swap);
    const at = firstDifference(ours, native);
    if (at >= 0) {
      found.push(
        `${key}: face ${at} is ${JSON.stringify(ours[at])} from ConnectorTable, ${JSON.stringify(native[at])} from record_faces`,
      );
    }
  }
  return found;
}

function comparedRecords(
  native: ReadonlyArray<NativeRecord>,
  bundle: ReadonlyMap<string, ConnectorRecordFile>,
): { compared: Compared[]; unmatched: string[] } {
  const compared: Compared[] = [];
  const seen = new Set<string>();
  const unmatched: string[] = [];
  for (const line of native) {
    const key = `${line.part} ${line.package}`;
    if (line.origin === "bundle") {
      const record = bundle.get(key);
      if (record === undefined) {
        unmatched.push(`${key}: Rust extracts a record the bundle doesn't ship`);
        continue;
      }
      seen.add(key);
      compared.push({ key: `${key} (bundle)`, record, native: line.faces });
    } else {
      const record = decodedOrThrow(decode(ConnectorRecordFile, line.record), key);
      compared.push({ key: `${key} (custom model)`, record, native: line.faces });
    }
  }
  for (const key of bundle.keys()) {
    if (!seen.has(key)) unmatched.push(`${key}: the bundle ships a record Rust doesn't extract`);
  }
  return { compared, unmatched };
}

async function main(): Promise<void> {
  await mkdir(outRoot, { recursive: true });
  runNative();
  const native = decodedOrThrow(decode(NativeRecords, await json(nativeOut)), nativeOut).records;
  const { compared, unmatched } = comparedRecords(native, await bundleRecords());
  const failures = [...unmatched, ...mismatches(compared, null)];
  const bundled = compared.filter(({ key }) => key.endsWith("(bundle)")).length;
  const faces = compared.reduce((total, { native: own }) => total + own.length, 0);
  process.stdout.write(
    `part faces: ${compared.length} records, ${faces} faces (${bundled} records from the bundle, ${compared.length - bundled} from ${CUSTOM_MODELS.length} custom models), ${failures.length} differ\n`,
  );
  for (const [name, swap] of CONTROLS) {
    const caught = mismatches(compared, swap).length;
    process.stdout.write(`  control, ${name}: ${caught} of ${compared.length} records differ\n`);
    if (caught === 0) failures.push(`the parity check can't see ${name}`);
  }
  for (const failure of failures.slice(0, MISMATCHES_SHOWN)) process.stderr.write(`  ${failure}\n`);
  if (failures.length > 0) process.exitCode = 1;
}

await main();
