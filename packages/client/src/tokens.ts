import type { ClosureKernel, SnapMating, SnapShapes } from "@brr/domain";
import type { ILayoutRoads } from "./layout/road-index.ts";
import type { ConnectorSource } from "./layout/layout-connector-kernel.ts";
import type { EnvelopeKernel } from "./layout/layout-envelope-kernel.ts";
import type { ServiceIdentifier } from "inversify";
import type { IOfflinePreparation } from "./catalog/offline-preparation.ts";
import type { IEditorCamera } from "./camera/editor-camera.ts";
import type { IScaleBar } from "./camera/scale-bar.ts";
import type { IPlanTrackHeights } from "./edit/plan-track-heights.ts";
import type { ICatalogSearch } from "./catalog/catalog-search.ts";
import type { ILibraryPartPlacer } from "./catalog/library-part-placer.ts";
import type { ILibraryPartIndexSource } from "./catalog/library-part-index-source.ts";
import type { ILibraryPartSearch } from "./catalog/library-part-search.ts";
import type { IOmrSetPlacer } from "./catalog/omr-set-placer.ts";
import type { IAssemblyPlacer } from "./catalog/assembly-placer.ts";
import type { IOmrSetIndexSource } from "./catalog/omr-set-index-source.ts";
import type { IOmrSetSearch } from "./catalog/omr-set-search.ts";
import type { IPalette } from "./catalog/palette.ts";
import type { IPaletteCatalog } from "./catalog/palette-catalog.ts";
import type { IPaletteDrag } from "./catalog/palette-drag.ts";
import type { IPaletteMemory, IPaletteMemoryStore } from "./catalog/palette-memory.ts";
import type { IViewPreferencesStore } from "./view/view-preferences.ts";
import type { ILibraryFilterStore } from "./catalog/library-filters.ts";
import type { ITrackBrushStore } from "./edit/track-brush-store.ts";
import type { IPalettePrefetch } from "./catalog/palette-prefetch.ts";
import type { IPaletteSearch } from "./catalog/palette-search.ts";
import type { IPaletteThumbnails } from "./catalog/palette-thumbnails.ts";
import type { IThumbnailRenderer } from "./catalog/worker-thumbnails.ts";
import type { IPlaceableCatalog } from "./catalog/placeable-catalog.ts";
import type { ICommandPaletteSearch } from "./commands/command-palette-search.ts";
import type { IHotbar, IHotbarStore } from "./commands/hotbar.ts";
import type { IInputController } from "./input/input-controller.ts";
import type { IConnectorSnap } from "./connect/connector-snap.ts";
import type { IConnectorTables } from "./connect/connector-tables.ts";
import type { IPlacementSearch } from "./layout/layout-placement-search.ts";
import type { ILayoutMove } from "./move/layout-move.ts";
import type { ICredits } from "./credits/credits-service.ts";
import type { IEditor } from "./edit/editor.ts";
import type { INotices } from "./edit/notices.ts";
import type { IConfirmations } from "./outcomes/confirmations.ts";
import type { IOutcomes } from "./outcomes/outcome-channel.ts";
import type { IEditorFrameLoop } from "./edit/editor-frame-loop.ts";
import type { IToolTips, IToolTipStore } from "./commands/tool-tips.ts";
import type { ISmartTrackStore } from "./edit/smart-track-store.ts";
import type { ITrackEditSession } from "./edit/track-edit-session.ts";
import type { ITrackPathSelection } from "./edit/track-path-selection.ts";
import type { ITrackWorld } from "./edit/track-world.ts";
import type { IWorldSession } from "./edit/world-session.ts";
import type { IEventDetails } from "./event/event-details.ts";
import type { IUnderlayService } from "./underlay/underlay-service.ts";
import type { ILayoutSize } from "./event/layout-size.ts";
import type { ITableGround } from "./ground/table-ground.ts";
import type { IImportWorkerPool, ImportWorkerFactory } from "./import/import-worker-pool.ts";
import type { IModelImporter } from "./import/worker-model-importer.ts";
import type { IPanelLayout, IPanelLayoutStore } from "./panels/panel-layout.ts";
import type { IAnnotationService } from "./notes/annotation-service.ts";
import type { ILayerService } from "./layers/layer-service.ts";
import type { EngineModuleSources, IEngineModules } from "./engine/engine-modules.ts";
import type { ILayoutModuleInstaller } from "./layout/layout-module-installer.ts";
import type { ILayoutDrive, LayoutLink, LayoutWorkerFactory } from "./layout/layout-link.ts";
import type { ILaidTrack, ITrackEndQueries } from "./layout/layout-track-network.ts";
import type { IModelTables } from "./layout/model-tables.ts";
import type { INoteEditSession } from "./notes/note-edit-session.ts";
import type { IPlanService } from "./plan/plan-service.ts";
import type { IPlanSheetService } from "./plan/plan-sheet-service.ts";
import type { NextTask } from "./sheets/next-task.ts";
import type { IPlanDrawing } from "./sheets/plan-drawing.ts";
import type { ISheetComposer } from "./sheets/sheet-composer.ts";
import type { ISheetWriter } from "./sheets/sheet-document.ts";
import type { ISheetSets } from "./sheets/sheet-sets.ts";
import type { ISheetTypeface } from "./sheets/sheet-typeface.ts";
import type { ISvgSheetWriter } from "./sheets/svg-sheet-writer.ts";
import type { ISheetTiler } from "./sheets/tile-grid.ts";
import type { IBomService } from "./bom/bom-service.ts";
import type { IOwnedParts } from "./bom/owned-parts-service.ts";
import type { IClubLibrary } from "./catalog/club-library.ts";
import type { IRunningGearOverrideStore } from "./running-gear/override-store.ts";
import type { IRunningGear } from "./running-gear/running-gear-editor.ts";
import type { ISimClient, SimWorkerFactory } from "./sim/sim-client.ts";
import type { ITrainPlay } from "./play/train-play.ts";
import type { ISwitchRoutes } from "./trains/switch-routes.ts";
import type { IRailYard } from "./trains/rail-yard.ts";
import type { ITallestTrain } from "./trains/tallest-train.ts";
import type { ITrackPiers } from "./edit/track-piers.ts";
import type { IHolePins } from "./edit/hole-pins.ts";
import type { IVehicleIds } from "./trains/vehicle-ids.ts";
import type { IStarterFiles } from "./starters/starter-files.ts";
import type { IWorldPictures, PageVisibility } from "./edit/world-pictures.ts";
import type { IStarterWorlds } from "./starters/starter-worlds.ts";
import type { IBuilderColours } from "./contributors/builder-colours.ts";
import type { IContributorRoster } from "./contributors/contributor-roster.ts";
import type { IShowcase } from "./showcase/showcase.ts";

