import { survivingTables, type PlanRegion, type PlanTable } from "@brr/domain";
import { LABEL_MAX_LENGTH, type SheetAreaV2, type SheetSetRecordV2 } from "@brr/schema/world";
import { inject, injectable } from "inversify";
import type { IPlanService, PlanRenames } from "../plan/plan-service.ts";
import { PLAN_SERVICE } from "../tokens.ts";
import { PAPER_SIZES, type OrientationChoice, type PaperId } from "./paper.ts";
import { PLAN_LAYERS, SHEET_LAYER_IDS, type SheetLayerId } from "./plan-drawing.ts";
import { EACH_TABLE_AREA, ROOM_AREA, TABLES_AREA, type SheetArea } from "./sheet-areas.ts";
import {
  DEFAULT_OVERLAP_MM,
  sheetLayoutProblems,
  type PixelsPerStudChoice,
  type SheetContent,
  type SheetFormat,
  type SheetLayout,
  type SheetSelection,
} from "./sheet-document.ts";

export interface SheetLayoutChoices {
  readonly paper: PaperId;
  readonly orientation: OrientationChoice;
  readonly denominator: number;
  readonly overlapMm: number;
  readonly pixelsPerStud: PixelsPerStudChoice;
}

export interface SheetSet extends SheetSelection {
  readonly id: string;
  readonly layout: SheetLayout;
  readonly choices: SheetLayoutChoices;
  readonly format: SheetFormat;
}

export interface SheetSetPatch {
  readonly name?: string;
  readonly content?: SheetContent;
  readonly area?: SheetArea;
  readonly layers?: ReadonlyArray<SheetLayerId>;
  readonly layout?: SheetLayout;
  readonly format?: SheetFormat;
}

export interface SheetSetStore {
  load(): Promise<unknown>;
  save(record: StoredSheetSets): void;
  refused(unreadable: UnreadableSheetSets): void;
}

export type UnreadableSheetSets =
  | { readonly version: unknown; readonly newest: number }
  | { readonly error: unknown };

export interface StoredSheetSets {
  readonly version: number;
  readonly plans: Readonly<
    Record<
      string,
      ReadonlyArray<Omit<SheetSet, "id" | "area"> & { readonly area: StoredSheetArea }>
    >
  >;
}

export interface ISheetSets {
  showWorld(store: SheetSetStore | null): void;
  loading(): boolean;
  reloading(): boolean;
  storeAgain(): void;
  sets(planId: string): ReadonlyArray<SheetSet>;
  add(planId: string): SheetSet;
  update(planId: string, setId: string, patch: SheetSetPatch): void;
  remove(planId: string, setId: string): void;
  subscribe(listener: () => void): () => void;
  version(): number;
  records(planId: string): ReadonlyArray<SheetSetRecordV2> | null;
  restore(planId: string, records: ReadonlyArray<SheetSetRecordV2>): void;
}

const KNOWN_LAYERS: ReadonlySet<string> = new Set(SHEET_LAYER_IDS);

function isSheetLayer(id: string): id is SheetLayerId {
  return KNOWN_LAYERS.has(id);
}

function recordName(name: string, position: number): string {
  const trimmed = name.trim();
  return trimmed === "" ? `Sheet ${position + 1}` : trimmed.slice(0, LABEL_MAX_LENGTH).trimEnd();
}

export const MAIN_PLAN_LAYERS: ReadonlyArray<SheetLayerId> = SHEET_LAYER_IDS.filter((id) =>
  PLAN_LAYERS.has(id),
);

export const TABLE_PLAN_LAYERS: ReadonlyArray<SheetLayerId> = [
  "room",
  "aisles",
  "tables",
  "obstacles",
  "dimensions",
  "table-numbers",
];

export const WHOLE_PLAN_SELECTION: SheetSelection = {
  name: "",
  content: "placements",
  area: ROOM_AREA,
  layers: MAIN_PLAN_LAYERS,
};

