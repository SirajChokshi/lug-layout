import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import { partConnectors } from "@brr/catalog/connector-records";
import {
  AXIS_FREE,
  ConnectorTable,
  ModelConnectors,
  SnapMating,
  SnapShapes,
  connectorWords,
  type FaceColumns,
  type LayoutKernel,
} from "@brr/domain";
import {
  ConnectorIndexFile,
  ConnectorRecordFile,
  LibraryConnectorsIndex,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import {
  declareOutsideParts,
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const standardRoot = new URL("standard/", bundleRoot);
const libraryRoot = new URL(
  "../../../../tools/asset-pipeline/dist/library-connectors/",
  import.meta.url,
);
const customRoot = new URL("../../../import/test-data/", import.meta.url);
const CUSTOM_FILES: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
  ["technic-bricks-and-loose-pins.ldr", ["ldraw:3673"]],
  ["terrain-module.ldr", []],
  ["my-container-and-tank-wagons.ldr", ["ldraw:3048a"]],
  ["my-wagon-in-a-crane-yard.ldr", []],
];
const PACKAGES = ["connectivity", "connectors"] as const;
const HEADER_WORDS = 4;
const FIRST_FACE_X = HEADER_WORDS + 3;
const ORIGIN = { x: 0, z: 0, yPlates: 0, rot: 0 };

class BundleFiles implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

async function json(url: URL): Promise<unknown> {
  return JSON.parse(await readFile(url, "utf8"));
}

async function recordsUnder(
  root: URL,
  indexFiles: ReadonlyArray<string>,
): Promise<Map<string, ConnectorRecordFile[]>> {
  const byPart = new Map<string, ConnectorRecordFile[]>();
  for (const indexFile of indexFiles) {
    const indexUrl = new URL(indexFile, root);
    const index = decodedOrThrow(decode(ConnectorIndexFile, await json(indexUrl)), indexFile);
    for (const [part, entry] of Object.entries(index.parts)) {
      if (entry === null) continue;
      const url = new URL(entry.file, indexUrl);
      const record = decodedOrThrow(decode(ConnectorRecordFile, await json(url)), entry.file);
      byPart.set(part, [...(byPart.get(part) ?? []), record]);
    }
  }
  return byPart;
}

async function bundleRecords(): Promise<Map<string, ConnectorRecordFile[]>> {
  const manifest = (await json(new URL("manifest.json", standardRoot))) as Record<
    (typeof PACKAGES)[number],
    { file: string }
  >;
  return recordsUnder(
    standardRoot,
    PACKAGES.map((name) => manifest[name].file),
  );
}

async function libraryRecords(): Promise<Map<string, ConnectorRecordFile[]>> {
  const index = decodedOrThrow(
    decode(LibraryConnectorsIndex, await json(new URL("library-connectors.json", libraryRoot))),
    "library-connectors.json",
  );
  return recordsUnder(libraryRoot, [index.connectivity.file, index.connectors.file]);
}

function tables(
  byPart: ReadonlyMap<string, ReadonlyArray<ConnectorRecordFile>>,
  shapes: SnapShapes,
): FaceColumns[] {
  return [...byPart].map(([part, records]) =>
    ConnectorTable.fromColumns(partConnectors([...records]), shapes, part),
  );
}

async function customModels(shapes: SnapShapes): Promise<FaceColumns[]> {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleFiles());
  const loader = container.get(PART_BUNDLE_LOADER);
  const importer = new InThreadModelImporter(loader, servedConnectors(loader));
  const mating = new SnapMating(shapes);
  const models: FaceColumns[] = [];
  for (const [file, outside] of CUSTOM_FILES) {
    declareOutsideParts(file, outside);
    const imported = await importer.importText(
      file,
      await readFile(new URL(file, customRoot), "utf8"),
    );
    models.push(
      ModelConnectors.fromParts(
        imported.partIds.map((part, index) => {
          const connectors = imported.connectors[index];
          return connectors ? ConnectorTable.fromColumns(connectors, shapes, part) : null;
        }),
        {
          count: imported.instanceCount,
          partIndex: imported.partIndex,
          matrices: imported.partTransforms,
        },
        mating,
      ),
    );
  }
  return models;
}

