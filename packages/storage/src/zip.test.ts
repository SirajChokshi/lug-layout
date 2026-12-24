import { WORLD_FILE_REASON } from "@brr/schema/world";
import { describe, expect, it } from "vitest";
import { crc32, readZip, writeStoredZip } from "./zip.ts";

const utf8 = new TextEncoder();

async function codes(bytes: Uint8Array) {
  const read = await readZip(bytes);
  return read.ok ? [] : read.issues.map((issue) => issue.code ?? null);
}

describe("zip", () => {
  it("computes the standard CRC-32 check value", () => {
    expect(crc32(utf8.encode("123456789"))).toBe(0xcbf43926);
  });

  it("reads back what it writes, and writes the same bytes for the same entries", async () => {
    const entries = [
      { name: "manifest.json", bytes: utf8.encode('{"name":"Ville ®"}\n') },
      { name: "shards/-3907_3906.json", bytes: utf8.encode("{}\n") },
      { name: "CREDITS.txt", bytes: new Uint8Array() },
    ];
    const archive = writeStoredZip(entries);
    const read = await readZip(archive);

    expect(read.ok && [...read.value].map(([name, bytes]) => [name, [...bytes]])).toEqual(
      entries.map((entry) => [entry.name, [...entry.bytes]]),
    );
    expect(writeStoredZip(entries)).toEqual(archive);
  });

  it("says whether an unreadable file is empty, cut short, not a ZIP at all, or damaged", async () => {
    const archive = writeStoredZip([{ name: "manifest.json", bytes: utf8.encode('{"a":1}\n') }]);
    const flipped = archive.slice();
    const firstDataByte = 30 + "manifest.json".length;
    flipped[firstDataByte] = (flipped[firstDataByte] ?? 0) ^ 0xff;

    expect([
      await codes(new Uint8Array()),
      await codes(utf8.encode(" \n")),
      await codes(archive.subarray(0, archive.length / 2)),
      await codes(archive.subarray(0, archive.length - 10)),
      await codes(utf8.encode("Milk 2L\nEggs\n")),
      await codes(flipped),
    ]).toEqual([
      [WORLD_FILE_REASON.empty],
      [WORLD_FILE_REASON.empty],
      [WORLD_FILE_REASON.incomplete],
      [WORLD_FILE_REASON.incomplete],
      [WORLD_FILE_REASON.notSaved],
      [WORLD_FILE_REASON.damaged],
    ]);
  });
});
