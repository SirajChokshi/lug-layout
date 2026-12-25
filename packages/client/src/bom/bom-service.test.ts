import { Container } from "inversify";
import { expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { PART_BUNDLE_LOADER } from "@brr/catalog";
import { BOM_SERVICE } from "../tokens.ts";
import type { BillOfMaterials } from "./bom-service.ts";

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
    rebrickable: { lines: [{ quantity: 5 }], unmapped: [], thirdParty: [] },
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
