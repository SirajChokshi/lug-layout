import { WORLD_REPOSITORY } from "@brr/storage";
import { afterEach, expect, it, vi } from "vitest";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import type { SheetDownload } from "../plan/plan-sheet-service.ts";
import type { SheetRequest } from "../sheets/sheet-document.ts";
import { WHOLE_PLAN_SELECTION } from "../sheets/sheet-sets.ts";
import { BOM_SERVICE, OUTCOMES, PLAN_SERVICE, PLAN_SHEET_SERVICE, SHEET_SETS } from "../tokens.ts";
import { LAYOUT_ENGINE_STOPPED } from "./layout-link.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

const TIMEOUT_MS = 120_000;
const MODEL = "my-custom-tower.ldr";
const SHEET: SheetRequest = {
  selection: WHOLE_PLAN_SELECTION,
  layout: { kind: "whole" },
  format: "svg",
};
const disposals: Array<() => void> = [];

afterEach(() => {
  for (const dispose of disposals.splice(0)) dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function plannedWorld() {
  const wires: Wire[] = [];
  const { editor, backend, container } = await editorOn(wires, true);
  disposals.push(() => editor.dispose());
  const frames = async (): Promise<void> => {
    await settle(wires);
    if (editor.snapshot().status === "ready") editor["frameWork"](performance.now());
    await settle(wires);
  };
  const finished = async <T>(pending: Promise<T>): Promise<T> => {
    const done = { value: false };
    const mark = (): void => {
      done.value = true;
    };
    void pending.then(mark, mark);
    while (!done.value) {
      await frames();
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    return pending;
  };
  const bytes = new TextEncoder().encode(
    [
      "0 My custom tower",
      `0 Name: ${MODEL}`,
      "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 14 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "",
    ].join("\n"),
  );
  expect(await finished(editor.importModelFile({ name: MODEL, bytes }))).toBe(true);
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error("the custom tower didn't import");
  const place = async (x: number): Promise<void> => {
    const before = editor.snapshot().placements;
    await finished(chosen(editor, item));
    backend.aim(x, 0);
    editor.pointerMove(0, 0);
    for (let k = 0; k < 100 && editor.snapshot().hover?.placement?.accepted !== true; k++) {
      editor.pointerMove(0, 0);
      await frames();
    }
    editor.click(0, 0, 0);
    for (let k = 0; k < 100 && editor.snapshot().placements === before; k++) await frames();
    expect(editor.snapshot().placements).toBe(before + 1);
    editor.chooseItem(null);
    await frames();
  };
  await place(0);

  const plans = container.get(PLAN_SERVICE);
  const sheets = container.get(PLAN_SHEET_SERVICE);
  const repository = container.get(WORLD_REPOSITORY);
  const drawTable = async (): Promise<string> => {
    const { planId } = plans.drawTable({ minX: -640, minZ: -640, maxX: 640, maxZ: 640 });
    await frames();
    return planId;
  };
  const planId = await drawTable();
  const wire = wires.at(-1);
  if (!wire) throw new Error("no layout worker");
  const holdEdit = async (): Promise<void> => {
    await finished(chosen(editor, trackToolId("ldraw:74746")));
    editor.setTrackBuildPiers(false);
    backend.aim(-480, 320);
    editor.pointerMove(0, 0);
    await frames();
    editor.dragStart(0, 0);
    await frames();
    backend.aim(480, 320);
    editor.dragMove(0, 0);
    await frames();
    wire.holdMain = true;
    editor.dragEnd(0, 0, 0);
    await frames();
    editor.dropTrackEnd();
    editor.chooseItem(null);
    await frames();
  };
  const held = async (pending: Promise<unknown>): Promise<boolean> => {
    const ended = { value: false };
    const mark = (): void => {
      ended.value = true;
    };
    void pending.then(mark, mark);
    for (let k = 0; k < 20; k++) {
      await frames();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    return !ended.value;
  };
  const release = (): void => {
    wire.holdMain = false;
  };
  const sheetOf = (download: SheetDownload) => {
    if (!download.ok) throw new Error(download.refused.join(" "));
    return {
      file: download.file.fileName,
      showsModel: new TextDecoder().decode(download.file.bytes).includes(MODEL),
    };
  };
  const planFileOf = async (pending: ReturnType<typeof editor.exportPlan>) => {
    const saved = await finished(pending);
    if (!saved) throw new Error(editor.snapshot().fileError ?? "the plan wasn't saved");
    const archive = await repository.readPlanArchive(saved.bytes);
    if (!archive.ok) throw new Error("the plan file couldn't be read");
    return { file: saved.fileName, showsModel: archive.value.outputs["plan.svg"].includes(MODEL) };
  };
  const whilePartsAreCounted = (act: () => void): void => {
    const boms = container.get(BOM_SERVICE);
    const count = boms.billOfMaterials.bind(boms);
    vi.spyOn(boms, "billOfMaterials").mockImplementationOnce(async (source, scope) => {
      const list = await count(source, scope);
      act();
      return list;
    });
  };
  const savedPlan = async (pending: ReturnType<typeof editor.exportPlan>) => {
    const saved = await finished(pending);
    const archive = saved && (await repository.readPlanArchive(saved.bytes));
    const opened = archive?.ok ? archive.value : null;
    const plan = opened?.manifest.plan;
    return {
      file: saved?.fileName,
      plan: plan?.name,
      tables: plan?.footprint.tables.length,
      models: opened?.shards.flatMap(({ placements }) => placements).length,
      printed: plan && opened?.outputs["plan.svg"].includes(plan.name),
      printSheets: opened?.manifest.sheets,
      issues: archive && !archive.ok ? archive.issues : undefined,
      said: container.get(OUTCOMES).latest()?.text.headline,
      error: editor.snapshot().fileError,
    };
  };
  return {
    editor,
    plans,
    sheetSets: container.get(SHEET_SETS),
    whilePartsAreCounted,
    savedPlan,
    place,
    sheets,
    planId,
    wire,
    frames,
    finished,
    drawTable,
    holdEdit,
    held,
    release,
    sheetOf,
    planFileOf,
  };
}

it(
  "exports the world a sheet download or plan save started in when another world with the same plan id opens meanwhile",
  async () => {
    const world = await plannedWorld();
    const { editor, sheets, planId, finished, sheetOf, planFileOf } = world;
    const first = editor.snapshot().world?.id ?? "";
    const sheet = sheetOf(await finished(sheets.download(editor, planId, SHEET)));
    const all = sheetOf(await finished(sheets.downloadAll(editor, planId, [SHEET], "svg")));
    const plan = await planFileOf(editor.exportPlan(planId));
    expect([sheet.showsModel, all.showsModel, plan.showsModel]).toEqual([true, true, true]);

    expect(await finished(editor.newWorld("Second"))).toBe(true);
    expect(await world.drawTable()).toBe(planId);
    const second = editor.snapshot().world?.id ?? "";
    expect(sheetOf(await finished(sheets.download(editor, planId, SHEET))).showsModel).toBe(false);

    const whileSwitching = async <T>(start: () => Promise<T>): Promise<T> => {
      expect(await finished(editor.openWorld(first))).toBe(true);
      await world.frames();
      await world.holdEdit();
      const exporting = start();
      const switching = editor.openWorld(second);
      expect(await world.held(exporting)).toBe(true);
      world.release();
      const exported = await finished(exporting);
      expect(await finished(switching)).toBe(true);
      expect(editor.snapshot().world?.id).toBe(second);
      return exported;
    };

    expect({
      sheet: sheetOf(await whileSwitching(() => sheets.download(editor, planId, SHEET))),
      all: sheetOf(await whileSwitching(() => sheets.downloadAll(editor, planId, [SHEET], "svg"))),
      plan: await planFileOf(whileSwitching(() => editor.exportPlan(planId))),
    }).toEqual({ sheet, all, plan });
  },
  TIMEOUT_MS,
);

it.each([
  ["sheet download", ["sheet"]],
  ["plan save", ["plan"]],
  ["sheet download and the plan save behind it", ["sheet", "plan"]],
] as const)(
  "ends a waiting %s with an error when the layout engine stops",
  async (_name, kinds) => {
    const { editor, sheets, planId, wire, finished, holdEdit, held } = await plannedWorld();
    await holdEdit();
    const exports = kinds.map((kind) =>
      kind === "sheet"
        ? sheets.download(editor, planId, SHEET).then(
            () => "exported",
            (error: unknown) => String(error),
          )
        : editor
            .exportPlan(planId)
            .then((saved) => (saved ? "exported" : editor.snapshot().fileError)),
    );
    expect(await held(Promise.all(exports))).toBe(true);

    wire.fail(LAYOUT_ENGINE_STOPPED);

    expect({
      outcomes: await finished(Promise.all(exports)),
      status: editor.snapshot().status,
    }).toEqual({
      outcomes: kinds.map((_, k) =>
        expect.stringContaining(k === 0 ? LAYOUT_ENGINE_STOPPED : "saving the plan failed"),
      ),
      status: "stopped",
    });
  },
  TIMEOUT_MS,
);

it(
  "saves a plan of stacked models once the layout worker answers the support check",
  async () => {
    const { editor, place, planId, wire, held, release, planFileOf } = await plannedWorld();
    await place(0);
    expect(Array.from(editor.dump().placements.yPlates).filter((y) => y > 0)).toHaveLength(1);
    wire.holdMain = true;
    const exporting = editor.exportPlan(planId);
    const waiting = await held(exporting);
    release();
    expect(waiting).toBe(true);
    expect((await planFileOf(exporting)).showsModel).toBe(true);
  },
  TIMEOUT_MS,
);

type PlannedWorld = Awaited<ReturnType<typeof plannedWorld>>;

const PLAN_SAVE_WAITS: ReadonlyArray<
  readonly [
    waiting: string,
    saveWhile: (
      world: PlannedWorld,
      id: string,
      act: () => void,
    ) => ReturnType<PlannedWorld["savedPlan"]>,
  ]
> = [
  [
    "the layout worker works out what holds its models up",
    async ({ editor, wire, held, release, savedPlan }, id, act) => {
      wire.holdMain = true;
      const exporting = editor.exportPlan(id);
      expect(await held(exporting)).toBe(true);
      act();
      release();
      return savedPlan(exporting);
    },
  ],
  [
    "its parts are counted",
    ({ editor, whilePartsAreCounted, savedPlan }, id, act) => {
      whilePartsAreCounted(act);
      return savedPlan(editor.exportPlan(id));
    },
  ],
];

async function stationSavedWhileDeleting(
  deleted: "Yard" | "Station",
  saveWhile: (typeof PLAN_SAVE_WAITS)[number][1],
) {
  const world = await plannedWorld();
  const { plans, sheetSets, frames, place } = world;
  const room = { roomWidthMm: 1000, roomDepthMm: 1000, originChunkX: 40, originChunkZ: 40 };
  plans.removePlan(world.planId);
  plans.createPlan({ name: "Yard", ...room });
  const station = plans.createPlan({ name: "Station", ...room, originChunkX: 0, originChunkZ: 0 });
  plans.drawTable({ minX: -640, minZ: -640, maxX: 640, maxZ: 640 });
  await place(0);
  plans.createPlan({ name: "Harbour", ...room, originChunkX: 80 });
  await frames();
  await vi.waitFor(() => expect(sheetSets.loading()).toBe(false));
  const { id } = sheetSets.add(station);
  sheetSets.update(station, id, { name: "Station sheet" });
  const idOf = (name: string) => plans.plans().find((plan) => plan.name === name)?.id ?? "";
  const { printSheets, ...saved } = await saveWhile(world, station, () =>
    plans.removePlan(idOf(deleted)),
  );
  return {
    left: plans.plans().map(({ name }) => name),
    ...saved,
    lastPrintSheet: printSheets?.at(-1)?.name,
  };
}

it.each(PLAN_SAVE_WAITS)(
  "saves the plan it was asked for when an earlier plan is deleted while %s, and none when that plan itself is",
  async (_waiting, saveWhile) => {
    expect({
      earlier: await stationSavedWhileDeleting("Yard", saveWhile),
      itself: await stationSavedWhileDeleting("Station", saveWhile),
    }).toEqual({
      earlier: {
        left: ["Station", "Harbour"],
        file: "World-1.station.brrplan.zip",
        plan: "Station",
        tables: 1,
        models: 2,
        printed: true,
        lastPrintSheet: "Station sheet",
        said: 'Saved plan "Station" to World-1.station.brrplan.zip',
        error: null,
      },
      itself: {
        left: ["Yard", "Harbour"],
        said: "Save the plan file",
        error:
          'Save the plan file: "Station" is no longer open · open it again or export another plan',
      },
    });
  },
  TIMEOUT_MS,
);

async function secondTablesSheetSaved(removed: "first" | "second") {
  const { editor, plans, planId, sheetSets, frames, whilePartsAreCounted, savedPlan } =
    await plannedWorld();
  plans.drawTable({ minX: 1280, minZ: -640, maxX: 2560, maxZ: 640 });
  await frames();
  const [first, second] =
    plans
      .plans()
      .find((plan) => plan.id === planId)
      ?.footprint.tables.map(({ id }) => id) ?? [];
  if (first === undefined || second === undefined) throw new Error("the plan has two tables");
  await vi.waitFor(() => expect(sheetSets.loading()).toBe(false));
  const { id } = sheetSets.add(planId);
  const area = { kind: "table", tableId: second } as const;
  sheetSets.update(planId, id, { name: "Second table", area });
  if (removed === "first") {
    whilePartsAreCounted(() => plans.removeTable(planId, first));
  } else {
    plans.removeTable(planId, second);
    await frames();
    whilePartsAreCounted(() => editor.undo(0));
  }
  const saved = await savedPlan(editor.exportPlan(planId));
  return {
    issues: saved.issues,
    tablesLeft: plans.plans()[0]?.footprint.tables.length,
    tablesInFile: saved.tables,
    sheetOf: saved.printSheets?.find(({ name }) => name === "Second table")?.area,
  };
}

it(
  "keeps a print sheet on its own table in the saved plan file when another table is removed while its parts are counted, and saves a file that opens when undo brings the sheet's table back meanwhile",
  async () => {
    expect({
      otherRemoved: await secondTablesSheetSaved("first"),
      ownBroughtBack: await secondTablesSheetSaved("second"),
    }).toEqual({
      otherRemoved: { tablesLeft: 1, tablesInFile: 2, sheetOf: { kind: "table", table: 2 } },
      ownBroughtBack: { tablesLeft: 2, tablesInFile: 1, sheetOf: { kind: "tables" } },
    });
  },
  TIMEOUT_MS,
);
