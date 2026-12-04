import { BundleIndex, LibraryPartsFile } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";

const standard = new URL("../../../../tools/asset-pipeline/dist/bundle/standard/", import.meta.url);

async function json(file: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(file, standard), "utf8"));
}

async function libraryParts(): Promise<LibraryPartsFile> {
  const manifest = decodedOrThrow(decode(BundleIndex, await json("manifest.json")), "manifest");
  const file = manifest.libraryParts?.file;
  if (file === undefined) throw new Error("the standard bundle ships no library parts file");
  return decodedOrThrow(decode(LibraryPartsFile, await json(file)), file);
}

describe("the bundle's library parts, built from the pinned Rebrickable inventories", () => {
  it("counts each pin's inventory lines over its produced colours, and leaves out a part with none", async () => {
    const { parts } = await libraryParts();
    const count = (id: string) => {
      const index = parts.id.indexOf(id);
      return index < 0 ? null : parts.inventoryCount[index];
    };
    expect({
      2780: count("2780"),
      3673: count("3673"),
      6558: count("6558"),
      u1208a: count("u1208a"),
    }).toEqual({
      2780: 4918,
      3673: 3545,
      6558: 1504,
      u1208a: null,
    });
  });
});
