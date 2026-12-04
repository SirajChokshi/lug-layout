import type {
  CameraSnapshot,
  EditorSnapshot,
  IEditor,
  IEditorCamera,
  ShowcaseCommandId,
} from "@brr/client";
import { useSyncExternalStore } from "react";
import { Icon } from "./icons/icon.tsx";
import { shortcutText } from "./keys.tsx";

export function useCameraSnapshot(camera: IEditorCamera): CameraSnapshot {
  return useSyncExternalStore(
    (listener) => camera.subscribe(listener),
    () => camera.snapshot(),
  );
}

interface ViewControlsProps {
  readonly editor: IEditor;
  readonly camera: IEditorCamera;
  readonly snapshot: EditorSnapshot;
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
      <label className="view-scroll" title="Wheel and two-finger scroll">
        <span className={compact ? "visually-hidden" : undefined}>Scroll</span>
        <select
          value={view.scroll}
          onChange={(event) => camera.setScroll(event.target.value === "pan" ? "pan" : "zoom")}
        >
          <option value="zoom">Zoom</option>
          <option value="pan">Pan</option>
        </select>
      </label>
    </div>
  );
}