export const EDITOR: ServiceIdentifier<IEditor> = Symbol.for("brr.client.Editor");
export const WORLD_SESSION: ServiceIdentifier<IWorldSession> =
  Symbol.for("brr.client.WorldSession");
export const WORLD_PICTURES: ServiceIdentifier<IWorldPictures> = Symbol.for(
  "brr.client.WorldPictures",
);
export const PAGE_VISIBILITY: ServiceIdentifier<PageVisibility | null> = Symbol.for(
  "brr.client.PageVisibility",
);
export const PLACEABLE_CATALOG: ServiceIdentifier<IPlaceableCatalog> = Symbol.for(
  "brr.client.PlaceableCatalog",
);
export const EDITOR_FRAME_LOOP: ServiceIdentifier<IEditorFrameLoop> = Symbol.for(
  "brr.client.EditorFrameLoop",
);
export const TRACK_WORLD: ServiceIdentifier<ITrackWorld> = Symbol.for("brr.client.TrackWorld");
export const TRACK_EDIT_SESSION: ServiceIdentifier<ITrackEditSession> = Symbol.for(
  "brr.client.TrackEditSession",
);
export const TRACK_PATH_SELECTION: ServiceIdentifier<ITrackPathSelection> = Symbol.for(
  "brr.client.TrackPathSelection",
);
export const EDITOR_CAMERA: ServiceIdentifier<IEditorCamera> =
  Symbol.for("brr.client.EditorCamera");
