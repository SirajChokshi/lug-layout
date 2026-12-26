import {
  commandEnabled,
  holdsTouchPlacement,
  placementFeedback,
  placementVerdict,
  toolHints,
  type EditorSnapshot,
  type IEditor,
  type IInputController,
  type TouchDirection,
} from "@brr/client";
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";

const DIRECTIONS: ReadonlyArray<{
  readonly direction: TouchDirection;
  readonly symbol: string;
  readonly label: string;
}> = [
  { direction: "left", symbol: "←", label: "Move preview left one stud" },
  { direction: "up", symbol: "↑", label: "Move preview up one stud" },
  { direction: "down", symbol: "↓", label: "Move preview down one stud" },
  { direction: "right", symbol: "→", label: "Move preview right one stud" },
];

const COARSE = "(pointer: coarse)";

function useTouchInput(): boolean {
  const [touch, setTouch] = useState(() => window.matchMedia(COARSE).matches);
  useEffect(() => {
    const media = window.matchMedia(COARSE);
    const changed = (): void => setTouch(media.matches);
    const pressed = (event: PointerEvent): void => {
      if (event.target instanceof Element && event.target.closest(".touch-placement")) return;
      setTouch(event.pointerType === "touch");
    };
    media.addEventListener("change", changed);
    window.addEventListener("pointerdown", pressed, true);
    return () => {
      media.removeEventListener("change", changed);
      window.removeEventListener("pointerdown", pressed, true);
    };
  }, []);
  return touch;
}

function previewDetail(snapshot: EditorSnapshot): string {
  const hints = toolHints(snapshot);
  const feedback = placementFeedback(snapshot);
  const verdict = feedback ? placementVerdict(feedback.tone) : null;
  const details =
    feedback === null
      ? [hints.detail]
      : [
          verdict?.word ?? (feedback.tone === "pending" ? "Checking placement…" : null),
          ...feedback.lines.map((line) => line.text),
        ];
  return [
    ...new Set(details.filter((detail): detail is string => detail !== null && detail !== "")),
  ].join(" · ");
}

export function TouchPlacement({
  editor,
  input,
  hidden,
}: {
  readonly editor: IEditor;
  readonly input: IInputController;
  readonly hidden: boolean;
}) {
  const snapshot = useSyncExternalStore(
    (listener) => editor.subscribe(listener),
    () => editor.snapshot(),
  );
  const state = useSyncExternalStore(
    (listener) => input.subscribe(listener),
    () => input.snapshot(),
  );
  const touch = useTouchInput();
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const visible =
    !hidden && holdsTouchPlacement(snapshot) && (touch || state.touchPlacement !== null);
  const preview = state.touchPlacement === "preview";
  const filling = state.touchPlacement === "fill";

  useLayoutEffect(() => {
    const root = panel?.closest<HTMLElement>(".editor");
    if (!panel || !root) return;
    const measure = (): void => {
      root.style.setProperty("--touch-placement-block", `${panel.offsetHeight}px`);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(panel);
    measure();
    return () => {
      observer.disconnect();
      root.style.removeProperty("--touch-placement-block");
    };
  }, [panel]);

  if (!visible) return null;
  const hints = toolHints(snapshot);
  const waiting = snapshot.queuedPlacement !== null;
  const detail = filling
    ? "Drag across the layout to fill an area."
    : preview
      ? previewDetail(snapshot)
      : "Tap or drag on the layout to preview.";
  return (
    <section
      ref={setPanel}
      className="touch-placement"
      aria-label="Placement preview"
      data-tone={preview ? hints.tone : "place"}
    >
      <p className="touch-placement-status" role="status">
        <strong>{hints.title}</strong>
        {detail !== "" && <span>{detail}</span>}
      </p>
      <div className="touch-placement-controls">
        {preview && (
          <div className="touch-placement-adjust" role="group" aria-label="Adjust preview">
            {DIRECTIONS.map(({ direction, symbol, label }) => (
              <button
                key={direction}
                type="button"
                aria-label={label}
                disabled={waiting}
                onClick={() => input.adjustTouchPlacement(direction)}
              >
                <span aria-hidden="true">{symbol}</span>
              </button>
            ))}
          </div>
        )}
        <div className="touch-placement-actions">
          {snapshot.mode === "place" && (
            <button
              type="button"
              aria-pressed={filling}
              disabled={waiting}
              onClick={() => input.toggleTouchFill()}
            >
              Fill
            </button>
          )}
          <button
            type="button"
            disabled={!commandEnabled("rotate", snapshot)}
            onClick={(event) => input.run("rotate", event.timeStamp)}
          >
            Rotate
          </button>
          <button type="button" onClick={() => input.cancelTouchPlacement()}>
            Cancel
          </button>
          {!filling && (
            <button
              type="button"
              className="button-primary touch-placement-confirm"
              disabled={!preview || waiting || state.drag !== null}
              onClick={(event) => input.confirmTouchPlacement(event.timeStamp)}
            >
              {waiting ? "Placing…" : "Place"}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
