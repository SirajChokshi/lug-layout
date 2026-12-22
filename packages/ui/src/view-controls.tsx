import type {
  CameraSnapshot,
  IEditor,
  IEditorCamera,
  ScrollChoice,
  ShowcaseCommandId,
} from "@brr/client";
import type { ShellSnapshot } from "./use-editor.ts";
import { useRef, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from "react";
import { Icon } from "./icons/icon.tsx";
import { shortcutText } from "./keys.tsx";

function useCameraSnapshot(camera: IEditorCamera): CameraSnapshot {
  return useSyncExternalStore(
    (listener) => camera.subscribe(listener),
    () => camera.snapshot(),
  );
}

const SCROLL_CHOICES: ReadonlyArray<ScrollChoice> = ["auto", "zoom", "pan"];

const ORBIT_KEY_PX = 52;

const ORBIT_KEYS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-ORBIT_KEY_PX, 0],
  ArrowRight: [ORBIT_KEY_PX, 0],
  ArrowUp: [0, ORBIT_KEY_PX],
  ArrowDown: [0, -ORBIT_KEY_PX],
};

function OrbitHandle({
  camera,
  disabled,
  compact,
}: {
  readonly camera: IEditorCamera;
  readonly disabled: boolean;
  readonly compact: boolean;
}) {
  const last = useRef<{ readonly x: number; readonly y: number } | null>(null);
  const onPointerDown = (event: PointerEvent<HTMLButtonElement>): void => {
    event.currentTarget.setPointerCapture(event.pointerId);
    last.current = { x: event.clientX, y: event.clientY };
  };
  const onPointerMove = (event: PointerEvent<HTMLButtonElement>): void => {
    const from = last.current;
    if (!from || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    camera.orbit(event.clientX - from.x, event.clientY - from.y);
    last.current = { x: event.clientX, y: event.clientY };
  };
  const onPointerUp = (event: PointerEvent<HTMLButtonElement>): void => {
    last.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    const step = ORBIT_KEYS[event.key];
    if (!step) return;
    event.preventDefault();
    camera.orbit(step[0], step[1]);
  };
  return (
    <button
      type="button"
      className="orbit-handle"
      data-action="orbit"
      disabled={disabled}
      aria-label="Orbit the view: drag this, or use the arrow keys"
      title="Drag to orbit. On the table: right-drag, or Alt and scroll."
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
    >
      <Icon name="rotate" />
      {compact ? null : "Orbit"}
    </button>
  );
}

interface ViewControlsProps {
  readonly editor: IEditor;
  readonly camera: IEditorCamera;
  readonly snapshot: ShellSnapshot;
  readonly compact: boolean;
  readonly showcaseOn: boolean;
  readonly onShowcaseCommand: (id: ShowcaseCommandId) => void;
}

export function ViewControls({
  editor,
  camera,
  snapshot,
  compact,
  showcaseOn,
  onShowcaseCommand,
}: ViewControlsProps) {
  const view = useCameraSnapshot(camera);
  const selection = snapshot.selection;
  const plan = view.mode === "plan";
  return (
    <div className="view-controls" role="toolbar" aria-label="View" data-view={view.mode}>
      <div className="view-segment" role="group" aria-label="Projection">
        <button
          type="button"
          data-action="view-orbit"
          aria-pressed={!plan}
          title={`3D view (${shortcutText("toggle-plan-view")})`}
          onClick={() => camera.setMode("orbit")}
        >
          <Icon name="view-3d" />
          3D
        </button>
        <button
          type="button"
          data-action="view-plan"
          aria-pressed={plan}
          title={`2D plan (${shortcutText("toggle-plan-view")})`}
          onClick={() => camera.setMode("plan")}
        >
          <Icon name="view-plan" />
          {compact ? "2D" : "2D plan"}
        </button>
      </div>
      <OrbitHandle camera={camera} disabled={plan} compact={compact} />
      <button
        type="button"
        data-action="fit-all"
        title={`Fit all (${shortcutText("fit-all")})`}
        onClick={() => camera.fitAll()}
      >
        <Icon name="fit" />
        Fit all
      </button>
      <button
        type="button"
        data-action="focus-selection"
        disabled={selection === null}
        title={`Frame the selection (${shortcutText("focus")})`}
        onClick={() => {
          if (selection) camera.focus(selection.box);
        }}
      >
        <Icon name="focus" />
        Frame
      </button>
      <button
        type="button"
        data-action="toggle-shadows"
        aria-pressed={snapshot.shadows}
        disabled={plan}
        title={snapshot.shadows ? "Hide shadows" : "Show shadows"}
        onClick={() => editor.setShadows(!snapshot.shadows)}
      >
        <Icon name="shadows" />
        <span className={compact ? "visually-hidden" : undefined}>Shadows</span>
      </button>
      <button
        type="button"
        data-action="toggle-showcase"
        aria-pressed={showcaseOn}
        disabled={snapshot.status !== "ready"}
        title={`Showcase view: hide the editor and its overlays (${shortcutText("toggle-showcase")})`}
        onClick={() => onShowcaseCommand("toggle-showcase")}
      >
        <Icon name="showcase" />
        <span className={compact ? "visually-hidden" : undefined}>Showcase</span>
      </button>
      <div className="view-segment" role="group" aria-label="Zoom">
        <button
          type="button"
          aria-label="Zoom out"
          title={`Zoom out (${shortcutText("zoom-out")})`}
          onClick={() => camera.zoomStep(-1)}
        >
          <Icon name="zoom-out" />
        </button>
        <button
          type="button"
          aria-label="Zoom in"
          title={`Zoom in (${shortcutText("zoom-in")})`}
          onClick={() => camera.zoomStep(1)}
        >
          <Icon name="zoom-in" />
        </button>
      </div>
      <label
        className="view-scroll"
        title="Wheel and two-finger scroll. Auto zooms on a mouse wheel and pans on a trackpad"
      >
        <span className={compact ? "visually-hidden" : undefined}>Scroll</span>
        <select
          value={view.scroll}
          onChange={(event) => {
            const choice = SCROLL_CHOICES.find((value) => value === event.target.value);
            if (choice) camera.setScroll(choice);
          }}
        >
          <option value="auto">Auto</option>
          <option value="zoom">Zoom</option>
          <option value="pan">Pan</option>
        </select>
      </label>
    </div>
  );
}