export const SCALE_BAR: ServiceIdentifier<IScaleBar> = Symbol.for("brr.client.ScaleBar");
export const PLAN_TRACK_HEIGHTS: ServiceIdentifier<IPlanTrackHeights> = Symbol.for(
  "brr.client.PlanTrackHeights",
);
export const BUILDER_COLOURS: ServiceIdentifier<IBuilderColours> = Symbol.for(
  "brr.client.BuilderColours",
);
export const TABLE_GROUND: ServiceIdentifier<ITableGround> = Symbol.for("brr.client.TableGround");
export const LAYOUT_MOVE: ServiceIdentifier<ILayoutMove> = Symbol.for("brr.client.LayoutMove");
export const CREDITS: ServiceIdentifier<ICredits> = Symbol.for("brr.client.Credits");
export const CATALOG_SEARCH: ServiceIdentifier<ICatalogSearch> = Symbol.for(
  "brr.client.CatalogSearch",
);
export const COMMAND_CATALOG_SEARCH: ServiceIdentifier<ICatalogSearch> = Symbol.for(
  "brr.client.CommandCatalogSearch",
);
export const PALETTE_CATALOG: ServiceIdentifier<IPaletteCatalog> = Symbol.for(
  "brr.client.PaletteCatalog",
);
export const PALETTE_SEARCH: ServiceIdentifier<IPaletteSearch> = Symbol.for(
  "brr.client.PaletteSearch",
);
export const COMMAND_PALETTE_SEARCH: ServiceIdentifier<ICommandPaletteSearch> = Symbol.for(
  "brr.client.CommandPaletteSearch",
);
export const COMMAND_LIBRARY_PART_SEARCH: ServiceIdentifier<ILibraryPartSearch> = Symbol.for(
  "brr.client.CommandLibraryPartSearch",
);
export const LIBRARY_PART_SEARCH: ServiceIdentifier<ILibraryPartSearch> = Symbol.for(
  "brr.client.LibraryPartSearch",
);
export const LIBRARY_PART_INDEX_SOURCE: ServiceIdentifier<ILibraryPartIndexSource> = Symbol.for(
  "brr.client.LibraryPartIndexSource",
);
export const LIBRARY_PART_PLACER: ServiceIdentifier<ILibraryPartPlacer> = Symbol.for(
  "brr.client.LibraryPartPlacer",
);
export const OMR_SET_INDEX_SOURCE: ServiceIdentifier<IOmrSetIndexSource> = Symbol.for(
  "brr.client.OmrSetIndexSource",
);
export const COMMAND_OMR_SET_SEARCH: ServiceIdentifier<IOmrSetSearch> = Symbol.for(
  "brr.client.CommandOmrSetSearch",
);
export const OMR_SET_SEARCH: ServiceIdentifier<IOmrSetSearch> =
  Symbol.for("brr.client.OmrSetSearch");
export const OMR_SET_PLACER: ServiceIdentifier<IOmrSetPlacer> =
  Symbol.for("brr.client.OmrSetPlacer");
export const SET_FILE_FETCH: ServiceIdentifier<(url: string) => Promise<Response>> =
  Symbol.for("brr.client.SetFileFetch");
