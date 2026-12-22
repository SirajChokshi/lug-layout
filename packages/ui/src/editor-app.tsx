import {
  SHELL_MODES,
  commandBlocker,
  enterShellMode,
  isImportCommand,
  reportBlockedCommand,
  heldItem,
  leavePlayForTool,
  meshesSettled,
  placementFeedback,
  shellModeCommand,
  shellModeForTool,
  shownShellMode,
  type EditorActionId,
  type EditorOptions,
  type IAnnotationService,
  type IBomService,
  type INoteEditSession,
  type IEditor,
  type IEditorCamera,
  type IEventDetails,
  type IHotbar,
  type IContributorRoster,
  type IInputController,
  type ILayerService,
  type InputShell,
  type INotices,
  type IOutcomes,
  type ILayoutSize,
  type IOwnedParts,
  type IPalette,
  type IPanelLayout,
  type IPlanService,
  type IPlanSheetService,
  type ISheetSets,
  type IRunningGear,
  type IScaleBar,
  type IShowcase,
  type IStarterWorlds,
  type ISwitchRoutes,
  type ITrainPlay,
  tallyText,
  type SelectionView,
  type ShellCommandId,
  type ShellMode,
  type ShowcaseCommandId,
} from "@brr/client";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
} from "react";
import { BomPanel } from "./bom-panel.tsx";
import { CommandPalette } from "./command-palette.tsx";
import { useModelFilePicker } from "./model-file-picker.tsx";
import { CanvasKey } from "./canvas-key.tsx";
import { DeferredPanelsFallback, PlayPanelFallback } from "./deferred-fallbacks.tsx";
import { EditorCanvas } from "./editor-canvas.tsx";
import { Icon } from "./icons/icon.tsx";
import { EditorFooter, PlacementToolbar, SelectionPanel } from "./editor-panels.tsx";
import { KitLibrary } from "./kit-library.tsx";
import { DrawerToggles, type Drawer } from "./drawer-toggles.tsx";
import { LayersPanel } from "./layers-panel.tsx";
import { BuildersPanel } from "./builders.tsx";
import { LibraryColumn } from "./library-column.tsx";
import { Minimap } from "./minimap.tsx";
import { PalettePanel } from "./palette-panel.tsx";
import { PlacementChip } from "./placement-chip.tsx";
import { PrintRequestContext, usePrintRequest } from "./print-request.ts";
import { NotePanel } from "./note-panel.tsx";
import { NoteTexts } from "./note-texts.tsx";
import { PLAN_RULES_ID } from "./plan-rules-id.ts";
import { RoadsPanel } from "./roads-panel.tsx";
import { PlanScaleBar } from "./plan-scale-bar.tsx";
import { SceneLabels } from "./scene-labels.tsx";
import { ShellModeSwitch, ShellSection } from "./shell-mode.tsx";
import { ShowcaseBar, savePictureFile, useShowcaseSnapshot } from "./showcase-bar.tsx";
import { SidePanel } from "./side-panel.tsx";
import { Toasts } from "./toasts.tsx";
import { SwitchLevers } from "./switch-levers.tsx";
import { SwitchRoutes } from "./switch-routes.tsx";
import { TrainTags } from "./train-tags.tsx";
import { TrackToolSection } from "./track-panel.tsx";
import { usePlaySnapshot } from "./use-play.ts";
import { SelectFilterPanel } from "./select-filter-panel.tsx";
import { ShortcutSheet } from "./shortcut-sheet.tsx";
import { HotbarDock, ToolStatus } from "./tool-hud.tsx";
import { useSafeArea } from "./safe-area.ts";
import { useToastReach } from "./toast-reach.ts";
import { useStatusbarReach } from "./use-statusbar-reach.ts";
import { useEditorLayout } from "./use-compact-layout.ts";
import { useDeferredPanels } from "./use-deferred-panels.ts";
import { useEditorSnapshot } from "./use-editor.ts";
import { useEditorInput } from "./use-editor-input.ts";
import { useAnnotationVersion } from "./use-annotation-version.ts";
import { usePlanVersion } from "./use-plan-version.ts";
import { useWelcome } from "./use-welcome.ts";
import { ViewControls } from "./view-controls.tsx";
import { WelcomeCard } from "./welcome-card.tsx";
import { WorldMenu } from "./world-menu.tsx";
import { SkipLinks } from "./skip-links.tsx";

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
  readonly plans: IPlanService;
  readonly annotations: IAnnotationService;
  readonly notes: INoteEditSession;
  readonly layers: ILayerService;
  readonly roster: IContributorRoster;
  readonly sheets: IPlanSheetService;
  readonly sheetSets: ISheetSets;
  readonly events: IEventDetails;
  readonly layoutSize: ILayoutSize;
  readonly bomService: IBomService;
  readonly ownedParts: IOwnedParts;
  readonly play: ITrainPlay;
  readonly switchRoutes: ISwitchRoutes;
  readonly palette: IPalette;
  readonly panels: IPanelLayout;
  readonly hotbar: IHotbar;
  readonly input: IInputController;
  readonly notices: INotices;
  readonly outcomes: IOutcomes;
  readonly runningGear: IRunningGear;
  readonly starters: IStarterWorlds;
  readonly showcase: IShowcase;
  readonly options: EditorOptions;
  readonly disclaimer: string;
  readonly showState: boolean;
  readonly devReadouts: boolean;
}

