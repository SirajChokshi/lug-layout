import type { ModelErratum, RecordedIdentification } from "@brr/schema/bundle";
import type { ImportedFile } from "@brr/schema/world";
import { frameVariantFile } from "../edit/frame-variant.ts";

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

export function withRecordedErrata(text: string, recorded: RecordedCorrections): string {
  if (recorded.errata.length === 0) return text;
  const lines = text.split("\n");
  for (const { line, from, to } of recorded.errata) {
    const at = line - 1;
    if (lines[at]?.trim() !== from) {
      throw new Error(
        `${recorded.model}'s line ${line} doesn't read "${from}", so its recorded errata don't fit this file`,
      );
    }
    lines[at] = to;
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