export function layoutIn(kind: SheetLayout["kind"], choices: SheetLayoutChoices): SheetLayout {
  const { paper, orientation, denominator, overlapMm, pixelsPerStud } = choices;
  switch (kind) {
    case "whole":
      return { kind: "whole" };
    case "image":
      return { kind: "image", pixelsPerStud };
    case "fit":
      return { kind: "fit", paper, orientation };
    case "tiled":
      return { kind: "tiled", paper, orientation, denominator, overlapMm };
    default: {
      const unhandled: never = kind;
      throw new Error(`unhandled sheet layout ${String(unhandled)}`);
    }
  }
}

function printableLayout(layout: SheetLayout): SheetLayout {
  if (sheetLayoutProblems(layout).length === 0) return layout;
  return layoutIn(layout.kind, {
    ...choicesKept(A3_CHOICES, layout),
    denominator: A3_CHOICES.denominator,
    overlapMm: A3_CHOICES.overlapMm,
    pixelsPerStud: A3_CHOICES.pixelsPerStud,
  });
}

function choicesKept(choices: SheetLayoutChoices, layout: SheetLayout): SheetLayoutChoices {
  switch (layout.kind) {
    case "whole":
      return choices;
    case "image":
      return { ...choices, pixelsPerStud: layout.pixelsPerStud };
    case "fit":
      return { ...choices, paper: layout.paper, orientation: layout.orientation };
    case "tiled": {
      const { paper, orientation, denominator, overlapMm } = layout;
      return { ...choices, paper, orientation, denominator, overlapMm };
    }
    default: {
      const unhandled: never = layout;
      throw new Error(`unhandled sheet layout ${String(unhandled)}`);
    }
  }
}

const A3_CHOICES: SheetLayoutChoices = {
  paper: "a3",
  orientation: "auto",
  denominator: 1,
  overlapMm: DEFAULT_OVERLAP_MM,
  pixelsPerStud: "auto",
};

const FIT_TO_A3 = layoutIn("fit", A3_CHOICES);

const A4_CHOICES: SheetLayoutChoices = { ...A3_CHOICES, paper: "a4" };

const MAIN_PLAN: Omit<SheetSet, "id"> = {
  name: "Main plan",
  content: "placements",
  area: TABLES_AREA,
  layers: MAIN_PLAN_LAYERS,
  layout: FIT_TO_A3,
  choices: A3_CHOICES,
  format: "pdf",
};

const TABLE_SHEETS: Omit<SheetSet, "id"> = {
  name: "Table setup sheets",
  content: "placements",
  area: EACH_TABLE_AREA,
  layers: MAIN_PLAN_LAYERS,
  layout: layoutIn("fit", A4_CHOICES),
  choices: A4_CHOICES,
  format: "pdf",
};

const TABLE_PLAN: Omit<SheetSet, "id"> = {
  name: "Table plan",
  content: "tables",
  area: ROOM_AREA,
  layers: TABLE_PLAN_LAYERS,
  layout: FIT_TO_A3,
  choices: A3_CHOICES,
  format: "pdf",
};

function canonicalLayers(layers: ReadonlyArray<SheetLayerId>): ReadonlyArray<SheetLayerId> {
  const chosen = new Set(layers);
  return SHEET_LAYER_IDS.filter((id) => chosen.has(id));
}

interface KeptSets {
  readonly byPlan: Map<string, ReadonlyArray<SheetSet>>;
  readonly customised: Set<string>;
}

interface DroppedSets {
  readonly sets: ReadonlyArray<SheetSet>;
  readonly customised: boolean;
}

