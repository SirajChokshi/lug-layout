import type { ImportJob } from "@brr/import";
import {
  SectionVocabularyFile,
  type CompilerVehicles,
  type PrimitiveConnectorTable,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { readFile } from "node:fs/promises";

const bundleRoot = new URL(
  "../../../../tools/asset-pipeline/dist/bundle/standard/",
  import.meta.url,
);

export interface Manifest {
  readonly source: { readonly repo: string; readonly commit: string; readonly root: string };
  readonly partTable: { readonly file: string };
  readonly studPrimitives: ReadonlyArray<{ readonly name: string }>;
  readonly colors: ReadonlyArray<{
    readonly code: number;
    readonly rgb: string;
    readonly alpha: number;
  }>;
  readonly compiler: {
    readonly vehicles?: CompilerVehicles;
    readonly primitives?: PrimitiveConnectorTable;
    readonly sectionVocabulary: { readonly file: string; readonly sha256: string };
    readonly cavityProbe: string;
  };
  readonly tablePlane: { readonly depthBelowTopLdu: number };
  readonly connectivity: { readonly file: string };
  readonly connectors: { readonly file: string };
}

async function bundleJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(file, bundleRoot), "utf8"));
}

export async function readManifest(): Promise<Manifest> {
  return (await bundleJson("manifest.json")) as Manifest;
}

export async function bundleJob(manifest: Manifest): Promise<Omit<ImportJob, "fileName" | "text">> {
  const partTable = (await bundleJson(manifest.partTable.file)) as {
    readonly parts: ReadonlyArray<{ readonly id: string }>;
  };
  const { file } = manifest.compiler.sectionVocabulary;
  const { sizes, lengths } = decodedOrThrow(
    decode(SectionVocabularyFile, await bundleJson(file)),
    file,
  );
  return {
    lod: "standard",
    source: manifest.source,
    studPrimitives: manifest.studPrimitives.map((primitive) => primitive.name),
    unofficialAllowlist: [],
    primitives: manifest.compiler.primitives ?? null,
    sectionVocabulary: { sizes, lengths },
    cavityProbe: manifest.compiler.cavityProbe,
    bundlePartIds: partTable.parts.map((part) => part.id),
    ldconfigCodes: manifest.colors.map((color) => color.code),
    colors: manifest.colors.map(({ code, rgb, alpha }) => ({ code, rgb, alpha })),
    tableDepthLdu: manifest.tablePlane.depthBelowTopLdu,
    vehicles: manifest.compiler.vehicles ?? null,
    track: null,
  };
}
