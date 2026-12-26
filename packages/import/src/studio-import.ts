import type { StudioRejection } from "@brr/schema/bundle";
import { ReasonError } from "@brr/schema/outcome";
import type { BrickCompiler } from "./brick-compiler.ts";
import type { CustomSource } from "./custom-parts.ts";
import type { StudioFileInput } from "./worker-protocol.ts";
import type { LdrawMirror } from "./ldraw-mirror.ts";
import {
  bundlePartId,
  IGNORE_BUNDLE_PARTS,
  IGNORE_PLACEMENT,
  type BundlePartsListener,
  type ImportResult,
  type ModelImportEngine,
  type PlacementListener,
} from "./model-import.ts";
import {
  BricklinkPartsCrosswalk,
  mapStudioParts,
  type BricklinkToLdraw,
  type LdrawPartExists,
  type StudioColor,
  type StudioPart,
} from "./studio-mapping.ts";

export interface StudioSource {
  readonly ldraw: string;
  readonly customFiles: ReadonlyArray<CustomSource>;
}

export interface StudioReport {
  readonly file: string;
  readonly entry: string;
  readonly studioVersion: string | null;
  readonly convertedLines: number;
  readonly unconvertedLines: ReadonlyArray<number>;
  readonly parts: ReadonlyArray<StudioPart>;
  readonly unknownColors: ReadonlyArray<StudioColor>;
}

export type StudioPrepared =
  | { readonly kind: "rejected"; readonly file: string; readonly rejection: StudioRejection }
  | {
      readonly kind: "ready";
      readonly fileName: string;
      readonly ldraw: string;
      readonly report: StudioReport;
      readonly customFiles: ReadonlyArray<CustomSource>;
    };

const LIBRARY_PART_DIRECTORY = "parts/";

export class MirrorPartExists implements LdrawPartExists {
  constructor(
    private readonly mirror: LdrawMirror,
    private readonly bundlePartIds: ReadonlySet<string>,
  ) {}

  async isLdrawPart(reference: string): Promise<boolean> {
    if (this.bundlePartIds.has(bundlePartId(reference))) return true;
    return (await this.mirror.file(`${LIBRARY_PART_DIRECTORY}${reference}`)) !== undefined;
  }
}

export async function prepareStudioImport(
  compiler: BrickCompiler,
  file: string,
  bytes: Uint8Array,
  crosswalk: BricklinkToLdraw,
  exists: LdrawPartExists,
  knownColors: ReadonlySet<number>,
): Promise<StudioPrepared> {
  const archive = compiler.readStudio(bytes);
  if (archive.status === "rejected") return { kind: "rejected", file, rejection: archive };
  const mapping = await mapStudioParts(archive, crosswalk, exists, knownColors);
  return {
    kind: "ready",
    fileName: `${file}!${archive.entry}`,
    ldraw: mapping.ldraw,
    report: {
      file,
      entry: archive.entry,
      studioVersion: archive.studioVersion,
      convertedLines: archive.convertedLines,
      unconvertedLines: archive.unconvertedLines,
      parts: mapping.parts,
      unknownColors: mapping.unknownColors,
    },
    customFiles: archive.customFiles,
  };
}

function preparedFrom(
  compiler: BrickCompiler,
  mirror: LdrawMirror,
  input: StudioFileInput,
): Promise<StudioPrepared> {
  return prepareStudioImport(
    compiler,
    input.job.fileName,
    input.bytes,
    new BricklinkPartsCrosswalk(input.bricklinkParts),
    new MirrorPartExists(mirror, new Set(input.job.bundlePartIds)),
    new Set(input.job.ldconfigCodes),
  );
}

function rejectionError({ reason, message }: StudioRejection): ReasonError {
  return new ReasonError(reason, message);
}

export async function studioSource(
  compiler: BrickCompiler,
  mirror: LdrawMirror,
  input: StudioFileInput,
): Promise<StudioSource> {
  const prepared = await preparedFrom(compiler, mirror, input);
  if (prepared.kind === "rejected") throw rejectionError(prepared.rejection);
  return { ldraw: prepared.ldraw, customFiles: prepared.customFiles };
}

export async function importStudioFile(
  engine: ModelImportEngine,
  compiler: BrickCompiler,
  mirror: LdrawMirror,
  input: StudioFileInput,
  onPlaced: PlacementListener = IGNORE_PLACEMENT,
  onBundleParts: BundlePartsListener = IGNORE_BUNDLE_PARTS,
): Promise<ImportResult> {
  const prepared = await preparedFrom(compiler, mirror, input);
  if (prepared.kind === "rejected") throw rejectionError(prepared.rejection);
  const result = await engine.importText(
    {
      ...input.job,
      fileName: prepared.fileName,
      text: prepared.ldraw,
      omrErrata: null,
    },
    onPlaced,
    prepared.customFiles,
    onBundleParts,
  );
  return { ...result, studio: prepared.report };
}