const STORED_VERSION = 2;
const STORED_BEFORE_NOTES = 1;
const MAIN_PLAN_LAYERS_BEFORE_NOTES: ReadonlyArray<SheetLayerId> = MAIN_PLAN_LAYERS.filter(
  (id) => id !== "notes",
);
const NO_SETS: ReadonlyArray<SheetSet> = [];
const PAPER_IDS: ReadonlySet<unknown> = new Set(PAPER_SIZES.map((paper) => paper.id));
const ORIENTATIONS: ReadonlySet<unknown> = new Set(["portrait", "landscape", "auto"]);
const CONTENTS: ReadonlySet<unknown> = new Set(["placements", "tables"]);
const FORMATS: ReadonlySet<unknown> = new Set(["svg", "pdf", "png"]);
const LAYOUT_KINDS: ReadonlySet<unknown> = new Set(["whole", "fit", "tiled", "image"]);
const LAYER_IDS: ReadonlySet<unknown> = new Set(SHEET_LAYER_IDS);

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
}

function isPaper(value: unknown): value is PaperId {
  return PAPER_IDS.has(value);
}

function isOrientation(value: unknown): value is OrientationChoice {
  return ORIENTATIONS.has(value);
}

function isContent(value: unknown): value is SheetContent {
  return CONTENTS.has(value);
}

function isFormat(value: unknown): value is SheetFormat {
  return FORMATS.has(value);
}

function isLayoutKind(value: unknown): value is SheetLayout["kind"] {
  return LAYOUT_KINDS.has(value);
}

function isLayer(value: unknown): value is SheetLayerId {
  return LAYER_IDS.has(value);
}

function storedChoices(value: unknown): SheetLayoutChoices | null {
  const paper = field(value, "paper");
  const orientation = field(value, "orientation");
  const denominator = field(value, "denominator");
  const overlapMm = field(value, "overlapMm");
  const pixelsPerStud = field(value, "pixelsPerStud");
  if (!isPaper(paper) || !isOrientation(orientation)) return null;
  if (typeof denominator !== "number" || typeof overlapMm !== "number") return null;
  if (typeof pixelsPerStud !== "number" && pixelsPerStud !== "auto") return null;
  return { paper, orientation, denominator, overlapMm, pixelsPerStud };
}

function unreadableRecord(record: unknown): UnreadableSheetSets | null {
  if (record === undefined || record === null) return null;
  const version = field(record, "version");
  if (version === STORED_VERSION || version === STORED_BEFORE_NOTES) return null;
  return { version, newest: STORED_VERSION };
}

function isMainPlanListBeforeNotes(layers: ReadonlyArray<unknown>): boolean {
  return (
    layers.length === MAIN_PLAN_LAYERS_BEFORE_NOTES.length &&
    layers.every((id, index) => id === MAIN_PLAN_LAYERS_BEFORE_NOTES[index])
  );
}

function storedLayers(
  layers: ReadonlyArray<unknown>,
  version: unknown,
): ReadonlyArray<SheetLayerId> {
  if (version === STORED_BEFORE_NOTES && isMainPlanListBeforeNotes(layers)) return MAIN_PLAN_LAYERS;
  return canonicalLayers(layers.filter(isLayer));
}

const UNSTATED_AREA: Readonly<Record<SheetContent, SheetArea>> = {
  placements: MAIN_PLAN.area,
  tables: TABLE_PLAN.area,
};

type StoredSheetArea =
  | SheetAreaV2
  | { readonly kind: "room" }
  | { readonly kind: "table"; readonly tableId: string };

function storedSheetArea(area: SheetArea, tables: ReadonlyArray<string>): StoredSheetArea {
  if (area.kind === "table" && !tables.includes(area.tableId)) return area;
  return areaRecord(area, tables).area ?? { kind: "room" };
}

