import {
  subscribePacedWhileOpening,
  type EditorSnapshot,
  type EditorStats,
  type IEditor,
} from "@brr/client";
import { useRef, useSyncExternalStore } from "react";

const POINTER_FIELDS = ["hover", "snap", "labels", "hoverPick", "hoveredTable"] as const;
const POINTER_FIELD_SET: ReadonlySet<string> = new Set(POINTER_FIELDS);

export type ShellSnapshot = Omit<EditorSnapshot, (typeof POINTER_FIELDS)[number] | "gesture"> & {
  readonly gesture: { readonly kind: NonNullable<EditorSnapshot["gesture"]>["kind"] } | null;
};

export function useEditorSnapshot(editor: IEditor): EditorSnapshot {
  return useSyncExternalStore(
    (listener) => subscribePacedWhileOpening(editor, listener),
    () => editor.snapshot(),
  );
}

function sameBesidesPointer(shown: EditorSnapshot, next: EditorSnapshot): boolean {
  for (const key of Object.keys(next) as Array<keyof EditorSnapshot>) {
    if (shown[key] === next[key] || POINTER_FIELD_SET.has(key)) continue;
    if (key === "gesture" && shown.gesture?.kind === next.gesture?.kind) continue;
    return false;
  }
  return true;
}

function sameChrome(shown: EditorSnapshot, next: EditorSnapshot): boolean {
  return (
    (shown.hoveredTable === null) === (next.hoveredTable === null) &&
    sameBesidesPointer(shown, next)
  );
}

function useKeptSnapshot(
  editor: Pick<IEditor, "subscribe" | "snapshot" | "versions" | "comparison">,
  same: (shown: EditorSnapshot, next: EditorSnapshot) => boolean,
): EditorSnapshot {
  const shown = useRef<EditorSnapshot | null>(null);
  const shownVersions = useRef<IEditor["versions"] | null>(null);
  const shownComparison = useRef<IEditor["comparison"]>(null);
  return useSyncExternalStore(
    (listener) => subscribePacedWhileOpening(editor, listener),
    () => {
      const next = editor.snapshot();
      const current = shown.current;
      if (
        current !== null &&
        shownVersions.current === editor.versions &&
        shownComparison.current === editor.comparison &&
        (current === next || same(current, next))
      ) {
        return current;
      }
      shown.current = next;
      shownVersions.current = editor.versions;
      shownComparison.current = editor.comparison;
      return next;
    },
  );
}

export function useShellSnapshot(
  editor: Pick<IEditor, "subscribe" | "snapshot" | "versions" | "comparison">,
): ShellSnapshot {
  return useKeptSnapshot(editor, sameBesidesPointer);
}

export function useChromeSnapshot(
  editor: Pick<IEditor, "subscribe" | "snapshot" | "versions" | "comparison">,
): EditorSnapshot {
  return useKeptSnapshot(editor, sameChrome);
}

export function useRefusedClicks(editor: Pick<IEditor, "subscribe" | "refusedClicks">): number {
  return useSyncExternalStore(
    (listener) => editor.subscribe(listener),
    () => editor.refusedClicks,
  );
}

export function usePlacedModels(
  editor: Pick<IEditor, "subscribe" | "placedModels">,
): ReadonlyMap<string, number> {
  return useSyncExternalStore(
    (listener) => editor.subscribe(listener),
    () => editor.placedModels,
  );
}

export function useFrameStats(editor: IEditor): EditorStats | null {
  return useSyncExternalStore(
    (listener) => editor.subscribeFrameStats(listener),
    () => editor.frameStats(),
  );
}
