import { describe, expect, it } from "vitest";
import { decodeCatalogPack, encodeCatalogPack } from "./catalog-pack.ts";

const SHAPE = "shape-ldraw_3811.ae162460620c179f.json";
const GLYPH = "3811.8220b7395f17706c.glyph";
const FILES = [
  [SHAPE, Uint8Array.of(0x7b, 0x7d)],
  [GLYPH, new Uint8Array(0)],
  ["3857.77f8aab801c4817d.glyph", Uint8Array.of(1, 2, 3)],
] as const;

function header(names: ReadonlyArray<string>, lengths: ReadonlyArray<number>): number[] {
  const bytes = [..."BRRPACK1"].map((c) => c.charCodeAt(0));
  bytes.push(names.length, 0, 0, 0);
  names.forEach((name, index) => {
    bytes.push(name.length, 0, ...[...name].map((c) => c.charCodeAt(0)));
    bytes.push(lengths[index] ?? 0, 0, 0, 0);
  });
  return bytes;
}

function issue(pack: Uint8Array<ArrayBuffer>): string {
  const decoded = decodeCatalogPack(pack);
  if (decoded.ok) throw new Error("the pack decoded");
  return decoded.issues.map(({ message }) => message).join("; ");
}

describe("catalog pack", () => {
  it("gives back every packed file under its name, byte for byte, empty files included", () => {
    const decoded = decodeCatalogPack(encodeCatalogPack(FILES));

    expect(decoded.ok && [...decoded.value]).toEqual(FILES.map(([name, bytes]) => [name, bytes]));
  });

  it("reads the files of a pack that sits inside a larger buffer", () => {
    const pack = encodeCatalogPack(FILES);
    const padded = new Uint8Array(pack.length + 3);
    padded.set(pack, 3);

    const decoded = decodeCatalogPack(padded.subarray(3));

    expect(decoded.ok && decoded.value.get("3857.77f8aab801c4817d.glyph")).toEqual(
      Uint8Array.of(1, 2, 3),
    );
  });

  it.each([
    [
      "isn't a pack",
      Uint8Array.from([..."BRRGLYF1\0\0\0\0"], (c) => c.charCodeAt(0)),
      "doesn't start with BRRPACK1",
    ],
    ["is cut short", encodeCatalogPack(FILES).subarray(0, -1), "ends early"],
    [
      "has bytes after its last file",
      Uint8Array.from([...encodeCatalogPack(FILES), 0]),
      "1 bytes after its last file",
    ],
    [
      "holds one name twice",
      Uint8Array.from([...header([GLYPH, GLYPH], [1, 1]), 7, 7]),
      `holds ${GLYPH} twice`,
    ],
    [
      "names a file with a non-ASCII byte",
      Uint8Array.from([...header(["a"], [0])].map((b, i) => (i === 14 ? 0xe9 : b))),
      "must be ASCII",
    ],
    [
      "names a file with an empty name",
      Uint8Array.from(header([""], [0])),
      "must be ASCII and not empty",
    ],
  ])("refuses a pack that %s", (_, pack, refusal) => {
    expect(issue(pack)).toContain(refusal);
  });

  it.each([
    [
      "two files of one name",
      [
        [GLYPH, new Uint8Array(1)],
        [GLYPH, new Uint8Array(1)],
      ],
      "two files of one name",
    ],
    ["a non-ASCII name", [["shapé.json", new Uint8Array(1)]], "must be ASCII"],
    [
      "a name whose letter's code ends in an ASCII byte",
      [["\u0141.json", new Uint8Array(1)]],
      "must be ASCII",
    ],
  ] as const)("won't pack %s", (_, files, refusal) => {
    expect(() => encodeCatalogPack(files)).toThrow(refusal);
  });
});
