const LEGACY_ENCODING = "windows-1252";
const UTF16_MARKS = [
  { encoding: "utf-16le", first: 0xff, second: 0xfe },
  { encoding: "utf-16be", first: 0xfe, second: 0xff },
] as const;
const LONE_CARRIAGE_RETURN = /\r(?!\n)/gu;

function decoded(bytes: Uint8Array): string {
  const marked = UTF16_MARKS.find(({ first, second }) => bytes[0] === first && bytes[1] === second);
  if (marked) return new TextDecoder(marked.encoding).decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder(LEGACY_ENCODING).decode(bytes);
  }
}

export function ldrawFileText(bytes: Uint8Array): string {
  return decoded(bytes).replace(LONE_CARRIAGE_RETURN, "\n");
}
