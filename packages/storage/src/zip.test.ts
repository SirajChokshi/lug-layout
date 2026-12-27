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

  it("computes CRC-32 for aligned and unaligned views of every length", () => {
    const backing = new Uint8Array(48);
    for (let i = 0; i < backing.length; i++) backing[i] = (i * 37 + 11) & 0xff;
    for (let offset = 0; offset < 4; offset++) {
      for (let length = 0; length <= 40; length++) {
        const view = backing.subarray(offset, offset + length);
        let expected = 0xffffffff;
        for (const byte of view) {
          expected ^= byte;
          for (let bit = 0; bit < 8; bit++) {
            expected = expected & 1 ? 0xedb88320 ^ (expected >>> 1) : expected >>> 1;
          }
        }
        expect(crc32(view)).toBe((expected ^ 0xffffffff) >>> 0);
      }
    }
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

  it("marks every name as UTF-8 in both of its headers, so other tools show accented letters", () => {
    const name = "imports/駅.ldr";
    const bytes = utf8.encode("0 Station\n");
    const archive = writeStoredZip([{ name, bytes }]);
    const view = new DataView(archive.buffer, archive.byteOffset);
    const directory = 30 + utf8.encode(name).length + bytes.length;

    expect([view.getUint16(6, true), view.getUint16(directory + 8, true)]).toEqual([
      0x0800, 0x0800,
    ]);
  });

  it("reads an archive packed again by a tool that writes accented names in its own code page, and refuses one that calls such a name UTF-8", async () => {
    const name = "imports/H_userzeile.ldr";
    const bytes = utf8.encode("0 Row of houses\n");
    const archive = writeStoredZip([{ name, bytes }]);
    const directory = 30 + name.length + bytes.length;
    archive[directory + 46 + name.indexOf("_")] = 0x84;
    const undeclared = archive.slice();
    new DataView(undeclared.buffer).setUint16(directory + 8, 0, true);

    const read = await readZip(undeclared);

    expect(read.ok && [...read.value]).toEqual([["imports/H\ufffduserzeile.ldr", bytes]]);
    expect((await readZip(archive)).ok).toBe(false);
  });

  it("refuses a damaged entry instead of returning its bytes", async () => {
    const archive = writeStoredZip([{ name: "a.json", bytes: utf8.encode("[1,2,3]") }]);
    const firstDataByte = 30 + "a.json".length;
    archive[firstDataByte] = (archive[firstDataByte] ?? 0) ^ 0xff;

    const read = await readZip(archive);

    expect(read.ok).toBe(false);
  });

  it("refuses bytes that are not a ZIP file", async () => {
    expect((await readZip(utf8.encode("not a zip"))).ok).toBe(false);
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

  it("refuses an archive whose directory lists one megabyte of data a thousand times over", async () => {
    const megabyte = new Uint8Array(2 ** 20).fill(0x20);
    const copies = 1100;
    const named = Array.from({ length: copies }, (_, i) => ({
      name: `shards/${String(i).padStart(4, "0")}_0.json`,
      bytes: i === 0 ? megabyte : new Uint8Array(),
    }));
    const archive = writeStoredZip(named);
    const view = new DataView(archive.buffer);
    const directory = view.getUint32(archive.length - 6, true);
    const entryBytes = 46 + "shards/0000_0.json".length;
    for (let i = 1; i < copies; i++) {
      const at = directory + i * entryBytes;
      view.setUint32(at + 16, view.getUint32(directory + 16, true), true);
      view.setUint32(at + 20, megabyte.length, true);
      view.setUint32(at + 24, megabyte.length, true);
      view.setUint32(at + 42, 0, true);
    }

    const read = await readZip(archive);

    expect(read.ok ? [] : read.issues).toEqual([
      {
        path: "archive",
        message: "unpacks to 1100 MB, more than the 1024 MB this app unpacks from one file",
      },
    ]);
  });
});
