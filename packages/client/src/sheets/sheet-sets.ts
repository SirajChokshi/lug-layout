import type { PlanRegion } from "@brr/domain";
import { inject, injectable } from "inversify";
import type { IPlanService, PlanRenames } from "../plan/plan-service.ts";
import { PLAN_SERVICE } from "../tokens.ts";
import type { OrientationChoice, PaperId } from "./paper.ts";
import { PLAN_LAYERS, SHEET_LAYER_IDS, type SheetLayerId } from "./plan-drawing.ts";
import { EACH_TABLE_AREA, ROOM_AREA, TABLES_AREA, type SheetArea } from "./sheet-areas.ts";
import {
  DEFAULT_OVERLAP_MM,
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

export interface ISheetSets {
  sets(planId: string): ReadonlyArray<SheetSet>;
  add(planId: string): SheetSet;
  update(planId: string, setId: string, patch: SheetSetPatch): void;
  remove(planId: string, setId: string): void;
  subscribe(listener: () => void): () => void;
  version(): number;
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

@injectable()
export class SheetSets implements ISheetSets {
  private byPlan = new Map<string, ReadonlyArray<SheetSet>>();
  private ofDroppedPlan = new WeakMap<PlanRegion, ReadonlyArray<SheetSet>>();
  private readonly listeners = new Set<() => void>();
  private serial = 0;
  private revision = 0;

  constructor(@inject(PLAN_SERVICE) plans: IPlanService) {
    plans.onRenamed((renames) => this.follow(renames));
  }

  private follow({ renamed, dropped, returned, opened }: PlanRenames): void {
    if (opened) {
      this.byPlan.clear();
      this.ofDroppedPlan = new WeakMap();
    } else {
      const moved = new Map<string, ReadonlyArray<SheetSet>>();
      for (const [planId, sets] of this.byPlan) {
        const left = dropped.get(planId);
        if (left) this.ofDroppedPlan.set(left, sets);
        else moved.set(renamed.get(planId) ?? planId, sets);
      }
      for (const [planId, region] of returned) {
        const sets = this.ofDroppedPlan.get(region);
        if (sets) moved.set(planId, sets);
      }
      this.byPlan = moved;
    }
    this.changed();
  }

  sets(planId: string): ReadonlyArray<SheetSet> {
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
    const current = this.sets(planId);
    const names = new Set(current.map((set) => set.name));
    let n = current.length + 1;
    while (names.has(`Sheet ${n}`)) n++;
    const added = this.created({ ...MAIN_PLAN, name: `Sheet ${n}` });
    this.byPlan.set(planId, [...current, added]);
    this.changed();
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
    this.changed();
  }

  remove(planId: string, setId: string): void {
    const current = this.sets(planId);
    this.byPlan.set(
      planId,
      current.filter((set) => set.id !== setId),
    );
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
    this.revision += 1;
    for (const listener of this.listeners) listener();
  }
}