export const ASSEMBLY_PLACER: ServiceIdentifier<IAssemblyPlacer> = Symbol.for(
  "brr.client.AssemblyPlacer",
);
export const PALETTE_DRAG: ServiceIdentifier<IPaletteDrag> = Symbol.for("brr.client.PaletteDrag");
export const PALETTE_PREFETCH: ServiceIdentifier<IPalettePrefetch> = Symbol.for(
  "brr.client.PalettePrefetch",
);
export const IMPORT_WORKER_FACTORY: ServiceIdentifier<ImportWorkerFactory> = Symbol.for(
  "brr.client.ImportWorkerFactory",
);
export const LIBRARY_BAKE_BASE_URL: ServiceIdentifier<string | null> = Symbol.for(
  "brr.client.LibraryBakeBaseUrl",
);
export const LIBRARY_CONNECTORS_BASE_URL: ServiceIdentifier<string | null> = Symbol.for(
  "brr.client.LibraryConnectorsBaseUrl",
);
export const SHADOW_LIBRARY_BASE_URL: ServiceIdentifier<string | null> = Symbol.for(
  "brr.client.ShadowLibraryBaseUrl",
);
export const ENGINE_MODULE_SOURCES: ServiceIdentifier<EngineModuleSources> = Symbol.for(
  "brr.client.EngineModuleSources",
);
export const ENGINE_MODULE_FETCH: ServiceIdentifier<(url: string) => Promise<Response>> =
  Symbol.for("brr.client.EngineModuleFetch");
export const ENGINE_MODULES: ServiceIdentifier<IEngineModules> = Symbol.for(
  "brr.client.EngineModules",
);
export const LAYOUT_WORKER: ServiceIdentifier<LayoutWorkerFactory> =
  Symbol.for("brr.client.LayoutWorker");
export const LAYOUT_DRIVE: ServiceIdentifier<ILayoutDrive> = Symbol.for("brr.client.LayoutDrive");
export const LAYOUT_LINK: ServiceIdentifier<LayoutLink> = Symbol.for("brr.client.LayoutLink");
export const LAYOUT_MODULE: ServiceIdentifier<ILayoutModuleInstaller> =
  Symbol.for("brr.client.LayoutModule");
export const LAID_TRACK: ServiceIdentifier<ILaidTrack> = Symbol.for("brr.client.LaidTrack");
export const LAYOUT_CLOSURES: ServiceIdentifier<ClosureKernel> = Symbol.for(
  "brr.client.LayoutClosures",
);
export const LAYOUT_ENVELOPES: ServiceIdentifier<EnvelopeKernel> = Symbol.for(
  "brr.client.LayoutEnvelopes",
);
export const LAYOUT_ROADS: ServiceIdentifier<ILayoutRoads> = Symbol.for("brr.client.LayoutRoads");
export const LAYOUT_CONNECTORS: ServiceIdentifier<ConnectorSource> = Symbol.for(
  "brr.client.LayoutConnectors",
);
export const MODEL_TABLES: ServiceIdentifier<IModelTables> = Symbol.for("brr.client.ModelTables");
export const CONNECTOR_SNAP: ServiceIdentifier<IConnectorSnap> = Symbol.for(
  "brr.client.ConnectorSnap",
);
export const LDRAW_LIBRARY_BASE_URL: ServiceIdentifier<string | null> = Symbol.for(
  "brr.client.LdrawLibraryBaseUrl",
);
export const IMPORT_BAKE_HELPERS: ServiceIdentifier<number> = Symbol.for(
  "brr.client.ImportBakeHelpers",
);
export const IMPORT_WORKER_POOL: ServiceIdentifier<IImportWorkerPool> = Symbol.for(
  "brr.client.ImportWorkerPool",
);
export const MODEL_IMPORTER: ServiceIdentifier<IModelImporter> = Symbol.for(
  "brr.client.ModelImporter",
);
export const SIM_CLIENT: ServiceIdentifier<ISimClient> = Symbol.for("brr.client.SimClient");
export const SIM_WORKER_FACTORY: ServiceIdentifier<SimWorkerFactory> = Symbol.for(
  "brr.client.SimWorkerFactory",
);
export const PLAN_SERVICE: ServiceIdentifier<IPlanService> = Symbol.for("brr.client.PlanService");
export const ANNOTATION_SERVICE: ServiceIdentifier<IAnnotationService> = Symbol.for(
  "brr.client.AnnotationService",
);
export const NOTE_EDIT_SESSION: ServiceIdentifier<INoteEditSession> = Symbol.for(
  "brr.client.NoteEditSession",
);
export const LAYER_SERVICE: ServiceIdentifier<ILayerService> =
  Symbol.for("brr.client.LayerService");
