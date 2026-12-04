import type { EditorSnapshot, EditorStats, IEditor } from "@brr/client";
import { useSyncExternalStore } from "react";

export function useEditorSnapshot(editor: IEditor): EditorSnapshot {
  return useSyncExternalStore(
    (listener) => editor.subscribe(listener),
    () => editor.snapshot(),
  );
}

export function useFrameStats(editor: IEditor): EditorStats | null {
  return useSyncExternalStore(
    (listener) => editor.subscribeFrameStats(listener),
    () => editor.frameStats(),
  );
}
