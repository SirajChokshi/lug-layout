import { Container } from "inversify";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { PART_BUNDLE_LOADER, type IPartBundleLoader } from "@brr/catalog";
import { BomCounter, type OwnedParts } from "@brr/domain";
import { BOM_SERVICE } from "../tokens.ts";
import { NO_PART_NAMES, type BillOfMaterials, type BomInput } from "./bom-service.ts";

it("still compares exact part numbers when the list of assemblies and moulds can't load, says so, and asks for it again next time", async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  const loader = container.get(PART_BUNDLE_LOADER);
  vi.spyOn(loader, "loadCrosswalk").mockResolvedValue({
    parts: new Map([["ldraw:my-part", { rebrickable: "my-part", bricklink: "my-part" }]]),
    colors: new Map([[4, { rebrickable: 4, bricklink: 5 }]]),
    thirdParty: new Map(),
  });
  vi.spyOn(loader, "loadManifest").mockResolvedValue({ disclaimer: "" } as Awaited<
    ReturnType<typeof loader.loadManifest>
  >);
  const equivalents = vi
    .spyOn(loader, "loadRealSetInputs")
    .mockRejectedValue(new Error("the network is down"));
  const bom = {
    lod: "standard",
    ldraw: [{ part: "ldraw:my-part", ldrawColor: 4, quantity: 5 }],
    sheetCopies: { rebrickable: new Map(), bricklink: new Map() },
    rebrickable: { lines: [{ quantity: 5 }], unmapped: [], thirdParty: [] },
    names: NO_PART_NAMES,
  } as unknown as BillOfMaterials;
  const owned = {
    name: "mine.csv",
    parts: [{ part: "my-part", color: 4, quantity: 2 }],
    total: 2,
    rejected: [],
  };
  const service = container.get(BOM_SERVICE);

  const report = await service.ownVsBuy(bom, owned);
  await service.ownVsBuy(bom, owned);

  expect({
    lines: report.lines.map(({ own, buy }) => [own, buy]),
    totals: [report.own, report.buy],
    equivalentsRead: report.equivalentsRead,
    asked: equivalents.mock.calls.length,
  }).toEqual({ lines: [[2, 3]], totals: [2, 3], equivalentsRead: false, asked: 2 });
});

const STICKER_SHOP: Awaited<ReturnType<IPartBundleLoader["loadCrosswalk"]>> = {
  parts: new Map([
    ["ldraw:brick", { rebrickable: "brick", bricklink: "brick" }],
    ["ldraw:van-a", { rebrickable: "555", bricklink: "van-sheet", stickerSheet: true }],
    ["ldraw:van-b", { rebrickable: "555", bricklink: "van-sheet", stickerSheet: true }],
    ["ldraw:shop-a", { rebrickable: "777", bricklink: "shop-sheet", stickerSheet: true }],
    [
      "ldraw:brick-with-shop-a",
      {
        rebrickable: null,
        bricklink: "brick-printed",
        components: [
          { part: "ldraw:brick", color: 16 },
          { part: "ldraw:shop-a", color: 16 },
        ],
      },
    ],
  ]),
  colors: new Map([[4, { rebrickable: 4, bricklink: 5 }]]),
  stickerSheetColor: { rebrickable: 9999, bricklink: 0 },
  thirdParty: new Map(),
};

const VAN = ["ldraw:brick", "ldraw:van-a", "ldraw:van-a", "ldraw:van-b"];
const SHOP = ["ldraw:brick-with-shop-a", "ldraw:van-b"];

function threeVansAndTwoShops(): BomInput {
  const partIds = [...STICKER_SHOP.parts.keys()];
  const counter = new BomCounter(partIds, [4]);
  const place = (parts: ReadonlyArray<string>, copies: number) => {
    for (const part of parts) counter.add(partIds.indexOf(part), 4, copies);
    return { parts, copies };
  };
  const repeated = [place(VAN, 3), place(SHOP, 2)];
  place(["ldraw:van-a", "ldraw:shop-a"], 5);
  return {
    name: "vans",
    lod: "standard",
    placements: 15,
    vehicles: 0,
    counter,
    repeated,
    uncounted: [],
    lsynth: [],
    unloaded: [],
    leftOut: [],
    shopping: null,
    tables: null,
    names: NO_PART_NAMES,
  };
}

