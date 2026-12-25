const UNSAFE_RUN = /[^\p{L}\p{M}\p{N}_-]+/gu;
const EDGE_DASHES = /^-+|-+$/gu;
const WINDOWS_DEVICE_NAME = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu;
const PART_MAX_BYTES = 64;
const UNNAMED_WORLD = "world";
const PART_SEPARATOR = ".";
const DEFAULT_WORLD_NAME = /^World [1-9]\d*(?: \(\d+\))?$/u;

const utf8 = new TextEncoder();

function withinBytes(text: string, maxBytes: number): string {
  let kept = "";
  let bytes = 0;
  for (const codePoint of text) {
    bytes += utf8.encode(codePoint).length;
    if (bytes > maxBytes) break;
    kept += codePoint;
  }
  return kept;
}

function safePart(text: string): string {
  const joined = text.normalize("NFC").replaceAll(UNSAFE_RUN, "-").replaceAll(EDGE_DASHES, "");
  return withinBytes(joined, PART_MAX_BYTES).replaceAll(EDGE_DASHES, "");
}

function worldPart(worldName: string): string {
  const part = safePart(worldName);
  if (part === "") return UNNAMED_WORLD;
  return WINDOWS_DEVICE_NAME.test(part) ? `${part}-${UNNAMED_WORLD}` : part;
}

export function fileNameQualifier(text: string): string {
  return safePart(text).toLowerCase();
}

export function exportOwnerName(worldName: string, eventTitle: string | null | undefined): string {
  const title = eventTitle?.trim() ?? "";
  return DEFAULT_WORLD_NAME.test(worldName) && safePart(title) !== "" ? title : worldName;
}

export function exportFileStem(worldName: string, ...qualifiers: ReadonlyArray<string>): string {
  const named = qualifiers.map(fileNameQualifier).filter((part) => part !== "");
  return [worldPart(worldName), ...named].join(PART_SEPARATOR);
}

export function exportFileName(
  worldName: string,
  qualifiers: ReadonlyArray<string>,
  extension: string,
): string {
  return `${exportFileStem(worldName, ...qualifiers)}${PART_SEPARATOR}${extension}`;
}
