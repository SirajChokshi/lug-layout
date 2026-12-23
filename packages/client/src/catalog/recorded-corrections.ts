import type { ModelErratum, PinnedOmrErrataFile, RecordedIdentification } from "@brr/schema/bundle";
import type { ImportedFile } from "@brr/schema/world";
import { frameVariantFile } from "../edit/frame-variant.ts";

const ldrawDecoder = new TextDecoder("utf-8", { ignoreBOM: true });

export function ldrawText(bytes: Uint8Array): string {
  return ldrawDecoder.decode(bytes);
}

const OMR_SOURCE_META = /^0 !BRR OMR SOURCE (?<sha256>[0-9a-f]{64})\r?$/u;
const FRAME_ORIGIN_LINE = "0 !BRR FRAME ORIGIN";

export function recordedOmrSource(bytes: Uint8Array): string | null {
  for (const line of ldrawText(bytes).split("\n")) {
    const sha256 = OMR_SOURCE_META.exec(line)?.groups?.["sha256"];
    if (sha256 !== undefined) return sha256;
  }
  return null;
}

export function omrSourceOf(
  file: ImportedFile,
  pinned: Readonly<Record<string, ReadonlyArray<ModelErratum>>>,
): string | null {
  if (pinned[file.sha256] !== undefined) return file.sha256;
  const recorded = recordedOmrSource(file.bytes);
  return recorded !== null && pinned[recorded] !== undefined ? recorded : null;
}

export function withOmrSource(bytes: Uint8Array, sha256: string): Uint8Array {
  const text = ldrawText(bytes);
  if (recordedOmrSource(bytes) !== null) return bytes;
  const lines = text.split("\n");
  const at = lines.findIndex((line) => line.trim() === FRAME_ORIGIN_LINE);
  lines.splice(at < 0 ? 1 : at + 1, 0, `0 !BRR OMR SOURCE ${sha256}`);
  return new TextEncoder().encode(lines.join("\n"));
}

export function omrErrataOf(
  file: ImportedFile,
  pinned: Readonly<Record<string, ReadonlyArray<ModelErratum>>>,
): ReadonlyArray<ModelErratum> {
  const own = pinned[file.sha256];
  if (own !== undefined) return own;
  const source = omrSourceOf(file, pinned);
  if (source === null) return [];
  const present = new Set(
    ldrawText(file.bytes)
      .split("\n")
      .map((line) => line.replace(/\r$/u, "")),
  );
  return (pinned[source] ?? []).filter((erratum) => present.has(erratum.to));
}

export function pinnedOmrText(
  file: ImportedFile,
  text: string,
  pinned: PinnedOmrErrataFile | null,
): string {
  const errata = pinned?.files[file.sha256];
  return errata === undefined ? text : withRecordedErrata(text, { model: file.name, errata });
}

export interface FramedPinnedFile {
  readonly pinned: ImportedFile;
  readonly offsetSixteenths: Int32Array;
}

export interface RecordedCorrections {
  readonly model: string;
  readonly errata: ReadonlyArray<ModelErratum>;
  readonly identification: RecordedIdentification | undefined;
  readonly framed: FramedPinnedFile | null;
}

export function withRecordedErrata(
  text: string,
  recorded: Pick<RecordedCorrections, "model" | "errata">,
): string {
  if (recorded.errata.length === 0) return text;
  const lines = text.split("\n");
  for (const { line, from, to } of recorded.errata) {
    const at = line - 1;
    const original = lines[at];
    const ending = original?.endsWith("\r") ? "\r" : "";
    if (original === undefined || original.slice(0, original.length - ending.length) !== from) {
      throw new Error(
        `${recorded.model}'s line ${line} doesn't read "${from}", so its recorded errata don't fit this file`,
      );
    }
    lines[at] = to + ending;
  }
  return lines.join("\n");
}

export function framedCopyText(recorded: RecordedCorrections, framed: FramedPinnedFile): string {
  const { pinned, offsetSixteenths } = framed;
  const corrected = withRecordedErrata(new TextDecoder().decode(pinned.bytes), recorded);
  const variant = frameVariantFile(pinned, { text: corrected, customFiles: [] }, offsetSixteenths);
  const bytes =
    recorded.errata.length === 0 ? variant.bytes : withOmrSource(variant.bytes, pinned.sha256);
  return new TextDecoder().decode(bytes);
}

export function correctedCopyText(text: string, recorded: RecordedCorrections): string {
  return recorded.framed === null
    ? withRecordedErrata(text, recorded)
    : framedCopyText(recorded, recorded.framed);
}