function storedArea(
  value: unknown,
  content: SheetContent,
  tables: ReadonlyArray<string>,
  storedIds: ReadonlyArray<string>,
): SheetArea | null {
  if (value === undefined) return UNSTATED_AREA[content];
  const kind = field(value, "kind");
  if (kind === "room") return ROOM_AREA;
  if (kind === "tables") return TABLES_AREA;
  if (kind === "each-table") return EACH_TABLE_AREA;
  if (kind !== "table") return null;
  const legacy = field(value, "tableId");
  const table = typeof legacy === "string" ? storedIds.indexOf(legacy) + 1 : field(value, "table");
  if (typeof legacy === "string" && table === 0) return { kind: "table", tableId: legacy };
  return typeof table === "number" ? recordArea({ kind: "table", table }, tables) : null;
}

function storedSet(
  value: unknown,
  version: unknown,
  tables: ReadonlyArray<string>,
  storedIds: ReadonlyArray<string>,
): Omit<SheetSet, "id"> | null {
  const name = field(value, "name");
  const content = field(value, "content");
  const format = field(value, "format");
  const layers = field(value, "layers");
  const kind = field(field(value, "layout"), "kind");
  const choices = storedChoices(field(value, "choices"));
  if (typeof name !== "string" || !isContent(content) || !isFormat(format)) return null;
  const area = storedArea(field(value, "area"), content, tables, storedIds);
  if (!area || !Array.isArray(layers) || !isLayoutKind(kind) || !choices) return null;
  const layout = printableLayout(layoutIn(kind, choices));
  return {
    name,
    content,
    area,
    layers: storedLayers(layers, version),
    layout,
    choices: choicesKept(choices, layout),
    format,
  };
}

function areaRecord(
  area: SheetArea,
  tables: ReadonlyArray<string>,
): { readonly area?: SheetAreaV2 } {
  switch (area.kind) {
    case "room":
      return {};
    case "tables":
    case "each-table":
      return { area: { kind: area.kind } };
    case "table": {
      const position = tables.indexOf(area.tableId);
      if (position >= 0) return { area: { kind: "table", table: position + 1 } };
      return tables.length === 0 ? {} : { area: { kind: "tables" } };
    }
    default: {
      const unhandled: never = area;
      throw new Error(`unhandled sheet area ${String(unhandled)}`);
    }
  }
}

function recordArea(area: SheetAreaV2 | undefined, tables: ReadonlyArray<string>): SheetArea {
  if (area === undefined) return ROOM_AREA;
  switch (area.kind) {
    case "tables":
      return TABLES_AREA;
    case "each-table":
      return EACH_TABLE_AREA;
    case "table": {
      const tableId = tables[area.table - 1];
      return tableId === undefined ? ROOM_AREA : { kind: "table", tableId };
    }
    default: {
      const unhandled: never = area;
      throw new Error(`unhandled sheet area ${String(unhandled)}`);
    }
  }
}

@injectable()
export class SheetSets implements ISheetSets {
  private byPlan = new Map<string, ReadonlyArray<SheetSet>>();
  private customised = new Set<string>();
  private ofDroppedPlan = new WeakMap<PlanRegion, DroppedSets>();
  private readonly listeners = new Set<() => void>();
  private store: SheetSetStore | null = null;
  private unread: SheetSetStore | null = null;
  private renamedWhileUnread: PlanRenames[] = [];
  private restoredWhileUnread = new Map<string, ReadonlyArray<SheetSet>>();
  private refused: UnreadableSheetSets | null = null;
  private shownThroughReload = false;
  private serial = 0;
  private revision = 0;

  private tablesSeen = new Map<string, ReadonlyArray<PlanTable>>();

  constructor(@inject(PLAN_SERVICE) private readonly plans: IPlanService) {
    this.tablesSeen = this.currentTables();
    plans.onRenamed((renames) => this.follow(renames));
    plans.subscribe(() => this.followTableIds());
  }

  private currentTables(): Map<string, ReadonlyArray<PlanTable>> {
    return new Map(this.plans.plans().map((plan) => [plan.id, plan.footprint.tables]));
  }

