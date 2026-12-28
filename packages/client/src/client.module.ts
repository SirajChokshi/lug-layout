import { runJudge } from "./edit/run-frame-judge.ts";
import {
  ASSET_FETCHER,
  BUNDLE_BASE_URL,
  BUNDLE_MANIFEST_FILE,
  CATALOG_API,
  CATALOG_API_BASE_URL,
  catalogModule,
  DEFAULT_BUNDLE_MANIFEST_FILE,
  LINK_PROGRESS,
  LINK_PROGRESS_SHARE,
  PART_BUNDLE_LOADER,
  RETRIED_ASSET_FETCHER,
  RetryingAssetFetcher,
} from "@brr/catalog";
import { retryingFetch } from "@brr/catalog/asset-retry";
import { watchedFetch } from "@brr/catalog/link-progress";
import { SnapMating, SnapShapes } from "@brr/domain";
import { renderModule, SCENE_BACKEND } from "@brr/render";
import { openLinkProgressBroadcast, type RpcPort } from "@brr/rpc";
import {
  ASSET_CACHE,
  CLUB_LIBRARY_REPOSITORY,
  storageModule,
  WORLD_REPOSITORY,
} from "@brr/storage";
import { OfflinePreparation } from "./catalog/offline-preparation.ts";
import { ContainerModule, type ResolutionContext } from "inversify";
import { EditorCamera } from "./camera/editor-camera.ts";
import { ScaleBar } from "./camera/scale-bar.ts";
import { PlanTrackHeights } from "./edit/plan-track-heights.ts";
import { CachingAssetFetcher } from "./catalog/caching-asset-fetcher.ts";
import { CatalogSearch } from "./catalog/catalog-search.ts";
import { LibraryPartPlacer } from "./catalog/library-part-placer.ts";
import { LibraryPartIndexSource } from "./catalog/library-part-index-source.ts";
import { LibraryPartSearch } from "./catalog/library-part-search.ts";
import { OmrSetPlacer } from "./catalog/omr-set-placer.ts";
import { AssemblyPlacer } from "./catalog/assembly-placer.ts";
import { OmrSetIndexSource } from "./catalog/omr-set-index-source.ts";
import { OmrSetSearch } from "./catalog/omr-set-search.ts";
import { Palette } from "./catalog/palette.ts";
import { PaletteCatalog } from "./catalog/palette-catalog.ts";
import { PaletteDrag } from "./catalog/palette-drag.ts";
import { LocalStoragePaletteMemoryStore, PaletteMemoryService } from "./catalog/palette-memory.ts";
import { LocalStorageViewPreferencesStore } from "./view/view-preferences.ts";
import { LocalStorageLibraryFilterStore } from "./catalog/library-filters.ts";
import { LocalStorageTrackBrushStore } from "./edit/track-brush-store.ts";
import { PalettePrefetch } from "./catalog/palette-prefetch.ts";
import { PaletteSearch } from "./catalog/palette-search.ts";
import { PaletteThumbnails } from "./catalog/palette-thumbnails.ts";
import { WorkerThumbnails } from "./catalog/worker-thumbnails.ts";
import { PlaceableCatalog } from "./catalog/placeable-catalog.ts";
import { CommandPaletteSearch } from "./commands/command-palette-search.ts";
import { HotbarService, LocalStorageHotbarStore } from "./commands/hotbar.ts";
import { InputController } from "./input/input-controller.ts";
import { WindowLayoutMove } from "./move/layout-move.ts";
import { NoticeService } from "./edit/notices.ts";
import { Confirmations } from "./outcomes/confirmations.ts";
import { OutcomeChannel } from "./outcomes/outcome-channel.ts";
import { ConnectorSnap } from "./connect/connector-snap.ts";
import { ConnectorTables } from "./connect/connector-tables.ts";
import { CreditsService } from "./credits/credits-service.ts";
import { Editor } from "./edit/editor.ts";
import { EditorFrameLoop } from "./edit/editor-frame-loop.ts";
import { LocalStorageToolTipStore, ToolTips } from "./commands/tool-tips.ts";
import { LocalStorageSmartTrackStore } from "./edit/smart-track-store.ts";
import { TrackEditSession } from "./edit/track-edit-session.ts";
import { TrackPathSelection } from "./edit/track-path-selection.ts";
import { TrackWorld } from "./edit/track-world.ts";
import { WorldPictures } from "./edit/world-pictures.ts";
import { WorldSession } from "./edit/world-session.ts";
import { EventDetailsService } from "./event/event-details.ts";
import { UnderlayService } from "./underlay/underlay-service.ts";
import { BuilderColours } from "./contributors/builder-colours.ts";
import { ContributorRoster } from "./contributors/contributor-roster.ts";
import { LayoutSizeMeter } from "./event/layout-size.ts";
import { TableGround } from "./ground/table-ground.ts";
import { ImportWorkerPool, type ImportWorkerFactory } from "./import/import-worker-pool.ts";
import { WorkerModelImporter } from "./import/worker-model-importer.ts";
import { LocalStoragePanelLayoutStore, PanelLayoutService } from "./panels/panel-layout.ts";
import { AnnotationService } from "./notes/annotation-service.ts";
import { LayerService } from "./layers/layer-service.ts";
import {
  EngineModules,
  NO_ENGINE_MODULES,
  type EngineModuleSources,
} from "./engine/engine-modules.ts";
import { LayoutClosureKernel } from "./layout/layout-closure-kernel.ts";
import { LayoutConnectorKernel } from "./layout/layout-connector-kernel.ts";
import { LayoutEnvelopeKernel } from "./layout/layout-envelope-kernel.ts";
import { LayoutRoadWorld } from "./layout/layout-road-world.ts";
import { DRIVEN_ELSEWHERE, LayoutLink, type ILayoutDrive } from "./layout/layout-link.ts";
import { LayoutModuleInstaller } from "./layout/layout-module-installer.ts";
import { LayoutPlacementSearch } from "./layout/layout-placement-search.ts";
import { LayoutLaidTrack, LayoutTrackEnds } from "./layout/layout-track-network.ts";
import { ModelTables } from "./layout/model-tables.ts";
import { NoteEditSession } from "./notes/note-edit-session.ts";
import { PlanService } from "./plan/plan-service.ts";
import { PlanSheetService } from "./plan/plan-sheet-service.ts";
import { nextTask } from "./sheets/next-task.ts";
import { PdfSheetWriter } from "./sheets/pdf-sheet-writer.ts";
import { PlanDrawing } from "./sheets/plan-drawing.ts";
import { PngSheetWriter } from "./sheets/png-sheet-writer.ts";
import { SheetComposer } from "./sheets/sheet-composer.ts";
import { SheetSets } from "./sheets/sheet-sets.ts";
import { CourierTypeface } from "./sheets/sheet-typeface.ts";
import { SvgSheetWriter } from "./sheets/svg-sheet-writer.ts";
import { SheetTiler } from "./sheets/tile-grid.ts";
import { BomService } from "./bom/bom-service.ts";
import { OwnedPartsService } from "./bom/owned-parts-service.ts";
import { ClubLibraryService } from "./catalog/club-library.ts";
import { IndexedDbRunningGearOverrideStore } from "./running-gear/override-store.ts";
import { RunningGearEditor } from "./running-gear/running-gear-editor.ts";
import { SimWorkerProxy, type SimWorkerFactory } from "./sim/sim-client.ts";
import { TrainPlay } from "./play/train-play.ts";
import { SwitchRoutes } from "./trains/switch-routes.ts";
import { RailYard } from "./trains/rail-yard.ts";
import { TallestTrainMeter } from "./trains/tallest-train.ts";
import { TrackPiers } from "./edit/track-piers.ts";
import { HolePins } from "./edit/hole-pins.ts";
import { VehicleIds } from "./trains/vehicle-ids.ts";
import { FetchedStarterFiles } from "./starters/starter-files.ts";
import { StarterWorlds } from "./starters/starter-worlds.ts";
import { Showcase } from "./showcase/showcase.ts";
import {
  ANNOTATION_SERVICE,
  NOTE_EDIT_SESSION,
  BOM_SERVICE,
  CLUB_LIBRARY,
  OWNED_PARTS,
  CATALOG_SEARCH,
  COMMAND_CATALOG_SEARCH,
  COMMAND_LIBRARY_PART_SEARCH,
  COMMAND_OMR_SET_SEARCH,
  COMMAND_PALETTE_SEARCH,
  HOLE_PINS,
  PLACEMENT_SEARCH,
  CONNECTOR_TABLES,
  SNAP_MATING,
  SNAP_SHAPES,
  TRACK_END_FINDER,
  LAYOUT_LINK,
  LAYOUT_MODULE,
  LAYOUT_CLOSURES,
  LAYOUT_ENVELOPES,
  LAYOUT_ROADS,
  LAYOUT_CONNECTORS,
  LAYOUT_WORKER,
  LAYOUT_DRIVE,
  LAID_TRACK,
  CREDITS,
  LAYOUT_MOVE,
  EDITOR,
  EDITOR_CAMERA,
  SCALE_BAR,
  BUILDER_COLOURS,
  PLAN_TRACK_HEIGHTS,
  TABLE_GROUND,
  IMPORT_BAKE_HELPERS,
  IMPORT_WORKER_FACTORY,
  ENGINE_MODULE_FETCH,
  ENGINE_MODULE_SOURCES,
  ENGINE_MODULES,
  CONNECTOR_SNAP,
  MODEL_TABLES,
  LDRAW_LIBRARY_BASE_URL,
  LIBRARY_BAKE_BASE_URL,
  LIBRARY_CONNECTORS_BASE_URL,
  SHADOW_LIBRARY_BASE_URL,
  LIBRARY_PART_PLACER,
  LIBRARY_PART_INDEX_SOURCE,
  LIBRARY_PART_SEARCH,
  OMR_SET_INDEX_SOURCE,
  OMR_SET_PLACER,
  SET_FILE_FETCH,
  ASSEMBLY_PLACER,
  OMR_SET_SEARCH,
  IMPORT_WORKER_POOL,
  MODEL_IMPORTER,
  OFFLINE_PREPARATION,
  PALETTE,
  PALETTE_CATALOG,
  PALETTE_DRAG,
  HOTBAR,
  HOTBAR_STORE,
  INPUT_CONTROLLER,
  NOTICES,
  OUTCOMES,
  CONFIRMATIONS,
  PALETTE_MEMORY,
  PALETTE_MEMORY_STORE,
  LIBRARY_FILTER_STORE,
  TRACK_BRUSH_STORE,
  PALETTE_PREFETCH,
  PALETTE_SEARCH,
  PALETTE_THUMBNAILS,
  THUMBNAIL_RENDERER,
  PANEL_LAYOUT,
  PANEL_LAYOUT_STORE,
  VIEW_PREFERENCES_STORE,
  SMART_TRACK_STORE,
  TOOL_TIP_STORE,
  TOOL_TIPS,
  RUNNING_GEAR,
  RUNNING_GEAR_OVERRIDES,
  SIM_CLIENT,
  SIM_WORKER_FACTORY,
  TRAIN_PLAY,
  RAIL_YARD,
  SWITCH_ROUTES,
  TALLEST_TRAIN,
  TRACK_PIERS,
  VEHICLE_IDS,
  LAYER_SERVICE,
  PLAN_SERVICE,
  PLAN_SHEET_SERVICE,
  PLAN_DRAWING,
  SHEET_COMPOSER,
  SHEET_TILER,
  SHEET_TYPEFACE,
  SVG_SHEET_WRITER,
  PDF_SHEET_WRITER,
  PNG_SHEET_WRITER,
  NEXT_TASK,
  SHEET_SETS,
  EVENT_DETAILS,
  UNDERLAY_SERVICE,
  LAYOUT_SIZE,
  CONTRIBUTOR_ROSTER,
  TRADEMARK_DISCLAIMER,
  PLACEABLE_CATALOG,
  EDITOR_FRAME_LOOP,
  TRACK_EDIT_SESSION,
  TRACK_PATH_SELECTION,
  TRACK_WORLD,
  STARTER_FILE_FETCH,
  STARTER_FILE_URLS,
  STARTER_FILES,
  STARTER_WORLDS,
  SHOWCASE,
  PAGE_VISIBILITY,
  WORLD_PICTURES,
  WORLD_SESSION,
} from "./tokens.ts";

