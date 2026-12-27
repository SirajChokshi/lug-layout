import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IPartBundleLoader } from "@brr/catalog";
import { ConnectorTable, ModelConnectors } from "@brr/domain";
import {
  LibraryConnectorStore,
  NO_BYTE_CACHE,
  type ImportResult,
  type PartConnectorSource,
} from "@brr/import";
import { Container } from "inversify";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { beforeAll, expect, it, onTestFinished } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { SNAP_SHAPES } from "../tokens.ts";
import { layoutKernelForTests } from "../layout/layout-module.test-support.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";
import {
  declareOutsideParts,
  InThreadModelImporter,
  servedConnectors,
  wholeLibraryImporter,
} from "./in-thread-importer.test-support.ts";
import { ldrawText } from "../catalog/recorded-corrections.ts";
import { extractLibraryArchive } from "./ldraw-library-archive.test-support.ts";

const STALE_RECORD = "computed from another LDraw library";
const runFile = promisify(execFile);
const pinnedRecordsRoot = new URL(
  "../../../../tools/asset-pipeline/dist/library-connectors/",
  import.meta.url,
);
const PINNED_RECORDS_URL = "https://pinned-records.test/";
const refusing: PartConnectorSource = {
  read: async () => ({ kind: "refused", reason: STALE_RECORD }),
};

let loader: IPartBundleLoader;

beforeAll(() => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  loader = container.get(PART_BUNDLE_LOADER);
});

async function pinnedRecord(partId: string) {
  const context = await loader.importContext("standard");
  if (context.libraryConnectors === null)
    throw new Error("the bundle pins no library connector records");
  const store = new LibraryConnectorStore(
    PINNED_RECORDS_URL,
    context.libraryConnectors,
    async (url) =>
      new Response(
        await readFile(new URL(url.slice(PINNED_RECORDS_URL.length), pinnedRecordsRoot)),
      ),
    NO_BYTE_CACHE,
  );
  const loaded = await store
    .source({ source: context.source, sectionVocabulary: context.sectionVocabulary.sha256 })
    .read(partId);
  return loaded.kind === "loaded" ? loaded.connectors : loaded;
}

function usersFile(name: string, part: string): string {
  return [
    `0 ${name}`,
    `0 Name: ${name}`,
    "0 Author: lug-layout tests",
    `1 0 0 0 0 1 0 0 0 1 0 0 0 1 ${part}.dat`,
    "",
  ].join("\n");
}

it("imports a user's file of parts the bundle lists with their connectors, and leaves alone a file naming a custom part it doesn't carry", async () => {
  const importer = new InThreadModelImporter(loader, servedConnectors(loader));

  const listed = await importer.importText("my-pin.ldr", usersFile("my-pin.ldr", "2780"));
  const missingCustom = await importer.importText(
    "my-signal-box.ldr",
    usersFile("my-signal-box.ldr", "my-own-window"),
  );

  expect(listed.partIds).toEqual(["ldraw:2780"]);
  expect(listed.connectors[0]?.count).toBeGreaterThan(0);
  expect(missingCustom.report.parts.map((part) => part.kind)).toEqual(["notInLibrary"]);
});

it("gives parts declared outside the bundle, by the importer or by declareOutsideParts, their records from the pinned library connector index, served whether the pinned test library holds them or not", async () => {
  const importer = new InThreadModelImporter(loader, servedConnectors(loader));
  const declaring = importer.declaringOutsideParts([
    { file: "my-frictionless-pin.ldr", part: "ldraw:3673" },
    { file: "my-panel.ldr", part: "ldraw:30007" },
  ]);
  const shared = declareOutsideParts("my-shared-frictionless-pin.ldr", ["ldraw:3673"]);

  const declared = (
    await Promise.allSettled([
      declaring.importText("my-frictionless-pin.ldr", usersFile("my-frictionless-pin.ldr", "3673")),
      declaring.importText("my-panel.ldr", usersFile("my-panel.ldr", "30007")),
      importer.importText(shared, usersFile(shared, "3673")),
    ])
  ).map((outcome) => {
    if (outcome.status === "rejected") throw outcome.reason;
    return outcome.value;
  });

  expect(
    declared.map(({ partIds, connectors, report }) => ({
      parts: partIds,
      connectors,
      resolved: report.parts.map((part) => part.kind),
    })),
  ).toEqual([
    {
      parts: ["ldraw:3673"],
      connectors: [await pinnedRecord("ldraw:3673")],
      resolved: ["compiled"],
    },
    {
      parts: ["ldraw:30007"],
      connectors: [await pinnedRecord("ldraw:30007")],
      resolved: ["compiled"],
    },
    {
      parts: ["ldraw:3673"],
      connectors: [await pinnedRecord("ldraw:3673")],
      resolved: ["compiled"],
    },
  ]);
  expect(declared.every(({ connectors }) => (connectors[0]?.count ?? 0) > 0)).toBe(true);
});