function setsAsArrays(_key: string, value: unknown): unknown {
  return value instanceof Set ? [...value] : value;
}

interface EditStateElement extends HTMLPreElement {
  json?: () => string;
  longTasks?: () => string;
}

interface LongTask {
  readonly startMs: number;
  readonly durationMs: number;
}

const LONG_TASKS_KEPT = 32;

class LongTasks {
  private readonly kept: LongTask[] = [];
  private readonly observer: PerformanceObserver | null;

  constructor() {
    const supported =
      typeof PerformanceObserver === "function" &&
      PerformanceObserver.supportedEntryTypes.includes("longtask");
    this.observer = supported ? new PerformanceObserver((list) => this.note(list)) : null;
    this.observer?.observe({ type: "longtask", buffered: true });
  }

  entries(): ReadonlyArray<LongTask> {
    if (this.observer) this.noteEach(this.observer.takeRecords());
    return this.kept;
  }

  stop(): void {
    this.observer?.disconnect();
  }

  private note(list: PerformanceObserverEntryList): void {
    this.noteEach(list.getEntries());
  }

  private noteEach(entries: PerformanceEntryList): void {
    for (const entry of entries) {
      this.kept.push({
        startMs: Math.round(entry.startTime),
        durationMs: Math.round(entry.duration),
      });
      if (this.kept.length > LONG_TASKS_KEPT) this.kept.shift();
    }
  }
}