export const PLAN_SHEET_SERVICE: ServiceIdentifier<IPlanSheetService> = Symbol.for(
  "brr.client.PlanSheetService",
);
export const SHEET_TYPEFACE: ServiceIdentifier<ISheetTypeface> = Symbol.for(
  "brr.client.SheetTypeface",
);
export const SHEET_TILER: ServiceIdentifier<ISheetTiler> = Symbol.for("brr.client.SheetTiler");
export const PLAN_DRAWING: ServiceIdentifier<IPlanDrawing> = Symbol.for("brr.client.PlanDrawing");
export const SHEET_COMPOSER: ServiceIdentifier<ISheetComposer> = Symbol.for(
  "brr.client.SheetComposer",
);
export const SVG_SHEET_WRITER: ServiceIdentifier<ISvgSheetWriter> = Symbol.for(
  "brr.client.SvgSheetWriter",
);
export const PDF_SHEET_WRITER: ServiceIdentifier<ISheetWriter> = Symbol.for(
  "brr.client.PdfSheetWriter",
);
export const PNG_SHEET_WRITER: ServiceIdentifier<ISheetWriter> = Symbol.for(
  "brr.client.PngSheetWriter",
);
export const NEXT_TASK: ServiceIdentifier<NextTask> = Symbol.for("brr.client.NextTask");
export const SHEET_SETS: ServiceIdentifier<ISheetSets> = Symbol.for("brr.client.SheetSets");
export const EVENT_DETAILS: ServiceIdentifier<IEventDetails> =
  Symbol.for("brr.client.EventDetails");
export const UNDERLAY_SERVICE: ServiceIdentifier<IUnderlayService> = Symbol.for(
  "brr.client.UnderlayService",
);
export const LAYOUT_SIZE: ServiceIdentifier<ILayoutSize> = Symbol.for("brr.client.LayoutSize");
export const CONTRIBUTOR_ROSTER: ServiceIdentifier<IContributorRoster> = Symbol.for(
  "brr.client.ContributorRoster",
);
export const RUNNING_GEAR_OVERRIDES: ServiceIdentifier<IRunningGearOverrideStore> = Symbol.for(
  "brr.client.RunningGearOverrides",
);
export const RUNNING_GEAR: ServiceIdentifier<IRunningGear> = Symbol.for("brr.client.RunningGear");
export const TRADEMARK_DISCLAIMER: ServiceIdentifier<string> = Symbol.for(
  "brr.client.TrademarkDisclaimer",
);
export const BOM_SERVICE: ServiceIdentifier<IBomService> = Symbol.for("brr.client.BomService");
export const CLUB_LIBRARY: ServiceIdentifier<IClubLibrary> = Symbol.for("brr.client.ClubLibrary");
export const OWNED_PARTS: ServiceIdentifier<IOwnedParts> = Symbol.for("brr.client.OwnedParts");
export const TRAIN_PLAY: ServiceIdentifier<ITrainPlay> = Symbol.for("brr.client.TrainPlay");
export const RAIL_YARD: ServiceIdentifier<IRailYard> = Symbol.for("brr.client.RailYard");
export const SWITCH_ROUTES: ServiceIdentifier<ISwitchRoutes> =
  Symbol.for("brr.client.SwitchRoutes");
export const TALLEST_TRAIN: ServiceIdentifier<ITallestTrain> =
  Symbol.for("brr.client.TallestTrain");
