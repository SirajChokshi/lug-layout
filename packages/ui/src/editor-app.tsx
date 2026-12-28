import {
  SHELL_MODES,
  commandBlocker,
  enterShellMode,
  isFileCommand,
  reportBlockedCommand,
  heldItem,
  leavePlayForTool,
  meshesSettled,
  placementFeedback,
  shellModeCommand,
  shellModeForTool,
  shownShellMode,
  type BomScope,
  type EditorActionId,
  type EditorOptions,
  type EditorSnapshot,
  type IAnnotationService,
  type IBomService,
  type INoteEditSession,
  type IEditor,
  type IOfflinePreparation,
  type IEditorCamera,
  type IEventDetails,
  type IUnderlayService,
  type IHotbar,
  type IClubLibrary,
  type IContributorRoster,
  type IInputController,
  type ILayerService,
  type InputShell,
  type INotices,
  type IConfirmations,
  type IOutcomes,
  type ILayoutSize,
  type IOwnedParts,
  type IPalette,
  type IPanelLayout,
  type IToolTips,
  type IPlanService,
  type IPlanSheetService,
  type ISheetSets,
  type IRunningGear,
  type IScaleBar,
  type IBuilderColours,
  type IPlanTrackHeights,
  type IShowcase,
  type IStarterWorlds,
  type ISwitchRoutes,
  type ITrainPlay,
  tallyText,
  type SelectionView,
  type ShellCommandId,
  type ShellMode,
  type ShowcaseCommandId,
  boxInContext,
} from "@brr/client";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
  type ReactNode,
} from "react";
import { CommandPalette } from "./command-palette.tsx";
import { ConfirmationsContext, ConfirmHost, useConfirming } from "./confirm-dialog.tsx";
import { useModelFilePicker } from "./model-file-picker.tsx";
import { CanvasKey } from "./canvas-key.tsx";
import { DeferredPanelsFallback, PlayPanelFallback } from "./deferred-fallbacks.tsx";
import { EditorCanvas } from "./editor-canvas.tsx";
import { Icon } from "./icons/icon.tsx";
import {
  EditorFooter,
  InsideViewPanel,
  PlacementToolbar,
  SelectionPanel,
} from "./editor-panels.tsx";
import { KitLibrary } from "./kit-library.tsx";
import { ClubLibrary } from "./club-library.tsx";
import { DrawerToggles, type Drawer } from "./drawer-toggles.tsx";
import { LayersPanel } from "./layers-panel.tsx";
import { LayoutObjectsPanel } from "./layout-objects-panel.tsx";
import { BuildersPanel } from "./builders.tsx";
import { LibraryColumn } from "./library-column.tsx";
import { DisplaySection } from "./display-section.tsx";
import { Minimap } from "./minimap.tsx";
import { LibraryBudgetProvider } from "./library-budget.tsx";
import { PalettePanel } from "./palette-panel.tsx";
import { PlacementChip } from "./placement-chip.tsx";
import { TouchPlacement } from "./touch-placement.tsx";
import { PrintRequestContext, usePrintRequest } from "./print-request.ts";
import { NotePanel } from "./note-panel.tsx";
import { NoteTexts } from "./note-texts.tsx";
import { RoadsPanel } from "./roads-panel.tsx";
import { PlanScaleBar } from "./plan-scale-bar.tsx";
import { SceneLabels } from "./scene-labels.tsx";
import { ShellModeSwitch, ShellSection } from "./shell-mode.tsx";
import { ShowcaseBar, savePictureFile, useShowcaseSnapshot } from "./showcase-bar.tsx";
import { SidePanel } from "./side-panel.tsx";
import { Toasts } from "./toasts.tsx";
import { SignalMarks } from "./signal-marks.tsx";
import { StationMarks, SwitchLevers } from "./switch-levers.tsx";
import { SwitchRoutes } from "./switch-routes.tsx";
import { TouchSelection } from "./touch-selection.tsx";
import { TrainTags } from "./train-tags.tsx";
import { TrackToolSection } from "./track-panel.tsx";
import { usePlaySnapshot } from "./use-play.ts";
import { SelectFilterPanel } from "./select-filter-panel.tsx";
import { ShortcutSheet } from "./shortcut-sheet.tsx";
import { HotbarDock, ToolStatus, ToolTip } from "./tool-hud.tsx";
import { useSafeArea } from "./safe-area.ts";
import { useToastReach } from "./toast-reach.ts";
import { useStatusbarReach } from "./use-statusbar-reach.ts";
import { isNarrowLayout, useEditorLayout } from "./use-compact-layout.ts";
import { useReducedMotion } from "./use-reduced-motion.ts";
import { AccessibilityDialog } from "./accessibility-dialog.tsx";
import { useDeferredPanels } from "./use-deferred-panels.ts";
import {
  useEditorSnapshot,
  useShellSnapshot,
  useChromeSnapshot,
  useRefusedClicks,
} from "./use-editor.ts";
import { focusLayoutSoon, useEditorInput } from "./use-editor-input.ts";
import { useAnnotationVersion } from "./use-annotation-version.ts";
import { usePlanVersion } from "./use-plan-version.ts";
import { useWelcome } from "./use-welcome.ts";
import { ViewControls } from "./view-controls.tsx";
import { WelcomeCard } from "./welcome-card.tsx";
import { EditMenu, FileMenu, HelpMenu, ViewMenu } from "./command-menus.tsx";
import { useFileCommands } from "./file-menu.tsx";
import { WorldMenu } from "./world-menu.tsx";
import { WorldTitle } from "./world-title.tsx";
import { SkipLinks } from "./skip-links.tsx";

