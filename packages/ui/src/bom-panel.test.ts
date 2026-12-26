import {
  BOM_SERVICE,
  CONTRIBUTOR_ROSTER,
  EDITOR,
  mainThreadModules,
  OWNED_PARTS,
  PLAN_SERVICE,
  type BillOfMaterials,
  type CatalogBom,
  type IBomService,
} from "@brr/client";
import { preloadedLayoutEngine } from "@brr/client/layout-engine-testing";
import { cleanup, render, screen, within } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { BomPanel } from "./bom-panel.tsx";

afterEach(cleanup);

const useTestEngine = await preloadedLayoutEngine();

function clientContainer(): Container {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  useTestEngine(container);
  return container;
}

it("counts the parts list only after the next frame has been shown", async () => {
  const container = clientContainer();
  const service = container.get(BOM_SERVICE);
  const counted = vi.spyOn(service, "billOfMaterials");
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.push(callback);
    return frames.length;
  });
  render(
    createElement(BomPanel, {
      service,
      ownedParts: container.get(OWNED_PARTS),
      source: container.get(EDITOR),
      selectionLabel: null,
      plans: container.get(PLAN_SERVICE),
      thumbnails: null,
      roster: container.get(CONTRIBUTOR_ROSTER),
    }),
  );
  const beforeFrame = counted.mock.calls.length;
  for (const frame of frames.splice(0)) frame(performance.now());
  const duringFrame = counted.mock.calls.length;
  await new Promise((resolve) => setTimeout(resolve, 0));
  const afterFrame = counted.mock.calls.length;
  vi.restoreAllMocks();

  expect({ beforeFrame, duringFrame, afterFrame }).toEqual({
    beforeFrame: 0,
    duringFrame: 0,
    afterFrame: 1,
  });
});

it("groups the parts list's scope choices under one name", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  render(
    createElement(BomPanel, {
      service: container.get(BOM_SERVICE),
      ownedParts: container.get(OWNED_PARTS),
      source: container.get(EDITOR),
      roster: container.get(CONTRIBUTOR_ROSTER),
      selectionLabel: null,
      plans,
      thumbnails: null,
    }),
  );

  expect(
    within(screen.getByRole("radiogroup", { name: "Count parts in" }))
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("value")),
  ).toEqual(["world", "plan"]);
});

function emptyCatalog(system: CatalogBom["system"]): CatalogBom {
  return {
    system,
    lines: [],
    unmapped: [],
    custom: [],
    thirdParty: [],
    folded: { stickers: 0, sheets: 0 },
  };
}

it("lists every left-out piece of an imported layout, two of one name and reason included, each under its own key", async () => {
  const container = clientContainer();
  const piece = { layout: "club.bbm", name: "Straight", reason: "it is tipped 5 degrees" };
  const bom: BillOfMaterials = {
    name: "World 1",
    scope: { kind: "world" },
    brought: [],
    broughtTables: [],
    layout: "World 1",
    disclaimer: "",
    lod: "standard",
    placements: 0,
    vehicles: 0,
    parts: 0,
    splitAssemblies: 0,
    splitParts: 0,
    ldraw: [],
    listed: { parts: 0, lines: 0 },
    uncounted: [],
    notCounted: [],
    unloaded: [],
    leftOut: [piece, piece],
    rebrickable: emptyCatalog("rebrickable"),
    bricklink: emptyCatalog("bricklink"),
    files: { rebrickableCsv: "", brickLinkXml: "", plainCsv: "" },
    lsynth: [],
    shopping: null,
    soldWhole: 0,
    sheetCopies: { rebrickable: new Map(), bricklink: new Map() },
    tables: null,
    names: { part: () => null, color: () => null },
  };
  const service: IBomService = {
    billOfMaterials: async () => bom,
    ownVsBuy: () => Promise.reject(new Error("not used")),
    libraryBudget: () => {
      throw new Error("not used");
    },
  };
  const warned = vi.spyOn(console, "error").mockImplementation(() => undefined);
  render(
    createElement(BomPanel, {
      service,
      ownedParts: container.get(OWNED_PARTS),
      source: container.get(EDITOR),
      roster: container.get(CONTRIBUTOR_ROSTER),
      selectionLabel: null,
      plans: null,
      thumbnails: null,
    }),
  );
  const rows = await screen.findAllByText("Straight from club.bbm: it is tipped 5 degrees");
  const duplicateKeys = warned.mock.calls.filter(([text]) => String(text).includes("same key"));
  warned.mockRestore();

  expect({ rows: rows.length, duplicateKeys }).toEqual({ rows: 2, duplicateKeys: [] });
});
