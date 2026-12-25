export type {
  BackendInfo,
  BufferMemory,
  ChunkTier,
  GraphicsApi,
  LookFeature,
  LookSettings,
  RebaseEvent,
} from "@brr/render";
export {
  DEFAULT_LOOK_FEATURES,
  LOOK_FEATURES,
  PROJECTED_IN_VIEW,
  PROJECTED_NDC_X,
  PROJECTED_NDC_Y,
  PROJECTION_FLOATS,
} from "@brr/render";
export type { ILayoutMove, LayoutMoveState } from "./move/layout-move.ts";
export { mainThreadModules } from "./client.module.ts";
export type { LayoutModuleStatus } from "./layout/layout-kernel-installer.ts";
export type { ICredits } from "./credits/credits-service.ts";
export {
  licenseText,
  setTitle,
  sourceText,
  type CreditsView,
  type LicenseGroup,
} from "./credits/credits-view.ts";
export type {
  CatalogColorView,
  CatalogItemView,
  SkippedCatalogModel,
} from "./catalog/placeable-catalog.ts";
export { YOUR_MODELS } from "./catalog/library-shelves.ts";
export type { EditorStats } from "./edit/editor-frame-loop.ts";
export type {
  EditorOptions,
  EditorSnapshot,
  AssemblyView,
  GestureView,
  HistoryView,
  HoverView,
  IEditor,
  LatencySample,
  ModelImportStatus,
  ModelImportView,
  ModelSelectionView,
  RoadIssueView,
  RoadJoinView,
  RoadSnapView,
  UnloadedView,
  SelectionItemView,
  SelectionLabels,
  SelectionView,
  TrainSelectionView,
  VehicleSelectionView,
} from "./edit/editor.ts";
export type { SelectKinds, SelectShape, SelectionFilter } from "./edit/selection-filter.ts";
export type { OffLatticePart } from "./edit/off-lattice-parts.ts";
export type { RestTie } from "./edit/placeable.ts";
export type { RealElementsView } from "./edit/real-elements-check.ts";
export { realElementsOf } from "@brr/domain";
export type { RealElements } from "@brr/domain";
export type { TrackHeightView, TrackPieceView, TrackView } from "./edit/track-edit-session.ts";
export type { CrossingView } from "./edit/track-world.ts";
export { heldItem, type HeldItemView } from "./edit/held-item.ts";
export { replaceChoices } from "./edit/replace-choices.ts";
export { fillGridText } from "./edit/fill-tool.ts";
export {
  newWorldName,
  type WorldFileOpeningView,
  type WorldFileView,
} from "./edit/world-session.ts";
export {
  BLUEBRICK_MAP_FILE,
  LAYOUT_FILE_ACCEPT,
  MODEL_FILE_ACCEPT,
  type ChosenFile,
  type ImportedFiles,
} from "./edit/chosen-files.ts";
export type { IImportWorkerPool, ImportRun } from "./import/import-worker-pool.ts";
export type {
  ImportReport,
  ImportResult,
  PartResolution,
  StudioPart,
  StudioReport,
} from "@brr/import";
export { isDirectColor, ldrawColorText, MAIN_COLOR } from "@brr/catalog";
export type {
  CouplerEnd,
  GearBox,
  GearSnapshot,
  GearView,
  IRunningGear,
  RunningGearSource,
} from "./running-gear/running-gear-editor.ts";
export { CHUNK_LDU, MM_PER_STUD, STUD_LDU, ZETA16_ORDER, lduFromMm, mmFromLdu } from "@brr/math";
export type { IUnderlayService, UnderlayPatch, UnderlayView } from "./underlay/underlay-service.ts";
export { LINK_SILENCE_LIMIT_MS } from "@brr/catalog/link-silence-limit";
export {
  NO_ROW,
  loopKey,
  lowestFreeName,
  PLAN_NOUN,
  placedTableCounts,
  placementKeyText,
  studPointText,
  roomOriginCentredOn,
  tableNeeds,
} from "@brr/domain";
export type { TableNeeds, UntypedTableNeed } from "@brr/domain";
export { shortTableTypes, tableShortText } from "./plan/table-owned.ts";
export {
  DEFAULT_TABLE_HEIGHT_MM,
  type IPlanService,
  type MarkedEndView,
  type NewPlan,
  type PlanPlacementsView,
  type TableInput,
  type TableTypeInput,
  type VenueInput,
} from "./plan/plan-service.ts";
export type { IAnnotationService } from "./notes/annotation-service.ts";
export {
  NOTE_COVER_FLOATS,
  TEXT_ALONG_OFFSET,
  TEXT_PROJECTION_FLOATS,
  TEXT_UP_OFFSET,
  type INoteEditSession,
  type NoteToolView,
  type RulerEndView,
  type SelectedNoteView,
} from "./notes/note-edit-session.ts";
export { TEXT_LINE_HEIGHT_EM } from "./notes/text-frame.ts";
export {
  LEGEND_GAP_EM,
  LEGEND_PAD_EM,
  LEGEND_ROW_EM,
  LEGEND_SWATCH_HEIGHT_EM,
  LEGEND_SWATCH_WIDTH_EM,
  legendBox,
  type LegendEntry,
} from "./notes/legend-frame.ts";

