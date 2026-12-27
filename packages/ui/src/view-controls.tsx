import {
  commandSpec,
  type CameraSnapshot,
  type IEditor,
  type IEditorCamera,
  type IPlanTrackHeights,
  type ITrainPlay,
  type PlanLevelView,
  type ScrollChoice,
  type ShowcaseCommandId,
} from "@brr/client";
import type { ShellSnapshot } from "./use-editor.ts";
import { useRef, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from "react";
import { Icon } from "./icons/icon.tsx";
import { shortcutText } from "./keys.tsx";
import { Menu, type MenuItem } from "./menu.tsx";
import { SoundToggle } from "./sound-toggle.tsx";

export function useCameraSnapshot(camera: IEditorCamera): CameraSnapshot {
  return useSyncExternalStore(
    (listener) => camera.subscribe(listener),
    () => camera.snapshot(),
  );
}

const SCROLL_CHOICES: ReadonlyArray<{ readonly choice: ScrollChoice; readonly label: string }> = [
  { choice: "auto", label: "Scroll: Auto" },
  { choice: "zoom", label: "Scroll: Zoom" },
  { choice: "pan", label: "Scroll: Pan" },
];

const RIDING_TITLE = "The Chase and Cab cameras keep the view on the train";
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
  title,
  compact,
}: {
  readonly camera: IEditorCamera;
  readonly disabled: boolean;
  readonly title: string;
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
      title={title}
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

function zoomItem(
  action: "zoom-in" | "zoom-out" | "fit-all" | "focus",
  onSelect: () => void,
  options: Pick<MenuItem, "separatorBefore" | "disabled"> = {},
): MenuItem {
  const { title } = commandSpec(action);
  return { action, label: title, shortcut: shortcutText(action), onSelect, ...options };
}

function LevelFilterMenu({
  heights,
  compact,
}: {
  readonly heights: IPlanTrackHeights;
  readonly compact: boolean;
}) {
  const view = useSyncExternalStore(
    (listener) => heights.subscribe(listener),
    () => heights.levels(),
  );
  if (view === null) return null;
  const chosen = chosenRow(view);
  return (
    <Menu
      label="Levels"
      trigger={{
        title: "Work on one level: the other levels dim and can't be picked",
        active: chosen !== null,
        content: (
          <>
            <Icon name="table" />
            <span>
              {chosen === null
                ? compact
                  ? "Levels"
                  : "All levels"
                : compact
                  ? chosen.plates === 0
                    ? "Table"
                    : `${chosen.plates} ${chosen.plates === 1 ? "plate" : "plates"}`
                  : chosen.text}
            </span>
            <Icon name="chevron" />
          </>
        ),
      }}
      items={() => [
        {
          action: "level-all",
          label: "All levels",
          checked: view.chosen === null,
          onSelect: () => heights.choose(null),
        },
        ...view.rows.toReversed().map((row, index) => ({
          action: `level-${row.plates}`,
          label: row.text,
          checked: view.chosen === row.plates,
          separatorBefore: index === 0,
          onSelect: () => heights.choose(row.plates),
        })),
      ]}
    />
  );
}

function chosenRow(view: PlanLevelView): PlanLevelView["rows"][number] | null {
  return view.rows.find((row) => row.plates === view.chosen) ?? null;
}

interface ViewControlsProps {
  readonly editor: IEditor;
  readonly camera: IEditorCamera;
  readonly trackHeights: IPlanTrackHeights;
  readonly play: ITrainPlay;
  readonly snapshot: ShellSnapshot;
  readonly compact: boolean;
  readonly showcaseOn: boolean;
  readonly onShowcaseCommand: (id: ShowcaseCommandId) => void;
}

export function ViewControls({
  editor,
  camera,
  trackHeights,
  play,
  snapshot,
  compact,
  showcaseOn,
  onShowcaseCommand,
}: ViewControlsProps) {
  const view = useCameraSnapshot(camera);
  const selection = snapshot.selection;
  const plan = view.mode === "plan";
  const riding = useSyncExternalStore(
    (listener) => play.subscribe(listener),
    () => {
      const { status, camera: playCamera } = play.snapshot();
      return status === "running" && (playCamera === "chase" || playCamera === "cab");
    },
  );
  const held = riding && !plan;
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
      <OrbitHandle
        camera={camera}
        disabled={plan || held}
        title={held ? RIDING_TITLE : "Drag to orbit. On the table: right-drag, or Alt and scroll."}
        compact={compact}
      />
      {plan && <LevelFilterMenu heights={trackHeights} compact={compact} />}
      <button
        type="button"
        data-action="fit-all"
        disabled={held}
        title={held ? RIDING_TITLE : `Fit all (${shortcutText("fit-all")})`}
        onClick={() => camera.fitAll()}
      >
        <Icon name="fit" />
        Fit all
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
      <SoundToggle editor={editor} play={play} compact={compact} />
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
      <Menu
        label="Zoom"
        trigger={{
          title: "Zoom, fit and frame, and what scrolling does",
          content: (
            <>
              <Icon name="zoom-in" />
              <span className={compact ? "visually-hidden" : undefined}>Zoom</span>
              <Icon name="chevron" />
            </>
          ),
        }}
        items={() => [
          zoomItem("zoom-in", () => camera.zoomStep(1), { disabled: held }),
          zoomItem("zoom-out", () => camera.zoomStep(-1), { disabled: held }),
          zoomItem("fit-all", () => camera.fitAll(), { separatorBefore: true, disabled: held }),
          zoomItem(
            "focus",
            () => {
              if (selection) camera.focus(selection.box);
            },
            { disabled: selection === null },
          ),
          ...SCROLL_CHOICES.map(({ choice, label }, index) => ({
            action: `scroll-${choice}`,
            label,
            checked: view.scroll === choice,
            separatorBefore: index === 0,
            onSelect: () => camera.setScroll(choice),
          })),
        ]}
      />
    </div>
  );
}