type TableTools = Pick<EditorSnapshot, "mode" | "armedTable" | "drawingAisles">;

function armsTables(last: TableTools, next: TableTools): boolean {
  return (
    (next.mode === "table" &&
      (last.mode !== "table" || (last.drawingAisles && !next.drawingAisles))) ||
    (next.armedTable !== null && next.armedTable.typeId !== last.armedTable?.typeId) ||
    (next.drawingAisles && !last.drawingAisles)
  );
}

function freshNote({ noteTool }: Pick<EditorSnapshot, "noteTool">): string | null {
  const selected = noteTool?.selected;
  return selected?.fresh === true ? selected.id : null;
}

const PARTS_LIST_HEADINGS: ReadonlyArray<string> = ["Parts list"];

const PLAN_HEADINGS: ReadonlyArray<string> = ["Event", "Plan"];
const STATS_HEADINGS: ReadonlyArray<string> = ["Stats"];
const CHECKS_HEADINGS: ReadonlyArray<string> = ["Checks"];

const EDITING: ReadonlyArray<ShellMode> = ["build", "plan"];
const IN_3D: ReadonlyArray<ShellMode> = ["build", "play"];
const PLANNING: ReadonlyArray<ShellMode> = ["plan"];
const PLAYING: ReadonlyArray<ShellMode> = ["play"];

function selectionLabel(selection: SelectionView | null): string | null {
  if (!selection) return null;
  const { members, primary } = selection;
  return members.length === 1 ? primary.label : tallyText(selection.tally);
}

interface EditorAppProps {
  readonly editor: IEditor;
  readonly camera: IEditorCamera;
  readonly scaleBar: IScaleBar;
  readonly trackHeights: IPlanTrackHeights;
  readonly builderColours: IBuilderColours;
  readonly plans: IPlanService;
  readonly annotations: IAnnotationService;
  readonly notes: INoteEditSession;
  readonly layers: ILayerService;
  readonly roster: IContributorRoster;
  readonly sheets: IPlanSheetService;
  readonly sheetSets: ISheetSets;
  readonly events: IEventDetails;
  readonly underlay: IUnderlayService;
  readonly layoutSize: ILayoutSize;
  readonly bomService: IBomService;
  readonly ownedParts: IOwnedParts;
  readonly clubLibrary: IClubLibrary;
  readonly play: ITrainPlay;
  readonly switchRoutes: ISwitchRoutes;
  readonly palette: IPalette;
  readonly panels: IPanelLayout;
  readonly toolTips: IToolTips;
  readonly hotbar: IHotbar;
  readonly input: IInputController;
  readonly notices: INotices;
  readonly outcomes: IOutcomes;
  readonly confirmations: IConfirmations;
  readonly runningGear: IRunningGear;
  readonly starters: IStarterWorlds;
  readonly showcase: IShowcase;
  readonly options: EditorOptions;
  readonly disclaimer: string;
  readonly showState: boolean;
  readonly devReadouts: boolean;
  readonly deferredPanelsUrl: string | undefined;
  readonly offlinePreparation?: IOfflinePreparation;
}

function setsAsArrays(_key: string, value: unknown): unknown {
  return value instanceof Set ? [...value] : value;
}

interface EditStateElement extends HTMLPreElement {
  json?: () => string;
}

function editStateJson(editor: IEditor): string {
  const snapshot = editor.snapshot();
  return JSON.stringify(
    {
      held: heldItem(snapshot),
      hover: snapshot.hover,
      engine: snapshot.engine,
      trainClearance: snapshot.trainClearance,
      placementMode: snapshot.placementMode,
      placementModeOverride: snapshot.placementModeOverride,
      latencies: snapshot.latencies,
      stats: editor.frameStats(),
      measurement: snapshot.measurement,
      world: editor.dump(),
      routes: editor.trackRoutes(),
    },
    setsAsArrays,
  );
}

function EditorState({ editor }: { readonly editor: IEditor }) {
  const snapshot = useEditorSnapshot(editor);
  const held = heldItem(snapshot);
  const dump = useRef<EditStateElement>(null);
  useEffect(() => {
    const element = dump.current;
    if (!element) return;
    element.json = () => editStateJson(editor);
    return () => {
      delete element.json;
    };
  }, [editor]);
  return (
    <pre
      id="edit-state"
      ref={dump}
      data-placements={snapshot.placements}
      data-samples={snapshot.latencies.length}
      data-measuring={snapshot.measuring ? "1" : "0"}
      data-held-item={held?.item}
      data-held-tables={held?.tables}
      data-held-queued={held?.queued ? "1" : "0"}
    />
  );
}

