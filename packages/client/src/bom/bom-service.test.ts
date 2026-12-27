import { Container } from "inversify";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { PART_BUNDLE_LOADER, type IPartBundleLoader } from "@brr/catalog";
import { BomCounter, type OwnedParts } from "@brr/domain";
import { BOM_SERVICE } from "../tokens.ts";
import {
  NO_PART_NAMES,
  type BillOfMaterials,
  type BomInput,
  type IBomSource,
  type ItemParts,
} from "./bom-service.ts";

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

function countingNoPlacedParts(bomInput: () => BomInput): IBomSource {
  return {
    bomInput,
    bomRevision: () => "1",
    bomWorld: () => 0,
    itemParts: async () => null,
    placedPartsRevision: () => 0,
    placedParts: () => {
      throw new Error("this test counts no placed parts");
    },
    exportName: () => "",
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
  const bom = await service.billOfMaterials(countingNoPlacedParts(threeVansAndTwoShops), {
    kind: "world",
  });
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

const HOSE_SHOP: Awaited<ReturnType<IPartBundleLoader["loadCrosswalk"]>> = {
  parts: new Map([
    ["ldraw:brick", { rebrickable: "brick", bricklink: "brick" }],
    ["ldraw:hose-end", { rebrickable: null, bricklink: null }],
    ["ldraw:hose-section", { rebrickable: null, bricklink: null, pieceOfPart: true }],
    ["ldraw:chain-link", { rebrickable: null, bricklink: null, pieceOfPart: true }],
  ]),
  colors: new Map([[4, { rebrickable: 4, bricklink: 5 }]]),
  thirdParty: new Map(),
};

const STATION = [
  { part: "ldraw:brick", ldrawColor: 4, quantity: 10 },
  { part: "ldraw:hose-end", ldrawColor: 4, quantity: 2 },
  { part: "ldraw:hose-section", ldrawColor: 4, quantity: 48 },
];
const WAGON = [
  { part: "ldraw:brick", ldrawColor: 4, quantity: 4 },
  { part: "ldraw:chain-link", ldrawColor: 4, quantity: 21 },
  { part: "ldraw:hose-section", ldrawColor: 4, quantity: 30 },
];
const WAGON_LSYNTH_SECTIONS = 30;

function setLine(id: string, partsEach: number, quantity: number) {
  return { key: id, id, label: id, thumbnail: null, partsEach, quantity };
}

function twoStationsAWagonAndALooseLink(): BomInput {
  const partIds = [...HOSE_SHOP.parts.keys()];
  const counter = new BomCounter(partIds, [4]);
  const place = (lines: typeof STATION, copies: number) => {
    for (const line of lines) counter.add(partIds.indexOf(line.part), 4, line.quantity * copies);
  };
  place(STATION, 2);
  place(WAGON, 1);
  counter.add(partIds.indexOf("ldraw:chain-link"), 4, 1);
  const model = (id: string, lines: typeof STATION, copies: number) => ({
    sourceId: id,
    source: `${id} from the catalog`,
    shortSource: id,
    copies,
    lines: () => lines,
  });
  const partLine = (part: string, quantity: number) => setLine(`${part}@4`, 1, quantity);
  return {
    name: "yard",
    lod: "standard",
    placements: 4,
    vehicles: 0,
    counter,
    uncounted: [],
    lsynth: [
      {
        sourceId: "wagon",
        source: "wagon from the catalog",
        shortSource: "wagon",
        label: "Brake hose",
        ldrawColor: 4,
        colorName: "Red",
        quantity: 1,
        segments: [{ part: "ldraw:hose-section", ldrawColor: 4, quantity: WAGON_LSYNTH_SECTIONS }],
      },
    ],
    models: [model("station", STATION, 2), model("wagon", WAGON, 1)],
    unloaded: [],
    leftOut: [],
    shopping: {
      asSets: [
        { section: "sets", lines: [setLine("station", 60, 2), setLine("wagon", 55, 1)] },
        { section: "parts", lines: [partLine("ldraw:chain-link", 1)] },
      ],
      asParts: [
        {
          section: "parts",
          lines: [
            partLine("ldraw:brick", 24),
            partLine("ldraw:chain-link", 22),
            partLine("ldraw:hose-end", 4),
            partLine("ldraw:hose-section", 126),
          ],
        },
      ],
      splitsSets: true,
      trackNeeded: null,
    },
    tables: null,
    names: {
      part: (id) => (id === "ldraw:chain-link" ? "Chain Link" : null),
      color: () => "Red",
      fileColor: () => null,
    },
  };
}

it("doesn't count the sections a file draws a hose or chain in as parts: they leave the totals, each set's own count, the sets shown as parts and both buying files, and are listed once per model as not counted, apart from the segments of an LSynth hose", async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  const loader = container.get(PART_BUNDLE_LOADER);
  vi.spyOn(loader, "loadCrosswalk").mockResolvedValue(HOSE_SHOP);
  vi.spyOn(loader, "loadManifest").mockResolvedValue({ disclaimer: "" } as Awaited<
    ReturnType<typeof loader.loadManifest>
  >);
  const service = container.get(BOM_SERVICE);

  const bom = await service.billOfMaterials(countingNoPlacedParts(twoStationsAWagonAndALooseLink), {
    kind: "world",
  });

  expect({
    parts: bom.parts,
    lines: bom.ldraw.map((line) => [line.part, line.quantity]),
    unmapped: bom.rebrickable.unmapped.map((line) => [line.part, line.quantity]),
    pieces: bom.pieces.map((line) => [line.shortSource, line.part, line.quantity]),
    lsynth: bom.lsynth.map((line) => [line.shortSource, line.segmentsNotCounted]),
    sets: bom.shopping?.asSets.flatMap((group) =>
      group.lines.map((line) => [line.id, line.partsEach, line.quantity]),
    ),
    asParts: bom.shopping?.asParts.flatMap((group) =>
      group.lines.map((line) => [line.id, line.quantity]),
    ),
    notCounted: bom.notCounted.map((item) => [item.source, item.item, item.quantity, item.why]),
    spreadsheet: bom.files.plainCsv.split("\r\n").filter((row) => row.includes("not counted"))
      .length,
  }).toEqual({
    parts: 28,
    lines: [
      ["ldraw:brick", 24],
      ["ldraw:hose-end", 4],
    ],
    unmapped: [["ldraw:hose-end", 4]],
    pieces: [
      ["station", "ldraw:hose-section", 96],
      ["wagon", "ldraw:chain-link", 21],
      ["placed on its own", "ldraw:chain-link", 1],
    ],
    lsynth: [["wagon", 30]],
    sets: [
      ["station", 12, 2],
      ["wagon", 4, 1],
    ],
    asParts: [
      ["ldraw:brick@4", 24],
      ["ldraw:hose-end@4", 4],
    ],
    notCounted: [
      ["wagon from the catalog", "Brake hose", 1, "lsynth"],
      ["station from the catalog", "hose-section", 96, "pieceOfPart"],
      ["wagon from the catalog", "chain-link Chain Link", 21, "pieceOfPart"],
      ["placed on its own", "chain-link Chain Link", 1, "pieceOfPart"],
    ],
    spreadsheet: 4,
  });
});

const FIGURE_SHOP: Awaited<ReturnType<IPartBundleLoader["loadCrosswalk"]>> = {
  parts: new Map([
    ["ldraw:brick", { rebrickable: "brick", bricklink: "brick" }],
    [
      "ldraw:printed-torso",
      {
        rebrickable: null,
        bricklink: "printed-torso",
        assembledAs: [
          {
            assembly: "ldraw:printed-figure",
            with: [
              { part: "ldraw:arm", color: 16, quantity: 2 },
              { part: "ldraw:hand", color: 14, quantity: 2 },
            ],
          },
        ],
      },
    ],
    ["ldraw:printed-figure", { rebrickable: "printed-figure", bricklink: null }],
    ["ldraw:arm", { rebrickable: "arm", bricklink: "arm" }],
    ["ldraw:hand", { rebrickable: "hand", bricklink: "hand" }],
    [
      "ldraw:door",
      {
        rebrickable: null,
        bricklink: null,
        components: [
          { part: "ldraw:brick", color: 16 },
          { part: "ldraw:brick", color: 14 },
        ],
      },
    ],
  ]),
  colors: new Map([
    [4, { rebrickable: 4, bricklink: 5 }],
    [14, { rebrickable: 14, bricklink: 3 }],
  ]),
  thirdParty: new Map(),
};

function twoFiguresDrawnApartASpareTorsoAndADoor(): BomInput {
  const partIds = [...FIGURE_SHOP.parts.keys()];
  const counter = new BomCounter(partIds, [4, 14]);
  const place = (part: string, ldrawColor: number, quantity: number) =>
    counter.add(partIds.indexOf(part), ldrawColor, quantity);
  place("ldraw:printed-torso", 4, 3);
  place("ldraw:arm", 4, 4);
  place("ldraw:hand", 14, 5);
  place("ldraw:brick", 4, 3);
  place("ldraw:door", 4, 1);
  return {
    name: "figures",
    lod: "standard",
    placements: 3,
    vehicles: 0,
    counter,
    uncounted: [],
    lsynth: [],
    unloaded: [],
    leftOut: [],
    shopping: null,
    tables: null,
    names: NO_PART_NAMES,
  };
}

it("counts a part a shop sells only assembled as one part to get when the plan draws all its pieces, says how many pieces that is, keeps the count of split assemblies apart from it, and matches an owned assembly", async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  const loader = container.get(PART_BUNDLE_LOADER);
  vi.spyOn(loader, "loadCrosswalk").mockResolvedValue(FIGURE_SHOP);
  vi.spyOn(loader, "loadManifest").mockResolvedValue({ disclaimer: "" } as Awaited<
    ReturnType<typeof loader.loadManifest>
  >);
  vi.spyOn(loader, "loadRealSetInputs").mockResolvedValue(null);
  const service = container.get(BOM_SERVICE);

  const bom = await service.billOfMaterials(
    countingNoPlacedParts(twoFiguresDrawnApartASpareTorsoAndADoor),
    { kind: "world" },
  );
  const owningOne = await service.ownVsBuy(bom, {
    name: "mine.csv",
    parts: [{ part: "printed-figure", color: 4, quantity: 1 }],
    total: 1,
    rejected: [],
  });

  expect({
    placed: bom.parts,
    soldAssembled: bom.soldAssembled,
    split: [bom.splitAssemblies, bom.splitParts],
    soldWhole: bom.soldWhole,
    rebrickable: bom.files.rebrickableCsv.trimEnd().split("\r\n").slice(1),
    rebrickableLeftOut: bom.rebrickable.unmapped.map((line) => [line.part, line.quantity]),
    bricklink: wantedLots(bom.files.brickLinkXml),
    assembledRows: bom.files.plainCsv.split("\r\n").filter((row) => row.includes("sold assembled")),
    ownVsBuy: [owningOne.own, owningOne.buy],
    toBuy: owningOne.shortfall.rebrickableCsv.trimEnd().split("\r\n").slice(1),
  }).toEqual({
    placed: 16,
    soldAssembled: { pieces: 10, parts: 2 },
    split: [1, 1],
    soldWhole: -8,
    rebrickable: ["brick,4,4", "brick,14,1", "hand,14,1", "printed-figure,4,2"],
    rebrickableLeftOut: [["ldraw:printed-torso", 1]],
    bricklink: ["arm ×4", "brick ×1", "brick ×4", "hand ×5", "printed-torso ×3"],
    assembledRows: [
      "ldraw:printed-figure,4,2,printed-figure,4,,5,,sold assembled: the plan draws it as 10 separate pieces",
    ],
    ownVsBuy: [1, 8],
    toBuy: ["brick,4,4", "brick,14,1", "hand,14,1", "printed-figure,4,1"],
  });
});