function catalogSearch(context: ResolutionContext): CatalogSearch {
  return new CatalogSearch(
    context.get(CATALOG_API_BASE_URL, { optional: true }) === undefined
      ? null
      : context.get(CATALOG_API),
    context.get(PART_BUNDLE_LOADER),
  );
}

const clientModule = new ContainerModule(({ bind }) => {
  bind(RETRIED_ASSET_FETCHER).to(CachingAssetFetcher).inSingletonScope();
  bind(ASSET_FETCHER).to(RetryingAssetFetcher).inSingletonScope();
  bind(EDITOR).to(Editor).inSingletonScope();
  bind(WORLD_SESSION).to(WorldSession).inSingletonScope();
  bind(WORLD_PICTURES).to(WorldPictures).inSingletonScope();
  bind(PAGE_VISIBILITY).toDynamicValue(() => (typeof document === "undefined" ? null : document));
  bind(PLACEABLE_CATALOG).to(PlaceableCatalog).inSingletonScope();
  bind(EDITOR_FRAME_LOOP).to(EditorFrameLoop).inSingletonScope();
  bind(TRACK_WORLD).to(TrackWorld).inSingletonScope();
  bind(TRACK_EDIT_SESSION).to(TrackEditSession).inSingletonScope();
  bind(TRACK_PATH_SELECTION).to(TrackPathSelection).inSingletonScope();
  bind(EDITOR_CAMERA).to(EditorCamera).inSingletonScope();
  bind(SCALE_BAR).to(ScaleBar).inSingletonScope();
  bind(BUILDER_COLOURS).to(BuilderColours).inSingletonScope();
  bind(PLAN_TRACK_HEIGHTS).to(PlanTrackHeights).inSingletonScope();
  bind(TABLE_GROUND).to(TableGround).inSingletonScope();
  bind(IMPORT_WORKER_POOL).to(ImportWorkerPool).inSingletonScope();
  bind(MODEL_IMPORTER).to(WorkerModelImporter).inSingletonScope();
  bind(LAYOUT_MOVE).to(WindowLayoutMove).inSingletonScope();
  bind(CREDITS).to(CreditsService).inSingletonScope();
  bind(SIM_CLIENT).to(SimWorkerProxy).inSingletonScope();
  bind(ANNOTATION_SERVICE).to(AnnotationService).inSingletonScope();
  bind(NOTE_EDIT_SESSION).to(NoteEditSession).inSingletonScope();
  bind(LAYER_SERVICE).to(LayerService).inSingletonScope();
  bind(PLAN_SHEET_SERVICE).to(PlanSheetService).inSingletonScope();
  bind(SHEET_TYPEFACE).to(CourierTypeface).inSingletonScope();
  bind(SHEET_TILER).to(SheetTiler).inSingletonScope();
  bind(PLAN_DRAWING).to(PlanDrawing).inSingletonScope();
  bind(SHEET_COMPOSER).to(SheetComposer).inSingletonScope();
  bind(SVG_SHEET_WRITER).to(SvgSheetWriter).inSingletonScope();
  bind(PDF_SHEET_WRITER).to(PdfSheetWriter).inSingletonScope();
  bind(PNG_SHEET_WRITER).to(PngSheetWriter).inSingletonScope();
  bind(NEXT_TASK).toConstantValue(nextTask);
  bind(SHEET_SETS).to(SheetSets).inSingletonScope();
  bind(EVENT_DETAILS).to(EventDetailsService).inSingletonScope();
  bind(UNDERLAY_SERVICE).to(UnderlayService).inSingletonScope();
  bind(CONTRIBUTOR_ROSTER).to(ContributorRoster).inSingletonScope();
  bind(LAYOUT_SIZE).to(LayoutSizeMeter).inSingletonScope();
  bind(RUNNING_GEAR_OVERRIDES).to(IndexedDbRunningGearOverrideStore).inSingletonScope();
  bind(RUNNING_GEAR).to(RunningGearEditor).inSingletonScope();
  bind(BOM_SERVICE).to(BomService).inSingletonScope();
  bind(OWNED_PARTS).to(OwnedPartsService).inSingletonScope();
  bind(CLUB_LIBRARY).to(ClubLibraryService).inSingletonScope();
  bind(TRAIN_PLAY).to(TrainPlay).inSingletonScope();
  bind(RAIL_YARD).to(RailYard).inSingletonScope();
  bind(SWITCH_ROUTES).to(SwitchRoutes).inSingletonScope();
  bind(TALLEST_TRAIN).to(TallestTrainMeter).inSingletonScope();
  bind(TRACK_PIERS).to(TrackPiers).inSingletonScope();
  bind(HOLE_PINS).to(HolePins).inSingletonScope();
  bind(ENGINE_MODULE_FETCH)
    .toDynamicValue((context) =>
      retryingFetch(
        watchedFetch((url, signal) => fetch(url, { signal }), context.get(LINK_PROGRESS)),
      ),
    )
    .inSingletonScope();
  bind(ENGINE_MODULES).to(EngineModules).inSingletonScope();
  bind(LAYOUT_LINK).to(LayoutLink).inSingletonScope();
  bind(LAYOUT_MODULE).to(LayoutModuleInstaller).inSingletonScope();
  bind(LAYOUT_CLOSURES).to(LayoutClosureKernel).inSingletonScope();
  bind(LAYOUT_ENVELOPES).to(LayoutEnvelopeKernel).inSingletonScope();
  bind(LAYOUT_ROADS).to(LayoutRoadWorld).inSingletonScope();
  bind(LAYOUT_CONNECTORS).to(LayoutConnectorKernel).inSingletonScope();
  bind(LAID_TRACK).to(LayoutLaidTrack).inSingletonScope();
  bind(CONNECTOR_SNAP).to(ConnectorSnap).inSingletonScope();
  bind(VEHICLE_IDS).to(VehicleIds).inSingletonScope();
  bind(SNAP_SHAPES)
    .toDynamicValue(() => new SnapShapes())
    .inSingletonScope();
  bind(SNAP_MATING)
    .toDynamicValue((context) => new SnapMating(context.get(SNAP_SHAPES)))
    .inSingletonScope();
  bind(TRACK_END_FINDER).to(LayoutTrackEnds).inSingletonScope();
  bind(PLACEMENT_SEARCH).to(LayoutPlacementSearch).inSingletonScope();
  bind(CONNECTOR_TABLES).to(ConnectorTables).inSingletonScope();
  bind(CATALOG_SEARCH).toDynamicValue(catalogSearch).inSingletonScope();
  bind(COMMAND_CATALOG_SEARCH).toDynamicValue(catalogSearch).inSingletonScope();
  bind(PALETTE_MEMORY_STORE).to(LocalStoragePaletteMemoryStore).inSingletonScope();
  bind(PALETTE_MEMORY).to(PaletteMemoryService).inSingletonScope();
  bind(LIBRARY_FILTER_STORE).to(LocalStorageLibraryFilterStore).inSingletonScope();
  bind(TRACK_BRUSH_STORE).to(LocalStorageTrackBrushStore).inSingletonScope();
  bind(HOTBAR).to(HotbarService).inSingletonScope();
  bind(HOTBAR_STORE).to(LocalStorageHotbarStore).inSingletonScope();
  bind(INPUT_CONTROLLER).to(InputController).inSingletonScope();
  bind(NOTICES).to(NoticeService).inSingletonScope();
  bind(OUTCOMES)
    .toDynamicValue((context) => {
      const outcomes = new OutcomeChannel();
      outcomes.describeLocationsWith(
        (x, z, subject) => context.get(PLAN_SERVICE).subjectLocation(x, z, subject),
        () => context.get(PLAN_SERVICE).version(),
      );
      return outcomes;
    })
    .inSingletonScope();
  bind(CONFIRMATIONS).to(Confirmations).inSingletonScope();
  bind(PALETTE_THUMBNAILS).to(PaletteThumbnails).inSingletonScope();
  bind(THUMBNAIL_RENDERER).to(WorkerThumbnails).inSingletonScope();
  bind(LIBRARY_PART_INDEX_SOURCE).to(LibraryPartIndexSource).inSingletonScope();
  bind(LIBRARY_PART_SEARCH).to(LibraryPartSearch).inSingletonScope();
  bind(COMMAND_LIBRARY_PART_SEARCH).to(LibraryPartSearch).inSingletonScope();
  bind(LIBRARY_PART_PLACER).to(LibraryPartPlacer).inSingletonScope();
  bind(OMR_SET_INDEX_SOURCE).to(OmrSetIndexSource).inSingletonScope();
  bind(OMR_SET_SEARCH).to(OmrSetSearch).inSingletonScope();
  bind(COMMAND_OMR_SET_SEARCH).to(OmrSetSearch).inSingletonScope();
  bind(OMR_SET_PLACER).to(OmrSetPlacer).inSingletonScope();
  bind(SET_FILE_FETCH)
    .toDynamicValue((context) =>
      watchedFetch((url, signal) => fetch(url, { signal }), context.get(LINK_PROGRESS)),
    )
    .inSingletonScope();
  bind(ASSEMBLY_PLACER).to(AssemblyPlacer).inSingletonScope();
  bind(PALETTE_CATALOG).to(PaletteCatalog).inSingletonScope();
  bind(PALETTE_SEARCH).to(PaletteSearch).inSingletonScope();
  bind(COMMAND_PALETTE_SEARCH).to(CommandPaletteSearch).inSingletonScope();
  bind(PALETTE_DRAG).to(PaletteDrag).inSingletonScope();
  bind(PALETTE_PREFETCH).to(PalettePrefetch).inSingletonScope();
  bind(PALETTE).to(Palette).inSingletonScope();
  bind(PANEL_LAYOUT_STORE).to(LocalStoragePanelLayoutStore).inSingletonScope();
  bind(VIEW_PREFERENCES_STORE).to(LocalStorageViewPreferencesStore).inSingletonScope();
  bind(PANEL_LAYOUT).to(PanelLayoutService).inSingletonScope();
  bind(SMART_TRACK_STORE).to(LocalStorageSmartTrackStore).inSingletonScope();
  bind(TOOL_TIP_STORE).to(LocalStorageToolTipStore).inSingletonScope();
  bind(TOOL_TIPS).to(ToolTips).inSingletonScope();
  bind(STARTER_FILE_FETCH)
    .toDynamicValue((context) =>
      retryingFetch(
        watchedFetch((url, signal) => fetch(url, { signal }), context.get(LINK_PROGRESS)),
      ),
    )
    .inSingletonScope();
  bind(STARTER_FILES).to(FetchedStarterFiles).inSingletonScope();
  bind(STARTER_WORLDS).to(StarterWorlds).inSingletonScope();
  bind(SHOWCASE).to(Showcase).inSingletonScope();
});