  private setsFollowing(
    sets: ReadonlyArray<SheetSet>,
    before: ReadonlyArray<PlanTable>,
    after: ReadonlyArray<PlanTable>,
  ): ReadonlyArray<SheetSet> {
    const movedIds = new Map<string, string>();
    for (const [was, now] of survivingTables(before, after)) {
      if (was.id !== now.id) movedIds.set(was.id, now.id);
    }
    if (movedIds.size === 0) return sets;
    let moved = false;
    const followed = sets.map((set) => {
      const now = set.area.kind === "table" ? movedIds.get(set.area.tableId) : undefined;
      if (now === undefined) return set;
      moved = true;
      return { ...set, area: { kind: "table" as const, tableId: now } };
    });
    return moved ? followed : sets;
  }

  private followTableIds(): void {
    const before = this.tablesSeen;
    const after = this.currentTables();
    this.tablesSeen = after;
    let moved = false;
    for (const [planId, tables] of after) {
      const was = before.get(planId);
      const sets = this.byPlan.get(planId);
      if (was === undefined || !sets) continue;
      const followed = this.setsFollowing(sets, was, tables);
      if (followed === sets) continue;
      this.byPlan.set(planId, followed);
      moved = true;
    }
    if (moved) this.changed();
  }

  private follow(renames: PlanRenames): void {
    if (renames.opened && renames.reloaded) {
      this.keepShownThroughReload();
      return;
    }
    if (renames.opened) {
      this.shownThroughReload = false;
      this.store = null;
      this.unread = null;
      this.renamedWhileUnread = [];
      this.restoredWhileUnread = new Map();
      this.refused = null;
      this.byPlan.clear();
      this.customised.clear();
      this.ofDroppedPlan = new WeakMap();
      this.tablesSeen = this.currentTables();
      this.told();
      return;
    }
    if (this.unread !== null) this.renamedWhileUnread.push(renames);
    const before = this.tablesSeen;
    const after = this.currentTables();
    this.tablesSeen = after;
    const kept = this.followed({ byPlan: this.byPlan, customised: this.customised }, renames);
    this.byPlan = kept.byPlan;
    this.customised = kept.customised;
    for (const [planId, sets] of this.byPlan) {
      const from = [...renames.renamed].find(([, to]) => to === planId)?.[0] ?? planId;
      const returned = renames.returned.get(planId);
      const was = returned ? returned.footprint.tables : before.get(from);
      const now = after.get(planId);
      if (was && now) this.byPlan.set(planId, this.setsFollowing(sets, was, now));
    }
    this.changed();
  }

  private followed(kept: KeptSets, { renamed, dropped, returned }: PlanRenames): KeptSets {
    const moved = new Map<string, ReadonlyArray<SheetSet>>();
    const customised = new Set<string>();
    for (const [planId, sets] of kept.byPlan) {
      const left = dropped.get(planId);
      const wasCustomised = kept.customised.has(planId);
      if (left) {
        this.ofDroppedPlan.set(left, { sets, customised: wasCustomised });
      } else {
        const followed = renamed.get(planId) ?? planId;
        moved.set(followed, sets);
        if (wasCustomised) customised.add(followed);
      }
    }
    for (const [planId, region] of returned) {
      const parked = this.ofDroppedPlan.get(region);
      if (!parked) continue;
      moved.set(planId, parked.sets);
      if (parked.customised) customised.add(planId);
    }
    return { byPlan: moved, customised };
  }

  private keepShownThroughReload(): void {
    this.shownThroughReload = true;
    this.store = null;
    this.unread = null;
    this.renamedWhileUnread = [];
    this.restoredWhileUnread = new Map();
    this.refused = null;
  }

  showWorld(store: SheetSetStore | null): void {
    this.store = store;
    this.unread = store;
    this.renamedWhileUnread = [];
    this.restoredWhileUnread = new Map();
    this.refused = null;
    if (!store) return;
    this.told();
    store.load().then(
      (record) => this.landed(store, record, unreadableRecord(record)),
      (error: unknown) => this.landed(store, null, { error }),
    );
  }