function NoteState({ annotations }: { readonly annotations: IAnnotationService }) {
  useAnnotationVersion(annotations);
  const notes = annotations.notes();
  return (
    <pre id="note-state" data-notes={notes.length}>
      {JSON.stringify(notes.map(({ id, note }) => ({ id, note, span: annotations.rulerSpan(id) })))}
    </pre>
  );
}

type CompletionScope = "interaction" | "camera" | "render";
const COMPLETION_INPUTS = [
  "pointerdown",
  "pointerup",
  "pointermove",
  "click",
  "dblclick",
  "keydown",
  "keyup",
  "wheel",
  "input",
  "change",
  "drop",
  "resize",
] as const;

interface CameraStateElement extends HTMLPreElement {
  waitForCompletion?: (scope: CompletionScope, timeoutMs: number) => Promise<string>;
}

function CameraState({
  camera,
  editor,
}: {
  readonly camera: IEditorCamera;
  readonly editor: IEditor;
}) {
  const dump = useRef<CameraStateElement>(null);
  useEffect(() => {
    const element = dump.current;
    if (!element) return;
    const view = camera.savedView();
    element.textContent = JSON.stringify(view);
    let glideSettled = camera.glideSettled();
    element.dataset["glideSettled"] = glideSettled ? "true" : "false";
    let renderedFrames = editor.renderedFrames();
    element.dataset["renderedFrames"] = String(renderedFrames);
    let frameOwed = editor.frameOwed();
    element.dataset["frameOwed"] = frameOwed ? "true" : "false";
    camera.onGlideStart(() => {
      if (!glideSettled) return;
      glideSettled = false;
      element.dataset["glideSettled"] = "false";
    });
    let frame = 0;
    const publish = (): void => {
      if (!camera.matchesView(view)) {
        camera.copyView(view);
        element.textContent = JSON.stringify(view);
      }
      if (camera.glideSettled() !== glideSettled) {
        glideSettled = !glideSettled;
        element.dataset["glideSettled"] = glideSettled ? "true" : "false";
      }
      if (editor.renderedFrames() !== renderedFrames) {
        renderedFrames = editor.renderedFrames();
        element.dataset["renderedFrames"] = String(renderedFrames);
      }
      if (editor.frameOwed() !== frameOwed) {
        frameOwed = !frameOwed;
        element.dataset["frameOwed"] = frameOwed ? "true" : "false";
      }
      frame = requestAnimationFrame(publish);
    };
    let inputProcessed = false;
    let inputSinceFrameStart = true;
    const inputArrived = (): void => {
      inputProcessed = false;
      inputSinceFrameStart = true;
    };
    for (const event of COMPLETION_INPUTS)
      window.addEventListener(event, inputArrived, { capture: true, passive: true });
    const stopTracking = editor.subscribeFrames((completed) => {
      if (completed) inputProcessed = !inputSinceFrameStart;
      else inputSinceFrameStart = false;
    });
    const cancelWaits = new Set<() => void>();
    element.waitForCompletion = (scope, timeoutMs) =>
      new Promise<string>((resolve, reject) => {
        const channel = new MessageChannel();
        let scheduled = false;
        let published: number | null = null;
        let settledFrame = false;
        const pending = (): string => {
          if (!inputProcessed) return "input awaiting an editor frame";
          const reason = editor.pendingCompletion(scope);
          return reason === "playing" && settledFrame ? "" : reason;
        };
        const finish = (): void => {
          unsubscribe();
          window.clearTimeout(timer);
          channel.port1.close();
          channel.port2.close();
          cancelWaits.delete(cancel);
        };
        const cancel = (): void => {
          finish();
          reject(new Error("the editor closed while waiting for it to finish"));
        };
        const schedule = (): void => {
          if (scheduled) return;
          scheduled = true;
          channel.port2.postMessage(null);
        };
        channel.port1.addEventListener("message", () => {
          scheduled = false;
          if (pending() !== "") {
            published = null;
            return;
          }
          if (scope === "render" && published !== editor.renderedFrames()) {
            editor.publishFrameStats();
            published = editor.renderedFrames();
            schedule();
            return;
          }
          if (!camera.matchesView(view)) {
            camera.copyView(view);
            element.textContent = JSON.stringify(view);
          }
          glideSettled = camera.glideSettled();
          element.dataset["glideSettled"] = glideSettled ? "true" : "false";
          finish();
          resolve(element.textContent ?? "");
        });
        channel.port1.start();
        const unsubscribe = editor.subscribeFrames((completed) => {
          if (!completed) return;
          settledFrame = editor.pendingCompletion(scope) === "";
          schedule();
        });
        const timer = window.setTimeout(() => {
          const reason = pending() || "editor frames";
          finish();
          reject(new Error(`the editor did not finish ${scope}: ${reason}`));
        }, timeoutMs);
        cancelWaits.add(cancel);
        schedule();
      });
    frame = requestAnimationFrame(publish);
    return () => {
      cancelAnimationFrame(frame);
      camera.onGlideStart(null);
      delete element.waitForCompletion;
      stopTracking();
      for (const event of COMPLETION_INPUTS)
        window.removeEventListener(event, inputArrived, { capture: true });
      for (const cancel of cancelWaits) cancel();
    };
  }, [camera, editor]);
  return <pre id="camera-state" ref={dump} />;
}

