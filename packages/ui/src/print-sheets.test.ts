import { preloadedLayoutEngine } from "@brr/client/layout-engine-testing";
import {
  EDITOR,
  mainThreadModules,
  PLAN_SERVICE,
  SHEET_SETS,
  type IPlanSheetService,
  type PlanRegion,
  type SheetFile,
  type SheetFormat,
  type SheetRequest,
} from "@brr/client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { PrintSheets } from "./print-sheets.tsx";

const useTestEngine = await preloadedLayoutEngine();

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const PLAN: PlanRegion = {
  id: "plan-1",
  name: "Plan 1",
  originChunkX: 0,
  originChunkZ: 0,
  footprint: {
    roomWidthMm: 4000,
    roomDepthMm: 3000,
    rooms: [],
    tables: [],
    obstacles: [],
    aisles: [],
  },
  maxOverhangMm: 0,
  maxReachMm: 700,
};

function field(name: string): HTMLSelectElement | HTMLInputElement {
  const element = document.querySelector(`[name="${name}"]`);
  if (!(element instanceof HTMLSelectElement || element instanceof HTMLInputElement)) {
    throw new Error(`no ${name} field`);
  }
  return element;
}

function file(name: string, pages: number, format: SheetFormat): SheetFile {
  return {
    fileName: name,
    mimeType: "application/octet-stream",
    bytes: new Uint8Array(1),
    pages,
    notes: format === "pdf" ? ['1 character prints as "?": Ω.'] : [],
  };
}

function setUp(plan: PlanRegion = PLAN, refusing: () => ReadonlyArray<string> = () => []) {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  useTestEngine(container);
  const single: SheetRequest[] = [];
  const all: Array<{ requests: ReadonlyArray<SheetRequest>; format: SheetFormat }> = [];
  const sheets: IPlanSheetService = {
    saveSetupChecklist: async () => "",
    printable: () => "",
    download: async (_source, _planId, request) => {
      const refused = refusing();
      if (refused.length > 0) return { ok: false, refused };
      single.push(request);
      return {
        ok: true,
        file: file(`${request.selection.name}.${request.format}`, 3, request.format),
      };
    },
    downloadAll: async (_source, _planId, requests, format) => {
      const refused = refusing();
      if (refused.length > 0) return { ok: false, refused };
      all.push({ requests, format });
      return { ok: true, file: file(`all.${format}`, 9, format) };
    },
  };
  const downloads: string[] = [];
  Object.defineProperty(URL, "createObjectURL", { configurable: true, value: () => "blob:sheet" });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: () => {} });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.download);
  });
  const sheetSets = container.get(SHEET_SETS);
  render(createElement(PrintSheets, { editor: container.get(EDITOR), sheets, sheetSets, plan }));
  return { single, all, downloads, sheetSets, plans: container.get(PLAN_SERVICE) };
}

it("downloads the sheet chosen with its saved layers, layout and format, remembers edits to it, and downloads every sheet in one file", async () => {
  const { single, all, downloads, sheetSets } = setUp();
  const download = screen.getByRole("button", { name: "Download sheet" });

  fireEvent.click(download);
  const note = (await screen.findByText(/prints as "\?"/u)).textContent;
  const tablePlan = sheetSets.sets(PLAN.id).find((set) => set.name === "Table plan");
  fireEvent.change(field("sheet-set"), { target: { value: tablePlan?.id } });
  const tablePlanForm = {
    content: field("sheet-content").value,
    area: field("sheet-area").value,
    layout: field("sheet-layout").value,
    paper: field("sheet-paper").value,
    scaleDisabled: field("sheet-scale").disabled,
  };
  fireEvent.change(field("sheet-name"), { target: { value: "Setup crew" } });
  fireEvent.click(field("sheet-layer-obstacles"));
  fireEvent.change(field("sheet-format"), { target: { value: "svg" } });
  fireEvent.click(download);
  await screen.findByText(/^Saved 3 pages as Setup crew\.svg/u);
  fireEvent.click(screen.getByRole("button", { name: "Download all sheets" }));
  await screen.findByText(/^Saved 9 pages as all\.svg/u);

  expect(single.map(({ selection, layout, format }) => ({ selection, layout, format }))).toEqual([
    {
      selection: {
        name: "Main plan",
        content: "placements",
        area: { kind: "tables" },
        layers: sheetSets.sets(PLAN.id)[0]?.layers,
      },
      layout: { kind: "fit", paper: "a3", orientation: "auto" },
      format: "pdf",
    },
    {
      selection: {
        name: "Setup crew",
        content: "tables",
        area: { kind: "room" },
        layers: ["room", "aisles", "tables", "dimensions", "table-numbers"],
      },
      layout: { kind: "fit", paper: "a3", orientation: "auto" },
      format: "svg",
    },
  ]);
  expect(note).toBe('1 character prints as "?": Ω.');
  expect(tablePlanForm).toEqual({
    content: "tables",
    area: "room",
    layout: "fit",
    paper: "a3",
    scaleDisabled: true,
  });
  expect(all).toEqual([
    {
      requests: [
        single[0],
        expect.objectContaining({
          selection: expect.objectContaining({
            name: "Table setup sheets",
            area: { kind: "each-table" },
          }),
        }),
        single[1],
      ],
      format: "svg",
    },
  ]);
  expect(downloads).toEqual(["Main plan.pdf", "Setup crew.svg", "all.svg"]);
});

