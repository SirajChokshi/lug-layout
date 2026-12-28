import {
  ANNOTATION_SERVICE,
  NOTE_EDIT_SESSION,
  BOM_SERVICE,
  CREDITS,
  LAYOUT_MOVE,
  LAYOUT_SCRIPT_UNLOADED,
  EDITOR,
  EDITOR_CAMERA,
  EVENT_DETAILS,
  UNDERLAY_SERVICE,
  HOTBAR,
  INPUT_CONTROLLER,
  LAYER_SERVICE,
  NOTICES,
  OUTCOMES,
  CONFIRMATIONS,
  CONTRIBUTOR_ROSTER,
  LAYOUT_SIZE,
  mainThreadModules,
  CLUB_LIBRARY,
  OFFLINE_PREPARATION,
  OWNED_PARTS,
  PALETTE,
  PANEL_LAYOUT,
  TOOL_TIPS,
  RUNNING_GEAR,
  SCALE_BAR,
  BUILDER_COLOURS,
  PLAN_TRACK_HEIGHTS,
  SHOWCASE,
  STARTER_WORLDS,
  TRAIN_PLAY,
  SWITCH_ROUTES,
  PLAN_SERVICE,
  PLAN_SHEET_SERVICE,
  SHEET_SETS,
} from "@brr/client";
import {
  AboutPage,
  ArrivalsPage,
  CreditsPage,
  EditorApp,
  MovedPage,
  startAccessibilityDisplay,
} from "@brr/ui";
import { Container } from "inversify";
import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { TRADEMARK_DISCLAIMER } from "./disclaimer.ts";
import { scenePixelRatio } from "./scene-pixel-ratio.ts";
import { keepEditorOffline, registerOfflineWorker } from "./offline.ts";
import { readSitePage } from "./site-page.ts";
import { readEditorParams } from "./editor-params.ts";

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing #root element");

startAccessibilityDisplay();

const container = new Container();
const bundleBaseUrl = new URL(import.meta.env.VITE_BUNDLE_BASE_URL ?? "bundle/", document.baseURI)
  .href;
const bundleBucketUrl =
  import.meta.env.VITE_BUNDLE_BASE_URL === undefined
    ? document.baseURI
    : new URL(import.meta.env.VITE_BUNDLE_BASE_URL.replace(/\/?$/u, "/"), document.baseURI).href;
const libraryBakeBaseUrl =
  import.meta.env.VITE_LIBRARY_BAKE_BASE_URL ?? new URL("library-bake/", bundleBucketUrl).href;
const libraryConnectorsBaseUrl =
  import.meta.env.VITE_LIBRARY_CONNECTORS_BASE_URL ??
  new URL("library-connectors/", bundleBucketUrl).href;
const shadowLibraryBaseUrl =
  import.meta.env.VITE_SHADOW_LIBRARY_BASE_URL ?? new URL("shadow-library/", bundleBucketUrl).href;
const startSimWorker = (): Worker =>
  new Worker(new URL("@brr/sim-worker/entry", import.meta.url), { type: "module" });
const createImportWorker = (): Worker =>
  new Worker(new URL("@brr/import-worker/entry", import.meta.url), { type: "module" });
const startLayoutWorker = (): Worker & { onFailure(listener: (reason: string) => void): void } => {
  const worker = new Worker(new URL("@brr/layout-worker/entry", import.meta.url), {
    type: "module",
  }) as Worker & { onFailure(listener: (reason: string) => void): void };
  worker.onFailure = (listener) => {
    worker.addEventListener("error", (event) => {
      event.preventDefault();
      listener(event.message || LAYOUT_SCRIPT_UNLOADED);
    });
    worker.addEventListener("messageerror", () =>
      listener("the layout worker sent an unreadable message"),
    );
  };
  return worker;
};
const engine = {
  layout: { url: new URL("@brr/engine-wasm/brick-layout.wasm", import.meta.url).href },
  compiler: { url: new URL("@brr/engine-wasm/brick-compile.wasm", import.meta.url).href },
  sim: { url: new URL("@brr/engine-wasm/brick-sim.wasm", import.meta.url).href },
};
const IMPORT_BAKE_HELPERS_MAX = 3;
const THREADS_KEPT_FOR_EDITOR = 3;
const DEVICE_GIB_PER_BAKE_HELPER = 2;
function deviceMemoryGib(): number {
  const reported: unknown = Reflect.get(navigator, "deviceMemory");
  return typeof reported === "number" ? reported : Number.POSITIVE_INFINITY;
}
const importBakeHelpers = Math.min(
  IMPORT_BAKE_HELPERS_MAX,
  Math.max(0, navigator.hardwareConcurrency - THREADS_KEPT_FOR_EDITOR),
  Math.floor(deviceMemoryGib() / DEVICE_GIB_PER_BAKE_HELPER),
);
const STARTERS_DIRECTORY = "../starters/";
const starterFileUrls = new Map(
  Object.entries(
    import.meta.glob<string>("../starters/**/*", { query: "?url", import: "default", eager: true }),
  ).map(([path, url]) => [path.slice(STARTERS_DIRECTORY.length), url]),
);
container.load(
  ...mainThreadModules({
    bundleBaseUrl,
    ...(import.meta.env.PROD ? { registerOfflineWorker } : {}),
    startSimWorker,
    startLayoutWorker,
    createImportWorker,
    importBakeHelpers,
    ...(import.meta.env.VITE_BUNDLE_MANIFEST_FILE === undefined
      ? {}
      : { bundleManifestFile: import.meta.env.VITE_BUNDLE_MANIFEST_FILE }),
    ...(import.meta.env.VITE_LDRAW_LIBRARY_BASE_URL
      ? { ldrawLibraryBaseUrl: import.meta.env.VITE_LDRAW_LIBRARY_BASE_URL }
      : {}),
    libraryBakeBaseUrl,
    libraryConnectorsBaseUrl,
    shadowLibraryBaseUrl,
    ...(import.meta.env.VITE_CATALOG_API_BASE_URL
      ? { catalogApiBaseUrl: import.meta.env.VITE_CATALOG_API_BASE_URL }
      : {}),
    starterFileUrls,
    engine,
    disclaimer: TRADEMARK_DISCLAIMER,
  }),
);
const newAddress = import.meta.env.VITE_MOVED_TO;
const formerAddress = import.meta.env.VITE_MOVED_FROM;
const params = readEditorParams(location.search);
const deferredPanelsFile = import.meta.env.BRR_DEFERRED_PANELS_FILE;
const deferredPanelsUrl =
  deferredPanelsFile === undefined ? undefined : new URL(deferredPanelsFile, document.baseURI).href;

