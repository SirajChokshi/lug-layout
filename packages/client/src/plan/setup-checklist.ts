import type { LduRect } from "@brr/domain";
import type { SetupChecklist, SetupItem, SetupTable } from "@brr/schema/plan";
import { cmText, studsText } from "../edit/size-labels.ts";
import type { NextTask } from "../sheets/next-task.ts";
import { areaViews, homeTable, tableLabel } from "../sheets/sheet-areas.ts";
import { eventLines, eventText, plural } from "../sheets/sheet-blocks.ts";
import type { ISheetComposer } from "../sheets/sheet-composer.ts";
import { SHEET_CREDIT, type SheetSelection } from "../sheets/sheet-document.ts";
import { setupSheetEntries } from "../sheets/sheet-keys.ts";
import { MAIN_PLAN_LAYERS, type SheetSet } from "../sheets/sheet-sets.ts";
import type { ISvgSheetWriter } from "../sheets/svg-sheet-writer.ts";
import type { PlanSheet, SheetNote, SheetPlacement } from "./plan-sheet.ts";
import type { SetupTrain } from "./plan-sheet-service.ts";

interface ChecklistDrawing {
  readonly composer: ISheetComposer;
  readonly svg: ISvgSheetWriter;
  readonly nextTask: NextTask;
}

function selectionFor(sets: ReadonlyArray<SheetSet>, tableId: string | null): SheetSelection {
  const placements = sets.filter((set) => set.content === "placements");
  const chosen =
    tableId === null
      ? (placements.find((set) => set.area.kind === "tables") ??
        placements.find((set) => set.area.kind === "room"))
      : (placements.find((set) => set.area.kind === "table" && set.area.tableId === tableId) ??
        placements.find((set) => set.area.kind === "each-table"));
  return {
    name: chosen?.name ?? "",
    content: "placements",
    area: tableId === null ? (chosen?.area ?? { kind: "tables" }) : { kind: "table", tableId },
    layers: chosen?.layers ?? MAIN_PLAN_LAYERS,
  };
}

function noteText(note: SheetNote): string | null {
  if ("textElsewhere" in note && note.textElsewhere) return null;
  switch (note.kind) {
    case "text":
      return note.text;
    case "zone":
      return note.owner === null ? note.name : `${note.name} · ${note.owner}`;
    case "ruler":
      return `Ruler: ${note.length}`;
    case "legend":
      return [
        ...(note.title === null ? [] : [note.title]),
        ...note.entries.map((entry) => entry.label),
      ].join(" · ");
    default: {
      const unhandled: never = note;
      throw new Error(`unhandled ${String(unhandled)}`);
    }
  }
}

function uniqueItems(items: ReadonlyArray<SetupItem>): SetupItem[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const count = seen.get(item.id) ?? 0;
    seen.set(item.id, count + 1);
    return count === 0 ? item : { ...item, id: `${item.id}#${count}` };
  });
}

function placementItems(
  placements: ReadonlyArray<SheetPlacement>,
  scope: string,
  from: LduRect | null,
): SetupItem[] {
  return setupSheetEntries(placements, from).map((entry) => {
    const parts = entry.placements.reduce((sum, placement) => sum + placement.parts, 0);
    const identities = entry.placements
      .map((placement) => placement.identity ?? JSON.stringify([placement.name, placement.rings]))
      .toSorted();
    return {
      id: JSON.stringify([scope, identities]),
      number: entry.number,
      label: entry.label,
      detail: `${entry.where} · ${plural(parts, "part", "parts")}`,
    };
  });
}

function trainItem(train: SetupTrain, scope: string, from: LduRect | null): SetupItem {
  const where =
    from === null
      ? ""
      : `${studsText(train.box.minX - from.minX)}, ${studsText(train.box.minZ - from.minZ)} studs · ${cmText(train.box.minX - from.minX)}, ${cmText(train.box.minZ - from.minZ)} cm · `;
  return {
    id: JSON.stringify([scope, "train", train.name, train.vehicles, train.box]),
    number: null,
    label: `Train: ${train.name}`,
    detail: `${where}${plural(train.vehicles, "vehicle", "vehicles")}`,
  };
}