it("keeps a declaration in the test that made it: the declarations of 3673 the test before made don't reach this one", async () => {
  const failures: string[] = [];
  const importer = new InThreadModelImporter(loader).recordingFailures((issues) =>
    failures.push(...issues),
  );
  const files = ["my-frictionless-pin.ldr", "my-shared-frictionless-pin.ldr"];

  const imports = await Promise.allSettled(
    files.map((file) => importer.importText(file, usersFile(file, "3673"))),
  );

  expect({ imports: imports.map(({ status }) => status), failures: failures.toSorted() }).toEqual({
    imports: ["rejected", "rejected"],
    failures: files.map((file) => `${file} uses ldraw:3673, which the part bundle doesn't list`),
  });
});

it.each([
  {
    using: "a part the bundle doesn't list",
    file: "my-frictionless-pin.ldr",
    part: "3673",
    connectors: (bundle: IPartBundleLoader) => servedConnectors(bundle),
    named: "my-frictionless-pin.ldr uses ldraw:3673, which the part bundle doesn't list",
  },
  {
    using: "a part whose connector record is refused",
    file: "my-pin.ldr",
    part: "2780",
    connectors: () => refusing,
    named: `my-pin.ldr uses ldraw:2780, whose connector record was refused: ${STALE_RECORD}`,
  },
  {
    using: "a part the app's library serves but the pinned test library leaves out",
    file: "my-baseplate.ldr",
    part: "79759",
    connectors: (bundle: IPartBundleLoader) => servedConnectors(bundle),
    named:
      "my-baseplate.ldr uses ldraw:79759, which the app's library serves but the pinned test library leaves out",
  },
])(
  "fails the running test on a user's file using $using, naming the file and the part, and refuses the import",
  async (refused) => {
    const failures: string[] = [];
    const importer = new InThreadModelImporter(
      loader,
      refused.connectors(loader),
    ).recordingFailures((issues) => failures.push(...issues));

    await expect(
      importer.importText(refused.file, usersFile(refused.file, refused.part)),
    ).rejects.toThrow(refused.named);
    expect(failures).toEqual([refused.named]);
  },
);

it("fails the running test when it declares an outside part its file never uses, naming the file and the part", async () => {
  const failures: string[] = [];
  const importer = new InThreadModelImporter(loader).recordingFailures((issues) =>
    failures.push(...issues),
  );
  const file = declareOutsideParts("my-pin.ldr", ["ldraw:3673"]);
  onTestFinished(() => {
    expect(failures).toEqual([
      "my-pin.ldr declares ldraw:3673, but no import of my-pin.ldr in this test uses it",
    ]);
  });

  await importer.importText(file, usersFile(file, "2780"));
});

it("fails the running test when it declares a part the part bundle lists, naming the file and the part", async () => {
  const failures: string[] = [];
  const importer = new InThreadModelImporter(loader).recordingFailures((issues) =>
    failures.push(...issues),
  );
  const file = declareOutsideParts("my-listed-pin.ldr", ["ldraw:2780"]);
  onTestFinished(() => {
    expect(failures).toEqual([
      "my-listed-pin.ldr declares ldraw:2780, which the part bundle lists",
    ]);
  });

  await importer.importText(file, usersFile(file, "2780"));
});

it("fails the running test on a declared part when the pinned LDraw library archive is missing, naming the archive and the command that restores it", async () => {
  const failures: string[] = [];
  const archive = join(tmpdir(), "brr-missing-ldraw-archive", "ldraw-parts.tar.gz");
  const importer = new InThreadModelImporter(loader)
    .readingLibraryArchive(async () => ({
      file: archive,
      root: "ldraw-parts/ldraw",
      sha256: "missing-archive",
    }))
    .recordingFailures((issues) => failures.push(...issues));
  const file = declareOutsideParts("my-panel.ldr", ["ldraw:30007"]);

  await expect(importer.importText(file, usersFile(file, "30007"))).rejects.toThrow(
    "the part library didn't answer for 30007.dat",
  );
  expect(failures).toEqual([
    `my-panel.ldr: the pinned LDraw library archive ${archive} is missing: run pnpm --filter @brr/asset-pipeline restore-ldraw`,
  ]);
});

it("fails the running test naming an import it started and never awaited", async () => {
  const failures: string[] = [];
  const importer = new InThreadModelImporter(loader).recordingFailures((issues) =>
    failures.push(...issues),
  );
  onTestFinished(() => {
    expect(failures).toEqual(["my-forgotten-pin.ldr was still importing when its test ended"]);
  });

  void importer.importText("my-forgotten-pin.ldr", usersFile("my-forgotten-pin.ldr", "2780"));
});

