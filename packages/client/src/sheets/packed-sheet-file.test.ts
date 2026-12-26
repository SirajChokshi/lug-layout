import { readZip } from "@brr/storage/zip";
import { expect, it } from "vitest";
import { packedSheetFile, type SheetEntry } from "./sheet-document.ts";

function pages(count: number): ReadonlyArray<SheetEntry> {
  return Array.from({ length: count }, (_, i) => ({ name: `P${i + 1}`, bytes: Uint8Array.of(i) }));
}

async function packedNames(count: number): Promise<ReadonlyArray<string>> {
  const file = packedSheetFile("show", "svg", "image/svg+xml", pages(count), count);
  const zip = await readZip(file.bytes);
  return zip.ok ? [...zip.value.keys()] : [];
}

it("numbers the files of a sheet with over 99 pages so that sorting them by name keeps the page order", async () => {
  const names = await packedNames(120);
  expect(names.slice(0, 2)).toEqual(["001-P1.svg", "002-P2.svg"]);
  expect(names.slice(98, 101)).toEqual(["099-P99.svg", "100-P100.svg", "101-P101.svg"]);
  expect(names.toSorted()).toEqual(names);
});

it("numbers the files of a sheet with up to 99 pages with two digits", async () => {
  const names = await packedNames(99);
  expect([names[0], names[98]]).toEqual(["01-P1.svg", "99-P99.svg"]);
  expect(names.toSorted()).toEqual(names);
});
