import { WORLD_REPOSITORY } from "@brr/storage";
import { afterEach, expect, it, vi } from "vitest";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import type { SheetDownload } from "../plan/plan-sheet-service.ts";
import type { SheetRequest } from "../sheets/sheet-document.ts";
import { WHOLE_PLAN_SELECTION } from "../sheets/sheet-sets.ts";
import { PLAN_SERVICE, PLAN_SHEET_SERVICE } from "../tokens.ts";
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
  return {
    editor,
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