async function libraryArchive(directory: string, root: string): Promise<string> {
  const source = join(directory, "source");
  await mkdir(join(source, root, "parts"), { recursive: true });
  await mkdir(join(source, root, "p"), { recursive: true });
  await writeFile(join(source, root, "parts", "3001.dat"), "0 Brick  2 x  4\n");
  await writeFile(join(source, root, "p", "stud.dat"), "0 Stud\n");
  const archive = join(directory, "ldraw-parts.tar.gz");
  await runFile("tar", ["-czf", archive, "-C", source, root.split("/")[0] ?? root]);
  return archive;
}

it("extracts the pinned library archive into its pin's directory and removes the directories of other pins", async () => {
  const directory = await mkdtemp(join(tmpdir(), "brr-library-archive-test-"));
  const root = "ldraw-parts-test/ldraw";
  const archive = await libraryArchive(directory, root);
  const pins = join(directory, "test-ldraw-library");
  await mkdir(join(pins, "older-pin", "parts"), { recursive: true });

  await extractLibraryArchive(archive, root, join(pins, "pin"));
  const extracted = {
    pins: await readdir(pins),
    parts: await readdir(join(pins, "pin", "parts")),
    primitives: await readdir(join(pins, "pin", "p")),
  };
  await rm(directory, { recursive: true, force: true });

  expect(extracted).toEqual({ pins: ["pin"], parts: ["3001.dat"], primitives: ["stud.dat"] });
});

it("leaves no staging directory behind when the pinned library archive can't be extracted", async () => {
  const directory = await mkdtemp(join(tmpdir(), "brr-library-archive-test-"));
  const archive = join(directory, "broken.tar.gz");
  await writeFile(archive, "not a gzip archive");
  const pins = join(directory, "test-ldraw-library");

  const extraction = extractLibraryArchive(archive, "ldraw-parts/ldraw", join(pins, "pin"));
  await expect(extraction).rejects.toThrow(/Command failed: tar/u);
  const left = await readdir(pins);
  await rm(directory, { recursive: true, force: true });

  expect(left).toEqual([]);
});

const pinnedOmrRoot = new URL("../../../../.cache/omr/", import.meta.url);
const PINNED_TRAINS_WITH_ERRATA = [
  "10001-1",
  "10002-1",
  "10016-1",
  "10133-1",
  "10183-1_Flatcar-with-container",
  "10183-1_Modern-urban-electric-locomotive",
  "10183-1_Tram",
  "4543-1",
  "4547-1",
  "4558-1",
  "7730-1",
];
const LIBRARY_PART_LINE = /^\s*1(?:\s+\S+){13}\s+(?<file>\S.*?\.dat)\s*$/iu;
const IMPORT_TIMEOUT_MS = 120_000;

async function pinnedOmr(name: string): Promise<string> {
  return ldrawText(await readFile(new URL(`${name}.mpd`, pinnedOmrRoot)));
}

async function libraryImporterFor(file: string, text: string): Promise<InThreadModelImporter> {
  const bundled = new Set((await loader.importContext("standard")).partIds);
  const lines = text.split(/\r?\n/u);
  const inline = new Set(
    lines.flatMap((line) =>
      line.startsWith("0 FILE ") ? [line.slice("0 FILE ".length).trim().toLowerCase()] : [],
    ),
  );
  let inInlinePart = false;
  const parts = lines.flatMap((line) => {
    if (line.startsWith("0 FILE ")) inInlinePart = line.trim().toLowerCase().endsWith(".dat");
    const part = LIBRARY_PART_LINE.exec(line)?.groups?.["file"]?.toLowerCase();
    if (part === undefined || inInlinePart || inline.has(part)) return [];
    const id = `ldraw:${part.slice(0, -".dat".length).replaceAll("\\", "/")}`;
    return bundled.has(id) ? [] : [id];
  });
  return wholeLibraryImporter(loader, servedConnectors(loader)).declaringOutsideParts(
    [...new Set(parts)].map((part) => ({ file, part })),
  );
}

it.each(PINNED_TRAINS_WITH_ERRATA)(
  "reads the pinned %s file with its recorded errata, so its trains run on the rails",
  async (name) => {
    const file = `${name}.mpd`;
    const text = await pinnedOmr(name);
    const result = await (await libraryImporterFor(file, text)).importText(file, text);
    expect(result.report.omrErrata?.length ?? 0).toBeGreaterThan(0);
    expect(result.bake?.vehicleIssue).toBeNull();
    expect(result.bake?.vehicles.length ?? 0).toBeGreaterThan(0);
  },
  IMPORT_TIMEOUT_MS,
);

