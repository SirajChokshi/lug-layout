import { expect, it } from "vitest";
import { ldrawFileText } from "./ldraw-file-bytes.ts";

const TEXT = "0 FILE häuser.ldr\n1 4 0 0 0 1 0 0 0 1 0 0 0 1 hütte.ldr\n";
const utf8 = new TextEncoder();

function singleBytes(text: string): Uint8Array {
  return Uint8Array.from(text, (character) => character.charCodeAt(0));
}

function utf16(text: string, littleEndian: boolean): Uint8Array {
  const marked = `\u{feff}${text}`;
  const view = new DataView(new ArrayBuffer(marked.length * 2));
  for (let at = 0; at < marked.length; at++) {
    view.setUint16(at * 2, marked.charCodeAt(at), littleEndian);
  }
  return new Uint8Array(view.buffer);
}

it.each([
  ["UTF-8", utf8.encode(TEXT)],
  ["UTF-8 with a byte order mark", utf8.encode(`\u{feff}${TEXT}`)],
  ["Windows-1252, as older LDraw editors save", singleBytes(TEXT)],
  ["UTF-16, little endian", utf16(TEXT, true)],
  ["UTF-16, big endian", utf16(TEXT, false)],
  ["carriage returns alone", utf8.encode(TEXT.replaceAll("\n", "\r"))],
])("reads a file saved as %s", (_, bytes) => {
  expect(ldrawFileText(bytes)).toBe(TEXT);
});

it("keeps DOS line endings as they are", () => {
  expect(ldrawFileText(utf8.encode("0 a\r\n0 b\r\n"))).toBe("0 a\r\n0 b\r\n");
});
