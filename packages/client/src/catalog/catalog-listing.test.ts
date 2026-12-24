import { readFile } from "node:fs/promises";
import type { ModelErratum } from "@brr/schema/bundle";
import { contentSha256 } from "@brr/storage";
import { describe, expect, it } from "vitest";
import { frameVariantFile } from "../edit/frame-variant.ts";
import { framedCopyText, omrErrataOf, recordedOmrSource } from "./recorded-corrections.ts";
import { pierFile, type PierCourse } from "../edit/pier-kit.ts";
import { tippedVariantFile } from "../edit/tipped-variant.ts";
import { catalogView, importListing, type ImportFacts } from "./catalog-listing.ts";
import { libraryPartFile } from "./library-part-placer.ts";
import type { CatalogColorView, CatalogItemView } from "./placeable-catalog.ts";

const GREEN: CatalogColorView = { code: 2, name: "Green", rgb: "#237841" };
const DARK_GREY: CatalogColorView = { code: 72, name: "Dark_Bluish_Gray", rgb: "#6C6E68" };
const TITLES: ReadonlyMap<string, string> = new Map([
  ["ldraw:3470", "Plant Tree Oval 4 x 4 x 6"],
  ["ldraw:3005", "Brick 1 x 1"],
  ["ldraw:3001", "Brick 2 x 4"],
]);
const COLORS = new Map([GREEN, DARK_GREY].map((color) => [color.code, color]));
const TREE = { id: "3470", title: "Plant Tree Oval 4 x 4 x 6" };

