import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import type { BlueBrickLayoutRequest, ImportResult } from "@brr/import";
import { SCENE_BACKEND } from "@brr/render";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";
import { RecordingBackend } from "../plan/plan-sync.test-support.ts";
import { IMPORT_WORKER_POOL, MODEL_IMPORTER } from "../tokens.ts";
import type { IImportWorkerPool, ImportRun } from "./import-worker-pool.ts";

const blueBrickFixtures = new URL("../../../test-fixtures/bluebrick/", import.meta.url);
const BUNDLE_BASE_URL = "https://bundle.test/";

class LayoutRequests extends Error {}

function unused(): never {
  throw new Error("this test asks the worker only for a BlueBrick layout");
}

function recordingPool(asked: Array<Omit<BlueBrickLayoutRequest, "kind">>): IImportWorkerPool {
  return {
    run: unused,
    rollingDiagnostics: unused,
    layoutParts: unused,
    assemblePartFiles: unused,
    layoutFrames: unused,
    studioSource: unused,
    blueBrickLayout: (request) => {
      asked.push(request);
      return Promise.reject(new LayoutRequests("recorded"));
    },
    blueBrickParts: unused,
    writeLayout: unused,
    thumbnail: unused,
    modelTable: unused,
    warmCompiler: unused,
    compilerIdentity: unused,
    openRecords: unused,
    prefetchRecords: unused,
    cancelImports: unused,
  };
}

it("asks the import worker to lay out a BlueBrick map against the bundle's pinned library listing", async () => {
  const asked: Array<Omit<BlueBrickLayoutRequest, "kind">> = [];
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: BUNDLE_BASE_URL, disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(new RecordingBackend());
  container.rebind(IMPORT_WORKER_POOL).toConstantValue(recordingPool(asked));
  const context = await container.get(PART_BUNDLE_LOADER).importContext("standard");
  const bytes = new Uint8Array(await readFile(new URL("club-town.bbm", blueBrickFixtures)));

  await expect(container.get(MODEL_IMPORTER).blueBrickLayout(bytes)).rejects.toThrow(
    LayoutRequests,
  );

  expect(context.libraryFiles).not.toBeNull();
  expect(asked.map(({ libraryFiles }) => libraryFiles)).toEqual([
    { url: BUNDLE_BASE_URL, pin: context.libraryFiles },
  ]);
});

it("sends the import worker the bundle's cavity and axle probes with a user's model", async () => {
  const asked: Array<ImportRun> = [];
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: BUNDLE_BASE_URL, disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(new RecordingBackend());
  container.rebind(IMPORT_WORKER_POOL).toConstantValue({
    ...recordingPool([]),
    run: (request) => {
      asked.push(request);
      return Promise.reject(new Error("recorded import"));
    },
  });
  const configured = JSON.parse(
    await readFile(
      new URL("../../../../tools/asset-pipeline/inferred-connectors.json", import.meta.url),
      "utf8",
    ),
  ) as { readonly cavityProbe: string; readonly axleProbe: string };

  await expect(
    container
      .get(MODEL_IMPORTER)
      .importText("my-model.ldr", "0 My model\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n"),
  ).rejects.toThrow("recorded import");

  expect(
    asked.map(({ input }) => ({
      cavityProbe: input.job.cavityProbe,
      axleProbe: input.job.axleProbe,
    })),
  ).toEqual([{ cavityProbe: configured.cavityProbe, axleProbe: configured.axleProbe }]);
});

it("sends as many models at once as the worker pool has lanes, each with its saved hash", async () => {
  const asked: Array<ImportRun> = [];
  const answers: Array<() => void> = [];
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: BUNDLE_BASE_URL, disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(new RecordingBackend());
  container.rebind(IMPORT_WORKER_POOL).toConstantValue({
    ...recordingPool([]),
    importLanes: () => 2,
    run: (request) => {
      asked.push(request);
      return new Promise<ImportResult>((resolve) =>
        answers.push(() => resolve({} as ImportResult)),
      );
    },
  });
  const importer = container.get(MODEL_IMPORTER);
  const hashes = ["a", "b", "c"].map((letter) => letter.repeat(64));
  const imports = hashes.map((hash, index) =>
    importer.importText(
      `my-model-${index}.ldr`,
      "0 My model\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n",
      "standard",
      undefined,
      undefined,
      undefined,
      hash,
    ),
  );
  await expect.poll(() => asked.length).toBe(2);
  await new Promise((resolve) => setImmediate(resolve));
  expect(asked).toHaveLength(2);
  answers.shift()?.();
  await expect.poll(() => asked.length).toBe(3);
  for (const answer of answers) answer();
  await Promise.all(imports);
  expect(
    asked.map(({ input }) => (input.kind === "ldraw" ? input.job.sourceSha256 : null)),
  ).toEqual(hashes);
});
