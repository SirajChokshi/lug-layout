import type { ModelErratum, RecordedIdentification } from "@brr/schema/bundle";

export interface RecordedCorrections {
  readonly model: string;
  readonly errata: ReadonlyArray<ModelErratum>;
  readonly identification: RecordedIdentification | undefined;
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
