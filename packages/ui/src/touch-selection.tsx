import {
  commandEnabled,
  tallyText,
  type EditorActionId,
  type IEditor,
  type IInputController,
  type PlaySnapshot,
} from "@brr/client";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Icon } from "./icons/icon.tsx";
import { SIDE_PANEL_ID } from "./skip-links.tsx";
import { useChromeSnapshot } from "./use-editor.ts";

const COARSE = "(pointer: coarse)";

function subscribeCoarse(listener: () => void): () => void {
  const query = window.matchMedia(COARSE);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

function coarsePointer(): boolean {
  return window.matchMedia(COARSE).matches;
}

export function TouchSelection({
  editor,
  input,
  play,
  narrow,
  editing,
  onEditorAction,
  onShowSelection,
}: {
  readonly editor: IEditor;
  readonly input: IInputController;
  readonly play: PlaySnapshot;
  readonly narrow: boolean;
  readonly editing: boolean;
  readonly onEditorAction: (id: EditorActionId, eventTimeMs: number) => void;
  readonly onShowSelection: () => void;
}) {
  const snapshot = useChromeSnapshot(editor);
  const subscribe = useCallback((listener: () => void) => input.subscribe(listener), [input]);
  const active = useSyncExternalStore(subscribe, () => input.snapshot().selectingSeveral);
  const coarse = useSyncExternalStore(subscribeCoarse, coarsePointer);
  const [bar, setBar] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    const root = bar?.closest<HTMLElement>(".editor");
    if (!bar || !root) return;
    const measure = (): void => {
      root.style.setProperty("--touch-selection-block", `${bar.getBoundingClientRect().height}px`);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    measure();
    return () => {
      observer.disconnect();
      root.style.removeProperty("--touch-selection-block");
    };
  }, [bar]);

  const available =
    editing &&
    snapshot.status === "ready" &&
    snapshot.mode === "select" &&
    snapshot.gesture?.kind !== "paste";
  if (!available || (!narrow && !coarse && !active)) return null;

  const { selection } = snapshot;
  return (
    <div
      ref={setBar}
      className="touch-selection"
      data-active={active ? "true" : "false"}
      role="group"
      aria-label="Multiple selection"
    >
      {active ? (
        <>
          <div className="touch-selection-head">
            <span className="touch-selection-status">
              {selection ? `${tallyText(selection.tally)} selected` : "Tap models to select them"}
            </span>
            <button
              type="button"
              className="button-primary"
              data-action="finish-selecting-several"
              onClick={() => input.setSelectingSeveral(false)}
            >
              Done
            </button>
          </div>
          {selection && (
            <div className="touch-selection-actions">
              <button
                type="button"
                data-action="clear-touch-selection"
                onClick={() => editor.selectPlacements([])}
              >
                Clear
              </button>
              {commandEnabled("group", snapshot, play) && (
                <button
                  type="button"
                  data-action="touch-group"
                  onClick={(event) => onEditorAction("group", event.timeStamp)}
                >
                  Group
                </button>
              )}
              <button
                type="button"
                data-action="touch-selection-actions"
                aria-controls={SIDE_PANEL_ID}
                onClick={onShowSelection}
              >
                Selection actions
              </button>
            </div>
          )}
        </>
      ) : (
        <button
          type="button"
          data-action="select-several"
          onClick={() => input.setSelectingSeveral(true)}
        >
          <Icon name="select" />
          Select several
        </button>
      )}
    </div>
  );
}