it("downloads an image at the whole pixels per stud chosen as a PNG, and refuses a count past the one that draws at 1:1", async () => {
  const { single, downloads } = setUp();
  const download = screen.getByRole("button", { name: "Download sheet" });

  fireEvent.change(field("sheet-layout"), { target: { value: "image" } });
  const imageForm = {
    format: field("sheet-format").value,
    pixelsDisabled: field("sheet-pixels-per-stud").disabled,
    paperDisabled: field("sheet-paper").disabled,
  };
  fireEvent.change(field("sheet-pixels-per-stud"), { target: { value: "33" } });
  const refused = {
    single: download.hasAttribute("disabled"),
    message: screen.queryByText(/1 to 32 whole pixels per stud/u) !== null,
  };
  fireEvent.change(field("sheet-pixels-per-stud"), { target: { value: "16" } });
  fireEvent.click(download);
  const saved = await screen.findByText(/^Saved 3 pages as Main plan\.png/u);

  expect(imageForm).toEqual({ format: "png", pixelsDisabled: false, paperDisabled: true });
  expect(refused).toEqual({ single: true, message: true });
  expect(single.map(({ layout, format }) => ({ layout, format }))).toEqual([
    { layout: { kind: "image", pixelsPerStud: 16 }, format: "png" },
  ]);
  expect(saved.textContent).toBe("Saved 3 pages as Main plan.png");
  expect(downloads).toEqual(["Main plan.png"]);
});

it("offers a tiled sheet the scales a metric scale ruler carries, 1:25 and 1:75 among them, and downloads at the one chosen", async () => {
  const { single } = setUp();

  fireEvent.change(field("sheet-layout"), { target: { value: "tiled" } });
  const offered = [...field("sheet-scale").querySelectorAll("option")].map((option) => option.text);
  fireEvent.change(field("sheet-scale"), { target: { value: "25" } });
  fireEvent.click(screen.getByRole("button", { name: "Download sheet" }));
  await screen.findByText(/^Saved 3 pages as Main plan\.pdf/u);

  expect(offered).toEqual(["1:1", "1:2", "1:5", "1:10", "1:20", "1:25", "1:50", "1:75", "1:100"]);
  expect(single.map(({ layout }) => layout)).toEqual([
    { kind: "tiled", paper: "a3", orientation: "auto", denominator: 25, overlapMm: 10 },
  ]);
});