export const TRACK_PIERS: ServiceIdentifier<ITrackPiers> = Symbol.for("brr.client.TrackPiers");
export const VEHICLE_IDS: ServiceIdentifier<IVehicleIds> = Symbol.for("brr.client.VehicleIds");
export const PALETTE_MEMORY_STORE: ServiceIdentifier<IPaletteMemoryStore> = Symbol.for(
  "brr.client.PaletteMemoryStore",
);
export const PALETTE_MEMORY: ServiceIdentifier<IPaletteMemory> = Symbol.for(
  "brr.client.PaletteMemory",
);
export const LIBRARY_FILTER_STORE: ServiceIdentifier<ILibraryFilterStore> = Symbol.for(
  "brr.client.LibraryFilterStore",
);
export const TRACK_BRUSH_STORE: ServiceIdentifier<ITrackBrushStore> = Symbol.for(
  "brr.client.TrackBrushStore",
);
export const HOTBAR: ServiceIdentifier<IHotbar> = Symbol.for("brr.client.Hotbar");
export const HOTBAR_STORE: ServiceIdentifier<IHotbarStore> = Symbol.for("brr.client.HotbarStore");
export const INPUT_CONTROLLER: ServiceIdentifier<IInputController> = Symbol.for(
  "brr.client.InputController",
);
export const NOTICES: ServiceIdentifier<INotices> = Symbol.for("brr.client.Notices");
export const OUTCOMES: ServiceIdentifier<IOutcomes> = Symbol.for("brr.client.Outcomes");
export const CONFIRMATIONS: ServiceIdentifier<IConfirmations> = Symbol.for(
  "brr.client.Confirmations",
);
export const PALETTE_THUMBNAILS: ServiceIdentifier<IPaletteThumbnails> = Symbol.for(
  "brr.client.PaletteThumbnails",
);
export const THUMBNAIL_RENDERER: ServiceIdentifier<IThumbnailRenderer> = Symbol.for(
  "brr.client.ThumbnailRenderer",
);
export const PALETTE: ServiceIdentifier<IPalette> = Symbol.for("brr.client.Palette");
export const PANEL_LAYOUT_STORE: ServiceIdentifier<IPanelLayoutStore> = Symbol.for(
  "brr.client.PanelLayoutStore",
);
export const PANEL_LAYOUT: ServiceIdentifier<IPanelLayout> = Symbol.for("brr.client.PanelLayout");
export const VIEW_PREFERENCES_STORE: ServiceIdentifier<IViewPreferencesStore> = Symbol.for(
  "brr.client.ViewPreferencesStore",
);
export const TOOL_TIP_STORE: ServiceIdentifier<IToolTipStore> =
  Symbol.for("brr.client.ToolTipStore");
export const TOOL_TIPS: ServiceIdentifier<IToolTips> = Symbol.for("brr.client.ToolTips");
export const SMART_TRACK_STORE: ServiceIdentifier<ISmartTrackStore> = Symbol.for(
  "brr.client.SmartTrackStore",
);
export const SNAP_SHAPES: ServiceIdentifier<SnapShapes> = Symbol.for("brr.client.SnapShapes");
export const CONNECTOR_TABLES: ServiceIdentifier<IConnectorTables> = Symbol.for(
  "brr.client.ConnectorTables",
);
export const SNAP_MATING: ServiceIdentifier<SnapMating> = Symbol.for("brr.client.SnapMating");
export const TRACK_END_FINDER: ServiceIdentifier<ITrackEndQueries> = Symbol.for(
  "brr.client.TrackEndFinder",
);
export const HOLE_PINS: ServiceIdentifier<IHolePins> = Symbol.for("brr.client.HolePins");
export const PLACEMENT_SEARCH: ServiceIdentifier<IPlacementSearch> = Symbol.for(
  "brr.client.PlacementSearch",
);
export const STARTER_FILE_URLS: ServiceIdentifier<ReadonlyMap<string, string>> = Symbol.for(
  "brr.client.StarterFileUrls",
);
export const STARTER_FILE_FETCH: ServiceIdentifier<(url: string) => Promise<Response>> = Symbol.for(
  "brr.client.StarterFileFetch",
);
export const STARTER_FILES: ServiceIdentifier<IStarterFiles> =
  Symbol.for("brr.client.StarterFiles");
export const STARTER_WORLDS: ServiceIdentifier<IStarterWorlds> = Symbol.for(
  "brr.client.StarterWorlds",
);
export const OFFLINE_PREPARATION: ServiceIdentifier<IOfflinePreparation> = Symbol.for(
  "brr.client.OfflinePreparation",
);
export const SHOWCASE: ServiceIdentifier<IShowcase> = Symbol.for("brr.client.Showcase");