  loading(): boolean {
    return this.unread !== null && !this.shownThroughReload;
  }

  reloading(): boolean {
    return this.shownThroughReload;
  }

  private landed(
    store: SheetSetStore,
    record: unknown,
    unreadable: UnreadableSheetSets | null,
  ): void {
    if (this.unread !== store) return;
    this.unread = null;
    const shown = this.shownThroughReload
      ? { byPlan: this.byPlan, customised: this.customised }
      : null;
    if (shown) {
      this.shownThroughReload = false;
      this.byPlan = new Map();
      this.customised = new Set();
      this.ofDroppedPlan = new WeakMap();
    }
    const renames = this.renamedWhileUnread;
    this.renamedWhileUnread = [];
    const restored = this.restoredWhileUnread;
    this.restoredWhileUnread = new Map();
    if (unreadable) {
      for (const [planId, sets] of restored) {
        this.byPlan.set(planId, sets);
        this.customised.add(planId);
      }
      this.refused = unreadable;
      store.refused(unreadable);
      this.keepIdsOf(shown);
      this.told();
      return;
    }
    const loaded = this.storedPlans(record);
    for (const [planId, sets] of restored) loaded.set(planId, sets);
    if (loaded.size === 0) {
      this.keepIdsOf(shown);
      this.told();
      return;
    }
    const kept = renames.reduce((plans, rename) => this.followed(plans, rename), {
      byPlan: loaded,
      customised: new Set(loaded.keys()),
    });
    this.byPlan = kept.byPlan;
    this.customised = kept.customised;
    this.keepIdsOf(shown);
    if (renames.length > 0 || restored.size > 0) this.changed();
    else this.told();
  }

  private keepIdsOf(shown: KeptSets | null): void {
    if (shown === null) return;
    const byPlan = new Map(this.byPlan);
    for (const [planId, sets] of shown.byPlan) {
      const loaded = byPlan.get(planId);
      if (loaded === undefined) {
        if (!shown.customised.has(planId)) byPlan.set(planId, sets);
        continue;
      }
      const unclaimed = [...sets];
      byPlan.set(
        planId,
        loaded.map((set) => {
          const at = unclaimed.findIndex((was) => was.name === set.name);
          if (at < 0) return set;
          const [was] = unclaimed.splice(at, 1);
          return was === undefined ? set : { ...set, id: was.id };
        }),
      );
    }
    this.byPlan = byPlan;
  }

  private refuseWhileLoading(): void {
    if (this.unread !== null) throw new Error("this world's sheet sets are still loading");
  }

  storeAgain(): void {
    this.store?.save(this.record());
  }

  private storedPlans(record: unknown): Map<string, ReadonlyArray<SheetSet>> {
    const plans = field(record, "plans");
    const version = field(record, "version");
    const readable = version === STORED_VERSION || version === STORED_BEFORE_NOTES;
    if (!readable || typeof plans !== "object" || !plans) return new Map();
    return new Map(
      Object.entries(plans).flatMap(([planId, stored]): Array<[string, SheetSet[]]> => {
        if (!Array.isArray(stored)) return [];
        const tables = this.tableIds(planId);
        const storedIds = this.plans.storedTableIds().get(planId) ?? tables;
        const sets = stored.flatMap((value) => {
          const set = storedSet(value, version, tables, storedIds);
          return set ? [this.created(set)] : [];
        });
        const noneReadable = sets.length === 0 && stored.length > 0;
        return noneReadable ? [] : [[planId, sets]];
      }),
    );
  }

