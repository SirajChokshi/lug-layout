import type { PlanRegion } from "@brr/domain";
import type { SheetSetRecordV2 } from "@brr/schema/world";
import { inject, injectable } from "inversify";
import type { IPlanService, PlanRenames } from "../plan/plan-service.ts";
import { PLAN_SERVICE } from "../tokens.ts";
import { PAPER_SIZES, type OrientationChoice, type PaperId } from "./paper.ts";
import { PLAN_LAYERS, SHEET_LAYER_IDS, type SheetLayerId } from "./plan-drawing.ts";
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
  readonly layers?: ReadonlyArray<SheetLayerId>;
  readonly layout?: SheetLayout;
  readonly format?: SheetFormat;
}

export interface SheetSetStore {
  load(): Promise<unknown>;
  save(record: StoredSheetSets): void;
  refused(unreadable: UnreadableSheetSets): void;
}

export interface UnreadableSheetSets {
  readonly version: unknown;
  readonly newest: number;
}

export interface StoredSheetSets {
  readonly version: number;
  readonly plans: Readonly<Record<string, ReadonlyArray<Omit<SheetSet, "id">>>>;
}

export interface ISheetSets {
  showWorld(store: SheetSetStore | null): void;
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
  return trimmed === "" ? `Sheet ${position + 1}` : trimmed;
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

const MAIN_PLAN: Omit<SheetSet, "id"> = {
  name: "Main plan",
  content: "placements",
  layers: MAIN_PLAN_LAYERS,
  layout: FIT_TO_A3,
  choices: A3_CHOICES,
  format: "pdf",
};

const TABLE_PLAN: Omit<SheetSet, "id"> = {
  name: "Table plan",
  content: "tables",
  layers: TABLE_PLAN_LAYERS,
  layout: FIT_TO_A3,
  choices: A3_CHOICES,
  format: "pdf",
};

function canonicalLayers(layers: ReadonlyArray<SheetLayerId>): ReadonlyArray<SheetLayerId> {
  const chosen = new Set(layers);
  return SHEET_LAYER_IDS.filter((id) => chosen.has(id));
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

type StoreState =
  | { readonly kind: "loading"; readonly savePending: boolean }
  | { readonly kind: "writable" }
  | { readonly kind: "refused"; readonly unreadable: UnreadableSheetSets };

const WRITABLE: StoreState = { kind: "writable" };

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

function storedSet(value: unknown, version: unknown): Omit<SheetSet, "id"> | null {
  const name = field(value, "name");
  const content = field(value, "content");
  const format = field(value, "format");
  const layers = field(value, "layers");
  const kind = field(field(value, "layout"), "kind");
  const choices = storedChoices(field(value, "choices"));
  if (typeof name !== "string" || !isContent(content) || !isFormat(format)) return null;
  if (!Array.isArray(layers) || !isLayoutKind(kind) || !choices) return null;
  const layout = layoutIn(kind, choices);
  if (sheetLayoutProblems(layout).length > 0) return null;
  return {
    name,
    content,
    layers: storedLayers(layers, version),
    layout,
    choices,
    format,
  };
}

@injectable()
export class SheetSets implements ISheetSets {
  private byPlan = new Map<string, ReadonlyArray<SheetSet>>();
  private customised = new Set<string>();
  private ofDroppedPlan = new WeakMap<PlanRegion, DroppedSets>();
  private readonly listeners = new Set<() => void>();
  private store: SheetSetStore | null = null;
  private storeState: StoreState = WRITABLE;
  private serial = 0;
  private revision = 0;

  constructor(@inject(PLAN_SERVICE) plans: IPlanService) {
    plans.onRenamed((renames) => this.follow(renames));
  }

  private follow({ renamed, dropped, returned, opened }: PlanRenames): void {
    if (opened) {
      this.store = null;
      this.storeState = WRITABLE;
      this.byPlan.clear();
      this.customised.clear();
      this.ofDroppedPlan = new WeakMap();
      this.told();
      return;
    }
    const moved = new Map<string, ReadonlyArray<SheetSet>>();
    const customised = new Set<string>();
    for (const [planId, sets] of this.byPlan) {
      const left = dropped.get(planId);
      const wasCustomised = this.customised.has(planId);
      if (left) {
        this.ofDroppedPlan.set(left, { sets, customised: wasCustomised });
      } else {
        const followed = renamed.get(planId) ?? planId;
        moved.set(followed, sets);
        if (wasCustomised) customised.add(followed);
      }
    }
    for (const [planId, region] of returned) {
      const kept = this.ofDroppedPlan.get(region);
      if (!kept) continue;
      moved.set(planId, kept.sets);
      if (kept.customised) customised.add(planId);
    }
    this.byPlan = moved;
    this.customised = customised;
    this.changed();
  }

  showWorld(store: SheetSetStore | null): void {
    this.store = store;
    this.storeState = store ? { kind: "loading", savePending: false } : WRITABLE;
    if (!store) return;
    const shown = this.revision;
    store
      .load()
      .then((record) => {
        if (this.store !== store) return;
        const unreadable = unreadableRecord(record);
        if (unreadable) {
          this.storeState = { kind: "refused", unreadable };
          store.refused(unreadable);
          return;
        }
        if (this.revision === shown) {
          const stored = this.storedPlans(record);
          if (stored.size > 0) {
            this.byPlan = stored;
            this.customised = new Set(stored.keys());
            this.told();
          }
        }
        this.becomeWritable(store);
      })
      .catch(() => {
        if (this.store === store) this.becomeWritable(store);
      });
  }

  private becomeWritable(store: SheetSetStore): void {
    const pending = this.storeState.kind === "loading" && this.storeState.savePending;
    this.storeState = WRITABLE;
    if (pending) store.save(this.record());
  }

  private storedPlans(record: unknown): Map<string, ReadonlyArray<SheetSet>> {
    const plans = field(record, "plans");
    const version = field(record, "version");
    const readable = version === STORED_VERSION || version === STORED_BEFORE_NOTES;
    if (!readable || typeof plans !== "object" || !plans) return new Map();
    return new Map(
      Object.entries(plans).flatMap(([planId, stored]): Array<[string, SheetSet[]]> => {
        const sets = Array.isArray(stored)
          ? stored.flatMap((value) => {
              const set = storedSet(value, version);
              return set ? [this.created(set)] : [];
            })
          : [];
        return sets.length > 0 ? [[planId, sets]] : [];
      }),
    );
  }

  private record(): StoredSheetSets {
    return {
      version: STORED_VERSION,
      plans: Object.fromEntries(
        [...this.byPlan]
          .filter(([planId]) => this.customised.has(planId))
          .map(([planId, sets]) => [planId, sets.map(({ id: _id, ...set }) => set)]),
      ),
    };
  }

  sets(planId: string): ReadonlyArray<SheetSet> {
    const known = this.byPlan.get(planId);
    if (known) return known;
    const defaults = [this.created(MAIN_PLAN), this.created(TABLE_PLAN)];
    this.byPlan.set(planId, defaults);
    return defaults;
  }

  add(planId: string): SheetSet {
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
    return sets.map((set, position) => ({
      name: recordName(set.name, position),
      content: set.content,
      layers: [...set.layers],
      layout: set.layout,
      format: set.format,
    }));
  }

  restore(planId: string, records: ReadonlyArray<SheetSetRecordV2>): void {
    this.byPlan.set(
      planId,
      records.map((record) =>
        this.created({
          name: record.name,
          content: record.content,
          layers: canonicalLayers(record.layers.filter(isSheetLayer)),
          layout: record.layout,
          choices: choicesKept(A3_CHOICES, record.layout),
          format: record.format,
        }),
      ),
    );
    this.customised.add(planId);
    this.changed();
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
    if (!store) return;
    const state = this.storeState;
    switch (state.kind) {
      case "writable":
        store.save(this.record());
        return;
      case "loading":
        this.storeState = { kind: "loading", savePending: true };
        return;
      case "refused":
        store.refused(state.unreadable);
        return;
      default: {
        const unhandled: never = state;
        throw new Error(`unhandled sheet-set store state ${String(unhandled)}`);
      }
    }
  }

  private told(): void {
    this.revision += 1;
    for (const listener of this.listeners) listener();
  }
}