export interface MainThreadConfig {
  readonly bundleBaseUrl: string;
  readonly createImportWorker?: ImportWorkerFactory;
  readonly importBakeHelpers?: number;
  readonly bundleManifestFile?: string;
  readonly ldrawLibraryBaseUrl?: string;
  readonly libraryBakeBaseUrl?: string;
  readonly libraryConnectorsBaseUrl?: string;
  readonly shadowLibraryBaseUrl?: string;
  readonly catalogApiBaseUrl?: string;
  readonly registerOfflineWorker?: () => Promise<ServiceWorkerRegistration>;
  readonly startSimWorker?: SimWorkerFactory;
  readonly startLayoutWorker?: () => RpcPort;
  readonly layoutDrive?: ILayoutDrive;
  readonly starterFileUrls?: ReadonlyMap<string, string>;
  readonly engine?: EngineModuleSources;
  readonly disclaimer: string;
}

export function mainThreadModules(config: MainThreadConfig): ContainerModule[] {
  const configModule = new ContainerModule(({ bind }) => {
    bind(BUNDLE_BASE_URL).toConstantValue(config.bundleBaseUrl);
    bind(IMPORT_WORKER_FACTORY).toConstantValue(() => {
      if (!config.createImportWorker) {
        throw new Error("this composition root starts no import worker");
      }
      return config.createImportWorker();
    });
    bind(IMPORT_BAKE_HELPERS).toConstantValue(config.importBakeHelpers ?? 0);
    bind(MODEL_TABLES)
      .toDynamicValue(
        (context) =>
          new ModelTables(context.get(SNAP_SHAPES), {
            modelTable: (staged) => context.get(LAYOUT_LINK).modelTableLater(staged),
          }),
      )
      .inSingletonScope();
    bind(BUNDLE_MANIFEST_FILE).toConstantValue(
      config.bundleManifestFile ?? DEFAULT_BUNDLE_MANIFEST_FILE,
    );
    bind(LDRAW_LIBRARY_BASE_URL).toConstantValue(config.ldrawLibraryBaseUrl ?? null);
    bind(LIBRARY_BAKE_BASE_URL).toConstantValue(config.libraryBakeBaseUrl ?? null);
    bind(LIBRARY_CONNECTORS_BASE_URL).toConstantValue(config.libraryConnectorsBaseUrl ?? null);
    bind(SHADOW_LIBRARY_BASE_URL).toConstantValue(config.shadowLibraryBaseUrl ?? null);
    bind(ENGINE_MODULE_SOURCES).toConstantValue(config.engine ?? NO_ENGINE_MODULES);
    if (config.catalogApiBaseUrl !== undefined) {
      bind(CATALOG_API_BASE_URL).toConstantValue(config.catalogApiBaseUrl);
    }
    bind(LAYOUT_WORKER).toConstantValue(() => {
      if (!config.startLayoutWorker)
        throw new Error("this composition root starts no layout worker");
      return config.startLayoutWorker();
    });
    bind(LAYOUT_DRIVE).toConstantValue(config.layoutDrive ?? DRIVEN_ELSEWHERE);
    bind(PLAN_SERVICE)
      .toDynamicValue((context) => {
        const layout = context.get(LAYOUT_LINK);
        runJudge.prepare(layout);
        return new PlanService(context.get(SCENE_BACKEND), layout);
      })
      .inSingletonScope();
    bind(SIM_WORKER_FACTORY).toConstantValue(() => {
      if (!config.startSimWorker) throw new Error("this composition root starts no sim worker");
      return config.startSimWorker();
    });
    bind(LINK_PROGRESS_SHARE).toDynamicValue(openLinkProgressBroadcast).inSingletonScope();
    bind(OFFLINE_PREPARATION)
      .toDynamicValue(
        (context) =>
          new OfflinePreparation({
            editor: context.get(EDITOR),
            worlds: context.get(WORLD_REPOSITORY),
            assets: context.get(ASSET_CACHE),
            club: context.get(CLUB_LIBRARY_REPOSITORY),
            importer: context.get(MODEL_IMPORTER),
            bundleBaseUrl: config.bundleBaseUrl,
            manifestFile: config.bundleManifestFile ?? DEFAULT_BUNDLE_MANIFEST_FILE,
            libraryBakeBaseUrl: config.libraryBakeBaseUrl ?? null,
            libraryConnectorsBaseUrl: config.libraryConnectorsBaseUrl ?? null,
            shadowLibraryBaseUrl: config.shadowLibraryBaseUrl ?? null,
            ldrawLibraryBaseUrl: config.ldrawLibraryBaseUrl ?? null,
            registerWorker: config.registerOfflineWorker ?? null,
          }),
      )
      .inSingletonScope();
    bind(TRADEMARK_DISCLAIMER).toConstantValue(config.disclaimer);
    bind(STARTER_FILE_URLS).toConstantValue(config.starterFileUrls ?? new Map());
  });
  return [configModule, catalogModule, renderModule, storageModule, clientModule];
}
