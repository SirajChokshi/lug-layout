import type { EditorSnapshot, EditorStats, IEditor } from "@brr/client";
import { useRef, useSyncExternalStore } from "react";

const POINTER_FIELDS = ["hover", "snap", "labels", "hoverPick", "hoveredTable"] as const;
const POINTER_FIELD_SET: ReadonlySet<string> = new Set(POINTER_FIELDS);

export type ShellSnapshot = Omit<EditorSnapshot, (typeof POINTER_FIELDS)[number] | "gesture"> & {
  readonly gesture: { readonly kind: NonNullable<EditorSnapshot["gesture"]>["kind"] } | null;
};

export function useEditorSnapshot(editor: IEditor): EditorSnapshot {
  return useSyncExternalStore(
    (listener) => editor.subscribe(listener),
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
  editor: Pick<IEditor, "subscribe" | "snapshot">,
  same: (shown: EditorSnapshot, next: EditorSnapshot) => boolean,
): EditorSnapshot {
  const shown = useRef<EditorSnapshot | null>(null);
  return useSyncExternalStore(
    (listener) => editor.subscribe(listener),
    () => {
      const next = editor.snapshot();
      const current = shown.current;
      if (current !== null && (current === next || same(current, next))) {
        return current;
      }
      shown.current = next;
      return next;
    },
  );
}

export function useShellSnapshot(editor: Pick<IEditor, "subscribe" | "snapshot">): ShellSnapshot {
  return useKeptSnapshot(editor, sameBesidesPointer);
}

export function useChromeSnapshot(editor: Pick<IEditor, "subscribe" | "snapshot">): EditorSnapshot {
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