function modelItem(lines: ItemParts["lines"]): ItemParts {
  return { lines, lsynth: [], unresolved: 0, singlePart: false };
}

it("leaves the sections a file draws a hose or chain in out of what a library tile costs from the owned parts, and counts a part sold only assembled as one", async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  const loader = container.get(PART_BUNDLE_LOADER);
  vi.spyOn(loader, "loadCrosswalk").mockResolvedValue({
    ...FIGURE_SHOP,
    parts: new Map([...HOSE_SHOP.parts, ...FIGURE_SHOP.parts]),
  });
  vi.spyOn(loader, "loadManifest").mockResolvedValue({ disclaimer: "" } as Awaited<
    ReturnType<typeof loader.loadManifest>
  >);
  vi.spyOn(loader, "loadRealSetInputs").mockResolvedValue(null);
  const items: Readonly<Record<string, ItemParts>> = {
    station: modelItem(STATION),
    chain: modelItem([{ part: "ldraw:chain-link", ldrawColor: 4, quantity: 21 }]),
    figure: modelItem([
      { part: "ldraw:printed-torso", ldrawColor: 4, quantity: 1 },
      { part: "ldraw:arm", ldrawColor: 4, quantity: 2 },
      { part: "ldraw:hand", ldrawColor: 14, quantity: 2 },
    ]),
  };
  const budget = await container
    .get(BOM_SERVICE)
    .libraryBudget(
      {
        ...countingNoPlacedParts(twoStationsAWagonAndALooseLink),
        itemParts: async (itemId) => items[itemId] ?? null,
        placedParts: () => ({
          lod: "standard",
          counts: new Map([["station", 1]]),
          partsOf: () => modelItem(STATION),
        }),
      },
      {
        name: "mine.csv",
        parts: [{ part: "brick", color: 4, quantity: 14 }],
        total: 14,
        rejected: [],
      },
    )
    .current();
  const costs = await Promise.all(
    Object.keys(items).map(async (itemId) => {
      const item = await budget.itemParts(itemId);
      const cost = item === null ? null : budget.costOf(item);
      return [itemId, cost === null ? null : [cost.parts, cost.toBuy]] as const;
    }),
  );

  expect(Object.fromEntries(costs)).toEqual({ station: [12, 8], chain: null, figure: [1, 1] });
});