function useLayoutWorkerAttribute(editor: IEditor, root: HTMLDivElement | null): void {
  useLayoutEffect(() => {
    if (!root) return undefined;
    const show = (): void => {
      root.setAttribute("data-layout-worker", editor.layoutWaiting() ? "waiting" : "idle");
    };
    show();
    return editor.subscribeLayoutWaiting(show);
  }, [editor, root]);
}

function OutcomeState({ outcomes }: { readonly outcomes: IOutcomes }) {
  const recent = useSyncExternalStore(
    (listener) => outcomes.subscribe(listener),
    () => outcomes.recent(),
  );
  return (
    <pre id="outcome-state" data-outcomes={recent.length}>
      {JSON.stringify(
        recent.map(({ serial, action, outcome, surface, text }) => ({
          serial,
          action: action.name,
          surface,
          ...outcome,
          text,
        })),
      )}
    </pre>
  );
}

function PlanState({ plans }: { readonly plans: IPlanService }) {
  usePlanVersion(plans);
  return (
    <pre id="plan-state" data-plans={plans.plans().length}>
      {JSON.stringify(plans.materialize())}
    </pre>
  );
}

function LiveSnapshot({
  editor,
  children,
}: {
  readonly editor: IEditor;
  readonly children: (snapshot: EditorSnapshot) => ReactNode;
}) {
  return children(useEditorSnapshot(editor));
}

function ChromeSnapshot({
  editor,
  children,
}: {
  readonly editor: IEditor;
  readonly children: (snapshot: EditorSnapshot) => ReactNode;
}) {
  return children(useChromeSnapshot(editor));
}

function usePointerAttributes(editor: IEditor, root: HTMLDivElement | null): void {
  useEffect(() => {
    if (!root) return;
    const show = (): void => {
      const snapshot = editor.snapshot();
      const { hover, snap } = snapshot;
      root.setAttribute("data-hover", hover ? `${hover.x},${hover.z}` : "");
      root.setAttribute("data-hover-pick", snapshot.hoverPick ?? "");
      root.setAttribute("data-ghost", placementFeedback(snapshot)?.tone ?? "");
      root.setAttribute("data-snap", snap?.state === "snapped" ? String(snap.joinedCells) : "");
      root.setAttribute("data-snap-state", snap?.state ?? "");
    };
    show();
    return editor.subscribe(show);
  }, [editor, root]);
}

function revealFocused(event: FocusEvent<HTMLElement>): void {
  event.target.scrollIntoView({ block: "nearest", inline: "nearest" });
}

export function EditorApp(props: EditorAppProps) {
  const shownEditor = useRef(props.editor);
  useEffect(() => {
    const previous = shownEditor.current;
    if (previous === props.editor) return;
    shownEditor.current = props.editor;
    previous.dispose();
  }, [props.editor]);
  const [printRequests, setPrintRequests] = useState(0);
  const requestPrint = useCallback(() => setPrintRequests((count) => count + 1), []);
  const printRequest = useMemo(
    () => ({ count: printRequests, request: requestPrint }),
    [printRequests, requestPrint],
  );
  return (
    <ConfirmationsContext.Provider value={props.confirmations}>
      <PrintRequestContext.Provider value={printRequest}>
        <EditorShell {...props} />
      </PrintRequestContext.Provider>
    </ConfirmationsContext.Provider>
  );
}

