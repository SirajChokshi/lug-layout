import { inject, injectable } from "inversify";
import type { EditorMode, EditorSnapshot } from "../edit/editor.ts";
import { TOOL_TIP_STORE } from "../tokens.ts";
import type { ShellMode } from "./shell-mode.ts";

export type ToolTipId = EditorMode | "table-type" | "aisle" | "play";

export const TOOL_TIP_TEXTS: Readonly<Record<ToolTipId, string>> = {
  select: "Click a piece, or drag to box several.",
  place: "Click to set it down.",
  track: "Drag to lay a run of track.",
  measure: "Drag to measure between two points.",
  table: "Drag to draw a table.",
  "table-type": "Click to set a table down.",
  aisle: "Drag to draw an aisle.",
  zone: "Drag a zone, or click its corners.",
  text: "Click to add a label.",
  ruler: "Drag to lay a ruler.",
  legend: "Click to place a legend.",
  play: "Choose a train to drive it.",
};

const STORAGE_KEY = "brr.tool-tips";

export interface IToolTipStore {
  load(): ReadonlyArray<ToolTipId>;
  save(seen: ReadonlyArray<ToolTipId>): void;
}

function isToolTipId(value: unknown): value is ToolTipId {
  return typeof value === "string" && Object.hasOwn(TOOL_TIP_TEXTS, value);
}

function readSeen(raw: string | null): ReadonlyArray<ToolTipId> {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isToolTipId) : [];
  } catch {
    return [];
  }
}

@injectable()
export class LocalStorageToolTipStore implements IToolTipStore {
  load(): ReadonlyArray<ToolTipId> {
    try {
      return readSeen(globalThis.localStorage?.getItem(STORAGE_KEY) ?? null);
    } catch {
      return [];
    }
  }

  save(seen: ReadonlyArray<ToolTipId>): void {
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(seen));
    } catch {
      return;
    }
  }
}

export type TippedTool = Pick<EditorSnapshot, "mode" | "armedTable" | "drawingAisles">;

export function toolTipId(tool: TippedTool, shellMode: ShellMode): ToolTipId {
  if (shellMode === "play") return "play";
  if (tool.drawingAisles) return "aisle";
  return tool.armedTable === null ? tool.mode : "table-type";
}

export interface IToolTips {
  subscribe(listener: () => void): () => void;
  shown(): ToolTipId | null;
  enter(tool: ToolTipId): void;
  dismiss(): void;
}

@injectable()
export class ToolTips implements IToolTips {
  private readonly seen: Set<ToolTipId>;
  private showing: ToolTipId | null = null;
  private current: ToolTipId | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(@inject(TOOL_TIP_STORE) private readonly store: IToolTipStore) {
    this.seen = new Set(store.load());
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  shown(): ToolTipId | null {
    return this.showing;
  }

  enter(tool: ToolTipId): void {
    if (tool === this.current) return;
    this.current = tool;
    this.showing = null;
    if (!this.seen.has(tool)) {
      this.seen.add(tool);
      this.store.save([...this.seen]);
      this.showing = tool;
    }
    this.changed();
  }

  dismiss(): void {
    if (this.showing === null) return;
    this.showing = null;
    this.changed();
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}