function editStateJson(editor: IEditor, longTasks: ReadonlyArray<LongTask>): string {
  const snapshot = editor.snapshot();
  return JSON.stringify(
    {
      held: heldItem(snapshot),
      longTasks,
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
    const longTasks = new LongTasks();
    element.json = () => editStateJson(editor, longTasks.entries());
    element.longTasks = () => JSON.stringify(longTasks.entries());
    return () => {
      longTasks.stop();
      delete element.json;
      delete element.longTasks;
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

function CameraState({
  camera,
  editor,
}: {
  readonly camera: IEditorCamera;
  readonly editor: IEditor;
}) {
  const dump = useRef<HTMLPreElement>(null);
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
    frame = requestAnimationFrame(publish);
    return () => {
      cancelAnimationFrame(frame);
      camera.onGlideStart(null);
    };
  }, [camera, editor]);
  return <pre id="camera-state" ref={dump} />;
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

function revealFocused(event: FocusEvent<HTMLElement>): void {
  event.target.scrollIntoView({ block: "nearest", inline: "nearest" });
}

export function EditorApp(props: EditorAppProps) {
  const [printRequests, setPrintRequests] = useState(0);
  const requestPrint = useCallback(() => setPrintRequests((count) => count + 1), []);
  const printRequest = useMemo(
    () => ({ count: printRequests, request: requestPrint }),
    [printRequests, requestPrint],
  );
  return (
    <PrintRequestContext.Provider value={printRequest}>
      <EditorShell {...props} />
    </PrintRequestContext.Provider>
  );
}

function EditorShell({
  editor,
  camera,
  scaleBar,
  plans,
  annotations,
  notes,
  layers,
  roster,
  sheets,
  sheetSets,
  events,
  layoutSize,
  bomService,
  ownedParts,
  play,
  switchRoutes,
  palette,
  panels,
  hotbar,
  input,
  notices,
  outcomes,
  runningGear,
  starters,
  showcase,
  options,
  disclaimer,
  showState,
  devReadouts,
}: EditorAppProps) {
  const snapshot = useEditorSnapshot(editor);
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
    const retry = (): void => editor.retryStart();
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [editor]);
  useEffect(() => camera.setFitsPlan(mode === "plan"), [camera, mode]);
  const closeOverlay = useCallback(() => setOverlay(null), []);
  const closeTopOverlay = useCallback(() => {
    if (overlay !== null) setOverlay(null);
    else starters.dismiss();
  }, [overlay, starters]);
  const chooseMode = useCallback(
    (next: ShellMode) => {
      enterShellMode(next, editor, camera, play);
      if (next !== "play") setChosenMode(next);
    },
    [editor, camera, play],
  );
  const showPlan = useCallback(
    (planId: string) => {
      plans.activatePlan(planId);
      chooseMode("plan");
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const rules = document.getElementById(PLAN_RULES_ID);
          const panel = rules?.closest("details");
          if (panel) panel.open = true;
          rules?.scrollIntoView({ block: "start" });
        }),
      );
    },
    [plans, chooseMode],
  );
  const { picker, inputs: fileInputs } = useModelFilePicker(editor);
  const { request: requestPrint } = usePrintRequest();
  const leavePlay = useCallback(() => chooseMode(chosenMode), [chooseMode, chosenMode]);
  const [deferred, retryDeferred] = useDeferredPanels();
  const layout = useEditorLayout();
  const narrow = layout === "narrow";
  const [drawer, setDrawer] = useState<Drawer | null>(null);
  const [layersOpen, setLayersOpen] = useState(false);
  const [layersRevealed, setLayersRevealed] = useState(0);
  const runShellCommand = useCallback(
    (id: ShellCommandId) => {
      if (isImportCommand(id)) {
        setOverlay(null);
        const block = commandBlocker(id, editor.snapshot());
        if (block !== null) reportBlockedCommand(outcomes, id, block);
        else if (id === "import-model") picker.pickModels();
        else picker.pickLayout();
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
      if (id === "print-sheets") requestPrint();
    },
    [chooseMode, editor, mode, narrow, outcomes, panels, picker, showcase, requestPrint],
  );
  const runAction = useCallback(
    (id: EditorActionId, eventTimeMs: number) => input.run(id, eventTimeMs),
    [input],
  );
  const overlayOpen = overlay !== null || welcome.open;
  const shell = useMemo<InputShell>(
    () => ({
      runShellCommand,
      savePicture: (scale) => savePictureFile(showcase, scale),
      overlayOpen: () => overlayOpen,
      closeOverlay: closeTopOverlay,
    }),
    [runShellCommand, showcase, overlayOpen, closeTopOverlay],
  );
  useEditorInput(input, shell);
  const runShowcase = useCallback(
    (id: ShowcaseCommandId) => input.run(id, performance.now()),
    [input],
  );
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  useSafeArea(camera, root);
  useToastReach(root);
  useStatusbarReach(root);
  useEffect(() => {
    let held = editor.snapshot().activeItem;
    return editor.subscribe(() => {
      const holding = editor.snapshot().activeItem;
      if (holding !== null && holding !== held) {
        setDrawer((open) => (open === "library" ? null : open));
      }
      held = holding;
    });
  }, [editor]);
  const libraryShown = mode !== "play";
  const shownDrawer = narrow && (drawer !== "library" || libraryShown) ? drawer : null;
  const toggleDrawer = (which: Drawer): void => setDrawer(shownDrawer === which ? null : which);
  const ghostTone = placementFeedback(snapshot)?.tone ?? "";
  return (
    <div
      ref={setRoot}
      className="editor"
      data-layout={layout}
      data-drawer={shownDrawer ?? undefined}
      data-status={snapshot.status}
      data-far-tier={snapshot.farTier}
      data-meshes={meshesSettled(snapshot.meshes) ? "settled" : "loading"}
      data-hover={snapshot.hover ? `${snapshot.hover.x},${snapshot.hover.z}` : ""}
      data-selection={snapshot.selection?.primary.item ?? ""}
      data-selection-count={snapshot.selection?.members.length ?? 0}
      data-gesture={snapshot.gesture?.kind ?? ""}
      data-ghost-rot={snapshot.ghostRot}
      data-ghost={ghostTone}
      data-snap={snapshot.snap?.state === "snapped" ? snapshot.snap.joinedCells : ""}
      data-snap-state={snapshot.snap?.state ?? ""}
      data-refused={snapshot.refusedClicks}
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
      />
      <EditorCanvas
        editor={editor}
        input={input}
        showcase={showcase}
        paletteDrag={palette.drag}
        options={options}
      >
        <PlanScaleBar scaleBar={scaleBar} />
      </EditorCanvas>
      <NoteTexts notes={notes} />
      <SceneLabels editor={editor} snapshot={snapshot} />
      <SwitchRoutes routes={switchRoutes} />
      <TrainTags play={play} />
      <SwitchLevers play={play} />
      <HotbarDock snapshot={snapshot} hotbar={hotbar} outcomes={outcomes} shellMode={mode} />
      <CanvasKey snapshot={snapshot} shellMode={mode} />
      <PlacementChip snapshot={snapshot} />
      <Toasts notices={notices} />
      <header className="chrome">
        <div className="menubar">
          <h1 className="brand">
            <Icon name="track" size={20} />
            Brick Railroad
          </h1>
          <ShellModeSwitch mode={mode} play={playSnapshot} onChoose={chooseMode} />
          <span className="menubar-title">{snapshot.world?.name}</span>
        </div>
        <div className="toolstrip" onFocus={revealFocused}>
          {narrow && (
            <DrawerToggles open={shownDrawer} libraryShown={libraryShown} onToggle={toggleDrawer} />
          )}
          <PlacementToolbar
            editor={editor}
            snapshot={snapshot}
            play={playSnapshot}
            editing={mode !== "play"}
            onEditorAction={runAction}
            onShellCommand={runShellCommand}
          />
          <ViewControls
            editor={editor}
            camera={camera}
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
      >
        <PalettePanel editor={editor} snapshot={snapshot} palette={palette} />
        <KitLibrary editor={editor} snapshot={snapshot} />
      </LibraryColumn>
      <SidePanel
        panels={panels}
        compact={layout !== "wide"}
        drawerOpen={narrow ? shownDrawer === "side" : null}
      >
        <ShellSection mode={mode} modes={EDITING}>
          <WorldMenu
            editor={editor}
            snapshot={snapshot}
            starters={starters}
            outcomes={outcomes}
            picker={picker}
            showcase={showcase}
          />
          <LayersPanel
            layers={layers}
            readOnly={snapshot.readOnly}
            opening={snapshot.opening !== null}
            open={layersOpen}
            onOpenChange={setLayersOpen}
            revealed={layersRevealed}
          />
          <BuildersPanel roster={roster} readOnly={snapshot.readOnly} />
          <NotePanel editor={editor} notes={notes} roster={roster} snapshot={snapshot} />
          <TrackToolSection editor={editor} snapshot={snapshot} />
          {snapshot.mode === "select" && (
            <SelectFilterPanel editor={editor} snapshot={snapshot} layers={layers} />
          )}
          <SelectionPanel
            editor={editor}
            snapshot={snapshot}
            play={playSnapshot}
            roster={roster}
            onEditorAction={runAction}
          />
          <RoadsPanel editor={editor} camera={camera} snapshot={snapshot} />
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
        <ShellSection mode={mode} modes={IN_3D}>
          <Minimap editor={editor} camera={camera} plans={plans} snapshot={snapshot} />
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
                editable={snapshot.status === "ready" && !snapshot.readOnly}
              />
              <deferred.panels.PlanPanel
                camera={camera}
                editor={editor}
                drawing={snapshot.mode === "table"}
                held={heldItem(snapshot)}
                fillGridStuds={snapshot.fillGridStuds}
                plans={plans}
                sheets={sheets}
                sheetSets={sheetSets}
                ready={snapshot.status === "ready"}
                readOnly={snapshot.readOnly}
                armedType={snapshot.armedTable?.typeId ?? null}
                drawingAisles={snapshot.drawingAisles}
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
          {snapshot.status === "ready" && (
            <BomPanel
              service={bomService}
              ownedParts={ownedParts}
              source={editor}
              selectionLabel={selectionLabel(snapshot.selection)}
              plans={plans}
              thumbnails={palette.thumbnails}
              defaultOpen={mode === "plan"}
            />
          )}
        </ShellSection>
        {devReadouts && (
          <ShellSection mode={mode} modes={SHELL_MODES}>
            {deferred.status === "loaded" ? (
              <deferred.panels.EditorHud
                editor={editor}
                snapshot={snapshot}
                panels={panels}
                plans={plans}
                thumbnails={palette.thumbnails}
              />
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
        <ToolStatus
          editor={editor}
          snapshot={snapshot}
          play={playSnapshot}
          shellMode={mode}
          onTryAgain={() => editor.retryStart()}
        />
      </EditorFooter>
      {fileInputs}
      {welcome.open && (
        <WelcomeCard starters={starters} view={welcome} onImport={() => picker.pickModels()} />
      )}
      {overlay === "show-shortcuts" && <ShortcutSheet onClose={closeOverlay} />}
      {overlay === "open-palette" && (
        <CommandPalette
          editor={editor}
          input={input}
          play={play}
          search={palette.commandSearch}
          placer={palette.libraryPlacer}
          snapshot={snapshot}
          showcaseOn={showcaseOn}
          onClose={closeOverlay}
          onShellCommand={runShellCommand}
        />
      )}
    </div>
  );
}