  private record(): StoredSheetSets {
    return {
      version: STORED_VERSION,
      plans: Object.fromEntries(
        [...this.byPlan]
          .filter(([planId]) => this.customised.has(planId))
          .map(([planId, sets]) => {
            const tables = this.tableIds(planId);
            return [
              planId,
              sets.map(({ id: _id, area, ...set }) => ({
                ...set,
                area: storedSheetArea(area, tables),
              })),
            ];
          }),
      ),
    };
  }

  sets(planId: string): ReadonlyArray<SheetSet> {
    if (this.loading()) return NO_SETS;
    const known = this.byPlan.get(planId);
    if (known) return known;
    const defaults = [
      this.created(MAIN_PLAN),
      this.created(TABLE_SHEETS),
      this.created(TABLE_PLAN),
    ];
    this.byPlan.set(planId, defaults);
    return defaults;
  }

  add(planId: string): SheetSet {
    this.refuseWhileLoading();
    const current = this.sets(planId);
    const names = new Set(current.map((set) => set.name));
    let n = current.length + 1;
    while (names.has(`Sheet ${n}`)) n++;
    const added = this.created({ ...MAIN_PLAN, name: `Sheet ${n}` });
    this.byPlan.set(planId, [...current, added]);
    this.edited(planId);
    return added;
  }

  update(planId: string, setId: string, patch: SheetSetPatch): void {
    this.refuseWhileLoading();
    const current = this.sets(planId);
    if (!current.some((set) => set.id === setId)) throw new Error(`no sheet set ${setId}`);
    this.byPlan.set(
      planId,
      current.map((set) =>
        set.id === setId
          ? {
              ...set,
              ...patch,
              layers: canonicalLayers(patch.layers ?? set.layers),
              choices: choicesKept(set.choices, patch.layout ?? set.layout),
            }
          : set,
      ),
    );
    this.edited(planId);
  }

  remove(planId: string, setId: string): void {
    this.refuseWhileLoading();
    const current = this.sets(planId);
    this.byPlan.set(
      planId,
      current.filter((set) => set.id !== setId),
    );
    this.edited(planId);
  }

  records(planId: string): ReadonlyArray<SheetSetRecordV2> | null {
    if (!this.customised.has(planId)) return null;
    const sets = this.sets(planId);
    if (sets.length === 0) return null;
    const tables = this.tableIds(planId);
    return sets.map((set, position) => ({
      name: recordName(set.name, position),
      content: set.content,
      ...areaRecord(set.area, tables),
      layers: [...set.layers],
      layout: printableLayout(set.layout),
      format: set.format,
    }));
  }

  restore(planId: string, records: ReadonlyArray<SheetSetRecordV2>): void {
    const tables = this.tableIds(planId);
    const sets = records.map((record) =>
      this.created({
        name: record.name,
        content: record.content,
        area: recordArea(record.area, tables),
        layers: canonicalLayers(record.layers.filter(isSheetLayer)),
        layout: record.layout,
        choices: choicesKept(A3_CHOICES, record.layout),
        format: record.format,
      }),
    );
    if (this.unread !== null) {
      this.restoredWhileUnread.set(planId, sets);
      return;
    }
    this.byPlan.set(planId, sets);
    this.customised.add(planId);
    this.changed();
  }

  private tableIds(planId: string): ReadonlyArray<string> {
    const region = this.plans.plans().find((plan) => plan.id === planId);
    return region?.footprint.tables.map((table) => table.id) ?? [];
  }

  private edited(planId: string): void {
    this.customised.add(planId);
    this.changed();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  version(): number {
    return this.revision;
  }

  private created(template: Omit<SheetSet, "id">): SheetSet {
    this.serial += 1;
    return { ...template, id: `sheet-${this.serial}` };
  }

  private changed(): void {
    this.told();
    this.persist();
  }

  private persist(): void {
    const store = this.store;
    if (!store || this.unread !== null) return;
    if (this.refused) store.refused(this.refused);
    else store.save(this.record());
  }

  private told(): void {
    this.revision += 1;
    for (const listener of this.listeners) listener();
  }
}