export async function buildSetupChecklist(
  key: Pick<SetupChecklist, "id" | "worldId" | "planId">,
  worldName: string,
  sheet: PlanSheet,
  trains: ReadonlyArray<SetupTrain>,
  sets: ReadonlyArray<SheetSet>,
  missing: ReadonlyArray<string>,
  { composer, svg, nextTask }: ChecklistDrawing,
): Promise<SetupChecklist> {
  const draw = (tableId: string | null, title: string): string | null => {
    const page = composer.drawingPage(sheet, selectionFor(sets, tableId));
    return page === null ? null : svg.pageSvg(page, { title });
  };
  const tables = sheet.tables.filter((table) =>
    [table.surface.minX, table.surface.minZ, table.surface.maxX, table.surface.maxZ].every(
      Number.isFinite,
    ),
  );
  const included = new Set<SheetPlacement>();
  const trainHomes = trains.map((train) => ({ train, home: homeTable(train.box, tables) }));
  const saved: SetupTable[] = [];
  for (const table of tables) {
    await nextTask();
    const [view] = areaViews(sheet, { kind: "table", tableId: table.id });
    if (!view) continue;
    for (const placement of view.sheet.placements) included.add(placement);
    const title = tableLabel(table);
    const surface = table.surface;
    const scope = JSON.stringify([table.number, surface]);
    const walls = [sheet.room.minX, sheet.room.minZ].every(Number.isFinite)
      ? ` · ${cmText(surface.minX - sheet.room.minX)} cm from the left wall, ${cmText(surface.minZ - sheet.room.minZ)} cm from the back wall`
      : "";
    saved.push({
      id: table.id,
      title,
      details:
        `${cmText(surface.maxX - surface.minX)} × ${cmText(surface.maxZ - surface.minZ)} cm · ${table.heightMm / 10} cm high${walls}` +
        (table.broughtBy === undefined ? "" : ` · brought by ${table.broughtBy}`),
      setupId: JSON.stringify(["table", scope, table.heightMm]),
      drawing: draw(table.id, title),
      notes: view.sheet.notes.flatMap((note) => noteText(note) ?? []),
      problems: view.sheet.verdict.problems.map(
        (problem) => `${problem.severity === "error" ? "Error" : "Warning"}: ${problem.message}`,
      ),
      items: uniqueItems([
        ...placementItems(view.sheet.placements, scope, surface),
        ...trainHomes
          .filter(({ home }) => home?.id === table.id)
          .map(({ train }) => trainItem(train, scope, surface)),
      ]),
    });
  }
  await nextTask();
  const off = sheet.placements.filter((placement) => !included.has(placement));
  const room = [sheet.room.minX, sheet.room.minZ].every(Number.isFinite) ? sheet.room : null;
  const extras = uniqueItems([
    ...placementItems(off, "off-tables", room),
    ...trainHomes
      .filter(({ home }) => home === null)
      .map(({ train }) => trainItem(train, "off-tables", room)),
  ]);
  const event = eventText(sheet);
  return {
    version: 1,
    ...key,
    worldName,
    planName: sheet.name,
    savedAt: Date.now(),
    event: [...(event === null ? [] : [event]), ...eventLines(sheet).map((line) => line.text)],
    overview: draw(null, sheet.name),
    tables: saved,
    extras,
    warnings: [
      ...missing,
      ...(sheet.verdict.unchecked === null ? [] : [sheet.verdict.unchecked]),
      ...sheet.tableShortfalls.map((shortfall) => `Tables owned: ${shortfall}`),
    ],
    disclaimer: `${sheet.disclaimer} ${SHEET_CREDIT}`,
  };
}