it("adds and deletes sheets, and refuses to download a tiling whose overlap the registration marks can't fit in", () => {
  const { sheetSets } = setUp();

  fireEvent.click(screen.getByRole("button", { name: "Add sheet" }));
  const added = { chosen: field("sheet-name").value, count: sheetSets.sets(PLAN.id).length };
  fireEvent.change(field("sheet-layout"), { target: { value: "tiled" } });
  fireEvent.change(field("sheet-overlap"), { target: { value: "2" } });
  const refused = {
    single: screen.getByRole("button", { name: "Download sheet" }).hasAttribute("disabled"),
    all: screen.getByRole("button", { name: "Download all sheets" }).hasAttribute("disabled"),
    message: screen.queryByText(/registration marks fit inside it/u) !== null,
  };
  fireEvent.click(screen.getByRole("button", { name: "Delete sheet" }));

  expect(added).toEqual({ chosen: "Sheet 4", count: 4 });
  expect(refused).toEqual({ single: true, all: true, message: true });
  expect(sheetSets.sets(PLAN.id).map((set) => set.name)).toEqual([
    "Main plan",
    "Table setup sheets",
    "Table plan",
  ]);
  expect(field("sheet-name").value).toBe("Main plan");
});

const SHEET_EDIT_FIELDS = [
  "sheet-name",
  "sheet-content",
  "sheet-area",
  "sheet-layout",
  "sheet-paper",
  "sheet-orientation",
  "sheet-scale",
  "sheet-overlap",
  "sheet-pixels-per-stud",
  "sheet-format",
];

function enabledEditControls(): ReadonlyArray<string> {
  const fields = SHEET_EDIT_FIELDS.filter((name) => !field(name).matches(":disabled"));
  const layers = [...document.querySelectorAll<HTMLInputElement>('input[name^="sheet-layer-"]')]
    .filter((box) => !box.matches(":disabled"))
    .map((box) => box.name);
  const buttons = ["Add sheet", "Delete sheet"].filter(
    (name) => !screen.getByRole("button", { name }).matches(":disabled"),
  );
  return [...fields, ...layers, ...buttons];
}

