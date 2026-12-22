import type { EditorSnapshot, EditorStats, IEditor } from "@brr/client";
import { useRef, useSyncExternalStore } from "react";

const POINTER_FIELDS = ["hover", "snap", "labels", "hoverPick", "hoveredTable"] as const;
const POINTER_FIELD_SET: ReadonlySet<string> = new Set(POINTER_FIELDS);

export type ShellSnapshot = Omit<EditorSnapshot, (typeof POINTER_FIELDS)[number]>;

export function useEditorSnapshot(editor: IEditor): EditorSnapshot {
  return useSyncExternalStore(
    (listener) => editor.subscribe(listener),
    () => editor.snapshot(),
  );
}

function sameBesidesPointer(shown: EditorSnapshot, next: EditorSnapshot): boolean {
  for (const key of Object.keys(next) as Array<keyof EditorSnapshot>) {
    if (shown[key] !== next[key] && !POINTER_FIELD_SET.has(key)) return false;
  }
  return true;
}

export function useShellSnapshot(editor: Pick<IEditor, "subscribe" | "snapshot">): ShellSnapshot {
  const shown = useRef<EditorSnapshot | null>(null);
  return useSyncExternalStore(
    (listener) => editor.subscribe(listener),
    () => {
      const next = editor.snapshot();
      const current = shown.current;
      if (current !== null && (current === next || sameBesidesPointer(current, next))) {
        return current;
      }
      shown.current = next;
      return next;
    },
  );
}

export function useFrameStats(editor: IEditor): EditorStats | null {
  return useSyncExternalStore(
    (listener) => editor.subscribeFrameStats(listener),
    () => editor.frameStats(),
  );
}
