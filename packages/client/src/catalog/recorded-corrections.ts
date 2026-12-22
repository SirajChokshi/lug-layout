import type { ModelErratum, PinnedOmrErrataFile, RecordedIdentification } from "@brr/schema/bundle";
import type { ImportedFile } from "@brr/schema/world";
import { frameVariantFile } from "../edit/frame-variant.ts";

const ldrawDecoder = new TextDecoder("utf-8", { ignoreBOM: true });

export function ldrawText(bytes: Uint8Array): string {
  return ldrawDecoder.decode(bytes);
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
  return new TextDecoder().decode(variant.bytes);
}

export function correctedCopyText(text: string, recorded: RecordedCorrections): string {
  return recorded.framed === null
    ? withRecordedErrata(text, recorded)
    : framedCopyText(recorded, recorded.framed);
}