export type { NoteState } from "@brr/domain";
export { AISLE_SIDES, OBSTACLE_KINDS, UNSTATED_OBSTACLE_KIND } from "@brr/schema/world";
export type { ILayerService } from "./layers/layer-service.ts";
export type {
  BuilderKeyRow,
  BuilderKeyView,
  IBuilderColours,
} from "./contributors/builder-colours.ts";
export type { IContributorRoster } from "./contributors/contributor-roster.ts";
export {
  LAYER_KIND_LABELS,
  LAYER_NAME_MAX_LENGTH,
  NEW_LAYER_KINDS,
  layerIssueText,
  layerRows,
  layersGlance,
  newLayerName,
  type LayerRow,
  type NewLayerKind,
} from "./layers/layer-rows.ts";
export {
  UNCHECKED_PLAN_RULES,
  issueTally,
  issueTallyText,
  planTally,
  planVerdict,
  planVerdictReason,
  planVerdictText,
  type IssueTally,
  type PlanVerdict,
} from "./plan/plan-verdict.ts";
export {
  notMadeReach,
  notMadeSummary,
  planCoverage,
  type NotMadeReach,
  type NotMadeRow,
  type PlanRuleRow,
  type RuleCoverage,
} from "./plan/plan-coverage.ts";
export { REAL_SET_TITLE, realSetsText } from "./plan/real-elements-text.ts";
export type { IPlanSheetService, SheetDownload } from "./plan/plan-sheet-service.ts";
export {
  MAX_OVERLAP_MM,
  MAX_PIXELS_PER_STUD,
  MIN_OVERLAP_MM,
  MIN_PIXELS_PER_STUD,
  sheetLayoutProblems,
  type SheetContent,
  type SheetFile,
  type SheetFormat,
  type PixelsPerStudChoice,
  type SheetLayout,
  type SheetRequest,
} from "./sheets/sheet-document.ts";
export { SHEET_LAYER_IDS, type SheetLayerId } from "./sheets/plan-drawing.ts";
export { EACH_TABLE_AREA, ROOM_AREA, TABLES_AREA, type SheetArea } from "./sheets/sheet-areas.ts";
export {
  layoutIn,
  type ISheetSets,
  type SheetLayoutChoices,
  type SheetSet,
  type SheetSetPatch,
} from "./sheets/sheet-sets.ts";
export { TILED_SCALE_DENOMINATORS, scaleText } from "./sheets/drawing-scale.ts";
export { PAPER_SIZES, type OrientationChoice, type PaperId } from "./sheets/paper.ts";
export {
  EVENT_COMMENT_MAX_LENGTH,
  EVENT_FIELDS,
  EVENT_LABEL_MAX_LENGTH,
  eventDraft,
  type EventDraft,
  type EventField,
  type EventFieldIssue,
  type IEventDetails,
} from "./event/event-details.ts";
export {
  STUDS_PER_MODULE,
  sizeMeasures,
  type ILayoutSize,
  type SizeUnit,
} from "./event/layout-size.ts";
export type {
  EndMark,
  IssueSeverity,
  LduRect,
  MmRect,
  PlacementKey,
  PlanArea,
  PlanIssue,
  PlanRegion,
  PlanRuleId,
  PlanTable,
  SeamTally,
  TableTop,
  TableType,
  VenueItems,
  VenueList,
} from "@brr/domain";
export {
  ANNOTATION_SERVICE,
  NOTE_EDIT_SESSION,
  RUNNING_GEAR,
  BOM_SERVICE,
  OWNED_PARTS,
  CREDITS,
  LAYOUT_MOVE,
  EDITOR,
  EDITOR_CAMERA,
  IMPORT_WORKER_POOL,
  PALETTE,
  PANEL_LAYOUT,
  TRAIN_PLAY,
  SWITCH_ROUTES,
  PLAN_SERVICE,
  PLAN_SHEET_SERVICE,
  SHEET_SETS,
  EVENT_DETAILS,
  UNDERLAY_SERVICE,
  LAYOUT_SIZE,
  LAYER_SERVICE,
  CONTRIBUTOR_ROSTER,
  HOTBAR,
  INPUT_CONTROLLER,
  NOTICES,
  OUTCOMES,
  SCALE_BAR,
  BUILDER_COLOURS,
  PLAN_TRACK_HEIGHTS,
  SHOWCASE,
  STARTER_WORLDS,
} from "./tokens.ts";
export { playing } from "./play/train-play.ts";
export { PLAY_CAMERA_MODES, type PlayCameraMode } from "./play/play-camera.ts";
export type { ISwitchRoutes, SwitchRoutesView } from "./trains/switch-routes.ts";
export type {
  IShowcase,
  PictureScale,
  PictureStatus,
  ShowcaseSnapshot,
} from "./showcase/showcase.ts";
export type {
  ITrainPlay,
  PlayMissing,
  PlaySnapshot,
  PlaySwitchView,
  PlayTrainView,
} from "./play/train-play.ts";
export type { IStarterWorlds, StarterWorldView, WelcomeView } from "./starters/starter-worlds.ts";
export {
  defaultTrackTool,
  TRACK_BLUEPRINT_GROUP,
  TRACK_PIECE_GROUP,
} from "./edit/track-edit-session.ts";
export type { TrackBrushChoice } from "./edit/track-edit-session.ts";
export type { RollingDiagnosticsPanel } from "./inspect/rolling-diagnostics.ts";
export type {
  AssistNeighbourhood,
  ConnectorKindView,
  HoverMateCount,
  HoverRefusalHit,
  PlacementHover,
  PlacementMode,
} from "./edit/placement-hover.ts";
export { distinctJoints } from "./edit/placement-hover.ts";
export { effectivePlacementMode, placementModeSwitchEnabled } from "./edit/placement-mode.ts";
export { tableCursor } from "./edit/table-tool.ts";
export {
  badgeText,
  placementFeedback,
  placementVerdict,
  showsLate,
  type PlacementLine,
  type PlacementVerdict,
} from "./edit/placement-feedback.ts";
export {
  meshesSettled,
  type MeshCounts,
  type MeshProgress,
  type UndrawnPart,
} from "./edit/mesh-progress.ts";
export {
  COMMAND_GROUPS,
  COMMANDS,
  POINTER_GESTURES,
  commandActive,
  commandBlocker,
  commandEnabled,
  commandSpec,
  isFileCommand,
  isHotbarCommand,
  isShellCommand,
  reportBlockedCommand,
  PLAY_THROTTLE_STEP_LDU_PER_S,
  pickPlacement,
  shellModeCommand,
  type CommandGroup,
  type CommandId,
  type EditorActionId,
  type FileCommandId,
  type ShellCommandId,
  type ShowcaseCommandId,
} from "./commands/editor-commands.ts";
export {
  SHELL_MODES,
  enterShellMode,
  leavePlayForTool,
  shellModeForTool,
  shellModeOffered,
  shownShellMode,
  type ShellMode,
} from "./commands/shell-mode.ts";
export { PINNED_SLOTS, type Hotbar, type IHotbar } from "./commands/hotbar.ts";
export type {
  IInputController,
  InputShell,
  KeyPress,
  RunnableCommandId,
} from "./input/input-controller.ts";
export {
  LAYOUT_FOCUS,
  type ControlRole,
  type FocusOrigin,
  type KeyFocus,
} from "./input/key-focus.ts";
export { modelImportText, modelImportWarns, type INotices, type Notice } from "./edit/notices.ts";
export { numberedText } from "./edit/numbered-name.ts";
export { SMART_TRACK_DOES } from "./edit/smart-track-text.ts";
export type { IOutcomes, OutcomeSurface, ReportedOutcome } from "./outcomes/outcome-channel.ts";
export { reasonText } from "./outcomes/reason-text.ts";
export {
  hotbarView,
  itemCaption,
  type HotbarSlotView,
  type ItemCaption,
} from "./commands/hotbar-view.ts";
export { builderName } from "./outcomes/builder-name.ts";
export { TRACK_REASON } from "./edit/track-reasons.ts";
export {
  canvasKey,
  heldModelJoin,
  type CanvasCue,
  type CanvasKeyEntry,
} from "./commands/canvas-key.ts";
export { noFitText } from "./edit/track-drag.ts";
export {
  TOO_STEEP,
  libraryPieceEndText,
  lowClearanceText,
  tallyText,
  toolHints,
  type ToolHint,
  type ToolHintView,
  type ToolSpeech,
} from "./commands/tool-hints.ts";
export type { ItemResult, PaletteResult, PlacedResult } from "./commands/command-search.ts";
export type {
  CommandPaletteSnapshot,
  ICommandPaletteSearch,
} from "./commands/command-palette-search.ts";
export {
  altKeyName,
  chordKeys,
  chordText,
  keyPlatform,
  type KeyChord,
} from "./commands/key-chord.ts";
export { FOOTPRINT_FLOATS, boxInContext } from "./camera/editor-camera.ts";
export type { IScaleBar, ScaleBarView } from "./camera/scale-bar.ts";
export type { IPlanTrackHeights, TrackHeightKeyView } from "./edit/plan-track-heights.ts";
export { overviewOf, type OverviewView } from "./camera/overview.ts";
export { safeInsets, type ScreenRect } from "./camera/safe-insets.ts";
export type { CameraSnapshot, IEditorCamera, ScrollChoice } from "./camera/editor-camera.ts";
export type {
  TrackBlock,
  TrackDragView,
  TrackEndView,
  TrackGapView,
  TrackRouteView,
  LoopClosureView,
  TrackLoopsView,
} from "./edit/track-drawing.ts";
export {
  MM_PER_CM,
  cmText,
  heightText,
  latticeStudsText,
  sizeText,
  studsText,
  tableDepthText,
} from "./edit/size-labels.ts";
export type { ItemSize } from "./edit/size-labels.ts";
export type { ExtensionTurn, TrackChoiceView, TrackExtendView } from "./edit/track-extension.ts";
export { CATEGORY_LABEL, PALETTE_TABS, colorDisplayName } from "./catalog/palette-index.ts";
export type { PaletteColorChoice, PaletteEntry, PaletteTab } from "./catalog/palette-index.ts";
export type {
  IPaletteSearch,
  PaletteColors,
  PaletteRow,
  PaletteSearchSnapshot,
  PaletteSection,
  PaletteShelf,
  PaletteTrackCategories,
  HiddenThirdPartyMatches,
} from "./catalog/palette-search.ts";
export type { IPaletteDrag } from "./catalog/palette-drag.ts";
export type { IPalettePrefetch } from "./catalog/palette-prefetch.ts";
export type { Lever } from "./edit/track-pieces.ts";
export type {
  BillOfMaterials,
  BomFiles,
  BroughtTables,
  BomScope,
  IBomService,
  IBomSource,
  LeftOutLine,
  OwnVsBuyReport,
  PartNames,
  LeftOutOfFile,
  UnloadedLine,
} from "./bom/bom-service.ts";
export { UNCOUNTED_WHY_TEXT, colourLabel, partLabel } from "./bom/part-labels.ts";
export { broughtTableCount } from "./bom/brought-tables.ts";
export { memberSheetsHtml, type MemberSheet } from "./bom/member-sheet.ts";
export { SHOPPING_SECTION_LABEL } from "./bom/shopping-list.ts";
export type { ShoppingGroup, ShoppingList } from "./bom/shopping-list.ts";
export type { IOwnedParts, OwnedPartsView } from "./bom/owned-parts-service.ts";
export type {
  CatalogBom,
  StickerFold,
  OwnedParts,
  OwnBuyLine,
  PlacementRegion,
  UnknownOwnedPart,
  UnmappedLine,
} from "@brr/domain";
export type { IPaletteMemory } from "./catalog/palette-memory.ts";
export { catalogItemOf, catalogView } from "./catalog/catalog-listing.ts";
export type { CatalogKind } from "./catalog/catalog-listing.ts";
export type { CatalogRow } from "./catalog/catalog-results.ts";
export { libraryPartItem, UNSEATED_REASON } from "./catalog/library-part-placer.ts";
export type { LibraryPartHit, LibraryPartShelf } from "./catalog/library-part-index.ts";
export type { LibrarySearchView } from "./catalog/library-part-search.ts";
export type { ILibraryPartPlacer, LibraryPlacementView } from "./catalog/library-part-placer.ts";
export type { OmrModelView, OmrSetView } from "./catalog/omr-set-index.ts";
export type { OmrSetSearchView } from "./catalog/omr-set-search.ts";
export type { OmrSetFilter } from "./catalog/omr-set-index.ts";
export type { IOmrSetPlacer, OmrPlacementView } from "./catalog/omr-set-placer.ts";
export type { AssemblyPlacementView, IAssemblyPlacer } from "./catalog/assembly-placer.ts";
export type { SetAssemblyView } from "./catalog/set-assemblies.ts";
export type { IPaletteThumbnails, PaletteThumbnailsView } from "./catalog/palette-thumbnails.ts";
export type { IPalette } from "./catalog/palette.ts";
export type { IPanelLayout } from "./panels/panel-layout.ts";