const MALE = 0;
const VERTICAL_AXES = new Set([2, 3]);

async function internalMates(result: ImportResult): Promise<ModelConnectors> {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  const shapes = container.get(SNAP_SHAPES);
  const tables = result.connectors.map((record, index) =>
    record === null
      ? null
      : ConnectorTable.fromColumns(record, shapes, result.partIds[index] ?? ""),
  );
  return ModelConnectors.fromParts(
    tables,
    {
      count: result.instanceCount,
      partIndex: result.partIndex,
      matrices: result.partTransforms,
      submodels: result.submodels,
    },
    { kernel: await layoutKernelForTests(), shapes },
  );
}

async function couplingsMatedInBeams(result: ImportResult): Promise<ReadonlyArray<boolean>> {
  const partOf = (instance: number) => result.partIds[result.partIndex[instance] ?? 0];
  const coupling = result.connectors[result.partIds.indexOf("ldraw:2920")];
  const beam = result.connectors[result.partIds.indexOf("ldraw:4022")];
  if (!coupling || !beam) throw new Error("the train has no coupling or buffer beam connectors");
  const pins = new Set(
    Array.from({ length: coupling.count }, (_, f) => f).filter(
      (f) => coupling.gender[f] === MALE && VERTICAL_AXES.has(coupling.axis[f] ?? -1),
    ),
  );
  const holes = new Set(
    Array.from({ length: beam.count }, (_, f) => f).filter(
      (f) => beam.slide[f] === 1 && VERTICAL_AXES.has(beam.axis[f] ?? -1),
    ),
  );
  const { mates } = await internalMates(result);
  const mated = new Set<number>();
  for (let k = 0; k < mates.count; k++) {
    const male = mates.maleInstance[k] ?? -1;
    const female = mates.femaleInstance[k] ?? -1;
    if (
      partOf(male) === "ldraw:2920" &&
      partOf(female) === "ldraw:4022" &&
      pins.has(mates.maleConnector[k] ?? -1) &&
      holes.has(mates.femaleConnector[k] ?? -1)
    ) {
      mated.add(male);
    }
  }
  return Array.from({ length: result.instanceCount }, (_, i) => i)
    .filter((i) => partOf(i) === "ldraw:2920")
    .map((i) => mated.has(i));
}

it.each(["10001-1", "4558-1"])(
  "mates every coupling pin of the pinned %s file with its buffer beam's hole",
  async (name) => {
    const file = `${name}.mpd`;
    const text = await pinnedOmr(name);
    const result = await (await libraryImporterFor(file, text)).importText(file, text);
    const seated = await couplingsMatedInBeams(result);
    expect(seated).toHaveLength(5);
    expect(seated).toEqual(seated.map(() => true));
  },
  IMPORT_TIMEOUT_MS,
);

function beamAndCoupling(couplingX: number): string {
  return [
    "0 A buffer beam and its coupling",
    "1 0 0 0 0 1 0 0 0 1 0 0 0 1 4022.dat",
    `1 0 ${couplingX} 16 -30 1 0 0 0 1 0 0 0 1 2920.dat`,
    "",
  ].join("\n");
}

it.each([
  ["seated", 0, true],
  ["1 LDU off", 1, false],
])(
  "reads a coupling %s against a buffer beam built from official parts as mated: %s",
  async (_name, couplingX, mated) => {
    const file = "my-beam-and-coupling.ldr";
    const text = beamAndCoupling(couplingX);
    const result = await (await libraryImporterFor(file, text)).importText(file, text);
    expect(result.report.omrErrata).toBeUndefined();
    expect(await couplingsMatedInBeams(result)).toEqual([mated]);
  },
  IMPORT_TIMEOUT_MS,
);

it(
  "leaves a builder's own edit of a pinned OMR file as its own file placed it",
  async () => {
    const file = "my-club-car.mpd";
    const edited = `0 My copy of the club car\r\n${await pinnedOmr("10002-1")}`;
    const result = await (await libraryImporterFor(file, edited)).importText(file, edited);
    expect(result.report.omrErrata).toBeUndefined();
    expect(result.bake?.vehicleIssue).not.toBeNull();
  },
  IMPORT_TIMEOUT_MS,
);

it.each([
  ["10002-1", (text: string) => `\uFEFF${text}`],
  ["4558-1", (text: string) => text.slice(1)],
])(
  "leaves a copy of %s that only adds or drops a byte-order mark as its own file",
  async (name, edit) => {
    const file = `my-${name}.mpd`;
    const text = edit(await pinnedOmr(name));
    const result = await (await libraryImporterFor(file, text)).importText(file, text);
    expect(result.report.omrErrata).toBeUndefined();
  },
  IMPORT_TIMEOUT_MS,
);
