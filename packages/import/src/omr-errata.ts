import type { ModelErratum, PinnedOmrErrataFile } from "@brr/schema/bundle";
import { sha256Hex } from "./verified-files.ts";

export interface CorrectedOmrFile {
  readonly sha256: string;
  readonly text: string;
  readonly errata: ReadonlyArray<ModelErratum>;
}

const BOM_CHARACTER = "\uFEFF";
const utf8 = new TextEncoder();

async function pinnedErrata(
  text: string,
  pinned: PinnedOmrErrataFile,
): Promise<{ readonly sha256: string; readonly errata: ReadonlyArray<ModelErratum> } | null> {
  const sha256 = await sha256Hex(utf8.encode(text));
  const errata = pinned.files[sha256];
  return errata === undefined ? null : { sha256, errata };
}

function withOmrErrata(text: string, errata: ReadonlyArray<ModelErratum>): string {
  const lines = text.split("\n");
  const replaced = new Set<number>();
  for (const { line, from, to } of errata) {
    const at = line - 1;
    const original = lines[at];
    const content = original?.endsWith("\r") ? original.slice(0, -1) : original;
    if (original === undefined || content !== from || replaced.has(line)) {
      throw new Error(
        `line ${line} doesn't read "${from}", so the pinned set's errata don't fit this file`,
      );
    }
    replaced.add(line);
    lines[at] = to + original.slice(content.length);
  }
  return lines.join("\n");
}

export function withoutByteOrderMark(text: string): string {
  return text.startsWith(BOM_CHARACTER) ? text.slice(BOM_CHARACTER.length) : text;
}

export async function correctedPinnedOmr(
  text: string,
  pinned: PinnedOmrErrataFile | null,
): Promise<CorrectedOmrFile | null> {
  if (pinned === null) return null;
  const found = await pinnedErrata(text, pinned);
  if (found === null) return null;
  return { ...found, text: withOmrErrata(withoutByteOrderMark(text), found.errata) };
}
