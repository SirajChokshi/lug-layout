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
  type OwnVsBuyReport,
} from "@brr/client";
import { preloadedLayoutEngine } from "@brr/client/layout-engine-testing";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { BomPanel } from "./bom-panel.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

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
      onShow: () => {},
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
      onShow: () => {},
    }),
  );

  expect(
    within(screen.getByRole("radiogroup", { name: "Count parts in" }))
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("value")),
  ).toEqual(["world", "plan"]);
});

const NO_FOLD = { stickers: 0, sheets: 0 };
const EMPTY_CATALOG = {
  lines: [],
  unmapped: [],
  custom: [],
  thirdParty: [],
  folded: NO_FOLD,
};

function partsList(changes: object = {}): BillOfMaterials {
  return {
    scope: { kind: "world" },
    name: "World 1",
    placements: 0,
    vehicles: 0,
    parts: 0,
    brought: [],
    ldraw: [],
    listed: { parts: 0, lines: 0 },
    uncounted: [],
    notCounted: [],
    unloaded: [],
    leftOut: [],
    rebrickable: EMPTY_CATALOG,
    bricklink: EMPTY_CATALOG,
    files: {},
    lsynth: [],
    shopping: null,
    tables: null,
    names: { part: () => null, color: () => null },
    ...changes,
  } as unknown as BillOfMaterials;
}

function panelIn(container: Container) {
  const service = container.get(BOM_SERVICE);
  const source = container.get(EDITOR);
  const props = {
    service,
    ownedParts: container.get(OWNED_PARTS),
    source,
    roster: container.get(CONTRIBUTOR_ROSTER),
    selectionLabel: null,
    plans: container.get(PLAN_SERVICE),
    thumbnails: null,
    onShow: () => {},
  };
  const listed = vi.spyOn(service, "billOfMaterials");
  const { rerender } = render(createElement("div"));
  let edits = 0;
  return {
    service,
    source,
    ownedParts: props.ownedParts,
    listed,
    show: (bom: BillOfMaterials, selectionLabel: string | null = null, defaultOpen = true) => {
      edits++;
      listed.mockImplementation(async (_source, scope) => ({ ...bom, scope }));
      vi.spyOn(source, "bomRevision").mockReturnValue(`edit ${edits}`);
      rerender(createElement(BomPanel, { ...props, selectionLabel, defaultOpen }));
    },
  };
}

function withoutIds(...unmapped: ReadonlyArray<object>): BillOfMaterials {
  return partsList({ rebrickable: { ...EMPTY_CATALOG, unmapped } });
}

it("lists only the parts still placed after an edit, when two assemblies share a part with no Rebrickable id", async () => {
  const motorPin = { ldrawColor: 494, quantity: 3, missing: "part" };
  const left = { ...motorPin, part: "ldraw:shared", expandedFrom: "ldraw:left-switch" };
  const right = { ...motorPin, part: "ldraw:shared", expandedFrom: "ldraw:right-switch" };
  const frog = { ...motorPin, part: "ldraw:frog", expandedFrom: "ldraw:left-switch" };
  const panel = panelIn(clientContainer());
  vi.spyOn(console, "error").mockImplementation(() => {});
  panel.show(withoutIds(left, right));
  expect(await screen.findAllByText(/shared/u)).toHaveLength(2);
  panel.show(withoutIds(frog, left));
  await screen.findByText(/frog/u);

  expect(screen.getAllByText(/shared/u)).toHaveLength(1);
});

it("counts the world while nothing is selected, and the selection again once something is", async () => {
  const panel = panelIn(clientContainer());
  panel.show(partsList(), "Straight");
  fireEvent.click(screen.getByRole("radio", { name: "Selection (Straight)" }));

  panel.show(partsList());
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "World" }).checked).toBe(true);
  await waitFor(() => expect(panel.listed.mock.lastCall?.[1]).toEqual({ kind: "world" }));

  panel.show(partsList(), "Curve");
  await waitFor(() => expect(panel.listed.mock.lastCall?.[1]).toEqual({ kind: "selection" }));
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

it("lists every left-out piece of an imported layout, counting two of one name and reason together", async () => {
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
    leftOut: [{ ...piece, quantity: 2 }],
    rebrickable: emptyCatalog("rebrickable"),
    bricklink: emptyCatalog("bricklink"),
    files: { rebrickableCsv: "", brickLinkXml: "", plainCsv: "" },
    lsynth: [],
    shopping: null,
    soldWhole: 0,
    sheetCopies: { rebrickable: new Map(), bricklink: new Map() },
    tables: null,
    names: { part: () => null, color: () => null, fileColor: () => null },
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
      onShow: () => {},
    }),
  );
  const rows = await screen.findAllByText("2× Straight from club.bbm: it is tipped 5 degrees");
  const duplicateKeys = warned.mock.calls.filter(([text]) => String(text).includes("same key"));
  warned.mockRestore();

  expect({ rows: rows.length, duplicateKeys }).toEqual({ rows: 1, duplicateKeys: [] });
});

function toBuyReport(buy: number): OwnVsBuyReport {
  return {
    lines: [
      {
        part: "ldraw:3001",
        ldrawColor: 4,
        quantity: buy,
        expandedFrom: null,
        own: 0,
        buy,
        rebrickable: null,
        inOtherMoulds: [],
      },
    ],
    own: 0,
    buy,
    inFiles: { rebrickable: buy, bricklink: buy },
    leftOut: {
      rebrickable: { noId: 0, thirdParty: 0 },
      bricklink: { noId: 0, thirdParty: 0 },
    },
    folded: { rebrickable: NO_FOLD, bricklink: NO_FOLD },
    plainParts: buy,
    unmatched: 0,
    custom: 0,
    unknown: [],
    shortfall: {},
  } as unknown as OwnVsBuyReport;
}