let openingDistanceApplied = false;

function dropOpeningDistance(): void {
  const url = new URL(location.href);
  url.searchParams.delete("openingDistance");
  history.replaceState(history.state, "", url);
}

function openAtDistance(distanceLdu: number): void {
  if (openingDistanceApplied) return;
  openingDistanceApplied = true;
  dropOpeningDistance();
  const editor = container.get(EDITOR);
  const applyWhenReady = (): void => {
    if (editor.snapshot().status !== "ready") return;
    unsubscribe();
    const applyOnceFramed = (): void => {
      if (editor.renderedFrames() === 0) {
        requestAnimationFrame(applyOnceFramed);
        return;
      }
      editor.setViewDistance(distanceLdu);
      document.documentElement.setAttribute("data-opening-distance", "applied");
    };
    requestAnimationFrame(applyOnceFramed);
  };
  const unsubscribe = editor.subscribe(applyWhenReady);
  applyWhenReady();
}

function root(): ReactNode {
  const page = readSitePage(location.search, newAddress === undefined ? "app" : "moved");
  switch (page) {
    case "credits":
      return <CreditsPage credits={container.get(CREDITS)} disclaimer={TRADEMARK_DISCLAIMER} />;
    case "about":
      return <AboutPage credits={container.get(CREDITS)} disclaimer={TRADEMARK_DISCLAIMER} />;
    case "moved":
      if (newAddress === undefined) break;
      return (
        <MovedPage
          move={container.get(LAYOUT_MOVE)}
          newAddress={newAddress}
          disclaimer={TRADEMARK_DISCLAIMER}
        />
      );
    case "arrivals":
      if (formerAddress === undefined) break;
      return (
        <ArrivalsPage
          move={container.get(LAYOUT_MOVE)}
          formerAddress={formerAddress}
          disclaimer={TRADEMARK_DISCLAIMER}
        />
      );
    case "app":
      if (params.openingDistanceLdu !== null) openAtDistance(params.openingDistanceLdu);
      break;
    default: {
      const unhandled: never = page;
      throw new Error(`unhandled page ${String(unhandled)}`);
    }
  }
  return (
    <EditorApp
      editor={container.get(EDITOR)}
      camera={container.get(EDITOR_CAMERA)}
      scaleBar={container.get(SCALE_BAR)}
      trackHeights={container.get(PLAN_TRACK_HEIGHTS)}
      builderColours={container.get(BUILDER_COLOURS)}
      plans={container.get(PLAN_SERVICE)}
      annotations={container.get(ANNOTATION_SERVICE)}
      notes={container.get(NOTE_EDIT_SESSION)}
      layers={container.get(LAYER_SERVICE)}
      roster={container.get(CONTRIBUTOR_ROSTER)}
      sheets={container.get(PLAN_SHEET_SERVICE)}
      sheetSets={container.get(SHEET_SETS)}
      events={container.get(EVENT_DETAILS)}
      underlay={container.get(UNDERLAY_SERVICE)}
      layoutSize={container.get(LAYOUT_SIZE)}
      bomService={container.get(BOM_SERVICE)}
      ownedParts={container.get(OWNED_PARTS)}
      clubLibrary={container.get(CLUB_LIBRARY)}
      play={container.get(TRAIN_PLAY)}
      switchRoutes={container.get(SWITCH_ROUTES)}
      palette={container.get(PALETTE)}
      panels={container.get(PANEL_LAYOUT)}
      toolTips={container.get(TOOL_TIPS)}
      hotbar={container.get(HOTBAR)}
      input={container.get(INPUT_CONTROLLER)}
      notices={container.get(NOTICES)}
      outcomes={container.get(OUTCOMES)}
      confirmations={container.get(CONFIRMATIONS)}
      runningGear={container.get(RUNNING_GEAR)}
      starters={container.get(STARTER_WORLDS)}
      showcase={container.get(SHOWCASE)}
      options={{
        api: params.api,
        get pixelRatio() {
          return scenePixelRatio();
        },
        look: params.look,
        tier: params.tier,
      }}
      disclaimer={TRADEMARK_DISCLAIMER}
      showState={params.showEditState}
      devReadouts={params.devReadouts}
      deferredPanelsUrl={deferredPanelsUrl}
      offlinePreparation={container.get(OFFLINE_PREPARATION)}
    />
  );
}

window.addEventListener("pagehide", (event) => {
  if (!event.persisted) container.get(EDITOR).dispose();
});

createRoot(rootElement).render(<StrictMode>{root()}</StrictMode>);
keepEditorOffline(container.get(EDITOR), container.get(STARTER_WORLDS));
