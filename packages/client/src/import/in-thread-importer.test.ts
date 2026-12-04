import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IPartBundleLoader } from "@brr/catalog";
import { LibraryConnectorStore, NO_BYTE_CACHE, type PartConnectorSource } from "@brr/import";
import { Container } from "inversify";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";
import {
  declareOutsideParts,
  extractLibraryArchive,
  InThreadModelImporter,
  servedConnectors,
} from "./in-thread-importer.test-support.ts";

const STALE_RECORD = "computed from another LDraw library";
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

it("imports a user's file of parts the bundle lists with their connectors, parts declared outside the bundle by a test or a shared helper with their records from the pinned library connector index, served whether the pinned test library holds them or not, and a file naming a custom part it doesn't carry", async () => {
  const importer = new InThreadModelImporter(loader, servedConnectors(loader));
  const declaring = importer.declaringOutsideParts([
    { file: "my-frictionless-pin.ldr", part: "ldraw:3673" },
    { file: "my-panel.ldr", part: "ldraw:30007" },
  ]);

  const listed = await importer.importText("my-pin.ldr", usersFile("my-pin.ldr", "2780"));
  const shared = declareOutsideParts("my-shared-frictionless-pin.ldr", ["ldraw:3673"]);
  const declared = await Promise.all([
    declaring.importText("my-frictionless-pin.ldr", usersFile("my-frictionless-pin.ldr", "3673")),
    declaring.importText("my-panel.ldr", usersFile("my-panel.ldr", "30007")),
    importer.importText(shared, usersFile(shared, "3673")),
  ]);
  const missingCustom = await importer.importText(
    "my-signal-box.ldr",
    usersFile("my-signal-box.ldr", "my-own-window"),
  );

  expect(listed.partIds).toEqual(["ldraw:2780"]);
  expect(listed.connectors[0]?.count).toBeGreaterThan(0);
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
  expect(missingCustom.report.parts.map((part) => part.kind)).toEqual(["notInLibrary"]);
}, 120_000);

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
  120_000,
);

it("leaves no staging directory behind when the pinned library archive can't be extracted", async () => {
  const directory = await mkdtemp(join(tmpdir(), "brr-library-archive-test-"));

  const extraction = extractLibraryArchive(
    join(directory, "missing.tar.gz"),
    "ldraw-parts/ldraw",
    join(directory, "library"),
  );
  await expect(extraction).rejects.toThrow(/Command failed: tar/u);
  const left = await readdir(directory);
  await rm(directory, { recursive: true, force: true });

  expect(left).toEqual([]);
});
