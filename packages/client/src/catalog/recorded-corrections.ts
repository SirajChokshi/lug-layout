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

const FRAME_WRAPPER = /^0 FILE brr-frame-(?<tag>[0-9a-f]{16})-\S+\.ldr$/u;
const FRAME_HEAD_LINES = 5;
const FRAME_INNER_FILE = /^0 FILE brr-frame-[0-9a-f]{16}\.ldr$/u;
const BOM = "\uFEFF";

function unframed(text: string): { readonly tag: string; readonly inner: string } | null {
  const lines = text.split("\n");
  const tag = FRAME_WRAPPER.exec(lines[0] ?? "")?.groups?.["tag"];
  if (tag === undefined || lines[3] !== FRAME_ORIGIN_LINE) return null;
  const start = FRAME_INNER_FILE.test(lines[FRAME_HEAD_LINES] ?? "")
    ? FRAME_HEAD_LINES + 1
    : FRAME_HEAD_LINES;
  return { tag, inner: lines.slice(start).join("\n") };
}

function uncorrected(text: string, errata: ReadonlyArray<ModelErratum>): string | null {
  const lines = text.split("\n");
  for (const { line, from, to } of errata) {
    const at = line - 1;
    const current = lines[at];
    const ending = current?.endsWith("\r") ? "\r" : "";
    if (current === undefined || current.slice(0, current.length - ending.length) !== to) {
      return null;
    }
    lines[at] = from + ending;
  }
  return lines.join("\n");
}

function sourceSpellings(inner: string): ReadonlyArray<string> {
  const bare = inner.endsWith("\n") ? inner.slice(0, -1) : inner;
  return [bare, `${bare}\n`, `${bare}\r\n`].flatMap((text) => [text, BOM + text]);
}

async function sha256Of(text: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)),
  );
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function framedOmrSource(
  text: string,
  pinned: Readonly<Record<string, ReadonlyArray<ModelErratum>>>,
): Promise<string | null> {
  const framed = unframed(text);
  if (framed === null) return null;
  const spellings = sourceSpellings(framed.inner);
  for (const [sha256, errata] of Object.entries(pinned)) {
    if (!sha256.startsWith(framed.tag)) continue;
    for (const spelling of spellings) {
      const bom = spelling.startsWith(BOM) ? BOM : "";
      const original = uncorrected(spelling.slice(bom.length), errata);
      if (original !== null && (await sha256Of(bom + original)) === sha256) return sha256;
    }
  }
  const marked = recordedOmrSource(new TextEncoder().encode(framed.inner));
  if (marked !== null && pinned[marked] !== undefined) return marked;
  return framedOmrSource(framed.inner, pinned);
}

export async function derivedOmrSource(
  file: ImportedFile,
  pinned: Readonly<Record<string, ReadonlyArray<ModelErratum>>>,
): Promise<string | null> {
  return omrSourceOf(file, pinned) ?? (await framedOmrSource(ldrawText(file.bytes), pinned));
}

export async function omrErrataOf(
  file: ImportedFile,
  pinned: Readonly<Record<string, ReadonlyArray<ModelErratum>>>,
): Promise<ReadonlyArray<ModelErratum>> {
  const own = pinned[file.sha256];
  if (own !== undefined) return own;
  const source = await derivedOmrSource(file, pinned);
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
  return new TextDecoder().decode(variant.bytes);
}

export function markedFramedCopyText(
  recorded: RecordedCorrections,
  framed: FramedPinnedFile,
): string {
  const text = framedCopyText(recorded, framed);
  return recorded.errata.length === 0
    ? text
    : new TextDecoder().decode(withOmrSource(new TextEncoder().encode(text), framed.pinned.sha256));
}

export function correctedCopyText(text: string, recorded: RecordedCorrections): string {
  return recorded.framed === null
    ? withRecordedErrata(text, recorded)
    : framedCopyText(recorded, recorded.framed);
}
