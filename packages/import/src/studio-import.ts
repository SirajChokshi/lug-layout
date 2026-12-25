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

interface StudioPrepared extends StudioSource {
  readonly fileName: string;
  readonly report: StudioReport;
}

const LIBRARY_PART_DIRECTORY = "parts/";

class MirrorPartExists implements LdrawPartExists {
  constructor(
    private readonly mirror: LdrawMirror,
    private readonly bundlePartIds: ReadonlySet<string>,
  ) {}

  async isLdrawPart(reference: string): Promise<boolean> {
    if (this.bundlePartIds.has(bundlePartId(reference))) return true;
    return (await this.mirror.file(`${LIBRARY_PART_DIRECTORY}${reference}`)) !== undefined;
  }
}

async function preparedFrom(
  compiler: BrickCompiler,
  mirror: LdrawMirror,
  { job, bytes, bricklinkParts }: StudioFileInput,
): Promise<StudioPrepared> {
  const archive = compiler.readStudio(bytes);
  if (archive.status === "rejected") throw new ReasonError(archive.reason, archive.message);
  const mapping = await mapStudioParts(
    archive,
    new BricklinkPartsCrosswalk(bricklinkParts),
    new MirrorPartExists(mirror, new Set(job.bundlePartIds)),
    new Set(job.ldconfigCodes),
  );
  return {
    fileName: `${job.fileName}!${archive.entry}`,
    ldraw: mapping.ldraw,
    report: {
      file: job.fileName,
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

export async function studioSource(
  compiler: BrickCompiler,
  mirror: LdrawMirror,
  input: StudioFileInput,
): Promise<StudioSource> {
  const { ldraw, customFiles } = await preparedFrom(compiler, mirror, input);
  return { ldraw, customFiles };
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
  const result = await engine.importText(
    {
      ...input.job,
      fileName: prepared.fileName,
      text: prepared.ldraw,
    },
    onPlaced,
    prepared.customFiles,
    onBundleParts,
  );
  return { ...result, studio: prepared.report };
}
