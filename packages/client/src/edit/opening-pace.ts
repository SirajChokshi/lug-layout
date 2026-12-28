import type { EditorSnapshot, IEditor } from "./editor.ts";

const OPENING_PACE_MS = 250;

const ARRIVAL_FIELDS: ReadonlySet<string> = new Set<keyof EditorSnapshot>([
  "opening",
  "catalog",
  "credits",
  "importReports",
  "studChecks",
  "studs",
  "trains",
  "notRunning",
  "meshes",
]);
const POINTER_FIELDS: ReadonlySet<string> = new Set<keyof EditorSnapshot>(["hover", "labels"]);

type SnapshotSource = Pick<IEditor, "subscribe" | "snapshot">;

function onlyArrivals(before: EditorSnapshot, next: EditorSnapshot): boolean {
  if (before.opening === null || next.opening === null) return false;
  let arrived = false;
  for (const key of Object.keys(next) as Array<keyof EditorSnapshot>) {
    if (before[key] === next[key] || POINTER_FIELDS.has(key)) continue;
    if (!ARRIVAL_FIELDS.has(key)) return false;
    arrived = true;
  }
  return arrived;
}

class OpeningPace {
  private readonly listeners = new Set<() => void>();
  private stop: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private seen: EditorSnapshot;
  private shownAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly editor: SnapshotSource) {
    this.seen = editor.snapshot();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    if (this.stop === null) {
      this.seen = this.editor.snapshot();
      this.stop = this.editor.subscribe(this.changed);
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size > 0) return;
      this.stop?.();
      this.stop = null;
      this.cancel();
    };
  }

  private readonly changed = (): void => {
    const next = this.editor.snapshot();
    const before = this.seen;
    this.seen = next;
    if (onlyArrivals(before, next)) {
      const wait = this.shownAt + OPENING_PACE_MS - performance.now();
      if (wait > 0) {
        this.timer ??= setTimeout(this.show, wait);
        return;
      }
    }
    this.show();
  };

  private readonly show = (): void => {
    this.cancel();
    this.seen = this.editor.snapshot();
    this.shownAt = performance.now();
    for (const listener of this.listeners) listener();
  };

  private cancel(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }
}

const paces = new WeakMap<SnapshotSource, OpeningPace>();

export function subscribePacedWhileOpening(
  editor: SnapshotSource,
  listener: () => void,
): () => void {
  let pace = paces.get(editor);
  if (pace === undefined) {
    pace = new OpeningPace(editor);
    paces.set(editor, pace);
  }
  return pace.subscribe(listener);
}
