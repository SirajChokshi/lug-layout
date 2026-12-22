import type { ModelErratum, PinnedOmrErrataFile } from "@brr/schema/bundle";
import { sha256Hex } from "./verified-files.ts";

export interface CorrectedOmrFile {
  readonly sha256: string;
  readonly text: string;
  readonly errata: ReadonlyArray<ModelErratum>;
}

const BOM_CHARACTER = "\uFEFF";
const REPLACEMENT_CHARACTER = "\uFFFD";
const utf8 = new TextEncoder();

async function sourceIdentity(
  text: string,
  sourceSha256: string | undefined,
): Promise<string | null> {
  if (sourceSha256 !== undefined) return sourceSha256;
  return text.includes(REPLACEMENT_CHARACTER) ? null : sha256Hex(utf8.encode(text));
}

async function pinnedErrata(
  text: string,
  pinned: PinnedOmrErrataFile,
  sourceSha256: string | undefined,
): Promise<{ readonly sha256: string; readonly errata: ReadonlyArray<ModelErratum> } | null> {
  const sha256 = await sourceIdentity(text, sourceSha256);
  if (sha256 === null) return null;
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
  sourceSha256?: string,
): Promise<CorrectedOmrFile | null> {
  if (pinned === null) return null;
  const found = await pinnedErrata(text, pinned, sourceSha256);
  if (found === null) return null;
  return { ...found, text: withOmrErrata(withoutByteOrderMark(text), found.errata) };
}