interface Compared {
  parts: number;
  faces: number;
  differing: string[];
  controls: number;
  controlsCaught: number;
}

function compare(
  layout: LayoutKernel,
  shapes: SnapShapes,
  inputs: ReadonlyArray<readonly [string, FaceColumns]>,
  key: { next: number },
): Compared {
  const compared: Compared = { parts: 0, faces: 0, differing: [], controls: 0, controlsCaught: 0 };
  for (const [name, faces] of inputs) {
    const part = key.next++;
    const placement = key.next++;
    const loaded = layout.partLoad(part, faces, shapes);
    if (loaded.kind !== "loaded") {
      compared.differing.push(`${name}: the staged faces answered ${loaded.kind}`);
      continue;
    }
    expect(layout.placePart(placement, part, ORIGIN)).toBe("placed");
    const words = connectorWords(faces, shapes);
    const again = layout.partWords(part, words);
    compared.parts++;
    compared.faces += loaded.faces;
    if (again.kind !== "loaded" || again.faces !== loaded.faces) {
      compared.differing.push(`${name}: the words answered ${JSON.stringify(again)}`);
    }
    if (loaded.faces > 0) {
      const nudged = Uint32Array.from(words);
      nudged[FIRST_FACE_X] = ((nudged[FIRST_FACE_X] ?? 0) + 1) >>> 0;
      compared.controls++;
      if (layout.partWords(part, nudged).kind === "placed") compared.controlsCaught++;
    }
    layout.unplacePart(placement);
    layout.partUnload(part);
  }
  return compared;
}

function named(prefix: string, columns: ReadonlyArray<FaceColumns>, names: ReadonlyArray<string>) {
  return columns.map((faces, k) => [`${prefix} ${names[k] ?? k}`, faces] as const);
}

function withOrigin(faces: FaceColumns): number {
  let count = 0;
  for (let i = 0; i < faces.count; i++) if ((faces.axis[i] ?? AXIS_FREE) !== AXIS_FREE) count++;
  return count;
}

it("the module holds the same faces from the client's staged faces and shapes as from the TypeScript connector words, for every bundle record, every pinned library record and my own files", async () => {
  const layout = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
  const shapes = new SnapShapes();
  const bundle = await bundleRecords();
  const library = await libraryRecords();
  const custom = await customModels(shapes);
  const key = { next: 1 };
  const results = {
    bundle: compare(
      layout,
      shapes,
      named("bundle", tables(bundle, shapes), [...bundle.keys()]),
      key,
    ),
    library: compare(
      layout,
      shapes,
      named("library", tables(library, shapes), [...library.keys()]),
      key,
    ),
    custom: compare(
      layout,
      shapes,
      named(
        "custom",
        custom,
        CUSTOM_FILES.map(([file]) => file),
      ),
      key,
    ),
  };
  const summary = Object.entries(results).map(
    ([source, { parts, faces, differing, controls, controlsCaught }]) =>
      `${source}: ${parts} parts, ${faces} faces, ${differing.length} differing, ${controlsCaught} of ${controls} nudged origins caught`,
  );
  process.stdout.write(
    `part faces equivalence, ${shapes.count} snap shapes\n${summary.join("\n")}\n`,
  );

  for (const { parts, differing, controls, controlsCaught } of Object.values(results)) {
    expect({ differing, everyControlCaught: controlsCaught === controls, any: parts > 0 }).toEqual({
      differing: [],
      everyControlCaught: true,
      any: true,
    });
  }
  expect(custom.every((model) => withOrigin(model) > 0)).toBe(true);
}, 600_000);