it("shows a plan's sheets read-only while another tab's save reloads the world, with every edit control disabled and no edit reaching the sheets or throwing, and gives the controls back once the reloaded sheets land", async () => {
  const { sheetSets, plans } = setUp();
  const names = () => sheetSets.sets(PLAN.id).map((set) => set.name);
  const shownNames = () => [...field("sheet-set").querySelectorAll("option")].map((o) => o.text);
  const before = names();
  const thrown: string[] = [];
  const caught = (event: ErrorEvent): void => {
    thrown.push(event.message);
  };
  window.addEventListener("error", caught);
  const reloaded = Promise.withResolvers<null>();

  act(() => {
    plans.reload({ regions: [], activePlanId: null, tableTypes: [] });
    sheetSets.showWorld({
      load: () => reloaded.promise,
      save: () => undefined,
      refused: () => undefined,
    });
  });
  const whileReloading = {
    enabled: enabledEditControls(),
    chooserEnabled: !field("sheet-set").disabled,
    loadingLine: screen.queryByText(/Loading this world's sheets/u) !== null,
    shown: shownNames(),
  };
  fireEvent.change(field("sheet-name"), { target: { value: "Mine" } });
  fireEvent.change(field("sheet-format"), { target: { value: "svg" } });
  fireEvent.click(field("sheet-layer-obstacles"));
  fireEvent.click(screen.getByRole("button", { name: "Add sheet" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete sheet" }));
  const afterEdits = { thrown: [...thrown], names: names() };
  await act(async () => {
    reloaded.resolve(null);
    await reloaded.promise;
  });
  window.removeEventListener("error", caught);

  expect({ whileReloading, afterEdits, landed: enabledEditControls() }).toEqual({
    whileReloading: { enabled: [], chooserEnabled: true, loadingLine: false, shown: before },
    afterEdits: { thrown: [], names: before },
    landed: expect.arrayContaining(["sheet-name", "sheet-format", "Add sheet", "Delete sheet"]),
  });
});

function savedLine(): string | null {
  return screen.queryByText(/^Saved /u)?.textContent ?? null;
}

it("clears what the last download saved when a sheet is added or deleted, as it does when another sheet is chosen", async () => {
  setUp();
  const download = screen.getByRole("button", { name: "Download sheet" });

  fireEvent.click(download);
  await screen.findByText(/^Saved /u);
  fireEvent.click(screen.getByRole("button", { name: "Add sheet" }));
  const afterAdd = savedLine();
  fireEvent.click(download);
  await screen.findByText(/^Saved /u);
  fireEvent.click(screen.getByRole("button", { name: "Delete sheet" }));
  const afterDelete = savedLine();

  expect({ afterAdd, afterDelete }).toEqual({ afterAdd: null, afterDelete: null });
});

function refusedLines(): ReadonlyArray<string | null> {
  return [...document.querySelectorAll("[data-sheet-refused]")].map((line) => line.textContent);
}

it("clears a refused download's line once the sheet is changed", async () => {
  setUp(PLAN, () => ["Too big for one PDF page: use Tiled at 1:1"]);
  fireEvent.click(screen.getByRole("button", { name: "Download sheet" }));
  await vi.waitFor(() =>
    expect(refusedLines()).toEqual(["Too big for one PDF page: use Tiled at 1:1"]),
  );
  fireEvent.change(field("sheet-layout"), { target: { value: "tiled" } });

  expect(refusedLines()).toEqual([]);
});

it.each(["Download sheet", "Download all sheets"])(
  "says why when %s fails, and saves nothing",
  async (name) => {
    const { downloads } = setUp(PLAN, () => {
      throw new Error("The source image could not be decoded.");
    });
    fireEvent.click(screen.getByRole("button", { name }));
    await vi.waitFor(() =>
      expect(refusedLines()).toEqual([
        "The download failed: The source image could not be decoded. Try again, or choose another layout or format.",
      ]),
    );

    expect(downloads).toEqual([]);
  },
);

it("keeps a sheet's paper and orientation through a change of layout to Image and back, and its pixels per stud through a change to Fit and back, for one sheet and for all", async () => {
  const { single, all } = setUp();
  const download = screen.getByRole("button", { name: "Download sheet" });

  fireEvent.change(field("sheet-orientation"), { target: { value: "landscape" } });
  fireEvent.change(field("sheet-layout"), { target: { value: "image" } });
  fireEvent.change(field("sheet-pixels-per-stud"), { target: { value: "5" } });
  fireEvent.change(field("sheet-layout"), { target: { value: "fit" } });
  const backOnPaper = {
    paper: field("sheet-paper").value,
    orientation: field("sheet-orientation").value,
  };
  fireEvent.change(field("sheet-format"), { target: { value: "pdf" } });
  fireEvent.click(download);
  await screen.findByText(/^Saved 3 pages as Main plan\.pdf/u);
  fireEvent.click(screen.getByRole("button", { name: "Download all sheets" }));
  await screen.findByText(/^Saved 9 pages as all\.pdf/u);
  fireEvent.change(field("sheet-layout"), { target: { value: "image" } });
  const backToImage = field("sheet-pixels-per-stud").value;

  expect({ backOnPaper, backToImage }).toEqual({
    backOnPaper: { paper: "a3", orientation: "landscape" },
    backToImage: "5",
  });
  expect(single.map(({ layout }) => layout)).toEqual([
    { kind: "fit", paper: "a3", orientation: "landscape" },
  ]);
  expect(all.flatMap(({ requests }) => requests.map(({ layout }) => layout))).toEqual([
    { kind: "fit", paper: "a3", orientation: "landscape" },
    { kind: "fit", paper: "a4", orientation: "auto" },
    { kind: "fit", paper: "a3", orientation: "auto" },
  ]);
});

it("asks for an image at the largest pixels per stud that fits one image until a count is typed, and again once the count is cleared", async () => {
  const { single } = setUp();
  const download = screen.getByRole("button", { name: "Download sheet" });

  fireEvent.change(field("sheet-layout"), { target: { value: "image" } });
  const untouched = field("sheet-pixels-per-stud").value;
  fireEvent.click(download);
  await screen.findByText(/^Saved 3 pages as Main plan\.png/u);
  fireEvent.change(field("sheet-pixels-per-stud"), { target: { value: "8" } });
  fireEvent.click(download);
  fireEvent.change(field("sheet-pixels-per-stud"), { target: { value: "" } });
  fireEvent.click(download);
  await vi.waitFor(() => expect(single).toHaveLength(3));

  expect(untouched).toBe("");
  expect(single.map(({ layout }) => layout)).toEqual([
    { kind: "image", pixelsPerStud: "auto" },
    { kind: "image", pixelsPerStud: 8 },
    { kind: "image", pixelsPerStud: "auto" },
  ]);
});

it("offers the tables, each table, the room and every one of the plan's tables as the area a sheet draws, and downloads the area chosen", async () => {
  const withTables: PlanRegion = {
    ...PLAN,
    footprint: {
      ...PLAN.footprint,
      tables: [
        {
          id: "t1",
          number: 1,
          name: "Table 1",
          rect: { x: 0, z: 0, width: 1800, depth: 750 },
          heightMm: 750,
        },
        {
          id: "t2",
          number: 2,
          name: "North wall",
          rect: { x: 0, z: 750, width: 1800, depth: 750 },
          heightMm: 750,
        },
      ],
    },
  };
  const { single } = setUp(withTables);
  const area = field("sheet-area");
  const offered = [...(area instanceof HTMLSelectElement ? area.options : [])].map(
    (option) => option.text,
  );
  fireEvent.change(area, { target: { value: "table:t2" } });
  fireEvent.click(screen.getByRole("button", { name: "Download sheet" }));
  await screen.findByText(/^Saved 3 pages as Main plan\.pdf/u);

  expect(offered).toEqual(["The tables", "Each table", "The room", "Table 1 only", "Table 2 only"]);
  expect(single.map((request) => request.selection.area)).toEqual([
    { kind: "table", tableId: "t2" },
  ]);
});

it("says each saved file as polite status, and says it again when the same sheet is downloaded again", async () => {
  setUp();
  const download = screen.getByRole("button", { name: "Download sheet" });
  const status = screen.getByRole("status");
  const before = status.textContent;
  fireEvent.click(download);
  const whileSaving = status.textContent;
  await screen.findByText(/^Saved 3 pages as Main plan\.pdf/u);
  const saved = status.textContent;
  fireEvent.click(download);
  const again = status.textContent;
  await screen.findByText(/^Saved 3 pages as Main plan\.pdf/u);

  expect({ before, whileSaving, saved, again, savedAgain: status.textContent }).toEqual({
    before: "",
    whileSaving: "",
    saved: 'Saved 3 pages as Main plan.pdf · print at 100%1 character prints as "?": Ω.',
    again: "",
    savedAgain: 'Saved 3 pages as Main plan.pdf · print at 100%1 character prints as "?": Ω.',
  });
});

it("shows why a sheet can't be written and downloads nothing, then downloads once it can be", async () => {
  const tooLarge = "Too big for one PDF page (6,037 × 4,028 mm): use Tiled at 1:1, or SVG.";
  let refusing = true;
  const { single, all, downloads } = setUp(PLAN, () => (refusing ? [tooLarge] : []));

  fireEvent.click(screen.getByRole("button", { name: "Download sheet" }));
  fireEvent.click(screen.getByRole("button", { name: "Download all sheets" }));
  await screen.findByText(tooLarge);
  const refused = [...document.querySelectorAll("[data-sheet-refused]")].map(
    (line) => line.textContent,
  );
  expect({ refused, single: single.length, all: all.length, downloads }).toEqual({
    refused: [tooLarge],
    single: 0,
    all: 0,
    downloads: [],
  });

  refusing = false;
  fireEvent.click(screen.getByRole("button", { name: "Download sheet" }));
  await screen.findByText(/^Saved /u);
  expect({
    refused: document.querySelectorAll("[data-sheet-refused]").length,
    downloads: downloads.length,
  }).toEqual({ refused: 0, downloads: 1 });
});

it("says why a sheet can't be written as polite status, and says it again when the same sheet is refused again", async () => {
  const tooLarge = "Too big for one PDF page (6,037 × 4,028 mm): use Tiled at 1:1, or SVG.";
  setUp(PLAN, () => [tooLarge]);
  const download = screen.getByRole("button", { name: "Download sheet" });
  const status = screen.getByRole("status");
  fireEvent.click(download);
  const whileWriting = status.textContent;
  await screen.findByText(tooLarge);
  const refused = status.textContent;
  fireEvent.click(download);
  const again = status.textContent;
  await screen.findByText(tooLarge);

  expect({ whileWriting, refused, again, refusedAgain: status.textContent }).toEqual({
    whileWriting: "",
    refused: tooLarge,
    again: "",
    refusedAgain: tooLarge,
  });
});