it("announces why a file isn't taken as the parts I own", async () => {
  const panel = panelIn(clientContainer());
  panel.show(partsList());
  const wantedList = new File([], "wanted.csv");
  wantedList.text = () => Promise.resolve("Item Type,Item No,Color ID,Qty\nP,3001,4,6\n");

  fireEvent.change(await screen.findByLabelText("Parts I own"), {
    target: { files: [wantedList] },
  });

  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe(
      "wanted.csv: the first row must name the columns Part, Color and Quantity",
    ),
  );
});

it("keeps the own vs buy list open, filtered and sorted as chosen while an edit is counted", async () => {
  const panel = panelIn(clientContainer());
  const owned = { name: "mine.csv", parts: [], total: 0, rejected: [] };
  const view = { loaded: true, owned, problem: null };
  vi.spyOn(panel.ownedParts, "load").mockResolvedValue();
  vi.spyOn(panel.ownedParts, "view").mockReturnValue(view);
  const compared = vi.spyOn(panel.service, "ownVsBuy").mockResolvedValue(toBuyReport(1));
  panel.show(partsList());
  const summary = await screen.findByText(/^Per line/u);
  fireEvent.click(summary);
  fireEvent.click(screen.getByRole("checkbox", { name: "Only parts to buy" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Sort" }), { target: { value: "part" } });

  compared.mockResolvedValue(toBuyReport(2));
  panel.show(partsList());
  await screen.findByText(/buy 2/u);

  expect(screen.getByText(/^Per line/u).closest("details")?.open).toBe(true);
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", { name: "Only parts to buy" }).checked,
  ).toBe(true);
  expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Sort" }).value).toBe("part");
});

it.each(["selection", "world"] as const)(
  "hides the previous own vs buy comparison while another %s is counted",
  async (change) => {
    const panel = panelIn(clientContainer());
    const owned = { name: "mine.csv", parts: [], total: 0, rejected: [] };
    const view = { loaded: true, owned, problem: null };
    vi.spyOn(panel.ownedParts, "load").mockResolvedValue();
    vi.spyOn(panel.ownedParts, "view").mockReturnValue(view);
    const compared = vi.spyOn(panel.service, "ownVsBuy").mockResolvedValue(toBuyReport(1));
    panel.show(partsList(), "Straight");
    if (change === "selection") {
      fireEvent.click(screen.getByRole("radio", { name: "Selection (Straight)" }));
    }
    await vi.waitFor(() => {
      expect(compared.mock.lastCall?.[0].scope.kind).toBe(change);
    });
    await screen.findByText(/buy 1/u);

    const pending = Promise.withResolvers<OwnVsBuyReport>();
    compared.mockReturnValue(pending.promise);
    if (change === "world") vi.spyOn(panel.source, "bomWorld").mockReturnValue(1);
    panel.show(
      partsList({ name: "Next", parts: 3 }),
      change === "selection" ? "Curve" : "Straight",
    );
    await vi.waitFor(() => {
      expect(compared.mock.lastCall?.[0].name).toBe("Next");
    });

    expect(screen.queryByText(/buy 1/u)).toBeNull();
    pending.resolve(toBuyReport(3));
    await screen.findByText(/buy 3/u);
  },
);

function setOpen(summary: HTMLElement, open: boolean): void {
  const details = summary.closest("details");
  if (!details) throw new Error("no fold here");
  details.open = open;
  fireEvent(details, new Event("toggle"));
}

function placedBricks(quantity: number): BillOfMaterials {
  return partsList({
    parts: quantity,
    shopping: {
      asSets: [
        {
          section: "parts",
          lines: [
            {
              key: "brick",
              id: "brick",
              label: "Brick",
              thumbnail: null,
              partsEach: 1,
              quantity,
            },
          ],
        },
      ],
      asParts: [],
      splitsSets: true,
      trackNeeded: null,
    },
  });
}

it("leaves a folded parts list's lines out of the page, and lists them as last counted once it is opened", async () => {
  const panel = panelIn(clientContainer());
  panel.show(placedBricks(1), null, false);
  await screen.findByText("1 part · 0 pieces");
  const folded = screen.queryAllByText("Brick").length;
  panel.show(placedBricks(2), null, false);
  await screen.findByText("2 parts · 0 pieces");
  const heading = screen.getByRole("heading", { name: "Parts list" });
  setOpen(heading, true);
  const opened = screen.getByText("Brick").closest("li")?.textContent;
  fireEvent.click(screen.getByRole("checkbox", { name: "Show sets as parts" }));
  setOpen(heading, false);
  setOpen(heading, true);

  expect({ folded, opened }).toEqual({ folded: 0, opened: "Brick× 2" });
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", { name: "Show sets as parts" }).checked,
  ).toBe(true);
});

it("lists the own vs buy lines only while Per line is open", async () => {
  const panel = panelIn(clientContainer());
  const owned = { name: "mine.csv", parts: [], total: 0, rejected: [] };
  vi.spyOn(panel.ownedParts, "load").mockResolvedValue();
  vi.spyOn(panel.ownedParts, "view").mockReturnValue({ loaded: true, owned, problem: null });
  vi.spyOn(panel.service, "ownVsBuy").mockResolvedValue(toBuyReport(1));
  panel.show(partsList());
  const summary = await screen.findByText("Per line (1)");
  const table = screen.getByRole("table", { hidden: true });
  const rows = () => table.querySelectorAll("tbody tr").length;
  const folded = rows();
  setOpen(summary, true);
  const open = rows();
  setOpen(summary, false);

  expect({ folded, open, foldedAgain: rows() }).toEqual({ folded: 0, open: 1, foldedAgain: 0 });
});
