import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { importTrackContext } from "@brr/catalog/import-track-context";
import { ConnectorRecords } from "@brr/catalog/connector-records";
import {
  BundleThenLibraryConnectors,
  LibraryBakeStore,
  LibraryConnectorStore,
  NO_BYTE_CACHE,
  type FetchFunction,
  type ImportJob,
  type IPartRecords,
  type PartConnectorSource,
} from "@brr/import";
import {
  BundleIndex,
  contentAddressedFile,
  CrosswalkFile,
  ElementExistence,
  ElementExistenceFile,
  PartTableFile,
  PinnedOmrErrataFile,
  CompilerFlexibleDonors,
  SectionVocabularyFile,
  type BundleColor,
  type ManifestPart,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type * as v from "valibot";
import { producedLdrawColors, type ProducedColorsOf } from "./produced-elements.ts";

const LOD = "standard";
const RECORDS_URL = "file:///library-bake/";
const LIBRARY_CONNECTORS_URL = "file:///library-connectors/";
const HTTP_NOT_FOUND = 404;

export interface Bundle {
  readonly directory: string;
  readonly version: string;
  readonly source: ImportJob["source"];
  readonly compiler: WebAssembly.Module;
  readonly connectors: PartConnectorSource;
  readonly libraryConnectors: LibraryConnectorStore | null;
  readonly parts: ReadonlyMap<string, ManifestPart>;
  readonly colors: ReadonlyArray<BundleColor>;
  readonly elements: ElementTables;
  readonly producedColors: ProducedColorsOf;
  readonly bricklinkParts: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly job: Omit<ImportJob, "fileName" | "text">;
  readonly records: IPartRecords | null;
  readonly recordsIndex: string | null;
}

interface ElementTables {
  readonly crosswalk: CrosswalkFile;
  readonly existence: ElementExistence;
}

async function elementTablesOf(
  directory: string,
  index: BundleIndex,
  crosswalk: CrosswalkFile,
): Promise<ElementTables> {
  const ref = index.elementExistence;
  if (ref === undefined) {
    throw new Error(`bundle ${index.bundleVersion} ships no element-existence table`);
  }
  const path = join(directory, ref.file);
  const bytes = await readFile(path);
  if (createHash("sha256").update(bytes).digest("hex") !== ref.sha256) {
    throw new Error(`${path} differs from the SHA-256 the manifest names`);
  }
  const file = decodedOrThrow(
    decode(ElementExistenceFile, JSON.parse(bytes.toString("utf8"))),
    path,
  );
  return { crosswalk, existence: new ElementExistence(file) };
}

function diskFetch(directory: string, base: string): FetchFunction {
  return async (url) => {
    const bytes = await readFile(join(directory, url.slice(base.length))).catch(() => null);
    return bytes === null ? new Response(null, { status: HTTP_NOT_FOUND }) : new Response(bytes);
  };
}

async function localRecords(
  directory: string,
  pin: { readonly file: string; readonly sha256: string } | undefined,
): Promise<IPartRecords | null> {
  if (pin === undefined) return null;
  const indexFile = join(directory, contentAddressedFile(pin.file, pin.sha256));
  const served = await readFile(indexFile).catch(() => null);
  if (served === null) {
    throw new Error(
      `the bundle pins precompiled records but ${indexFile} is missing: run pnpm --filter @brr/asset-pipeline library-bake first`,
    );
  }
  return new LibraryBakeStore(RECORDS_URL, pin, diskFetch(directory, RECORDS_URL), NO_BYTE_CACHE);
}

async function localLibraryConnectors(
  directory: string,
  pin: { readonly file: string; readonly sha256: string } | undefined,
): Promise<LibraryConnectorStore | null> {
  if (pin === undefined) return null;
  const indexFile = join(directory, contentAddressedFile(pin.file, pin.sha256));
  if ((await readFile(indexFile).catch(() => null)) === null) {
    throw new Error(
      `the bundle pins library connector records but ${indexFile} is missing: run pnpm --filter @brr/asset-pipeline library-connectors first`,
    );
  }
  return new LibraryConnectorStore(
    LIBRARY_CONNECTORS_URL,
    pin,
    diskFetch(directory, LIBRARY_CONNECTORS_URL),
    NO_BYTE_CACHE,
  );
}

async function decodedFile<TSchema extends v.GenericSchema>(
  schema: TSchema,
  path: string,
): Promise<v.InferOutput<TSchema>> {
  return decodedOrThrow(decode(schema, JSON.parse(await readFile(path, "utf8"))), path);
}

export async function openBundle(
  root: string,
  recordsRoot: string,
  libraryConnectorsRoot: string,
): Promise<Bundle> {
  const directory = join(root, LOD);
  const index = await decodedFile(BundleIndex, join(directory, "manifest.json"));
  if (!index.compiler) throw new Error(`bundle ${index.bundleVersion} ships no compiler`);
  const [table, crosswalk, wasm, vocabulary] = await Promise.all([
    decodedFile(PartTableFile, join(directory, index.partTable.file)),
    decodedFile(CrosswalkFile, join(directory, index.crosswalk.file)),
    engineModuleBytes("compiler"),
    decodedFile(SectionVocabularyFile, join(directory, index.compiler.sectionVocabulary.file)),
  ]);
  const donorPin = index.compiler.flexibleDonors;
  const flexibleDonors =
    donorPin === undefined
      ? null
      : await decodedFile(CompilerFlexibleDonors, join(directory, donorPin.file));
  const elements = await elementTablesOf(directory, index, crosswalk);
  const records = await localRecords(recordsRoot, index.compiler.libraryBake);
  const libraryConnectors = await localLibraryConnectors(
    libraryConnectorsRoot,
    index.compiler.libraryConnectors,
  );
  const bundleConnectors = new ConnectorRecords(
    async (path) => JSON.parse(await readFile(join(directory, path), "utf8")),
    { connectivity: index.connectivity.file, connectors: index.connectors.file },
    index.compiler.sectionVocabulary.sha256,
  );
  return {
    directory,
    records,
    libraryConnectors,
    recordsIndex: records === null ? null : (index.compiler.libraryBake?.sha256 ?? null),
    version: index.bundleVersion,
    source: index.source,
    compiler: await WebAssembly.compile(wasm),
    connectors:
      libraryConnectors === null
        ? bundleConnectors
        : new BundleThenLibraryConnectors(
            bundleConnectors,
            libraryConnectors.source({
              source: index.source,
              sectionVocabulary: index.compiler.sectionVocabulary.sha256,
            }),
          ),
    parts: new Map(table.parts.map((part) => [part.id, part])),
    colors: index.colors,
    elements,
    producedColors: producedLdrawColors(elements.crosswalk, elements.existence, index.colors),
    bricklinkParts: crosswalk.bricklinkParts,
    job: {
      lod: LOD,
      source: index.source,
      studPrimitives: index.studPrimitives.map((primitive) => primitive.name),
      unofficialAllowlist: index.compiler.unofficialAllowlist,
      primitives: index.compiler.primitives ?? null,
      sectionVocabulary: { sizes: vocabulary.sizes, lengths: vocabulary.lengths },
      flexibleDonors,
      cavityProbe: index.compiler.cavityProbe,
      ...(index.compiler.axleProbe !== undefined ? { axleProbe: index.compiler.axleProbe } : {}),
      bundlePartIds: table.parts.map((part) => part.id),
      ldconfigCodes: index.colors.map((color) => color.code),
      colors: index.colors.map(({ code, rgb, alpha }) => ({ code, rgb, alpha })),
      tableDepthLdu: index.tablePlane.depthBelowTopLdu,
      vehicles: index.compiler.vehicles ?? null,
      track: importTrackContext(index),
      omrErrata:
        index.omrErrata === undefined
          ? null
          : await decodedFile(PinnedOmrErrataFile, join(directory, index.omrErrata.file)),
    },
  };
}

export type BundleParts = Pick<
  Bundle,
  "directory" | "source" | "parts" | "colors" | "elements" | "producedColors"
>;

export async function openBundleParts(root: string): Promise<BundleParts> {
  const directory = join(root, LOD);
  const index = await decodedFile(BundleIndex, join(directory, "manifest.json"));
  const [table, crosswalk] = await Promise.all([
    decodedFile(PartTableFile, join(directory, index.partTable.file)),
    decodedFile(CrosswalkFile, join(directory, index.crosswalk.file)),
  ]);
  const elements = await elementTablesOf(directory, index, crosswalk);
  return {
    directory,
    source: index.source,
    parts: new Map(table.parts.map((part) => [part.id, part])),
    colors: index.colors,
    elements,
    producedColors: producedLdrawColors(elements.crosswalk, elements.existence, index.colors),
  };
}

export async function bundlePartGlb(
  bundle: Pick<Bundle, "directory">,
  part: ManifestPart,
): Promise<Uint8Array> {
  return new Uint8Array(await readFile(join(bundle.directory, part.file)));
}