function EditorShell({
  editor,
  camera,
  scaleBar,
  trackHeights,
  builderColours,
  plans,
  annotations,
  notes,
  layers,
  roster,
  sheets,
  sheetSets,
  events,
  underlay,
  layoutSize,
  bomService,
  ownedParts,
  clubLibrary,
  play,
  switchRoutes,
  palette,
  panels,
  toolTips,
  hotbar,
  input,
  notices,
  outcomes,
  confirmations,
  runningGear,
  starters,
  showcase,
  options,
  disclaimer,
  showState,
  devReadouts,
  deferredPanelsUrl,
  offlinePreparation,
}: EditorAppProps) {
  const snapshot = useShellSnapshot(editor);
  const refusedClicks = useRefusedClicks(editor);
  const playSnapshot = usePlaySnapshot(play);
  const showcaseOn = useShowcaseSnapshot(showcase).on;
  const welcome = useWelcome(starters);
  const [overlay, setOverlay] = useState<ShellCommandId | null>(null);
  const [chosenMode, setChosenMode] = useState<ShellMode>("build");
  useEffect(
    () =>
      editor.subscribe(() => {
        leavePlayForTool(editor, play);
        setChosenMode((chosen) => shellModeForTool(chosen, editor.snapshot().mode));
      }),
    [editor, play],
  );
  const mode = shownShellMode(chosenMode, playSnapshot);
  useEffect(() => editor.setPlayView(mode === "play"), [editor, mode]);
  useEffect(() => {
    const retry = (): void => {
      editor.retryStart();
      editor.retryMeshes();
    };
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [editor]);
  useEffect(() => camera.setFitsPlan(mode === "plan"), [camera, mode]);
  const { picker, inputs: fileInputs } = useModelFilePicker(editor, clubLibrary);
  const files = useFileCommands(editor, snapshot, starters, picker, offlinePreparation);
  const { run: runFileCommand, dialogOpen: filesDialogOpen, closeDialog: closeFilesDialog } = files;
  const closeOverlay = useCallback(() => setOverlay(null), []);
  const dismissWelcome = useCallback(() => starters.dismiss(), [starters]);
  const closeTopOverlay = useCallback(() => {
    if (confirmations.pending() !== null) return;
    if (overlay !== null) setOverlay(null);
    else if (filesDialogOpen) closeFilesDialog();
    else starters.dismiss();
  }, [overlay, filesDialogOpen, closeFilesDialog, starters, confirmations]);
  const chooseMode = useCallback(
    (next: ShellMode) => {
      if (mode === "play" && next !== "play") outcomes.dropShown();
      enterShellMode(next, mode, editor, camera, play, chosenMode);
      if (next !== "play") setChosenMode(next);
    },
    [mode, outcomes, editor, camera, play, chosenMode],
  );
  const [planReveals, setPlanReveals] = useState(0);
  const showPlan = useCallback(
    (planId: string) => {
      plans.activatePlan(planId);
      chooseMode("plan");
      setPlanReveals((count) => count + 1);
    },
    [plans, chooseMode],
  );
  const { request: requestPrint } = usePrintRequest();
  const leavePlay = useCallback(() => chooseMode(chosenMode), [chooseMode, chosenMode]);
  const [deferred, retryDeferred] = useDeferredPanels(
    snapshot.status === "loading",
    deferredPanelsUrl,
  );
  const layout = useEditorLayout();
  const narrow = layout === "narrow";
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const showShoppingLine = useCallback(
    (scope: BomScope, key: string, setsAsParts: boolean): void => {
      const box = editor.selectShoppingLine(scope, key, setsAsParts);
      if (!box) return;
      camera.focus(boxInContext(box));
      if (narrow) setDrawer(null);
    },
    [editor, camera, narrow],
  );
  const revealCanvas = useCallback(() => setDrawer((open) => (open === "side" ? null : open)), []);
  const [trackSettingsShown, setTrackSettingsShown] = useState(false);
  const openTrack = useCallback(() => {
    setTrackSettingsShown(true);
    panels.setOpen("side", true);
    if (narrow) setDrawer("side");
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const section = document.querySelector<HTMLDetailsElement>("details.track-tool-section");
        if (section) {
          section.open = true;
          section.scrollIntoView({ block: "nearest" });
        }
      }),
    );
  }, [panels, narrow]);
  const [layersOpen, setLayersOpen] = useState(false);
  const [layersRevealed, setLayersRevealed] = useState(0);
  const [objectsOpen, setObjectsOpen] = useState(false);
  const [objectsRevealed, setObjectsRevealed] = useState(0);
  const runShellCommand = useCallback(
    (id: ShellCommandId) => {
      if (confirmations.pending() !== null) return;
      if (isFileCommand(id)) {
        setOverlay(null);
        const block = commandBlocker(id, editor.snapshot(), play.snapshot());
        if (block !== null) reportBlockedCommand(outcomes, id, block);
        else runFileCommand(id);
        return;
      }
      if (id === "show-layout-objects") {
        setOverlay(null);
        showcase.setOn(false);
        if (mode === "play") chooseMode("build");
        panels.setOpen("side", true);
        if (isNarrowLayout()) setDrawer("side");
        setObjectsOpen(true);
        setObjectsRevealed((count) => count + 1);
        return;
      }
      if (id === "show-layers") {
        setOverlay(null);
        showcase.setOn(false);
        if (mode === "play") chooseMode("build");
        panels.setOpen("side", true);
        if (narrow) setDrawer("side");
        setLayersOpen(true);
        setLayersRevealed((count) => count + 1);
        return;
      }
      const next = shellModeCommand(id);
      if (next === null) {
        setOverlay((open) => (open === id ? null : id));
        return;
      }
      setOverlay(null);
      chooseMode(next);
      if (id === "print-sheets") {
        showcase.setOn(false);
        panels.setOpen("side", true);
        if (narrow) setDrawer("side");
        requestPrint();
      }
    },
    [
      chooseMode,
      editor,
      runFileCommand,
      mode,
      narrow,
      outcomes,
      confirmations,
      panels,
      play,
      showcase,
      requestPrint,
    ],
  );
  const runAction = useCallback(
    (id: EditorActionId, eventTimeMs: number) => input.run(id, eventTimeMs),
    [input],
  );
  const confirming = useConfirming();
  const overlayOpen = overlay !== null || welcome.open || filesDialogOpen || confirming;
  const shell = useMemo<InputShell>(
    () => ({
      runShellCommand,
      savePicture: (scale) => savePictureFile(showcase, scale),
      overlayOpen: () => overlayOpen,
      devCommands: () => devReadouts,
      closeOverlay: closeTopOverlay,
      focusLayout: focusLayoutSoon,
    }),
    [runShellCommand, showcase, overlayOpen, devReadouts, closeTopOverlay],
  );
  useEditorInput(input, shell);
  const runShowcase = useCallback(
    (id: ShowcaseCommandId) => input.run(id, performance.now()),
    [input],
  );
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  useLayoutWorkerAttribute(editor, root);
  useSafeArea(camera, root);
  useReducedMotion(camera);
  usePointerAttributes(editor, root);
  useToastReach(root);
  useStatusbarReach(root);
  useEffect(() => {
    let last = editor.snapshot();
    return editor.subscribe(() => {
      const next = editor.snapshot();
      if (next.activeItem !== null && next.activeItem !== last.activeItem) {
        setDrawer((open) => (open === "library" ? null : open));
      }
      if (armsTables(last, next)) revealCanvas();
      const naming = freshNote(next);
      if (naming !== null && naming !== freshNote(last)) setDrawer("side");
      last = next;
    });
  }, [editor, revealCanvas]);
  const libraryShown = mode !== "play";
  const shownDrawer = narrow && (drawer !== "library" || libraryShown) ? drawer : null;
  const toggleDrawer = (which: Drawer): void => setDrawer(shownDrawer === which ? null : which);
  const toolTip = (
    <LiveSnapshot editor={editor}>
      {(live) => (
        <ToolTip snapshot={live} shellMode={mode} toolTips={toolTips} welcomeOpen={welcome.open} />
      )}
    </LiveSnapshot>
  );
  return (
    <div
      ref={setRoot}
      className="editor"
      data-layout={layout}
      data-drawer={shownDrawer ?? undefined}
      data-status={snapshot.status}
      data-far-tier={snapshot.farTier}
      data-meshes={meshesSettled(snapshot.meshes) ? "settled" : "loading"}
      data-selection={snapshot.selection?.primary.item ?? ""}
      data-selection-count={snapshot.selection?.members.length ?? 0}
      data-gesture={snapshot.gesture?.kind ?? ""}
      data-ghost-rot={snapshot.ghostRot}
      data-refused={refusedClicks}
      data-road-joined={snapshot.roads.joinedCells}
      data-road-open={snapshot.roads.openCells}
      data-road-flush={snapshot.roads.flushCells}
      data-road-mismatch={snapshot.roads.mismatchedCells}
      data-world={snapshot.world?.id ?? ""}
      data-save={snapshot.world?.save ?? ""}
      data-opening={
        snapshot.opening === null ? "" : `${snapshot.opening.imported}/${snapshot.opening.models}`
      }
      data-unsaved={snapshot.unsavedEdits ? "1" : "0"}
      data-road-pieces={snapshot.roads.placements}
      data-mode={snapshot.mode}
      data-shell-mode={mode}
      data-showcase={showcaseOn ? "on" : "off"}
      data-latency-samples={snapshot.latencies.length}
    >
      <SkipLinks
        libraryShown={libraryShown && !showcaseOn && (!narrow || shownDrawer === "library")}
        sidePanelShown={!showcaseOn && (!narrow || shownDrawer === "side")}
        onShowObjects={() => runShellCommand("show-layout-objects")}
      />
      <EditorCanvas
        editor={editor}
        club={clubLibrary}
        input={input}
        showcase={showcase}
        paletteDrag={palette.drag}
        options={options}
        onFilesDropped={dismissWelcome}
      >
        <PlanScaleBar scaleBar={scaleBar} />
      </EditorCanvas>
      <NoteTexts notes={notes} />
      <LiveSnapshot editor={editor}>
        {(live) => <SceneLabels editor={editor} notes={notes} snapshot={live} />}
      </LiveSnapshot>
      <SwitchRoutes routes={switchRoutes} />
      <TrainTags play={play} />
      <SwitchLevers play={play} />
      <StationMarks play={play} />
      <SignalMarks play={play} />
      <HotbarDock
        thumbnails={snapshot.status === "ready" ? palette.thumbnails : null}
        editor={editor}
        snapshot={snapshot}
        hotbar={hotbar}
        outcomes={outcomes}
        shellMode={mode}
        driving={
          deferred.status === "loaded" && playSnapshot.status === "running" ? (
            <deferred.panels.PlayConsole play={play} />
          ) : null
        }
      />
      <LiveSnapshot editor={editor}>
        {(live) => (
          <>
            <CanvasKey
              snapshot={live}
              shellMode={mode}
              trackHeights={trackHeights}
              builderColours={builderColours}
            />
            <PlacementChip snapshot={live} />
          </>
        )}
      </LiveSnapshot>
      <TouchPlacement editor={editor} input={input} hidden={showcaseOn || mode === "play"} />
      <TouchSelection
        editor={editor}
        input={input}
        play={playSnapshot}
        narrow={narrow}
        editing={mode !== "play" && !showcaseOn}
        onEditorAction={runAction}
        onShowSelection={() => {
          panels.setOpen("side", true);
          if (narrow) setDrawer("side");
          requestAnimationFrame(() => {
            const section = document.querySelector<HTMLDetailsElement>(
              ".side-panel .selection-panel",
            );
            if (!section) return;
            section.open = true;
            section.scrollIntoView({ block: "start" });
            section.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
          });
        }}
      />
      <Toasts notices={notices} />
      <header className="chrome">
        <div className="menubar">
          <h1 className="brand">
            <Icon name="track" size={20} />
            <span className={narrow ? "visually-hidden" : undefined}>Brick Railroad</span>
          </h1>
          <FileMenu editor={editor} play={playSnapshot} input={input} narrow={narrow} />
          {!narrow && (
            <>
              <EditMenu editor={editor} play={playSnapshot} input={input} />
              <ViewMenu editor={editor} play={playSnapshot} input={input} />
              <HelpMenu editor={editor} play={playSnapshot} input={input} />
            </>
          )}
          <ShellModeSwitch mode={mode} onChoose={chooseMode} />
          <WorldTitle editor={editor} snapshot={snapshot} showcase={showcase} narrow={narrow} />
        </div>
        <div className="toolstrip" onFocus={revealFocused}>
          {narrow && (
            <DrawerToggles open={shownDrawer} libraryShown={libraryShown} onToggle={toggleDrawer} />
          )}
          <ChromeSnapshot editor={editor}>
            {(live) => (
              <PlacementToolbar
                editor={editor}
                snapshot={live}
                play={playSnapshot}
                editing={mode !== "play"}
                onEditorAction={runAction}
                onShellCommand={runShellCommand}
              />
            )}
          </ChromeSnapshot>
          <ViewControls
            editor={editor}
            camera={camera}
            trackHeights={trackHeights}
            play={play}
            snapshot={snapshot}
            compact={layout !== "wide"}
            showcaseOn={showcaseOn}
            onShowcaseCommand={runShowcase}
          />
        </div>
      </header>
      <ShowcaseBar showcase={showcase} input={input} />
      <LibraryColumn
        panels={panels}
        hidden={!libraryShown}
        drawerOpen={narrow ? shownDrawer === "library" : null}
        tip={toolTip}
      >
        <LibraryBudgetProvider
          editor={editor}
          service={bomService}
          ownedParts={ownedParts}
          ready={snapshot.status === "ready"}
          catalog={snapshot.catalog}
          trackTools={snapshot.trackTools}
        >
          <PalettePanel
            editor={editor}
            snapshot={snapshot}
            palette={palette}
            onOpenTrack={openTrack}
          />
        </LibraryBudgetProvider>
        <ClubLibrary
          editor={editor}
          club={clubLibrary}
          snapshot={snapshot}
          onOpen={() => picker.pickClubFolder()}
        />
        <KitLibrary editor={editor} snapshot={snapshot} />
      </LibraryColumn>
      <SidePanel
        panels={panels}
        compact={layout !== "wide"}
        drawerOpen={narrow ? shownDrawer === "side" : null}
        onRevealCanvas={revealCanvas}
        tip={toolTip}
      >
        <ChromeSnapshot editor={editor}>
          {(live) => <InsideViewPanel editor={editor} snapshot={live} />}
        </ChromeSnapshot>
        <ShellSection mode={mode} modes={EDITING}>
          <WorldMenu editor={editor} snapshot={snapshot} outcomes={outcomes} />
          <LayersPanel
            editor={editor}
            layers={layers}
            readOnly={snapshot.readOnly}
            opening={snapshot.opening !== null}
            stopped={snapshot.status === "stopped"}
            partUnread={snapshot.world?.partUnread === true}
            open={layersOpen}
            onOpenChange={setLayersOpen}
            revealed={layersRevealed}
          />
          <LayoutObjectsPanel
            key={snapshot.world?.id ?? ""}
            editor={editor}
            camera={camera}
            plans={plans}
            layers={layers}
            outcomes={outcomes}
            open={objectsOpen}
            onOpenChange={setObjectsOpen}
            revealed={objectsRevealed}
          />
          <BuildersPanel
            roster={roster}
            colours={builderColours}
            editor={editor}
            bom={bomService}
            readOnly={snapshot.readOnly}
          />
          <NotePanel editor={editor} notes={notes} roster={roster} snapshot={snapshot} />
          <TrackToolSection
            editor={editor}
            snapshot={snapshot}
            search={palette.search}
            revealed={trackSettingsShown}
          />
          <SelectFilterPanel editor={editor} snapshot={snapshot} layers={layers} />
          <ChromeSnapshot editor={editor}>
            {(live) => (
              <SelectionPanel
                editor={editor}
                snapshot={live}
                play={playSnapshot}
                roster={roster}
                layers={layers}
                onEditorAction={runAction}
              />
            )}
          </ChromeSnapshot>
          <RoadsPanel editor={editor} snapshot={snapshot} />
        </ShellSection>
        <ShellSection mode={mode} modes={EDITING}>
          {deferred.status === "loaded" ? (
            <deferred.panels.LayoutChecks
              editor={editor}
              camera={camera}
              plans={plans}
              ready={snapshot.status === "ready"}
              readOnly={snapshot.readOnly}
              compact={layout !== "wide"}
              onShowPlan={showPlan}
            />
          ) : (
            <DeferredPanelsFallback
              headings={CHECKS_HEADINGS}
              status={deferred.status}
              onRetry={retryDeferred}
            />
          )}
        </ShellSection>
        <ShellSection mode={mode} modes={EDITING}>
          <DisplaySection editor={editor} display={snapshot.display} />
        </ShellSection>
        <ShellSection mode={mode} modes={IN_3D}>
          <Minimap
            editor={editor}
            camera={camera}
            plans={plans}
            panels={panels}
            mode={mode}
            snapshot={snapshot}
          />
        </ShellSection>
        <ShellSection mode={mode} modes={PLAYING}>
          {deferred.status === "loaded" ? (
            <deferred.panels.PlayPanel
              editor={editor}
              play={play}
              runningGear={runningGear}
              returnTo={chosenMode}
              onLeave={leavePlay}
            />
          ) : (
            <PlayPanelFallback
              status={deferred.status}
              onRetry={retryDeferred}
              play={playSnapshot}
              returnTo={chosenMode}
              onLeave={leavePlay}
            />
          )}
        </ShellSection>
        <ShellSection mode={mode} modes={PLANNING}>
          {deferred.status === "loaded" ? (
            <>
              <deferred.panels.EventPanel
                events={events}
                size={layoutSize}
                world={editor.bomWorld()}
                editable={snapshot.status === "ready" && !snapshot.readOnly}
              />
              <deferred.panels.PlanPanel
                camera={camera}
                editor={editor}
                drawing={snapshot.mode === "table" && !snapshot.drawingAisles}
                held={heldItem(snapshot)}
                fillGridStuds={snapshot.fillGridStuds}
                plans={plans}
                roster={roster}
                sheets={sheets}
                sheetSets={sheetSets}
                underlay={underlay}
                ready={snapshot.status === "ready"}
                readOnly={snapshot.readOnly}
                armedType={snapshot.armedTable?.typeId ?? null}
                drawingAisles={snapshot.drawingAisles}
                reveals={planReveals}
              />
            </>
          ) : (
            <DeferredPanelsFallback
              headings={PLAN_HEADINGS}
              status={deferred.status}
              onRetry={retryDeferred}
            />
          )}
        </ShellSection>
        <ShellSection mode={mode} modes={EDITING}>
          {snapshot.status === "ready" &&
            (deferred.status === "loaded" ? (
              <deferred.panels.BomPanel
                service={bomService}
                ownedParts={ownedParts}
                source={editor}
                roster={roster}
                selectionLabel={selectionLabel(snapshot.selection)}
                plans={plans}
                thumbnails={palette.thumbnails}
                defaultOpen={mode === "plan"}
                onShow={showShoppingLine}
              />
            ) : (
              <DeferredPanelsFallback
                headings={PARTS_LIST_HEADINGS}
                status={deferred.status}
                onRetry={retryDeferred}
              />
            ))}
        </ShellSection>
        {devReadouts && (
          <ShellSection mode={mode} modes={SHELL_MODES}>
            {deferred.status === "loaded" ? (
              <LiveSnapshot editor={editor}>
                {(live) => (
                  <deferred.panels.EditorHud
                    editor={editor}
                    snapshot={live}
                    panels={panels}
                    plans={plans}
                    thumbnails={palette.thumbnails}
                  />
                )}
              </LiveSnapshot>
            ) : (
              <DeferredPanelsFallback
                headings={STATS_HEADINGS}
                status={deferred.status}
                onRetry={retryDeferred}
              />
            )}
          </ShellSection>
        )}
      </SidePanel>
      {showState && <EditorState editor={editor} />}
      {showState && <PlanState plans={plans} />}
      {showState && <NoteState annotations={annotations} />}
      {showState && <CameraState camera={camera} editor={editor} />}
      {showState && <OutcomeState outcomes={outcomes} />}
      <EditorFooter disclaimer={disclaimer}>
        {toolTip}
        <LiveSnapshot editor={editor}>
          {(live) => (
            <ToolStatus
              snapshot={live}
              play={playSnapshot}
              shellMode={mode}
              toolTips={toolTips}
              welcomeOpen={welcome.open}
              camera={camera}
              onTryAgain={() => editor.retryStart()}
              onToggleSeated={() => void editor.toggleSeated()}
            />
          )}
        </LiveSnapshot>
      </EditorFooter>
      {fileInputs}
      {files.elements}
      {welcome.open && (
        <WelcomeCard
          editor={editor}
          starters={starters}
          view={welcome}
          onImport={() => picker.pickModels()}
        />
      )}
      {overlay === "show-shortcuts" && <ShortcutSheet dev={devReadouts} onClose={closeOverlay} />}
      {overlay === "show-accessibility" && <AccessibilityDialog onClose={closeOverlay} />}
      {overlay === "open-palette" && (
        <LiveSnapshot editor={editor}>
          {(live) => (
            <CommandPalette
              editor={editor}
              input={input}
              play={play}
              search={palette.commandSearch}
              placer={palette.libraryPlacer}
              setPlacer={palette.omrSetPlacer}
              assemblyPlacer={palette.assemblyPlacer}
              snapshot={live}
              showcaseOn={showcaseOn}
              dev={devReadouts}
              onClose={closeOverlay}
              onShellCommand={runShellCommand}
            />
          )}
        </LiveSnapshot>
      )}
      <ConfirmHost />
    </div>
  );
}
