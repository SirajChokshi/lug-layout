import type { EditorMode, ShellMode } from "@brr/client";

export type ToolTipId = EditorMode | "play";

export const TOOL_TIPS: Readonly<Record<ToolTipId, string>> = {
  select: "Click a piece to select it, or drag across empty ground to select several.",
  place: "Click to set it down. Press R to turn it before you do.",
  track: "Drag across the table to lay a run of track. Press W, A or D to extend an open end.",
  measure: "Drag between two points to measure the distance.",
  table: "Drag to draw a table for your layout.",
  zone: "Drag to draw a zone, or click corners to outline any shape.",
  text: "Click anywhere on the layout to add a label.",
  ruler: "Drag to lay a ruler. Drag its ends to adjust it.",
  play: "Pick a train and use the cab to run it along the track.",
};

const STORAGE_KEY = "brr.tool-tips";

export interface TipStorage {
  read(): string | null;
  write(value: string): void;
}

const browserStorage: TipStorage = {
  read() {
    try {
      return globalThis.localStorage?.getItem(STORAGE_KEY) ?? null;
    } catch {
      return null;
    }
  },
  write(value) {
    try {
      globalThis.localStorage?.setItem(STORAGE_KEY, value);
    } catch {
      return;
    }
  },
};

function isToolTipId(value: unknown): value is ToolTipId {
  return typeof value === "string" && Object.hasOwn(TOOL_TIPS, value);
}

function readSeen(raw: string | null): Set<ToolTipId> {
  if (raw === null) return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter(isToolTipId) : []);
  } catch {
    return new Set();
  }
}

export function toolTipId(mode: EditorMode, shellMode: ShellMode): ToolTipId {
  return shellMode === "play" ? "play" : mode;
}

export class ToolTips {
  private readonly seen: Set<ToolTipId>;
  private showing: ToolTipId | null = null;
  private current: ToolTipId | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly storage: TipStorage) {
    this.seen = readSeen(storage.read());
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
      this.storage.write(JSON.stringify([...this.seen]));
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

export const toolTips = new ToolTips(browserStorage);