function owning(sheets: number): OwnedParts {
  return {
    name: "mine.csv",
    parts: [{ part: "555", color: 9999, quantity: sheets }],
    total: sheets,
    rejected: [],
  };
}

function wantedLots(xml: string): ReadonlyArray<string> {
  return [...xml.matchAll(/<ITEMID>([^<]*)<[\s\S]*?<MINQTY>(\d+)</gu)].map(
    ([, id, n]) => `${id} ×${n}`,
  );
}

it("writes the spreadsheet when it is asked for, not each time the parts are counted", async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  const loader = container.get(PART_BUNDLE_LOADER);
  vi.spyOn(loader, "loadCrosswalk").mockResolvedValue(STICKER_SHOP);
  vi.spyOn(loader, "loadManifest").mockResolvedValue({ disclaimer: "" } as Awaited<
    ReturnType<typeof loader.loadManifest>
  >);
  const reason = vi.fn<() => string>(() => "drawn in the file");
  const hose = {
    source: "my-pump.ldr",
    item: "hose",
    ldrawColor: null,
    quantity: 1,
    why: "drawnInFile" as const,
    get reason() {
      return reason();
    },
  };
  const bom = await container.get(BOM_SERVICE).billOfMaterials(
    {
      bomInput: () => ({ ...threeVansAndTwoShops(), uncounted: [hose] }),
      bomRevision: () => "1",
      bomWorld: () => 0,
      itemParts: async () => null,
      placedPartsRevision: () => 0,
      placedParts: () => {
        throw new Error("this test counts no placed parts");
      },
      exportName: () => "",
    },
    { kind: "world" },
  );
  const writtenByCounting = reason.mock.calls.length;
  const { plainCsv } = bom.files;

  expect(writtenByCounting).toBe(0);
  expect(plainCsv).toContain("not counted (my-pump.ldr): drawn in the file");
});

it("asks each shop for a sticker sheet per copy of the model that uses it, not per sticker or per loose stickered part, and own vs buy asks only for the sheets not owned", async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  const loader = container.get(PART_BUNDLE_LOADER);
  vi.spyOn(loader, "loadCrosswalk").mockResolvedValue(STICKER_SHOP);
  vi.spyOn(loader, "loadManifest").mockResolvedValue({ disclaimer: "" } as Awaited<
    ReturnType<typeof loader.loadManifest>
  >);
  vi.spyOn(loader, "loadRealSetInputs").mockResolvedValue(null);
  const service = container.get(BOM_SERVICE);
  const bom = await service.billOfMaterials(
    {
      bomInput: threeVansAndTwoShops,
      bomRevision: () => "1",
      bomWorld: () => 0,
      itemParts: async () => null,
      placedPartsRevision: () => 0,
      placedParts: () => {
        throw new Error("this test counts no placed parts");
      },
      exportName: () => "",
    },
    { kind: "world" },
  );
  const owningTwo = await service.ownVsBuy(bom, owning(2));
  const owningFour = await service.ownVsBuy(bom, owning(4));

  expect({
    rebrickable: bom.files.rebrickableCsv.trimEnd().split("\r\n").slice(1),
    bricklink: wantedLots(bom.files.brickLinkXml),
    folded: [bom.rebrickable.folded, bom.bricklink.folded],
  }).toEqual({
    rebrickable: ["555,9999,3", "777,9999,2", "brick,4,5"],
    bricklink: ["brick ×3", "brick-printed ×2", "shop-sheet ×1", "van-sheet ×3"],
    folded: [
      { stickers: 23, sheets: 5 },
      { stickers: 21, sheets: 4 },
    ],
  });
  expect({
    owningTwo: owningTwo.shortfall.rebrickableCsv.trimEnd().split("\r\n").slice(1),
    owningTwoTotals: [owningTwo.own, owningTwo.buy],
    owningTwoOnBrickLink: wantedLots(owningTwo.shortfall.brickLinkXml),
    owningFour: owningFour.shortfall.rebrickableCsv.trimEnd().split("\r\n").slice(1),
    owningFourTotals: [owningFour.own, owningFour.buy],
  }).toEqual({
    owningTwo: ["555,9999,1", "777,9999,2", "brick,4,5"],
    owningTwoTotals: [2, 8],
    owningTwoOnBrickLink: ["brick ×3", "brick-printed ×2", "shop-sheet ×1", "van-sheet ×1"],
    owningFour: ["777,9999,2", "brick,4,5"],
    owningFourTotals: [3, 7],
  });
});