function text(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

function facts(
  source: string | null,
  instances: ReadonlyArray<readonly [string, number]>,
): ImportFacts {
  return {
    text: source,
    partIds: [...new Set(instances.map(([part]) => part))],
    instanceCount: instances.length,
    ldrawColor: instances.map(([, code]) => code),
    titleOf: (partId) => TITLES.get(partId),
    colorOf: (code) => COLORS.get(code),
  };
}

function course(part: string, plates: number, bottomSixteenths: number): PierCourse {
  return {
    part,
    plates,
    columns: 1,
    rows: 1,
    centreX: 0,
    centreZ: 0,
    topSixteenths: 0,
    bottomSixteenths,
    producedColors: [72],
  };
}

describe("catalog listing of an imported file", () => {
  it("lists a file of one library part in one colour as that part in that colour, named by part and colour", () => {
    const tree = text(libraryPartFile(TREE, GREEN).bytes);

    expect(importListing(facts(tree, [["ldraw:3470", 2]]))).toEqual({
      kind: "part",
      item: "ldraw:3470@2",
      label: "3470 Plant Tree Oval 4 x 4 x 6, Green",
      shortLabel: "Plant Tree Oval 4 x 4 x 6",
      color: GREEN,
    });
  });

  it("keeps a file a builder wrote as their file, even of one part, and lists a bare part reference of two parts, a custom part or an inherited colour as a file too", () => {
    const own = "0 My brick\n0 Name: my-brick.ldr\n1 72 40 0 -20 0 0 1 0 1 0 -1 0 0 3001.dat\n";
    const bare = "1 72 40 0 -20 0 0 1 0 1 0 -1 0 0 3001.dat\n";

    expect([
      importListing(facts(bare, [["ldraw:3001", 72]])),
      importListing(facts(own, [["ldraw:3001", 72]])),
      importListing(
        facts(bare, [
          ["ldraw:3001", 72],
          ["ldraw:3001", 72],
        ]),
      ),
      importListing(facts(bare, [["custom:my-part", 72]])),
      importListing(facts(bare, [["ldraw:3001", 16]])),
    ]).toEqual([
      {
        kind: "part",
        item: "ldraw:3001@72",
        label: "3001 Brick 2 x 4, Dark Bluish Gray",
        shortLabel: "Brick 2 x 4",
        color: DARK_GREY,
      },
      { kind: "file" },
      { kind: "file" },
      { kind: "file" },
      { kind: "file" },
    ]);
  });

  it("reads a frame variant as a copy of the file it was made from, and lists a variant of a bare part reference as that part", () => {
    const source = {
      sha256: "0123456789abcdef".repeat(4),
      name: "station.mpd",
      bytes: new Uint8Array(),
    };
    const station = frameVariantFile(
      source,
      { text: "0 FILE station.ldr\n0 Station\n", customFiles: [] },
      [160, 0, -80],
    );
    const tree = text(libraryPartFile(TREE, GREEN).bytes);
    const movedTree = frameVariantFile(source, { text: tree, customFiles: [] }, [0, 0, 160]);

    expect({
      model: importListing(
        facts(text(station.bytes), [
          ["ldraw:3001", 72],
          ["ldraw:3005", 72],
        ]),
      ),
      part: importListing(facts(text(movedTree.bytes), [["ldraw:3470", 2]])),
    }).toEqual({
      model: { kind: "variant", sourceTag: "0123456789abcdef", sourceName: "station.mpd" },
      part: expect.objectContaining({ kind: "part", item: "ldraw:3470@2" }),
    });
  });

  it("reads a tipped variant as a copy of the file it was tipped from, and lists a tipped variant of a bare part reference as that part", () => {
    const source = {
      sha256: "fedcba9876543210".repeat(4),
      name: "my-mast.ldr",
      bytes: new Uint8Array(),
    };
    const mast = tippedVariantFile(
      source,
      {
        text: "0 My mast\n0 Name: my-mast.ldr\n1 7 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n",
        customFiles: [],
      },
      10,
    );
    const tree = text(libraryPartFile(TREE, GREEN).bytes);
    const tippedTree = tippedVariantFile(source, { text: tree, customFiles: [] }, 10);

    expect({
      model: importListing(facts(text(mast.bytes), [["ldraw:3001", 7]])),
      part: importListing(facts(text(tippedTree.bytes), [["ldraw:3470", 2]])),
    }).toEqual({
      model: { kind: "variant", sourceTag: "fedcba9876543210", sourceName: "my-mast.ldr" },
      part: expect.objectContaining({ kind: "part", item: "ldraw:3470@2" }),
    });
  });

  it("names a track pier the track tool generates by its own title and keeps it out of the library's listing", () => {
    const brick = course("ldraw:3005", 3, -384);
    const plate = course("ldraw:3024", 1, -128);
    const tile = course("ldraw:3070a", 1, -128);
    const stack = [brick, plate, plate, tile];
    const pier = pierFile(
      {
        footprint: { narrow: 1, wide: 1 },
        courses: [brick, plate],
        stacking: new Uint8Array(),
        caps: [tile],
        capStacking: new Uint8Array(),
      },
      stack,
      [72, 72, 72, 72],
    );
    if (pier === null) throw new Error("the pier file was not made");

    expect(
      importListing(
        facts(pier.text, [
          ["ldraw:3005", 72],
          ["ldraw:3024", 72],
          ["ldraw:3024", 72],
          ["ldraw:3070a", 72],
        ]),
      ),
    ).toEqual({ kind: "generated", label: "Track pier 1 x 1, 6 plates, flat top" });
  });
});

function view(id: string, listing?: CatalogItemView["listing"]): CatalogItemView {
  return { id, label: id, ...(listing === undefined ? {} : { listing }) } as CatalogItemView;
}

describe("catalog view of a catalog item", () => {
  const tree = view("import:tree", { kind: "part", item: "ldraw:3470@2" });
  const moved = view("import:tree-moved", { kind: "variant", item: "ldraw:3470@2" });
  const plate = view("ldraw:3811@2");

  it("finds the item itself, then the file held when it stands for the item, then the first file that does", () => {
    const catalog = [tree, moved, plate];

    expect({
      itself: catalogView(catalog, plate.id)?.id,
      held: catalogView(catalog, "ldraw:3470@2", moved.id)?.id,
      first: catalogView(catalog, "ldraw:3470@2")?.id,
      heldElsewhere: catalogView(catalog, "ldraw:3470@2", plate.id)?.id,
      absent: catalogView(catalog, "ldraw:3001@4"),
    }).toEqual({
      itself: plate.id,
      held: moved.id,
      first: tree.id,
      heldElsewhere: tree.id,
      absent: undefined,
    });
  });
});

describe("credits of a framed copy of a pinned OMR file", () => {
  it("keeps the pinned file's errata on a framed copy saved without a source marker, and on a framed copy of that copy", async () => {
    const bytes = new Uint8Array(
      await readFile(new URL("../../../../.cache/omr/2150-1.mpd", import.meta.url)),
    );
    const recorded = (
      JSON.parse(
        await readFile(
          new URL("../../../../tools/asset-pipeline/omr-errata.json", import.meta.url),
          "utf8",
        ),
      ) as { errata: ReadonlyArray<ModelErratum & { model: string; sha256: string }> }
    ).errata.filter((erratum) => erratum.model === "2150-1");
    const sha256 = await contentSha256(bytes);
    const pinned = { [sha256]: recorded };
    const source = { sha256, name: "2150-1.mpd", bytes };
    const corrections = {
      model: "2150-1",
      errata: recorded,
      identification: undefined,
      framed: null,
    };
    const framedBytes = new TextEncoder().encode(
      framedCopyText(corrections, { pinned: source, offsetSixteenths: Int32Array.of(0, 0, 160) }),
    );
    const framed = {
      sha256: await contentSha256(framedBytes),
      name: "framed.ldr",
      bytes: framedBytes,
    };
    const nested = frameVariantFile(
      framed,
      { text: new TextDecoder().decode(framedBytes), customFiles: [] },
      [160, 0, 0],
    );
    const nestedFile = {
      sha256: await contentSha256(nested.bytes),
      name: nested.name,
      bytes: nested.bytes,
    };
    const edited = new TextEncoder().encode(
      new TextDecoder().decode(framedBytes).replace("\n0 main", "\n0 maim"),
    );

    expect({
      marked: recordedOmrSource(framedBytes),
      framed: await omrErrataOf(framed, pinned),
      nested: await omrErrataOf(nestedFile, pinned),
      edited: await omrErrataOf(
        { sha256: await contentSha256(edited), name: "edited.ldr", bytes: edited },
        pinned,
      ),
    }).toEqual({ marked: null, framed: recorded, nested: recorded, edited: [] });
  });
});
