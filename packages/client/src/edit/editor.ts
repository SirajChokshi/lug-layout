import { COMPILER_WIRE } from "@brr/schema/compiler-wire";
import {
  BARE_TABLE,
  NO_OVERRIDES,
  type IPlacementSearch,
} from "../layout/layout-placement-search.ts";
import {
  decodePlanGlyph,
  type BundleColor,
  type BundleLod,
  type TrackPiece,
} from "@brr/schema/bundle";
import {
  layoutModuleError,
  type ILayoutModuleInstaller,
  type LayoutModuleStatus,
} from "../layout/layout-module-installer.ts";
import type { EnvelopeKernel } from "../layout/layout-envelope-kernel.ts";
import { LAYOUT_PENDING, isLayoutPending, type LayoutLink } from "../layout/layout-link.ts";
import {
  INHERIT_COLOR,
  LINK_PROGRESS,
  PART_BUNDLE_LOADER,
  PartBundleUnreachable,
  type ILinkProgress,
  type IPartBundleLoader,
  type ModelCells,
  type UnseatableConnectors,
  type PartAsset,
  type PartModelLattice,
  type PartShapeAsset,
} from "@brr/catalog";
import { RetryWait, retryDelayMs, watchSilence, type StartNotice } from "./bundle-reach.ts";
import { NO_MESHES, type MeshProgress } from "./mesh-progress.ts";
import {
  pointInRoom,
  regionHolds,
  BomCounter,
  WORLD_TRACK_FRAME,
  countPlacements,
  SLOT_LIVE,
  type ChunkView,
  ownerAt,
  groupAt,
  PlacedCounts,
  EditHistory,
  isStoredHistory,
  GroupTable,
  groupingChange,
  ungroupingChange,
  NO_ANCHOR,
  NO_ROW,
  NO_TARGET,
  SCREEN_REACH,
  PlanDelta,
  placementKeyText,
  RoadFit,
  RoadMeeting,
  UNNAMED_PARTNER,
  World,
  RoadSnaps,
  type RoadHeight,
  addShards,
  withoutUnresolved,
  shardPoses,
  ConsistLayout,
  consistPoseProblem,
  type AppliedEdit,
  type KernelModelAt,
  type AppliedGroupChange,
  type HistoryBinding,
  type HistoryNames,
  type StoredHistory,
  type ConsistHandle,
  type ConsistAnchor,
  type ConsistPose,
  type CoupledVehicle,
  type ConsistRef,
  modelEnd,
  type DocumentChange,
  type NoteBody,
  type ConsistRequest,
  consistMembers,
  consistOf,
  namedConsist,
  memberTurned,
  membersSwapped,
  turnedRound,
  NO_TRACK_CHANGE,
  tableNeeds,
  tableTypeSize,
  loopKey,
  type PieceBox,
  TILING_TILE_WORDS,
  MODEL_BOXES,
  ModelJobs,
  stageModelTable,
  stageModelVolumes,
  stageStudSolids,
  readModelJobs,
  type LduRect,
  type TilingCover,
  type LiftVerdict,
  type RepeatedModel,
  type PlacementTarget,
  type BomLine,
  type LayerTable,
  ASSEMBLY_ROOT,
  type RealElementsDescription,
  type ModelAssembly,
  NO_NODE,
  SOLID_BOX_FLOATS,
  NO_PARALLEL_TRAINS,
  type ParallelTrackGroup,
  type ParallelTrackOwner,
  type TrainBlock,
  IdTable,
  NO_ID,
  type TrainClearanceGap,
  type PartInstances,
  type TrackEndFinder,
  rulerSpan,
  type TrackEnd,
  type UnloadedPoint,
  BOX_MAX_X,
  BOX_MAX_Y,
  BOX_MAX_Z,
  BOX_MIN_X,
  BOX_MIN_Y,
  BOX_MIN_Z,
  CANDIDATE_JOINS,
  CANDIDATE_WORDS,
  NETWORK_SEAT_WORDS,
  NO_REFILL,
  RefillTiles,
  CandidatePoses,
  type BodyFacts,
  type ConnectorTable,
  type EditKind,
  type EditSummary,
  type EventChange,
  FrozenVolumes,
  GENDER_MALE,
  type GroupAction as GroupingAction,
  type GroupTableChange,
  type HistoryStep,
  labelsOf,
  placementBefore,
  placementChoice,
  type LatticePose,
  type LayerAction,
  type LayerChange,
  type LayerLocks,
  layOnLayer,
  MateReport,
  type ModelConnectors,
  NO_OBSTACLE,
  NO_SHAPE,
  type NoteChange,
  outlinesOverlap,
  type OverlapHit,
  type PartSink,
  type PartSolid,
  PartTally,
  type PlacementChoice,
  type PlacementContents,
  type PlacementHandle,
  type PlacementKey,
  type PlacementLabels,
  type PlacementPose,
  type PlacementRef,
  type PlacementRegion,
  type PlacementRequest,
  type PlacementWindow,
  type PlanChange,
  type PlanState,
  type PlateHeights,
  trackRuns,
  relabellingChange,
  type RoadEdgeSegment,
  type RoadJoinReport,
  type RoadPlacement,
  type RoadWorld,
  type RoadSurface,
  roadwayCells,
  type SnapMating,
  type SnapShapes,
  type TableCellCovered,
  type TableNeeds,
  type TaggedPose,
  type TrackChange,
  type TrackPieceAt,
  type TrackPieceRef,
  topOfEachTable,
  type TilingTops,
  type KernelConnectorModel,
} from "@brr/domain";
import {
  FOOTPRINT_SEGMENT_FLOATS,
  FootprintColumns,
  TRACK_FAMILY,
  VersionChanges,
} from "@brr/domain";
import type { LayoutVolumes } from "./plan-shapes.ts";
import {
  NO_RINGS,
  TRACK_OUTLINE_UNITS,
  VersionItems,
  writeRecordFootprints,
  writeWorldFootprints,
} from "./version-marks.ts";
import {
  BRICK_LDU,
  CHUNK_LDU,
  IDENTIFICATION_ACCEPTED_DEVIATION_LDU,
  PLATE_LDU,
  PLATE_SIXTEENTHS,
  SIXTEENTHS_PER_LDU,
  STUD_LDU,
  isLatticePose,
  isPlacementLdu,
  isWithinReachLdu,
  isPlacementPose,
  isStudLatticeLdu,
  offStudLatticeLdu,
  isRot90,
  rot90Cos,
  rot90Sin,
  composePose16,
  pose16Equals,
  zeta16FloorStuds,
  subtractZeta16,
  zeta16ToStuds,
  pose16,
  ZETA16_ZERO,
  ZETA16_COEFFICIENT_COUNT,
  ZETA16_ORDER as HEADINGS_PER_TURN,
  type Pose16,
  planeHypot,
  planeHypotInto,
  writeZeta16NumberStuds,
  writeZeta16Numbers,
  lduFromMm,
} from "@brr/math";
import {
  GHOST_PART_PLAIN,
  PLAN_SCENE_BACKEND,
  PROJECTION_FLOATS,
  RAY_FLOATS,
  RAY_NDC_FLOATS,
  RAY_NDC_X,
  RAY_NDC_Y,
  SCENE_BACKEND,
  type BackendInfo,
  type EdgeMarker,
  type ChunkTier,
  type GhostGlyphs,
  type GhostSprite,
  type GhostVerdict,
  type GuideSegment,
  type GraphicsApi,
  type ChunkInstances,
  type IPlanSceneBackend,
  type LdrawColor,
  type LookSettings,
  type ISceneBackend,
  type WorldBox,
} from "@brr/render";
import { issueText, type Decoded, type Issue } from "@brr/schema/decode";
import type { PlanMissingPieces } from "@brr/schema/plan";
import {
  CORE_REASON,
  CORE_REMEDY,
  PLACEMENT_SUBJECT,
  reasonFor,
  reasonOfError,
  settleOutcome,
  type Change,
  type Outcome,
  type Reason,
  type Subject,
} from "@brr/schema/outcome";
import type {
  AuthoredPlacement,
  BlueBrickLayout,
  BlueBrickPartTarget,
  BlueBrickNotes,
  ImportReport,
  LayoutFrameMember,
  LayoutFramePiece,
  LayoutFrames,
  LayoutPart,
  PartReach,
  StudioReport,
} from "@brr/import";
import type { BlueBrickBrickRef } from "@brr/schema/bluebrick";
import type {
  ContributorRecordV2,
  EventRecordV2,
  NoteRecordV2,
  WorldVersionEntry,
} from "@brr/schema/world";
import { libraryPartBytes } from "../catalog/library-part-file.ts";
import {
  blueBrickLayers,
  blueBrickReport,
  blueBrickTooFar,
  brickKey,
  blueBrickLeftOutPieces,
  framedPlan,
  relayeredNotes,
  type BlueBrickLeftOut,
  type BlueBrickOmission,
} from "./bluebrick-import.ts";
import {
  BASE_LAYER_ID,
  LABEL_MAX_LENGTH,
  canonicalJson,
  decodeTrackPosition,
  importRef,
  importedSha256,
  pieceOfRef,
  referencedImports,
  setCopyRef,
  WHOLE_FILE_PIECE,
  worldShards,
  worldTrack,
  type PieceOfFile,
  type PieceSpec,
  type ConsistPieceV1,
  type ConsistRecordV1,
  type GroupRecordV2,
  type ImportedFile,
  type KitLibrary,
  type LayerRecordV2,
  type LeftOutPieceV2,
  type StationRecordV1,
  type StationRouteV1,
  type PlacementRecordV2,
  type TrackRecordV2,
  type WorldShardV2,
} from "@brr/schema/world";
import { contentSha256, type LibraryImport } from "@brr/storage";
import { inject, injectable } from "inversify";
import {
  groupedLeftOut,
  lsynthInputs,
  notDrawnItems,
  type BroughtModel,
  type BroughtTables,
  type LeftOutLine,
  type UnloadedLine,
  type BomInput,
  type BomScope,
  type IBomSource,
  type ItemParts,
  type PlacedParts,
  type PartNames,
} from "../bom/bom-service.ts";
import { importGapItems } from "../bom/import-gaps.ts";
import { tablesBroughtBy } from "../bom/brought-tables.ts";
import { builderOf } from "../bom/builders.ts";
import { ListRevision } from "../bom/list-revision.ts";
import { groupOwnership } from "./group-owners.ts";
import { ShoppingListBuilder, type ShoppingList } from "../bom/shopping-list.ts";
import { colorNamer } from "../catalog/palette-index.ts";
import { HeldPlanCheck } from "./held-plan-check.ts";
import { CrossingChecker } from "./crossing-check.ts";
import { runJudge } from "./run-frame-judge.ts";
import { upperPartsInput, type UpperPartsModel } from "./upper-parts-input.ts";
import { NO_HELD_PLAN_HINTS, type HeldPlanHint } from "./held-plan-hint.ts";
import type { IPlanSheetSource, PlanSheetShapes } from "../plan/plan-sheet-service.ts";
import { inheritedColorOf, recoloredGlyph, type FileColored } from "../scene/file-colors.ts";
import { dumpPlacements, type PlacementDump } from "../scene/placements.ts";
import { EDITOR_LOD } from "../startup-shell.ts";
import { ldrawColorOf, type ModelCredit } from "../scene/viewer-scene.ts";
import {
  glyphColourCells,
  posedColourPatches,
  type GlyphColourCells,
} from "../sheets/glyph-colours.ts";
import type { IEventDetails } from "../event/event-details.ts";
import {
  CONNECTOR_SNAP,
  CONNECTOR_TABLES,
  EDITOR_FRAME_LOOP,
  EVENT_DETAILS,
  PLACEABLE_CATALOG,
  LAYOUT_ENVELOPES,
  LAYOUT_LINK,
  LAYOUT_MODULE,
  LAYOUT_ROADS,
  MODEL_TABLES,
  TRACK_END_FINDER,
  PLACEMENT_SEARCH,
  RAIL_YARD,
  TALLEST_TRAIN,
  TRACK_PIERS,
  HOLE_PINS,
  SNAP_MATING,
  SNAP_SHAPES,
  TRACK_EDIT_SESSION,
  TRACK_PATH_SELECTION,
  TRACK_WORLD,
  WORLD_SESSION,
} from "../tokens.ts";
import { NOTHING_REBUILT, type ITrackWorld } from "./track-world.ts";
import type { IModelTables } from "../layout/model-tables.ts";
import type { SeatedRamp, SuggestedCrossing } from "./crossing-ramps.ts";
import { libraryPartFile } from "../catalog/library-part-placer.ts";
import { assemblyTitle } from "../catalog/set-assemblies.ts";
import type { ITrackPathSelection, TrackPathScope } from "./track-path-selection.ts";
import {
  trackToolId,
  TRACK_BLUEPRINT_PREFIX,
  TRACK_PIECE_PREFIX,
  type ExtensionAttempt,
  type ITrackEditSession,
  type SwitchAttempt,
  type SwitchThrowRequest,
  type TrackEditView,
  type TrackLayRequest,
  type TrackClickRefusal,
} from "./track-edit-session.ts";
import type { ITrackPiers, PierPiece, PierRequest } from "./track-piers.ts";
import { PierGround } from "./pier-ground.ts";
import type { CarriedModel, HolePair, IHolePins, PinPlacement } from "./hole-pins.ts";
import type { ITallestTrain } from "../trains/tallest-train.ts";
import type { TrackSupport } from "./track-support.ts";
import type {
  EditorStats,
  FrameLoopView,
  FrameTimes,
  IEditorFrameLoop,
} from "./editor-frame-loop.ts";
import type {
  IConnectorTables,
  PartWithoutConnectorRecord,
  PlaceableConnectorTables,
} from "../connect/connector-tables.ts";
import {
  type CatalogItemView,
  type CheckedStuds,
  type IPlaceableCatalog,
  type RealSetUnread,
  type SkippedCatalogModel,
} from "../catalog/placeable-catalog.ts";
import { pinnedSourceBytes, type SourceRefusal } from "../catalog/pinned-source.ts";
import type { HeldTrackPose } from "../connect/held-track-turn.ts";
import {
  heldOpenEnds,
  latticeFrame,
  latticeFrameHeading,
  onStudLattice,
  type ModelTrackEnds,
} from "../connect/model-track-ends.ts";
import {
  HeldConnectors,
  writeCandidateLatticePose,
  type ConnectorAim,
  type IConnectorSnap,
  type LatticeSpot,
} from "../connect/connector-snap.ts";
import {
  FRAME_OFFSET_INTS,
  FrameSnap,
  addFrameOffsets,
  restFrameOffset,
  sightRay,
  sightThrough,
  type LinedConnectors,
  type SeatSight,
} from "../connect/frame-snap.ts";
import {
  FrameVariants,
  type FrameRefusal,
  type FrameVariantLookup,
  type FrameVariantOutcome,
} from "./frame-variants.ts";
import { TurnedFrames } from "./turned-frames.ts";
import {
  SEAT_POSE,
  SEAT_SHIFT,
  SEAT_WRAPPER_SHIFT,
  SEAT_WRAPPED,
  SETTLE_FOLDED,
  SETTLE_MOVED,
  SETTLE_POSE,
  SLANTED_JOINT_FLOATS,
  SLANTED_PART_FLOATS,
  SEAT_TURN,
  SlantedSeatQuery,
  type SlantedEngine,
  rawHasSlanted,
  rawSlanted,
} from "../layout/kernel-slanted.ts";
import { HeldSides } from "./held-sides.ts";
import { withStreetMarks } from "./held-streets.ts";
import { HeldSeam } from "./held-seam.ts";
import { pieceInVariant } from "./piece-variant.ts";
import { HeldStreetFacing, type StreetFacing } from "./street-facing.ts";
import type { FrameSource } from "./frame-variant.ts";
import type { FrameTurn } from "./turned-frame-file.ts";
import { derivedOmrSource, withOmrSource } from "../catalog/recorded-corrections.ts";
import {
  NO_BRIDGES,
  type HoverBridgeCount,
  fittedBridges,
  type HitPiece,
  type HoverRefusalHit,
  type LeftJoinView,
  type HoverMateCount,
  type PlacedModelView,
  type PlacementHover,
  type SeamShortfall,
  type PlacementMode,
  type TrackMissed,
  type TrackMixed,
} from "./placement-hover.ts";
import { addLeftJoints, JointsByPartner, PartnerCounts } from "../placement/left-joins.ts";
import { ComponentSupport } from "./component-support.ts";
import { ReusedBoxes } from "./reused-boxes.ts";
import { effectivePlacementMode } from "./placement-mode.ts";
import { SEAT_POSE_X, SEAT_POSE_Z, SEAT_X, SEAT_Z } from "./model-track-frame.ts";
import {
  hitReason,
  liftStrandsReason,
  mateCounts,
  withSlantedMates,
  type SeatModels,
  type Unsupported,
} from "./placement-hover-view.ts";
import { RAIL_REASON, RAIL_REMEDY } from "../trains/rail-reasons.ts";
import { ROAD_REASON } from "./road-reasons.ts";
import { reasonLine, reasonText } from "../outcomes/reason-text.ts";
import { builderName } from "../outcomes/builder-name.ts";
import { isLoosePart, type PartCount } from "../outcomes/count-nouns.ts";
import { tallyText } from "../commands/tool-hints.ts";
import type { LayerReason } from "../layers/layer-service.ts";
import {
  colourSubject,
  layerSubject,
  layoutPieceSubject,
  ledBy,
  memberSubject,
  sameReason,
  modelSubject,
  oldPartSubject,
  partSubject,
  trackPieceSubject,
  trainSubject,
} from "../outcomes/reason-subjects.ts";
import {
  ghostSettles,
  ghostVerdict,
  sameVerdict,
  selectionJoins,
  type PickCue,
  type SelectionJoinsView,
} from "./placement-feedback.ts";
import { heldTrackVerdict } from "./track-ghost-verdict.ts";
import { TRACK_REASON } from "./track-reasons.ts";
import { MemberRanking } from "./member-ranking.ts";
import {
  CLASH_RANK,
  NO_CLASH_PART,
  NO_SKIP,
  PartClash,
  PosedPlaceable,
  clashOut,
} from "../trains/part-clash.ts";
import {
  ClearanceEnvelopes,
  type EnvelopeState,
  type TrainClearance,
} from "../trains/clearance-envelopes.ts";
import {
  END_PICK_FLOOR_LDU,
  NO_SEAT_PIECES,
  thirdPartyRefusal,
  type LatticeStudSet,
  type RaisedPiece,
  type HeldMeets,
  type SeatPiece,
  type SolidRects,
  type StudTakeProbe,
  type SupportAfter,
  type CarriedRails,
  type MixedRailPiece,
  type PlanPieceSource,
  type TrackRoom,
  type TrackBlock,
  type TrackDrawing,
  type TrackFitMiss,
  type TrackPieceHit,
  type TrackRouteView,
} from "./track-drawing.ts";
import type { RailMismatch } from "./track-drag.ts";
import { takesStudAt } from "./track-studs.ts";
import { TrackBridges } from "./track-bridges.ts";
import { PlanReach } from "./plan-reach.ts";
import { MovedTrackEnds } from "./moved-track-ends.ts";
import type { ExtensionTurn } from "./track-extension.ts";
import { BOX_FLOATS, type LocalBox } from "./local-box.ts";
import {
  NO_MODELS,
  ON_TOP_FACE,
  PlacedChunks,
  posedBox,
  posedBoxInto,
  writePosedWorldBox,
  type MutableWorldBox,
  posedStudAt,
  writePosedPartBoxes,
  NO_PART_HIT,
  topBoxesOf,
  type CarriedTrackSource,
  type PlacedModel,
  type RebuildReport,
  type StudTotals,
  type LevelHold,
  type ViewUpdate,
} from "./placed-chunks.ts";
import { crossingRampPreview, rampPreviewTicks } from "./crossing-ramp-preview.ts";
import { HeldSupport, LiftedModels } from "./lift-scratch.ts";
import {
  childKey,
  keptChildren,
  modelKey,
  pieceKey,
  trainKey,
  vehicleKey,
  withActivePlan,
} from "./kept-selection.ts";
import {
  authoredAt,
  heightApartReason,
  leftOutRecord,
  seatApartReason,
  unseatedReason,
  type LeftOutAt,
} from "./layout-reasons.ts";
import { contentAt, frameOf, keptPhase, wrappersWanted } from "./layout-members.ts";
import {
  NO_OFF_LATTICE_PARTS,
  offLatticeParts,
  type ImportedReferences,
  type OffLatticePart,
} from "./off-lattice-parts.ts";

import { ConnectorSites } from "./connector-sites.ts";
import { restPlaneLdu, type Placeable, type RestTie } from "./placeable.ts";
import { EMPTY_COLUMN } from "@brr/catalog";
import {
  PlacementQuery,
  type Connected,
  type GroupVerdict,
  type KeptJoints,
  type LiftOffer,
  type ModelInsertion,
  type MovedGroup,
  type PlacementHost,
  type QueryFrameOutcome,
  type TrackJoinCount,
} from "../placement/placement-query.ts";
import { BetweenFrames } from "./between-frames.ts";
import {
  CursorPick,
  HELD_TURN_ONLY,
  PRECISE_RADIUS,
  RESTS_ON_TABLE_Y_PLATES,
  cellsWithin,
  platesWithin,
} from "./cursor-pick.ts";
import { CarriedAlongFinder, NOTHING_CARRIED, type CarriedAlong } from "./carried-along.ts";
import {
  PlanFacts,
  type PlanTrackFacts,
  type SearchedModels,
  type TrackOverlap,
} from "./plan-facts.ts";
import { RealElementsCheck, type RealElementsView } from "./real-elements-check.ts";
import {
  describeRealElements,
  PlaceableElementCounts,
  type ElementCounts,
} from "../plan/real-elements-text.ts";
import { catalogPartTitle, partName, partTitles } from "../bom/part-labels.ts";
import {
  OBSTACLE_RECT_FLOATS,
  REACHES,
  obstaclesOver,
  seatsPending,
  withVacated,
  type SupportModel,
  type TrackPartsOf,
} from "./track-obstacles.ts";
import {
  ANY_TURN,
  HELD_TURN,
  RoadIndex,
  LiftVerdicts,
  NO_ROAD_SURFACE,
  type PlacedRoads,
  type ProbedRoad,
} from "../layout/road-index.ts";
import { readsAlike, type ShownRoadReadout } from "./road-readout.ts";
import { roadsMeet } from "../commands/canvas-key.ts";
import { LiveRoads, roadPlacementOf } from "./live-roads.ts";
import { quarterTurned, shortestTurns, type TurnDirection } from "./turn.ts";
import {
  QUAD_FLOATS,
  footprintInside,
  footprintTouches,
  latticeCentre,
  nearestStud,
  nearestStudAt,
  pieceTranslated,
  pieceTurnedAbout,
  pointTurnedAbout,
  relativePose,
  liftedBy,
  translated,
  turnedAbout,
  unionBox,
  type LatticePoint,
} from "./group-transform.ts";
import { ghostMember, groupGhost, type GhostMember } from "./group-ghost.ts";
import {
  assemblyBox,
  assemblyLabel,
  assemblyView,
  pastBase,
  pieceBox,
  pieceSubmodel,
  standsApart,
} from "./assembly-labels.ts";
import {
  Selection,
  boxesOf,
  sameMember,
  tallyOf,
  type ChildSelectionView,
  type ModelSelectionView,
  type SelectionGrouping,
  type SelectionLabelPatch,
  type SelectionLabels,
  type SelectionMember,
  type SelectionLayer,
  type SelectionTally,
  type SelectionView,
  type SelectionViews,
  type TrackSelectionView,
  type TrainSelectionView,
  type VehicleSelectionView,
} from "./selection.ts";
import type { KeyboardStep, LatticeCell } from "../input/keyboard-aim.ts";
import {
  ANY_SELECTION,
  beyondCut,
  cutSideOf,
  filterTakes,
  type BoxRule,
  type CutSide,
  type SelectionFilter,
} from "./selection-filter.ts";
import {
  ANNOTATION_SERVICE,
  BUILDER_COLOURS,
  CONTRIBUTOR_ROSTER,
  EDITOR_CAMERA,
  LAYER_SERVICE,
  NOTE_EDIT_SESSION,
  OUTCOMES,
  PLAN_SERVICE,
  PLAN_TRACK_HEIGHTS,
  TABLE_GROUND,
  VIEW_PREFERENCES_STORE,
} from "../tokens.ts";
import { PLACE_MORE, REDO, UNDO } from "../outcomes/actions.ts";
import {
  importAction,
  importOutcome,
  importSkips,
  NO_SKIPS,
  unreadConnectorParts,
  withReason,
  type ImportedFileResult,
  type ImportSkips,
} from "../outcomes/import-outcome.ts";
import {
  editAction,
  editChanges,
  layoutChanges,
  placementSubject,
  placementSubjectId,
  type EditSubjectNames,
} from "../outcomes/edit-outcome.ts";
import { planEditOutcome, type PlanBox } from "../outcomes/plan-outcome.ts";
import {
  reportRefused,
  reportUnchanged,
  type IOutcomes,
  type ReportedOutcome,
} from "../outcomes/outcome-channel.ts";
import { CHANGE, REASON, REMEDY, SUBJECT, type ReasonCode } from "../outcomes/outcome-codes.ts";
import { actionLabel, type OutcomeAction } from "../outcomes/outcome-text.ts";
import type { IViewPreferencesStore } from "../view/view-preferences.ts";
import type { ILayerService } from "../layers/layer-service.ts";
import type { IPlanTrackHeights, PlanLevelView } from "./plan-track-heights.ts";
import type { IBuilderColours } from "../contributors/builder-colours.ts";
import type { IContributorRoster } from "../contributors/contributor-roster.ts";
import { BuilderPaint } from "../contributors/builder-paint.ts";
import type { SheetNote } from "../plan/plan-sheet.ts";
import { GroupSelection } from "./group-selection.ts";
import {
  DEFAULT_DISPLAY,
  type DisplayStyle,
  type GroundView,
  type ITableGround,
} from "../ground/table-ground.ts";
import type { IAnnotationService } from "../notes/annotation-service.ts";
import type { INoteEditSession, NoteEditView, NoteToolView } from "../notes/note-edit-session.ts";
import { bottomLayerFirst } from "../notes/note-order.ts";
import {
  noteToolOf,
  type NoteModelView,
  type NotePointer,
  type NoteToolKind,
} from "../notes/note-tool.ts";
import { planLayerAdded } from "../plan/plan-document.ts";
import {
  NO_MARK_MOVES,
  type IPlanService,
  type MarkMoves,
  type PlanLayers,
} from "../plan/plan-service.ts";
import { guideGridAround, placementsBox } from "../plan/placements-box.ts";
import {
  appendTrackChange,
  appendViewUpdate,
  writeFullRebuild,
  writeModelUpdates,
} from "../plan/plan-producer.ts";
import type { IEditorCamera, ViewMode } from "../camera/editor-camera.ts";
import type { PlayModel } from "../play/play-models.ts";
import {
  FOOTPRINT_OUTLINE_FLOATS,
  type BehindHead,
  type CoupledEnd,
  type FootprintOut,
  type IRailYard,
  type SeatMove,
  type RailAim,
  type RailPick,
  type RailSeat,
  type TrainMember,
  type VehicleFootprint,
} from "../trains/rail-yard.ts";
import { laidPieceRecord, laidPieceRef } from "../trains/rail-track.ts";
import { carriedTrains, type CarryingModel } from "../trains/carried-trains.ts";
import { consistLabel, trainLabel } from "../catalog/model-label.ts";
import { colorDisplayName } from "../catalog/palette-index.ts";
import { connectionFailed, errorText } from "./error-text.ts";
import { idleTime } from "./idle-time.ts";
import { exportFileStem, exportOwnerName } from "./export-file-name.ts";
import { layoutLdrawInput, snapshotLayoutLdrawSource } from "./layout-ldraw.ts";
import { sizedBoxLabel, turnedSize, type LabelView } from "./size-labels.ts";
import { MeasureTool, rulerText } from "./measure-tool.ts";
import { catalogItemOf } from "../catalog/catalog-listing.ts";
import {
  frameOffsetSixteenths,
  frameSourceTag,
  moduleUpdatedBy,
  sameAsFile,
  sameBuildAs,
  sameEarlierModule,
  type ModuleMatch,
  type ModuleUpdate,
} from "./module-update.ts";
import { firstNumberedName, numberedText, type NumberedName } from "./numbered-name.ts";
import { studsAt } from "./stud-text.ts";
import { TableTool, type ArmedTable, type TableMove, type TablePress } from "./table-tool.ts";
import {
  FillTool,
  type FillTileState,
  DEFAULT_FILL_GRID_STUDS,
  MAX_FILL_TILES,
  OWN_SIZE_FILL_STUDS,
  nextFillGrid,
  type FillAnchor,
  type FillView,
} from "./fill-tool.ts";
import type {
  ExportedWorld,
  CarriedMemberFile,
  CarriedShards,
  HeldMemberFile,
  LdrawExportOutcome,
  UnloadedItems,
  IEditedWorld,
  WorldLoadReport,
  IWorldFiles,
  IWorldSession,
  KitContents,
  MemberLabels,
  MemberRecords,
  ModelImportCredit,
  WorldImportCredit,
  ModelFileInput,
  ModelFileOutcome,
  ModelImportNotice,
  PlanContents,
  PlanOpening,
  ReportedWorldExport,
  StoredContents,
  StoredPlan,
  VersionComparison,
  WorldContents,
  WorldSessionView,
} from "./world-session.ts";
import {
  IMPORT_LABEL_DIGITS,
  modelImportFailureSentence,
  readOnlyReason,
  worldReadOnly,
} from "./world-session.ts";
import { ImportCancelled } from "../import/import-cancelled.ts";
import { ImporterUnloaded } from "../import/importer-unloaded.ts";
import {
  BLUEBRICK_MAP_FILE,
  chosenFileKind,
  withFolderModels,
  type ChosenFile,
  type ImportedFiles,
} from "./chosen-files.ts";
import { withPartFiles } from "./part-files.ts";
import {
  rollingDiagnosticsPanel,
  type RollingDiagnosticsPanel,
} from "../inspect/rolling-diagnostics.ts";

export type { TurnDirection } from "./turn.ts";
export {
  ANY_SELECTION,
  type BoxRule,
  type SelectKinds,
  type SelectShape,
  type SelectionFilter,
} from "./selection-filter.ts";
export type {
  AssemblyChildView,
  AssemblyStepView,
  AssemblyView,
  ChildSelectionView,
  ModelSelectionView,
  SelectionItemView,
  SelectionLabelPatch,
  SelectionLabels,
  SelectionLayer,
  SelectionTally,
  SelectionView,
  TrackSelectionView,
  TrainSelectionView,
  VehicleSelectionView,
} from "./selection.ts";
import {
  ImportFileTally,
  type ImportProgress,
  type ImportProgressWatcher,
} from "../catalog/import-progress-relay.ts";
type CatalogErrorSource =
  | "track-support"
  | "clearance"
  | "piers"
  | "item"
  | "pins"
  | "held-parts"
  | "parts-list"
  | "credits";

export type EditorStatus = "loading" | "ready" | "stopped" | "error";
export type EditAction = EditKind;

const JOINING_EDITS: ReadonlySet<EditKind> = new Set<EditKind>([
  "place",
  "fill",
  "replace",
  "rotate",
  "move",
  "lay-track",
]);

interface JoinsBefore {
  readonly model: boolean;
  readonly track: number;
  readonly road: number;
}

function consistSeats(edit: AppliedEdit): boolean {
  let before = 0;
  let after = 0;
  let trainsBefore = 0;
  let trainsAfter = 0;
  for (const change of edit.consists) {
    if (change.ridesAlong) continue;
    if (change.from) {
      before += consistMembers(change.from).length;
      trainsBefore += 1;
    }
    if (change.to) {
      after += consistMembers(change.to).length;
      trainsAfter += 1;
    }
  }
  return after > before || (after === before && trainsAfter > 0 && trainsAfter < trainsBefore);
}
export type EditorMode = "place" | "select" | "track" | "measure" | "table" | NoteToolKind;

export interface LatencySample {
  readonly step: HistoryStep;
  readonly action: EditAction;
  readonly item: string;
  readonly rot: number;
  readonly x: number;
  readonly z: number;
  readonly ms: number;
  readonly rebuildMs: number;
  readonly queueMs: number;
  readonly submitMs: number;
  readonly gpuWaitMs: number;
  readonly rebuiltChunks: number;
  readonly rebuiltInstances: number;
  readonly rebuiltStuds: number;
}

export type SelectDragKind = "box" | "move";

export type GestureView =
  | ({ readonly kind: "box"; readonly rule: BoxRule } & SelectionTally)
  | ({
      readonly kind: "move" | "paste";
      readonly dx: number;
      readonly dz: number;
      readonly refusal: string | null;
      readonly cause: Reason | null;
      readonly opensJoins: number;
      readonly riders?: number;
      readonly trackJoins: number;
      readonly mixedRails: RailMismatch | null;
      readonly placement: PlacementHover | null;
      readonly heldByOwnTrack?: boolean;
      readonly leaves: ReadonlyArray<LeftJoinView>;
      readonly plan: ReadonlyArray<HeldPlanHint>;
    } & SelectionTally)
  | ({
      readonly kind: "train";
      readonly onRails: boolean;
      readonly refusal: string | null;
      readonly couples: { readonly end: CoupledEnd; readonly train: string } | null;
    } & SelectionTally);

export interface PlacedCopy {
  readonly item: string;
  readonly name: string | null;
  readonly key: PlacementKey;
  readonly x: number;
  readonly z: number;
}

export interface NamedGroup {
  readonly id: number;
  readonly name: string;
  readonly pieces: number;
  readonly key: PlacementKey;
}

export interface ItemUse {
  readonly item: string;
  readonly serial: number;
}

export interface ItemSwap {
  readonly from: ReadonlyArray<string>;
  readonly to: string;
}

export interface RailTrainView {
  readonly slot: number;
  readonly renamable: boolean;
  readonly item: string;
  readonly label: string;
  readonly named: boolean;
  readonly onRails: boolean;
  readonly models: number;
}

export interface HistoryView {
  readonly undo: EditAction | null;
  readonly redo: EditAction | null;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
  readonly undoTitle: string | null;
  readonly redoTitle: string | null;
  readonly undoDepth: number;
  readonly redoDepth: number;
}

export interface RoadIssueView {
  readonly status: "open" | "mismatch";
  readonly item: string;
  readonly side: RoadEdgeSegment["side"];
  readonly line: number;
  readonly from: number;
  readonly to: number;
  readonly topLdu: number;
  readonly cells: number;
  readonly frame: WorldBox;
}

export interface RoadJoinView {
  readonly checkMs: number;
  readonly placements: number;
  readonly joinedCells: number;
  readonly openCells: number;
  readonly flushCells: number;
  readonly mismatchedCells: number;
  readonly overlaps: number;
  readonly issues: ReadonlyArray<RoadIssueView>;
  readonly toLookAt: ReadonlyArray<RoadIssueView>;
}

export type RoadSnapState = "snapped" | "free" | "mismatched" | "refused";

export interface RoadPartnerView {
  readonly item: string | null;
  readonly continues: number;
  readonly level: number;
  readonly mismatched: number;
  readonly ends: number;
  readonly stepped: number;
  readonly stepPlates: number | null;
}

export interface RoadSnapView {
  readonly state: RoadSnapState;
  readonly metCells: number;
  readonly joinedCells: number;
  readonly joinedRoadCells: number;
  readonly mismatchedCells: number;
  readonly overlappingCells: number;
  readonly partners: ReadonlyArray<RoadPartnerView>;
}

export interface RefusedClick {
  readonly item: string;
  readonly x: number;
  readonly z: number;
  readonly rot: number;
  readonly mismatchedCells: number;
  readonly overlappingCells: number;
  readonly reason: string;
  readonly cause: Reason | null;
  readonly overlapped?: PlacedModelView;
}

export interface TableFillPlate {
  readonly item: string;
  readonly label: string;
  readonly onTable: boolean;
}

interface LibraryBaseplate {
  readonly refId: number;
  readonly ref: string;
  readonly wide: number;
  readonly deep: number;
  readonly color: number | null;
}

type TableRect = {
  readonly minX: number;
  readonly minZ: number;
  readonly maxX: number;
  readonly maxZ: number;
};

const FILL_TURNS: ReadonlyArray<0 | 1> = [0, 1];

function coveredStuds(
  plate: LibraryBaseplate,
  tables: ReadonlyArray<TableRect>,
  rot: 0 | 1,
): number {
  const pitchWide = rot === 0 ? plate.wide : plate.deep;
  const pitchDeep = rot === 0 ? plate.deep : plate.wide;
  let covered = 0;
  for (const table of tables) {
    const wide = Math.floor((table.maxX - table.minX) / STUD_LDU);
    const deep = Math.floor((table.maxZ - table.minZ) / STUD_LDU);
    covered +=
      Math.floor(wide / pitchWide) * Math.floor(deep / pitchDeep) * plate.wide * plate.deep;
  }
  return covered;
}

function bestLibraryBaseplate(
  plates: ReadonlyArray<LibraryBaseplate>,
  tables: ReadonlyArray<TableRect>,
): TableFillChoice | null {
  const offered = new Map<number, number>();
  for (const plate of plates) {
    if (plate.color !== null) offered.set(plate.color, (offered.get(plate.color) ?? 0) + 1);
  }
  let common: number | null = null;
  for (const [color, count] of offered) {
    if (common === null || count > (offered.get(common) ?? 0)) common = color;
  }
  let best: LibraryBaseplate | null = null;
  let bestTurn: 0 | 1 = 0;
  let bestCover = -1;
  for (const plate of plates) {
    if (plate.wide <= 0 || plate.deep <= 0) continue;
    for (const turn of FILL_TURNS) {
      const cover = coveredStuds(plate, tables, turn);
      const larger = best !== null && plate.wide * plate.deep > best.wide * best.deep;
      if (cover > bestCover || (cover === bestCover && larger)) {
        best = plate;
        bestTurn = turn;
        bestCover = cover;
      }
    }
  }
  if (best === null) return null;
  const chosen = best;
  const inCommon = plates.find((plate) => plate.ref === chosen.ref && plate.color === common);
  return { refId: (inCommon ?? chosen).refId, rot: bestTurn, onTable: false };
}

interface TableFillChoice {
  readonly refId: number;
  readonly rot: number;
  readonly onTable: boolean;
}

export interface FillResult {
  readonly item: string;
  readonly placed: number;
  readonly refused: number;
  readonly alreadyThere: number;
  readonly reason: string | null;
  readonly leftovers?: FillLeftovers;
}

const QUARTER_TURN_COUNT = 4;

interface TilingPlate {
  readonly refId: number;
  readonly placeable: Placeable;
  readonly rot: number;
  readonly wide: number;
  readonly deep: number;
  readonly offsetX: number;
  readonly offsetZ: number;
  readonly preference: number;
}

function isGroundPlate(placeable: Placeable): boolean {
  const { cells } = placeable;
  if (placeable.road !== null || placeable.cells.heightPlates > THINNEST_PLATES) return false;
  if (placeable.parts.count !== 1 || cells.width < 1 || cells.depth < 1) return false;
  return cells.footprintCells === cells.width * cells.depth;
}

function tilingPlate(
  refId: number,
  placeable: Placeable,
  rot: number,
  preference: number,
): TilingPlate {
  const { cellX0, cellZ0, width, depth } = placeable.cells;
  const turned = posedBox(
    {
      min: [cellX0 * STUD_LDU, 0, cellZ0 * STUD_LDU],
      max: [(cellX0 + width) * STUD_LDU, 0, (cellZ0 + depth) * STUD_LDU],
    },
    0,
    0,
    0,
    rot,
  );
  return {
    refId,
    placeable,
    rot,
    wide: Math.round((turned.maxX - turned.minX) / STUD_LDU),
    deep: Math.round((turned.maxZ - turned.minZ) / STUD_LDU),
    offsetX: -turned.minX + 0,
    offsetZ: -turned.minZ + 0,
    preference,
  };
}

export interface FillLeftovers {
  readonly held: number;
  readonly other: number;
  readonly bareStuds: number;
}

export interface QueuedPlacement {
  readonly item: string;
  readonly x: number;
  readonly z: number;
  readonly rot: number;
}

interface LedMemberCause {
  readonly cause: Reason;
  readonly member: string;
  readonly told: Reason;
}

interface AwaitedHandSwap {
  readonly members: ReadonlyArray<SelectionMember>;
  readonly eventTimeMs: number;
}

interface QueuedClick extends Omit<QueuedPlacement, "item"> {
  item: string;
  readonly waitsOnLayout: boolean;
  readonly waitsOnTurns?: boolean;
  readonly mode: PlacementMode;
  readonly ray: Float64Array;
  readonly hitX: number;
  readonly hitZ: number;
  readonly reachLdu: number;
  readonly eventTimeMs: number;
}

type FarTierStatus = "loading" | "ready" | "unavailable";

type LiftSupport = SupportModel & Pick<PlacedModel, "seatsStudAt">;

interface RampDump {
  readonly part: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rot: number;
  readonly studMates: number;
}

interface CrossingDump {
  readonly tracks: ReadonlyArray<number>;
  readonly roads: ReadonlyArray<number>;
  readonly roadwayCells: number;
  readonly ramps: ReadonlyArray<RampDump>;
}

export interface CouplingView {
  readonly end: CoupledEnd;
  readonly train: string;
}

export interface HoverView {
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly refusal: string | null;
  readonly cause: Reason | null;
  readonly waiting: string | null;
  readonly onRails: boolean;
  readonly couples: CouplingView | null;
  readonly placement: PlacementHover | null;
  readonly plan: ReadonlyArray<HeldPlanHint>;
  readonly streetFacing: StreetFacing | null;
  readonly turnOnR: boolean;
  readonly pastStage: boolean;
  readonly trackRoom: TrackRoom | null;
}

export interface PlaceableCoverView {
  readonly id: string;
  readonly studsDrawnPerPlacement: number;
  readonly studsPending: boolean;
  readonly studsCulledAtBake: number | null;
  readonly footprintCells: number;
  readonly flatCells: number;
  readonly heightPlates: number;
}

export type ModelImportStatus =
  | "importing"
  | "checking"
  | "placeable"
  | "check-failed"
  | "refused"
  | "held"
  | "opened";

export interface NotRunningModelView {
  readonly item: string;
  readonly label: string;
  readonly reason: string;
  readonly placed: number;
  readonly runs?: boolean;
}

export interface ModuleUpdateView {
  readonly item: string;
  readonly file: string;
  readonly earlier: ReadonlyArray<string>;
  readonly declined: ReadonlyArray<string>;
  readonly earlierCredit: ModelCredit;
  readonly earlierName: string;
  readonly earlierAuthor: string;
  readonly match: ModuleMatch;
  readonly copies: number;
  readonly dismissed: boolean;
  readonly replaced: ReplacedCopiesView | null;
}

export interface KeptCopyView {
  readonly label: string;
  readonly x: number;
  readonly z: number;
  readonly reason: string;
}

export interface ReplacedCopiesView {
  readonly name: string;
  readonly replaced: number;
  readonly kept: ReadonlyArray<KeptCopyView>;
}

export interface ModelImportView {
  readonly file: string;
  readonly status: ModelImportStatus;
  readonly progress?: ImportProgress;
  readonly item: string | null;
  readonly reason: string | null;
  readonly report: ImportReport | null;
  readonly studio: StudioReport | null;
  readonly leftOut?: ReadonlyArray<LeftOutLine>;
  readonly offLattice: ReadonlyArray<OffLatticePart>;
  readonly restTie: RestTie | null;
  readonly numbered?: NumberedName;
  readonly recognisedAs?: string;
  readonly replaced?: ReplacedCopiesView;
  readonly realElements?: RealElementsView;
  readonly realSetUnread?: RealSetUnread;
  readonly outcome?: ReportedOutcome;
}

interface EngineView {
  readonly layout: LayoutModuleStatus;
}

export interface BlockedModelView {
  readonly model: string;
  readonly train: string;
  readonly proved: boolean;
}

export interface TrainClearanceView {
  readonly state: EnvelopeState["kind"] | "building";
  readonly trains: ReadonlyArray<string>;
  readonly blocked: ReadonlyArray<BlockedModelView>;
  readonly gap: string | null;
  readonly checking: boolean;
}

export interface EditorSnapshot
  extends WorldSessionView, FrameLoopView, GroundView, TrackEditView, NoteEditView {
  readonly status: EditorStatus;
  readonly engine: EngineView;
  readonly trainClearance: TrainClearanceView;
  readonly error: string | null;
  readonly startNotice: StartNotice | null;
  readonly loadMs: number | null;
  readonly backend: BackendInfo | null;
  readonly catalog: ReadonlyArray<CatalogItemView>;
  readonly catalogSkipped: ReadonlyArray<SkippedCatalogModel>;
  readonly mode: EditorMode;
  readonly activeItem: string | null;
  readonly importRetry: ReadonlyArray<string> | null;
  readonly ghostRot: number;
  readonly hover: HoverView | null;
  readonly selection: SelectionView | null;
  readonly selectionRefusal: string | null;
  readonly takingOut: string | null;
  readonly insideView: "off" | "loading" | "on";
  readonly insideViewMessage: string | null;
  readonly selectionFilter: SelectionFilter;
  readonly keyboardCursor: LatticeCell | null;
  readonly hoverPick: string | null;
  readonly selectionOpensJoins: number;
  readonly selectionLeaves: ReadonlyArray<LeftJoinView>;
  readonly selectionNote: string | null;
  readonly selectionJoins: SelectionJoinsView | null;
  readonly gesture: GestureView | null;
  readonly clipboard: number;
  readonly placements: number;
  readonly history: HistoryView;
  readonly lastLatency: LatencySample | null;
  readonly joinSerial: number;
  readonly lastUse: ItemUse | null;
  readonly lastSwap: ItemSwap | null;
  readonly lastImport: ItemUse | null;
  readonly holdSerial: number;
  readonly holdFromKeyboard: boolean;
  readonly latencies: ReadonlyArray<LatencySample>;
  readonly studs: StudTotals | null;
  readonly farTier: FarTierStatus;
  readonly farTierError: string | null;
  readonly pendingItem: string | null;
  readonly pickCue: PickCue | null;
  readonly meshes: MeshProgress;
  readonly credits: EditorCredits | null;
  readonly roads: RoadJoinView;
  readonly showJoins: boolean;
  readonly colourByBuilder: boolean;
  readonly shadows: boolean;
  readonly snapRoads: boolean;
  readonly allowThirdParty: boolean;
  readonly thirdPartyVendors: ReadonlyArray<string>;
  readonly thirdPartyCatalog: ReadonlyArray<CatalogItemView>;
  readonly thirdPartyRefusal: string | null;
  readonly placementMode: PlacementMode;
  readonly placementModeOverride: boolean;
  readonly snap: RoadSnapView | null;
  readonly bundleVersion: string | null;
  readonly catalogError: string | null;
  readonly frameRefusal: string | null;
  readonly movedParts: Reason | null;
  readonly unloadedParts: Reason | null;
  readonly unloaded: ReadonlyArray<UnloadedView>;
  readonly modelImport: ModelImportView | null;
  readonly importReports: ReadonlyMap<string, ModelImportView>;
  readonly studChecks: number;
  readonly connectorGaps: ReadonlyArray<PartWithoutConnectorRecord>;
  readonly queuedPlacement: QueuedPlacement | null;
  readonly trains: ReadonlyArray<RailTrainView>;
  readonly notRunning: ReadonlyArray<NotRunningModelView>;
  readonly heldVehicleIssue: string | null;
  readonly heldVehicleRuns?: boolean;
  readonly rulers: number;
  readonly rulerDraft: boolean;
  readonly hoveredTable: string | null;
  readonly activePlan: string | null;
  readonly tableDrag: boolean;
  readonly tablePress: TablePress | null;
  readonly drawingAisles: boolean;
  readonly pressedTable: number | null;
  readonly tableStoppedAt: number | null;
  readonly armedTable: ArmedTableView | null;
  readonly fillGridStuds: number;
  readonly fillPlateLoads: number;
  readonly fillDraft: FillView | null;
  readonly lastFill: FillResult | null;
  readonly labels: ReadonlyArray<LabelView>;
  readonly ghostSettled: boolean;
}

export interface ArmedTableView extends ArmedTable {
  readonly name: string;
  readonly widthMm: number;
  readonly depthMm: number;
}

export interface EditorCredits {
  readonly partFiles: number;
  readonly partFilesLod: BundleLod;
  readonly models: ReadonlyArray<ModelCredit>;
}

export interface RoadPlacementDump {
  readonly id: number;
  readonly item: string;
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly rot: number;
}

export interface ModelBakeView {
  readonly id: string;
  readonly lattice: PartModelLattice;
  readonly cells: Omit<
    ModelCells,
    "footprint" | "flat" | "columnBottom" | "columnTop" | "footing" | "partCells"
  > & {
    readonly footprint: ReadonlyArray<number>;
    readonly flat: ReadonlyArray<number>;
    readonly columnBottom: ReadonlyArray<number>;
    readonly columnTop: ReadonlyArray<number>;
    readonly footing: {
      readonly instance: ReadonlyArray<number>;
      readonly cell: ReadonlyArray<number>;
    };
    readonly partCellEntries: number | null;
  };
}

function cellsView(cells: ModelCells): ModelBakeView["cells"] {
  const { partCells, ...columns } = cells;
  return {
    ...columns,
    footprint: [...cells.footprint],
    flat: [...cells.flat],
    columnBottom: [...cells.columnBottom],
    columnTop: [...cells.columnTop],
    footing: {
      instance: [...cells.footing.instance],
      cell: [...cells.footing.cell],
    },
    partCellEntries: partCells?.instance.length ?? null,
  };
}

export interface KeptUndoHistory {
  readonly stamp: string;
  readonly history: StoredHistory;
  readonly titles: ReadonlyArray<readonly [number, string]>;
  readonly moduleSwaps?: ReadonlyArray<readonly [number, ModuleSwap]>;
}

function isKeptUndoHistory(value: unknown): value is KeptUndoHistory {
  if (typeof value !== "object" || value === null) return false;
  const kept = value as Record<string, unknown>;
  return (
    typeof kept["stamp"] === "string" &&
    STAMP_DIGEST.test(kept["stamp"]) &&
    isStoredHistory(kept["history"]) &&
    Array.isArray(kept["titles"])
  );
}

export interface EditorDump {
  readonly refs: ReadonlyArray<string>;
  readonly chunkCounts: ReadonlyArray<readonly [number, number, number]>;
  readonly laidTrack: ReadonlyArray<TrackRecordV2>;
  readonly trackEnds: ReturnType<TrackDrawing["openEnds"]>;
  readonly frameShifts: ReadonlyArray<readonly [number, number, number]>;
  readonly covers: ReadonlyArray<PlaceableCoverView>;
  readonly away: { readonly parts: number; readonly studs: number };
  readonly bakes: ReadonlyArray<ModelBakeView>;
  readonly placements: PlacementDump;
  readonly groups: ReadonlyArray<GroupRecordV2>;
  readonly roadPlacements: ReadonlyArray<RoadPlacementDump>;
  readonly roads: RoadJoinReport;
  readonly crossings: ReadonlyArray<CrossingDump>;
  readonly studs: StudTotals;
  readonly rampPreviewParts: number;
  readonly studChecks: number;
}

export interface EditorOptions {
  readonly api: GraphicsApi;
  readonly pixelRatio: number;
  readonly look: LookSettings;
  readonly tier: ChunkTier | null;
}

export interface IEditor extends IBomSource, IPlanSheetSource, IWorldFiles {
  readonly comparison: VersionComparison | null;
  exportLdraw(): Promise<ExportedWorld>;
  start(canvas: HTMLCanvasElement, options: EditorOptions): Promise<void>;
  dispose(): void;
  retryStart(): void;
  retryMeshes(): void;
  subscribe(listener: () => void): () => void;
  layoutWaiting(): boolean;
  subscribeLayoutWaiting(listener: () => void): () => void;
  onWorldClosed(listener: () => void): void;
  snapshot(): EditorSnapshot;
  stations(): ReadonlyArray<StationRecordV1>;
  stationRoutes(): ReadonlyArray<StationRouteV1>;
  nextStationId(): number;
  setStations(
    stations: ReadonlyArray<StationRecordV1>,
    routes?: ReadonlyArray<StationRouteV1>,
  ): boolean;
  frameStats(): EditorStats | null;
  renderedFrames(): number;
  frameOwed(): boolean;
  subscribeFrameStats(listener: () => void): () => void;
  chooseItem(id: string | null): void;
  followKeyboardPicks(keyboardPicks: () => boolean): void;
  keyboardPickNow(): boolean;
  putDownTrack(): void;
  heldMark(): number;
  restoreHeld(id: string | null, mark: number): void;
  chooseTrackBrush(brush: string): void;
  pointerMove(ndcX: number, ndcY: number): void;
  pointerLeave(): void;
  surfaceAt(ndcX: number, ndcY: number, out: Float64Array): boolean;
  surfaceAtPointer(out: Float64Array): boolean;
  aimKeyboard(step: KeyboardStep): void;
  commitKeyboard(eventTimeMs: number): void;
  releaseKeyboard(): void;
  selectNext(step: 1 | -1): void;
  holdPointer(pressed: boolean): void;
  click(ndcX: number, ndcY: number, eventTimeMs: number): void;
  toggleSelected(ndcX: number, ndcY: number): void;
  selectTrackPath(ndcX: number, ndcY: number, scope: TrackPathScope): boolean;
  selectPiece(ndcX: number, ndcY: number): void;
  selectPlacements(keys: ReadonlyArray<PlacementKey>): void;
  selectInAssembly(node: number): void;
  lookInsideSelected(): Promise<void>;
  showUpperParts(): void;
  takeOutSelected(eventTimeMs: number): Promise<boolean>;
  selectAll(): void;
  setSelectionFilter(filter: SelectionFilter): void;
  selectedPlacements(): ReadonlyArray<PlacementKey>;
  placementsBox(keys: ReadonlyArray<PlacementKey>): WorldBox | null;
  placedCopies(
    items: ReadonlySet<string>,
    named?: (name: string) => boolean,
  ): ReadonlyArray<PlacedCopy>;
  layoutEditIntent(ndcX: number, ndcY: number): LayoutEditIntent;
  namedGroups(named: (name: string) => boolean): ReadonlyArray<NamedGroup>;
  selectDragStart(ndcX: number, ndcY: number, additive: boolean): SelectDragKind | null;
  selectDragMove(ndcX: number, ndcY: number): void;
  selectDragEnd(ndcX: number, ndcY: number, eventTimeMs: number): void;
  cancelGesture(): void;
  inOrder(run: () => void): void;
  moveSelectionBy(dx: number, dz: number, eventTimeMs: number): void;
  moveSelectionTo(xStuds: number, zStuds: number, eventTimeMs: number): void;
  moveSelectionToLayer(layer: number, eventTimeMs: number): void;
  removeLayer(layer: number): ReadonlyArray<Issue>;
  turnSelectedModelTo(rot: number, eventTimeMs: number): void;
  copySelection(): void;
  dismissSelectionNotes(): void;
  placeMoreLikeSelection(eventTimeMs: number): void;
  pasteClipboard(): void;
  groupSelection(eventTimeMs: number): void;
  ungroupSelection(eventTimeMs: number): void;
  labelSelection(patch: SelectionLabelPatch, eventTimeMs: number): void;
  dragStart(ndcX: number, ndcY: number): boolean;
  dragMove(ndcX: number, ndcY: number): void;
  dragEnd(ndcX: number, ndcY: number, eventTimeMs: number): void;
  dragCancel(): void;
  rotate(eventTimeMs: number, direction?: TurnDirection): void;
  mirrorPiece(eventTimeMs: number): void;
  cycleConnector(): void;
  extendTrack(turn: ExtensionTurn | null, eventTimeMs: number): void;
  cycleTrackChoice(step: 1 | -1): void;
  raiseTrack(plates: number): void;
  setTrackRampPlates(plates: number): void;
  setTrackBuildPiers(on: boolean): void;
  selectTrackChoice(index: number): void;
  downToTable(eventTimeMs: number): void;
  dropTrackEnd(): boolean;
  previewTrackLoop(key: string | null): void;
  closeTrackLoop(key: string | null, eventTimeMs: number): void;
  placeCrossingRamps(crossing: number, eventTimeMs: number): Promise<number>;
  deleteSelection(eventTimeMs: number): void;
  moveSelectedVehicle(toward: VehicleEnd, eventTimeMs: number): void;
  uncoupleSelectedVehicle(side: VehicleEnd, eventTimeMs: number): void;
  throwSelectedSwitches(eventTimeMs: number): void;
  removeTrain(index: number, eventTimeMs: number): void;
  renameTrain(index: number, name: string, eventTimeMs: number): void;
  renameRailTrain(handle: ConsistHandle, name: string, eventTimeMs: number): void;
  trainSlot(handle: ConsistHandle): number;
  trainRenamable(handle: ConsistHandle): boolean;
  renameSelectedTrain(name: string, eventTimeMs: number): void;
  undo(eventTimeMs: number): void;
  redo(eventTimeMs: number): void;
  setShowJoins(show: boolean): void;
  setShadows(on: boolean): void;
  setColourByBuilder(on: boolean): void;
  builderHoldings(): ReadonlyMap<number, BuilderHoldings>;
  selectBuilder(builder: number): void;
  moveBuilderToOwnLayer(builder: number, eventTimeMs: number): void;
  setSmartTrack(on: boolean): void;
  setPlayView(on: boolean): void;
  setAllowThirdParty(allow: boolean): void;
  setShowGrid(show: boolean): void;
  setDisplay(display: DisplayStyle): void;
  setSnapRoads(snap: boolean): void;
  setPlacementMode(mode: PlacementMode): void;
  setPlacementModeOverride(held: boolean): void;
  goTo(x: number, z: number): void;
  setViewDistance(distanceLdu: number): void;
  importModelFile(file: ModelFileInput, fromKeyboard?: boolean, pick?: number): Promise<boolean>;
  importModelFiles(
    files: ReadonlyArray<ChosenFile>,
    fromKeyboard?: boolean,
  ): Promise<ImportedFiles>;
  reportUnreadFile(file: string, error: unknown): void;
  cancelImport(): boolean;
  retryImport(): Promise<ImportedFiles>;
  pickLibraryModel(file: ModelFileInput): Promise<ModelFileOutcome>;
  loadingPick(name: string): number;
  failLoadingPick(pick: number): void;
  pickSetPiece(set: string, submodel: string): Promise<ModelFileOutcome>;
  prepareModelFile(file: ModelFileInput): void;
  warmModelImports(reach: PartReach): void;
  importLayoutFile(file: ModelFileInput): Promise<boolean>;
  openBlueBrickFile(file: ModelFileInput): Promise<boolean>;
  measureFrames(): void;
  cycleTier(): void;
  trackRoutes(): ReadonlyArray<TrackRouteView>;
  setMeasuring(on: boolean): void;
  setTableTool(on: boolean): void;
  armTableType(typeId: number | null): void;
  armAisles(on: boolean): void;
  checkLayout(): void;
  setNoteTool(tool: NoteToolKind | null): void;
  finishNote(): void;
  cycleFillGrid(): void;
  fillTables(eventTimeMs: number): void;
  tableFillPlate(): TableFillPlate | null;
  clearRulers(): void;
  projectLabels(out: Float64Array): void;
  rollingDiagnostics(item: string): Promise<RollingDiagnosticsPanel | null>;
  readonly moduleUpdate: ModuleUpdateView | null;
  readonly placedModels: ReadonlyMap<string, number>;
  readonly refusedClicks: number;
  readonly lastRefusal: RefusedClick | null;
  replacePlacedCopies(item: string, eventTimeMs: number): void;
  dismissModuleUpdate(): void;
  replaceCopiesWith(from: string, to: string, eventTimeMs: number): void;
  removeUnloaded(id: string): void;
  removableModels(): ReadonlySet<string>;
  removeFromLibrary(item: string): void;
  dump(): EditorDump;
}

export type LayoutEditIntent = "none" | "now" | "drag";

const GESTURE_SETTLE_POLL_MS = 50;
const GESTURE_SETTLE_LIMIT_MS = 3000;

const PART_ITEM_REF = /^(?<part>ldraw:[^@]+)@(?<color>\d+)$/u;
const ASSIST_TOLERANCE_PX = 32;
const TRACK_END_PICK_PX = 16;
const ASSIST_FLOOR_LDU = STUD_LDU;
const ASSIST_BASIN_LDU = 3 * STUD_LDU;
const LOOP_SCAN_FRAME_BUDGET_MS = 10;
const CLOSURE_FRAME_BUDGET_MS = 4;
const CLEARANCE_FRAME_BUDGET_MS = 4;
const PARALLEL_CHECKING = { kind: "checking" } as const;
const EVERY_BOX = (): boolean => true;
const CUT_GUIDE_REACH_LDU = 100_000;
const DOWN_RAY_FROM_LDU = 100_000;
const CURSOR_CELL_HALF_LDU = STUD_LDU / 2;
const CURSOR_ARM_LDU = 3 * STUD_LDU;
const CUT_GUIDE_LIFT_LDU = 1;
const NDC_SPAN = 2;
const NOTE_PLANE_Y_LDU = 0;
const NO_NOTE_MODELS: ReadonlyArray<NoteModelView> = [];
function withoutOwner<T extends { readonly owner?: number }>(record: T): Omit<T, "owner"> {
  const { owner: _owner, ...rest } = record;
  return rest;
}

const HALF_STUD_LDU = STUD_LDU / 2;
const RAY_DIRECTION = 3;

function recognisedAs(item: CatalogItemView | undefined): Pick<ModelImportView, "recognisedAs"> {
  return item?.officialSet === true ? { recognisedAs: item.label } : {};
}

function listedAs(item: CatalogItemView): Pick<ModelImportView, "numbered" | "recognisedAs"> {
  return { ...(item.numbered ? { numbered: item.numbered } : {}), ...recognisedAs(item) };
}

function unreadRealSet(unread: RealSetUnread | null): Pick<ModelImportView, "realSetUnread"> {
  return unread === null ? {} : { realSetUnread: unread };
}

function footprintsOverlap(a: Float64Array, b: Float64Array): boolean {
  return (
    (a[BOX_MAX_X] ?? 0) > (b[BOX_MIN_X] ?? 0) &&
    (a[BOX_MIN_X] ?? 0) < (b[BOX_MAX_X] ?? 0) &&
    (a[BOX_MAX_Z] ?? 0) > (b[BOX_MIN_Z] ?? 0) &&
    (a[BOX_MIN_Z] ?? 0) < (b[BOX_MAX_Z] ?? 0)
  );
}

function placedModelCounts(
  models: ReadonlyArray<PlacedModel>,
  shown: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const { placeable } of models) {
    if (importedSha256(placeable.id) === null) continue;
    counts.set(placeable.id, (counts.get(placeable.id) ?? 0) + 1);
  }
  if (counts.size === shown.size) {
    let same = true;
    for (const [key, count] of counts) if (shown.get(key) !== count) same = false;
    if (same) return shown;
  }
  return counts;
}

function withLaterCopies(
  standing: ModuleUpdateView,
  models: ReadonlyArray<PlacedModel>,
  catalog: ReadonlyArray<CatalogItemView>,
  fresh: Placeable | null,
): ModuleUpdateView {
  const known = (id: string) =>
    id === standing.item || standing.earlier.includes(id) || standing.declined.includes(id);
  if (
    models.every(
      ({ placeable }) =>
        known(placeable.id) ||
        !wholeImport(placeable.id) ||
        !catalog.some((e) => e.id === placeable.id),
    )
  ) {
    return standing;
  }
  const order = new Map(catalog.map((entry, index) => [entry.id, index]));
  const listed = new Map(catalog.map((entry) => [entry.id, catalogItemOf(entry)]));
  const freshOrder = order.get(listed.get(standing.item) ?? standing.item) ?? catalog.length;
  const later: string[] = [];
  const declined: string[] = [];
  for (const { placeable } of models) {
    const { id, credit } = placeable;
    if (id === standing.item || credit === null || !wholeImport(id)) continue;
    if (standing.earlier.includes(id) || standing.declined.includes(id)) continue;
    if (later.includes(id) || declined.includes(id)) continue;
    if (!listed.has(id)) continue;
    let source = listed.get(id) ?? id;
    for (let up = listed.get(source); up !== undefined && up !== source; up = listed.get(source)) {
      source = up;
    }
    const sourceOrder = order.get(source) ?? catalog.length;
    if (
      source === standing.item ||
      sourceOrder >= freshOrder ||
      !sameEarlierModule(credit, standing.earlierCredit) ||
      !fresh?.credit
    ) {
      declined.push(id);
      continue;
    }
    if (sameAsFile(credit, fresh.credit) || sameBuildAs(placeable, fresh)) later.push(id);
    else declined.push(id);
  }
  if (later.length === 0 && declined.length === 0) return standing;
  return {
    ...standing,
    earlier: later.length === 0 ? standing.earlier : [...standing.earlier, ...later],
    declined: declined.length === 0 ? standing.declined : [...standing.declined, ...declined],
  };
}

function moduleUpdateNow(
  standing: ModuleUpdateView | null,
  placed: ReadonlyMap<string, number>,
): ModuleUpdateView | null {
  if (standing === null) return null;
  let copies = 0;
  for (const id of standing.earlier) copies += placed.get(id) ?? 0;
  if (copies === standing.copies) return standing;
  return { ...standing, copies, replaced: copies > standing.copies ? null : standing.replaced };
}

function replacementPose(copy: PlacedModel, fresh: Placeable, refId: number): TaggedPose | null {
  const [oldX, oldY, oldZ] = copy.placeable.frameShift;
  const [newX, newY, newZ] = fresh.frameShift;
  const dx = oldX - newX;
  const dz = oldZ - newZ;
  const plates = (oldY - newY) / PLATE_LDU;
  const yPlates = Math.round(plates);
  const { handle } = copy;
  if (
    !Number.isInteger(dx) ||
    !Number.isInteger(dz) ||
    Math.abs(plates - yPlates) * PLATE_LDU > IDENTIFICATION_ACCEPTED_DEVIATION_LDU ||
    !isRot90(handle.rot)
  ) {
    return null;
  }
  const cos = rot90Cos(handle.rot);
  const sin = rot90Sin(handle.rot);
  return {
    ...poseOf(copy),
    refId,
    colorId: fresh.worldColor,
    x: handle.x + cos * dx + sin * dz + 0,
    z: handle.z - sin * dx + cos * dz + 0,
    yPlates: handle.yPlates + yPlates,
  };
}

function wholeImport(id: string): boolean {
  return importedSha256(id) !== null && pieceOfRef(id) === null;
}

function frameRefusalText(label: string, offsetSixteenths: Int32Array, reason: string): string {
  const offset = Array.from(offsetSixteenths, (sixteenths) => sixteenths / SIXTEENTHS_PER_LDU);
  return `${label} can't seat where its connectors meet that partner: it would sit ${offset.join(" ")} LDU off its own frame, and that copy couldn't be made (${reason}). It still places where its own frame fits.`;
}

function isZeroOffset(offset: Int32Array): boolean {
  for (let d = 0; d < offset.length; d++) if (offset[d] !== 0) return false;
  return true;
}

function rayNearBox(ray: Float64Array, box: WorldBox, reachLdu: number): boolean {
  let near = Number.NEGATIVE_INFINITY;
  let far = Number.POSITIVE_INFINITY;
  for (let axis = 0; axis < RAY_DIRECTION; axis++) {
    const low = (axis === 0 ? box.minX : axis === 1 ? box.minY : box.minZ) - reachLdu;
    const high = (axis === 0 ? box.maxX : axis === 1 ? box.maxY : box.maxZ) + reachLdu;
    const origin = ray[axis] ?? 0;
    const direction = ray[RAY_DIRECTION + axis] ?? 0;
    if (direction === 0) {
      if (origin < low || origin > high) return false;
      continue;
    }
    const a = (low - origin) / direction;
    const b = (high - origin) / direction;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
  }
  return near <= far && far >= 0;
}
const ORIGIN_INTS = 3;
const OFFSET_INTS = 2;
const NO_OFFSETS = new Int32Array(0);
const NOTHING_TO_LEAVE = async (): Promise<void> => undefined;

function latticeOffsetsWithin(reachLdu: number): Int32Array {
  const studs = Math.floor(reachLdu / STUD_LDU);
  const offsets: Array<readonly [number, number]> = [];
  for (let across = -studs; across <= studs; across++) {
    for (let along = -studs; along <= studs; along++) {
      const ox = across * STUD_LDU;
      const oz = along * STUD_LDU;
      if ((ox !== 0 || oz !== 0) && ox * ox + oz * oz <= reachLdu * reachLdu)
        offsets.push([ox, oz]);
    }
  }
  return Int32Array.from(
    offsets
      .toSorted(([ax, az], [bx, bz]) => ax * ax + az * az - (bx * bx + bz * bz))
      .flatMap(([ox, oz]) => [ox, oz]),
  );
}

function farthestLatticeReachInto(
  values: Float64Array,
  at: number,
  out: Float64Array,
  to: number,
): void {
  const limitLdu = values[at] ?? 0;
  const limitSquared = limitLdu * limitLdu;
  const studs = Math.floor(limitLdu / STUD_LDU);
  const plates = Math.floor(limitLdu / PLATE_LDU);
  let farthestSquared = 0;
  for (let across = 0; across <= studs; across++) {
    for (let along = 0; along <= across; along++) {
      const planSquared = (across * across + along * along) * STUD_LDU * STUD_LDU;
      for (let up = 0; up <= plates; up++) {
        const squared = planSquared + up * up * PLATE_LDU * PLATE_LDU;
        if (squared <= limitSquared && squared > farthestSquared) farthestSquared = squared;
      }
    }
  }
  const root = Math.sqrt(farthestSquared);
  out[to] = root * root >= farthestSquared ? root : root * (1 + Number.EPSILON);
}

const DEGREES_PER_QUARTER_TURN = 90;
const REACH_RESULT = 0;
const REACH_SCREEN = 1;
const REACH_LIMIT = 2;
const REACH_FLOATS = 3;
const HELD_REACH = 2;
const HELD_AIM_FLOATS = 3;
interface RoadCellCounts {
  readonly mismatchedCells: number;
  readonly overlappingCells: number;
}
const NO_ROAD_CELLS: RoadCellCounts = { mismatchedCells: 0, overlappingCells: 0 };

function sameLatticePose(a: LatticePose, b: LatticePose): boolean {
  return a.x === b.x && a.z === b.z && a.rot === b.rot && a.yPlates === b.yPlates;
}

function atSnap(pose: LatticePose, snaps: RoadSnaps, s: number): boolean {
  return pose.x === snaps.x[s] && pose.z === snaps.z[s] && pose.rot === snaps.rot[s];
}

function roadOverlapReason(overlapping: number): Reason {
  return { code: ROAD_REASON.overlap, subjects: [], count: overlapping };
}

type SeatOnRails = "allowed" | "refused";

interface BomContents extends PlacementContents {
  addPlaced(refId: number, count: number): void;
  addPiece(placement: number): void;
  addVehicle(counter: BomCounter, refId: number): void;
}

function vehicleRefs({ refId, coupled }: ConsistPose): ReadonlyArray<number> {
  return [refId, ...coupled.map((vehicle) => vehicle.refId)];
}

function inKeyOrder<Key extends number | string, Value>(
  counts: ReadonlyMap<Key, Value>,
): ReadonlyMap<Key, Value> {
  return new Map([...counts].toSorted(([a], [b]) => (a < b ? -1 : 1)));
}

function summedCounts(
  a: ReadonlyMap<number, number>,
  b: ReadonlyMap<number, number>,
): ReadonlyMap<number, number> {
  const sum = new Map(a);
  for (const [refId, count] of b) sum.set(refId, (sum.get(refId) ?? 0) + count);
  return inKeyOrder(sum);
}

interface ScopedBom {
  readonly name: string;
  readonly placements: number;
  readonly tables: TableNeeds | null;
  readonly brought?: ReadonlyArray<BroughtModel>;
  readonly broughtTables?: ReadonlyArray<BroughtTables>;
}

const UNOWNED_STEM = "no-owner";

interface PlacementCheck {
  aim: RailAim | null;
  yPlates: number;
  refusal: Reason | null;
  trackBlock: TrackBlock | null;
}

const SEAT_BY_CLICK: Reason = reasonFor(RAIL_REASON.seatByClick);

const OFF_RAILS: Reason = {
  code: RAIL_REASON.offRails,
  subjects: [],
  remedies: [{ code: RAIL_REMEDY.ontoRails, subjects: [] }],
};

const NO_RAILS_LAID: Reason = {
  code: RAIL_REASON.offRails,
  subjects: [],
  remedies: [{ code: RAIL_REMEDY.layTrack, subjects: [] }],
};

function offRails(block: TrackBlock): Reason {
  return {
    ...OFF_RAILS,
    subjects: block.subjects,
    ...(block.at ? { at: block.at } : {}),
  };
}

function sheetGlyphCells(
  placeable: Placeable & FileColored,
  bytes: Uint8Array,
): ReadonlyArray<GlyphColourCells> {
  const decoded = decodePlanGlyph(bytes);
  if (!decoded.ok) {
    const reasons = decoded.issues.map((issue) => issue.message).join("; ");
    throw new Error(`${placeable.label}'s plan glyph doesn't decode: ${reasons}`);
  }
  return glyphColourCells(
    recoloredGlyph(decoded.value, placeable.fileColorCodes),
    placeable.frameShift[0],
    placeable.frameShift[2],
  );
}

function boxAround(boxes: ReadonlyArray<WorldBox>): WorldBox | null {
  const [first, ...rest] = boxes;
  if (!first) return null;
  return rest.reduce(
    (around, box) => ({
      minX: Math.min(around.minX, box.minX),
      minY: Math.min(around.minY, box.minY),
      minZ: Math.min(around.minZ, box.minZ),
      maxX: Math.max(around.maxX, box.maxX),
      maxY: Math.max(around.maxY, box.maxY),
      maxZ: Math.max(around.maxZ, box.maxZ),
    }),
    first,
  );
}

function partNumber(ref: string): string {
  return ref.slice(ref.indexOf(":") + 1);
}

function anyIn(ids: ReadonlySet<number>, wanted: ReadonlySet<number>): boolean {
  for (const id of ids) if (wanted.has(id)) return true;
  return false;
}

function bodyFacts(
  placeable: Placeable,
  tables: ReadonlyArray<ConnectorTable | null>,
  parts: ReadonlyArray<PartShapeAsset>,
  extra: Pick<
    BodyFacts,
    | "trackEnds"
    | "trackPieces"
    | "primitiveBoxes"
    | "table"
    | "prebuiltVolumes"
    | "prebuiltStuds"
    | "prebuiltBoxes"
  >,
): BodyFacts {
  const { partTransforms, cells } = placeable;
  const technic: Array<PartShapeAsset["technic"] | null> = [];
  const studParts: Array<Pick<PartShapeAsset, "studPrimitiveIndex" | "studMatrices"> | undefined> =
    [];
  for (let i = 0; i < partTransforms.count; i++) {
    const index = partTransforms.partIndex[i] ?? 0;
    const part = parts[index];
    if (!part || technic[index] !== undefined) continue;
    while (technic.length < index) {
      technic.push(null);
      studParts.push(undefined);
    }
    technic[index] = part.technic;
    studParts[index] = {
      studPrimitiveIndex: part.studPrimitiveIndex,
      studMatrices: part.studMatrices,
    };
  }
  return {
    ...extra,
    tables,
    instances: partTransforms,
    cells: {
      cellX0: cells.cellX0,
      cellZ0: cells.cellZ0,
      width: cells.width,
      depth: cells.depth,
      columnBottom: cells.columnBottom,
      columnTop: cells.columnTop,
      parts: cells.parts,
    },
    slabBoxes: placeable.slabBoxes,
    road: placeable.road,
    partBoxes: placeable.partBoxes,
    technic,
    studParts,
  };
}

function restsOnTable(model: PlacedModel): boolean {
  return lowestOnTable(model.placeable, model.handle.yPlates);
}

function standsOnTable(model: PlacedModel): boolean {
  return model.handle.yPlates <= RESTS_ON_TABLE_Y_PLATES;
}

function uniquePlaceables(placeables: ReadonlyArray<Placeable>): Placeable[] {
  return [...new Map(placeables.map((placeable) => [placeable.id, placeable])).values()];
}

function placeablesOf(models: ReadonlyArray<PlacedModel>): Placeable[] {
  return uniquePlaceables(models.map(({ placeable }) => placeable));
}

function issuesOf<T>(decoded: Decoded<T>): ReadonlyArray<Issue> {
  return decoded.ok ? [] : decoded.issues;
}

function creditsOf(placeables: ReadonlyArray<Placeable>): ModelCredit[] {
  return placeables.flatMap(({ credit }) => (credit ? [credit] : []));
}

const UPRIGHT = -1;

interface TippedFrom {
  readonly source: string;
  readonly model: ModelConnectors;
  readonly orientation: number;
}

interface TipTried {
  readonly source: string;
  readonly orientation: number;
  readonly onto: number;
}

function keepNearerAim(hit: Float64Array, best: Float64Array): void {
  const t = hit[0] ?? Number.POSITIVE_INFINITY;
  if (t >= (best[0] ?? Number.POSITIVE_INFINITY)) return;
  best[0] = t;
  best[1] = hit[1] ?? Number.NaN;
  best[2] = hit[2] ?? Number.NaN;
}

function plansTouch(a: WorldBox, b: WorldBox): boolean {
  return a.minX <= b.maxX && b.minX <= a.maxX && a.minZ <= b.maxZ && b.minZ <= a.maxZ;
}

function boxesTouch(a: WorldBox, b: WorldBox): boolean {
  return (
    a.minX <= b.maxX &&
    b.minX <= a.maxX &&
    a.minY <= b.maxY &&
    b.minY <= a.maxY &&
    a.minZ <= b.maxZ &&
    b.minZ <= a.maxZ
  );
}

function placementRefused(check: PlacementCheck, seat: SeatOnRails): boolean {
  const kind = check.aim?.kind;
  return (
    kind === "refused" ||
    kind === "waiting" ||
    (seat === "refused" && kind === "seat") ||
    check.refusal !== null ||
    check.trackBlock !== null
  );
}

function placementRefusal(check: PlacementCheck, seat: SeatOnRails): Reason | string | null {
  const { aim } = check;
  if (aim?.kind === "refused" || aim?.kind === "waiting") return aim.reason;
  if (aim?.kind === "seat") return seat === "refused" ? SEAT_BY_CLICK : null;
  return check.refusal ?? check.trackBlock;
}

const MARKER_WIDTH_LDU = 6;
const MARKER_LIFT_LDU = 1;
const MARKER_HEIGHT_LDU = 2;
export const LISTED_ROAD_ISSUES = 12;
const EMPTY_ROADS: RoadJoinView = {
  checkMs: 0,
  placements: 0,
  joinedCells: 0,
  openCells: 0,
  flushCells: 0,
  mismatchedCells: 0,
  overlaps: 0,
  issues: [],
  toLookAt: [],
};

const NO_ROAD_SEGMENTS: ReadonlyArray<RoadEdgeSegment> = [];

function sameRoadSegments(
  a: ReadonlyArray<RoadEdgeSegment>,
  b: ReadonlyArray<RoadEdgeSegment>,
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (x === y) continue;
    if (
      !x ||
      !y ||
      x.side !== y.side ||
      x.line !== y.line ||
      x.from !== y.from ||
      x.to !== y.to ||
      x.topLdu !== y.topLdu ||
      x.status !== y.status
    )
      return false;
  }
  return true;
}

function markerBox(segment: RoadEdgeSegment): EdgeMarker["box"] {
  const minY = segment.topLdu + MARKER_LIFT_LDU;
  const maxY = minY + MARKER_HEIGHT_LDU;
  switch (segment.side) {
    case "minX":
      return {
        minX: segment.line,
        maxX: segment.line + MARKER_WIDTH_LDU,
        minY,
        maxY,
        minZ: segment.from,
        maxZ: segment.to,
      };
    case "maxX":
      return {
        minX: segment.line - MARKER_WIDTH_LDU,
        maxX: segment.line,
        minY,
        maxY,
        minZ: segment.from,
        maxZ: segment.to,
      };
    case "minZ":
      return {
        minX: segment.from,
        maxX: segment.to,
        minY,
        maxY,
        minZ: segment.line,
        maxZ: segment.line + MARKER_WIDTH_LDU,
      };
    case "maxZ":
      return {
        minX: segment.from,
        maxX: segment.to,
        minY,
        maxY,
        minZ: segment.line - MARKER_WIDTH_LDU,
        maxZ: segment.line,
      };
    default: {
      const unhandled: never = segment.side;
      throw new Error(`unhandled side ${String(unhandled)}`);
    }
  }
}
const REFUSED_SEAT_LIFT_LDU = BRICK_LDU;
const NO_LAID_ENDS: ReadonlyArray<TrackEnd> = [];
const NO_LAID_SETS: ReadonlyArray<LatticeStudSet> = [];
const UNSYNCED_LAID_REVISION = -1;
const NO_LAID_DRAWING_REVISION = -2;
const NO_END_TARGETS: ReadonlyArray<number> = [];
const HOVER_SEARCHING = "Checking where it lands";
const CHECKING_AFTER_MS = 120;

function sameNumbers(a: ReadonlyArray<number>, b: ReadonlyArray<number>): boolean {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

const HIGHEST_LAID_OWNER = (1 << 30) - 1;
const NO_TRACK_ENDS: ReadonlyArray<never> = [];
const ONE_PART: PartInstances = {
  count: 1,
  partIndex: [0],
  matrices: Float64Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0),
};

interface FixedLaidSet {
  readonly owner: number;
  readonly supports: WorldBox | null;
}

interface LaidSupport {
  readonly index: number;
  readonly owner: number;
  readonly box: WorldBox;
}

const NO_LAID_SUPPORTS: ReadonlyArray<LaidSupport> = [];

interface OwnTrackHold {
  readonly support: TrackSupport;
  readonly models: ReadonlyArray<ModelMember>;
  readonly components: ReadonlySet<number>;
}

const NO_COMPONENTS: ReadonlySet<number> = new Set();
const TEMPORARY_STUD_MODELS = 1024;

interface CarriedLaid {
  readonly exempt: ReadonlySet<PlacedModel>;
  readonly sets: ReadonlyArray<LatticeStudSet> | null;
  readonly supports: ReadonlyArray<LaidSupport>;
  readonly tables: Map<string, ModelConnectors | null>;
}

function laidCarrierAmong(
  rider: PlacedModel,
  laid: ReadonlyArray<LaidSupport>,
): LaidSupport | null {
  const { box } = rider;
  return (
    laid.find(
      (support) =>
        support.box.minX < box.maxX &&
        box.minX < support.box.maxX &&
        support.box.minZ < box.maxZ &&
        box.minZ < support.box.maxZ &&
        support.box.minY <= box.maxY &&
        box.minY <= support.box.maxY,
    ) ?? null
  );
}

function seatSignatures(pieces: ReadonlyArray<SeatPiece>): Map<string, WorldBox> {
  return new Map(
    pieces.map((piece) => [
      [
        piece.key,
        ...piece.joints.map((joint) => pieces[joint]?.key ?? "").toSorted(),
        ...piece.carriers
          .map(({ handle }) => `carried by ${handle.chunkKey}:${handle.slot}`)
          .toSorted(),
      ].join("|"),
      piece.box,
    ]),
  );
}

interface SolidProbe {
  placeable: Placeable | null;
  x: number;
  z: number;
  rot: number;
  yPlates: number;
}
const HANDLE_TOLERANCE_PX = 8;

function isNewMember(member: ModelMember): boolean {
  return member.model === null;
}

function isNewPiece(piece: PieceMember): boolean {
  return piece.index === null;
}

interface ModelMember {
  readonly model: PlacedModel | null;
  readonly placeable: Placeable;
  readonly pose: TaggedPose;
  readonly component: number;
}

interface LaidPieceCount {
  readonly piece: number;
  readonly color: number | null;
  readonly count: number;
}

interface PieceMember {
  readonly index: number | null;
  readonly piece: number;
  readonly pose: Pose16;
  readonly yPlates: number;
  readonly rise: number;
  readonly layer: number;
  readonly group: number | null;
  readonly color: number | null;
  readonly owner?: number;
}

class MovedPlanPieces implements PlanPieceSource {
  pieces: ReadonlyArray<PieceMember> = [];
  poses: ReadonlyArray<Pose16> = [];

  catalogIndex(index: number): number {
    return this.pieces[index]?.piece ?? 0;
  }

  pose(index: number): Pose16 {
    const pose = this.poses[index] ?? this.pieces[index]?.pose;
    if (pose === undefined) throw new RangeError(`moved track piece ${index} has no pose`);
    return pose;
  }
}

interface GroupTargets {
  readonly modelPoses: ReadonlyArray<TaggedPose>;
  readonly piecePoses: ReadonlyArray<Pose16>;
}

type ShiftedPose = { -readonly [Key in keyof TaggedPose]: TaggedPose[Key] };

interface MatedTargets extends GroupTargets {
  readonly modelPoses: ShiftedPose[];
  readonly piecePoses: Pose16[];
}

interface GroupPlacement extends GroupTargets {
  readonly refusal: RefusedClick | null;
  readonly waits: boolean;
  readonly lifts?: ReadonlyArray<PlacedModel>;
  readonly refill?: ReadonlyArray<PlacementRequest>;
}

interface QueuedGroupCommit {
  readonly kind: EditKind;
  readonly edit: GroupEdit;
  readonly targets: GroupTargets;
  readonly eventTimeMs: number;
  readonly refused: string;
  readonly pivot: LatticePoint | null;
  readonly kitName: string | null;
  readonly leftOut: ReadonlyArray<LeftOutPieceV2>;
  readonly warnsOfJoins?: true;
  readonly pinFrame: number | null;
}

interface GroupTrack {
  readonly drawing: TrackDrawing | null;
  readonly models: ReadonlyArray<ModelMember>;
  readonly pieces: ReadonlyArray<PieceMember>;
  readonly ends: ReadonlyArray<TrackEnd>;
  readonly connectors: ModelConnectors | null;
}

const NO_PART_INSTANCES: PartInstances = {
  count: 0,
  partIndex: new Int32Array(0),
  matrices: new Float64Array(0),
};
const TRIED_TRACK_JOIN_SHIFTS = 2;

type GroupAction = "turn" | "move" | "carry" | "delete" | "replace";

type GroupLift =
  | { readonly kind: "lifted"; readonly placement: GroupPlacement }
  | { readonly kind: "withheld"; readonly reason: Reason }
  | { readonly kind: "none" };

const NO_GROUP_LIFT: GroupLift = { kind: "none" };

const GROUP_EDITS: ReadonlySet<EditKind> = new Set<EditKind>([
  "place",
  "rotate",
  "move",
  "remove",
  "label",
  "move-to-layer",
]);

const MOVE_TO_LAYER: OutcomeAction = { name: "Move to layer", done: "Moved to another layer" };
const ITEM_USES: ReadonlySet<EditKind> = new Set<EditKind>(["place", "fill", "lay-track"]);

interface BoxDrag {
  readonly kind: "box";
  readonly cut: boolean;
  readonly startNdcX: number;
  readonly startNdcY: number;
  readonly additive: boolean;
}

const NO_PINNED_MODELS: ReadonlySet<ModelConnectors> = new Set();

interface ModelCheck {
  readonly models: ReadonlyArray<ModelMember>;
  readonly exempt: ReadonlySet<PlacedModel>;
  readonly placedRoads: PlacedRoads;
  readonly trackSkip: TrackSkip;
  readonly riding: ReadonlySet<ConsistHandle>;
}

function unsupportedCountText(
  members: ReadonlyArray<ModelMember>,
  components: ComponentSupport,
  alone: string,
): string | null {
  let unsupported = 0;
  for (const { component } of members) if (!components.supported(component)) unsupported++;
  if (unsupported === members.length) return null;
  const some = `${unsupported.toLocaleString("en")} of ${members.length.toLocaleString("en")}`;
  return unsupported === 1
    ? `${some} has nothing to rest on: ${builderName(alone)}`
    : `${some} have nothing to rest on`;
}

interface RidingTrain {
  readonly handle: ConsistHandle;
  readonly ref: ConsistRef;
  readonly seat: RailSeat;
  readonly label: string;
  readonly selected: boolean;
  readonly piece: number | null;
  readonly carrier: number | null;
}

interface CopiedTrain {
  readonly pose: ConsistPose;
  readonly seat: RailSeat;
  readonly label: string;
  readonly piece: number | null;
  readonly carrier: number | null;
}

type TrainCarrier = Pick<CopiedTrain, "seat" | "piece" | "carrier">;

interface RidingTrains {
  readonly trains: ReadonlyArray<RidingTrain>;
  readonly block: RefusedClick | null;
}

interface GroupEdit extends ModelCheck {
  readonly action: GroupAction;
  readonly pieces: ReadonlyArray<PieceMember>;
  readonly trains: ReadonlyArray<RidingTrain>;
  readonly block: RefusedClick | null;
  readonly riders?: CarriedAlong;
  readonly landing: HeldLanding | null;
  readonly copiedTrains: ReadonlyArray<CopiedTrain>;
  readonly copiedGroups: GroupTable | null;
  readonly innerGroups?: ReadonlyArray<GroupRecordV2>;
  readonly builders?: ReadonlyArray<ContributorRecordV2>;
}

interface RulerAnchor {
  readonly note: number;
  readonly end: "from" | "to";
  readonly member: number;
}

interface GroupRiders extends CarriedAlong {
  readonly strandsNone: boolean;
}

const NO_RIDERS: GroupRiders = { ...NOTHING_CARRIED, strandsNone: false };

interface ChosenCounts {
  readonly models: number;
  readonly looseParts?: number;
  readonly pieces: number;
}

type FramedGroup = GroupEdit & { readonly frameModel: number | null };

interface HeldLanding {
  readonly layers: Pick<BlueBrickNotes, "layers" | "layerIds">;
  readonly modelLayers: ReadonlyArray<number>;
  readonly pieceLayers: ReadonlyArray<number>;
  readonly notes: ReadonlyArray<NoteRecordV2>;
  readonly anchors: ReadonlyArray<RulerAnchor>;
  readonly event: EventRecordV2 | null;
}

interface LandedDocument {
  readonly document: DocumentChange;
  readonly modelLayers: ReadonlyArray<number>;
  readonly pieceLayers: ReadonlyArray<number>;
}

interface BlueBrickTarget {
  readonly refId: number;
  readonly placeable: Placeable;
}

interface TrackSkip {
  readonly moving: ReadonlySet<number>;
  readonly owners: ReadonlySet<number>;
}

const NO_TRACK_SKIP: TrackSkip = { moving: new Set(), owners: new Set() };
const NO_RIDING_TRAINS: ReadonlySet<ConsistHandle> = new Set();
const NOTHING_RIDES: RidingTrains = { trains: [], block: null };
const HALF_TURN_RADIANS = Math.PI;

interface GroupShift {
  readonly dx: number;
  readonly dz: number;
}

function shiftedTargets(edit: GroupEdit, dx: number, dz: number): GroupTargets {
  return {
    modelPoses: edit.models.map((member) => translated(member.pose, dx, dz)),
    piecePoses: edit.pieces.map((piece) => pieceTranslated(piece.pose, dx, dz)),
  };
}

function groupShift(edit: GroupEdit, placement: GroupTargets): GroupShift | null {
  const model = edit.models[0];
  const to = placement.modelPoses[0];
  if (model && to) return { dx: to.x - model.pose.x, dz: to.z - model.pose.z };
  const piece = edit.pieces[0];
  const toPiece = placement.piecePoses[0];
  if (!piece || !toPiece) return null;
  const studs = zeta16ToStuds(subtractZeta16(toPiece.position, piece.pose.position));
  return { dx: Math.round(studs.x) * STUD_LDU, dz: Math.round(studs.z) * STUD_LDU };
}

function groupRise(edit: GroupEdit, placement: GroupTargets): number {
  const model = edit.models[0];
  const to = placement.modelPoses[0];
  return model && to ? to.yPlates - model.pose.yPlates : 0;
}

const KEPT_DX = 0;
const KEPT_DZ = 1;
const KEPT_DY_PLATES = 2;
const KEPT_REACH = 3;
const KEPT_REVISION = 4;
const KEPT_LOADED = 5;
const KEPT_AIM_SLOTS = 6;

interface KeptHeldAim {
  models: ReadonlyArray<ModelMember> | null;
  mode: PlacementMode;
  snap: boolean;
}

interface ScratchTrackSkip extends TrackSkip {
  readonly moving: Set<number>;
  readonly owners: Set<number>;
}

interface HeldGroup extends GroupEdit {
  readonly kind: "move" | "paste";
  readonly frameModel: number | null;
  readonly frame: PlacementPose;
  readonly grabX: number;
  readonly grabZ: number;
  readonly grabYPlates: number;
  readonly placement: GroupPlacement | null;
  readonly kitName: string | null;
  readonly leftOut?: HeldLeftOut;
}

interface HeldTrain {
  readonly kind: "train";
  readonly train: ConsistHandle;
  readonly reversed: boolean;
  readonly ndcX: number;
  readonly ndcY: number;
  readonly aim: RailAim;
}

interface Copied {
  readonly models: ReadonlyArray<ModelMember>;
  readonly pieces: ReadonlyArray<PieceMember>;
  readonly pivot: LatticePoint;
  readonly trains: ReadonlyArray<CopiedTrain>;
  readonly groups: GroupTable | null;
  readonly innerGroups?: ReadonlyArray<GroupRecordV2>;
  readonly builders?: ReadonlyArray<ContributorRecordV2>;
}

interface ReplacementClosure {
  readonly bodies: Map<number, SupportRider>;
  readonly holders: Map<number, Set<number>>;
  readonly holdees: Map<number, Set<number>>;
  readonly copies: Map<number, PlacedModel>;
  readonly oldOf: Map<PlacedModel, number>;
  readonly kept: Set<PlacedModel>;
  readonly before: Set<number>;
  readonly after: Set<number>;
  readonly riders: ReadonlyMap<number, SupportRider>;
  readonly trials: Set<number>;
}

const NO_CLOSURE_IDS: ReadonlySet<number> = new Set();

interface SupportRider {
  readonly placeable: Placeable;
  readonly pose: LatticePose;
  readonly searchId: number;
}

type ModelStranding =
  | { readonly kind: "none" }
  | { readonly kind: "stranded"; readonly rider: SupportRider };

const NOT_STRANDED: ModelStranding = { kind: "none" };
const NO_STAGED_RIDERS: ReadonlyMap<number, SupportRider> = new Map();
const NO_ANCHORS: ReadonlyArray<number> = [];

interface PinHolder {
  readonly placeable: Placeable;
  readonly pose: LatticePose;
}

interface PinOffers {
  readonly counts: ReadonlyArray<HoverBridgeCount>;
  readonly seated: ReadonlyArray<PlacementPose>;
  readonly pending: ReadonlyArray<PinPlacement>;
  readonly waiting: boolean;
}

interface PinPartnerCount {
  holes: number;
  readonly partners: Map<number, PlacedModelView>;
}
const PART_TRANSLATION = [3, 7, 11] as const;
const PIN_UNTURNED = 0;

function pinSeat(pin: Placeable, origin: ReadonlyArray<number>): LatticePose | null {
  const { matrices } = pin.partTransforms;
  const along = PART_TRANSLATION.map(
    (at, d) => (origin[d] ?? 0) / SIXTEENTHS_PER_LDU - (matrices[at] ?? 0),
  );
  const [x = 0, y = 0, z = 0] = along;
  const seat = { x, z, yPlates: y / PLATE_LDU, rot: PIN_UNTURNED };
  return isLatticePose(seat.x, seat.z, seat.yPlates) ? seat : null;
}
const NO_PIN_POSES: ReadonlyArray<PlacementPose> = [];
const NO_PIN_PLACEMENTS: ReadonlyArray<PinPlacement> = [];
const PIN_OFFERS_REMEMBERED = 16;
const NO_PIN_OFFERS: PinOffers = {
  counts: NO_BRIDGES,
  seated: NO_PIN_POSES,
  pending: NO_PIN_PLACEMENTS,
  waiting: false,
};

const PINS_STARTING: PinOffers = {
  counts: [{ pin: null, holes: 0, partners: [], waiting: true }],
  seated: NO_PIN_POSES,
  pending: NO_PIN_PLACEMENTS,
  waiting: true,
};

const ACTION_VERBS: Readonly<Record<BlockAction, string>> = {
  turn: "turning",
  move: "moving",
  carry: "moving",
  delete: "deleting",
  "take-out": "taking out",
  replace: "replacing",
};

const ACTING_ON_IT: Readonly<Record<BlockAction, string>> = {
  turn: "turning it",
  move: "moving it",
  carry: "moving it",
  delete: "deleting it",
  "take-out": "taking it out",
  replace: "replacing it",
};

const TURN_ROUND_REFUSED = "Can't turn it round.";
const REORDER_REFUSED = "Can't move it there in the train.";
const TAKE_OUT_REFUSED = "Can't take it out.";
const UNCOUPLE_REFUSED = "Can't uncouple it there.";

interface MemberRange {
  readonly from: number;
  readonly to: number;
}

export type VehicleEnd = "front" | "rear";

const ACTION_NAMES: Readonly<Record<GroupAction, string>> = {
  turn: "turn",
  move: "move",
  carry: "move",
  delete: "delete",
  replace: "replace",
};

const NO_OFFSET = { dx: 0, dz: 0 } as const;
const NO_JOINTS_TO_KEEP = 0;
const CURSOR_LIFT_STEP = 0;
const NO_HELD_SUPPORTS: ReadonlyArray<HeldSupport> = [];
const LIFT_TRACK_REACH_LDU = 4 * 640;
const FILL_STAGED_PLACEMENT = -1_000_000;

class FillTileMemo {
  placeable: Placeable | null = null;
  tile = 0;
  x = 0;
  z = 0;
  rot = 0;
  yPlates = 0;
  state: FillTileState = "free";
  revision = -1;
  trackRevision = -1;
  earlier = 0;
  earlierSpan = 0;
  earlierKey = 0;
  earlierTiles = 0;
  earlierX = new Int32Array(4);
  earlierZ = new Int32Array(4);
  earlierY = new Int32Array(4);
  earlierState = new Uint8Array(4);
  earlierSpanX = new Int32Array(4);
  earlierSpanZ = new Int32Array(4);
  earlierLiftedOwners = new Int32Array(4);
  reason: string | null = null;
  cause: Reason | null = null;
  readonly lifted = new LiftedModels();
  readonly refills: PlacementRequest[] = [];
  span: FillLiftSpan | null = null;
  replayed: FillLiftSpan | null = null;

  rememberEarlier(
    tiles: number,
    x: Int32Array,
    z: Int32Array,
    y: Int32Array,
    state: Uint8Array,
    spans: number,
    spanX: Int32Array,
    spanZ: Int32Array,
    lifted: LiftedModels,
  ): void {
    if (this.earlierX.length < tiles) {
      this.earlierX = new Int32Array(x.length);
      this.earlierZ = new Int32Array(x.length);
      this.earlierY = new Int32Array(x.length);
      this.earlierState = new Uint8Array(x.length);
    }
    if (this.earlierSpanX.length < spans) {
      this.earlierSpanX = new Int32Array(spanX.length);
      this.earlierSpanZ = new Int32Array(spanX.length);
    }
    if (this.earlierLiftedOwners.length < this.earlier) {
      this.earlierLiftedOwners = new Int32Array(Math.max(4, this.earlier * 2));
    }
    this.earlierTiles = tiles;
    for (let i = 0; i < tiles; i++) {
      this.earlierX[i] = x[i] ?? 0;
      this.earlierZ[i] = z[i] ?? 0;
      this.earlierY[i] = y[i] ?? 0;
      this.earlierState[i] = state[i] ?? 0;
    }
    for (let s = 0; s < spans; s++) {
      this.earlierSpanX[s] = spanX[s] ?? 0;
      this.earlierSpanZ[s] = spanZ[s] ?? 0;
    }
    for (let i = 0; i < this.earlier; i++) this.earlierLiftedOwners[i] = lifted.ownerAt(i);
  }

  sameEarlier(
    tiles: number,
    x: Int32Array,
    z: Int32Array,
    y: Int32Array,
    state: Uint8Array,
    spans: number,
    spanX: Int32Array,
    spanZ: Int32Array,
    lifted: LiftedModels,
  ): boolean {
    if (this.earlierTiles !== tiles) return false;
    for (let i = 0; i < tiles; i++) {
      if (
        this.earlierX[i] !== x[i] ||
        this.earlierZ[i] !== z[i] ||
        this.earlierY[i] !== y[i] ||
        this.earlierState[i] !== state[i]
      ) {
        return false;
      }
    }
    for (let s = 0; s < spans; s++) {
      if (this.earlierSpanX[s] !== spanX[s] || this.earlierSpanZ[s] !== spanZ[s]) return false;
    }
    for (let i = 0; i < this.earlier; i++) {
      if (this.earlierLiftedOwners[i] !== lifted.ownerAt(i)) return false;
    }
    return true;
  }
}

class FillMemoBuckets {
  private readonly byX = new Map<number, Map<number, FillTileMemo>>();
  size = 0;

  get(x: number, z: number): FillTileMemo | undefined {
    return this.byX.get(x)?.get(z);
  }

  set(x: number, z: number, memo: FillTileMemo): void {
    let column = this.byX.get(x);
    if (!column) {
      column = new Map();
      this.byX.set(x, column);
    }
    if (!column.has(z)) this.size++;
    column.set(z, memo);
  }

  clear(): void {
    this.byX.clear();
    this.size = 0;
  }
}

class FillSpanChunks {
  private readonly byX = new Map<number, Map<number, FillLiftSpan[]>>();
  private readonly buckets: FillLiftSpan[][] = [];

  get(x: number, z: number): FillLiftSpan[] | undefined {
    return this.byX.get(x)?.get(z);
  }

  add(x: number, z: number, span: FillLiftSpan): void {
    let column = this.byX.get(x);
    if (!column) {
      column = new Map();
      this.byX.set(x, column);
    }
    let spans = column.get(z);
    if (!spans) {
      spans = [];
      column.set(z, spans);
      this.buckets.push(spans);
    }
    spans.push(span);
  }

  clear(): void {
    for (let i = 0; i < this.buckets.length; i++) {
      const spans = this.buckets[i];
      if (spans) spans.length = 0;
    }
  }
}

interface FillLiftSpan {
  tile: number;
  liftedFrom: number;
  liftedTo: number;
  refillFrom: number;
  refillTo: number;
  held: HeldSupport;
  heldRot: number;
}

function grownInt32(from: Int32Array<ArrayBuffer>, length: number): Int32Array<ArrayBuffer> {
  const grown = new Int32Array(length);
  grown.set(from);
  return grown;
}
const NO_ROAD_SNAP = -1;
const TABLE_ROAD_Y_LDU = RESTS_ON_TABLE_Y_PLATES * PLATE_LDU;

interface KeptRoadSnap {
  readonly item: string;
  readonly cursorX: number;
  readonly cursorZ: number;
  readonly ghostRot: number;
  readonly revision: number;
  readonly placedRoads: PlacedRoads;
  readonly pose: LatticePose;
  readonly view: RoadSnapView;
}

const NO_CROSSINGS: ReadonlyArray<SuggestedCrossing> = [];
const NO_RAMP_PREVIEW: ReadonlyMap<number, ChunkInstances> = new Map();
const NO_RAMP_TICKS: ReadonlyArray<EdgeMarker> = [];
const NO_JOIN_MARKERS: ReadonlyArray<EdgeMarker> = [];

interface MetRoads {
  readonly surface: RoadSurface;
  readonly x: number;
  readonly z: number;
  readonly rot: number;
  readonly yPlates: number;
  readonly placedRoads: PlacedRoads;
  readonly placedVersion: number;
  readonly partners: ReadonlyArray<RoadPartnerView>;
}

function callListener(listener: () => void): void {
  listener();
}

function sameRamps(a: ReadonlyArray<SeatedRamp>, b: ReadonlyArray<SeatedRamp>): boolean {
  return (
    a.length === b.length &&
    a.every((ramp, i) => {
      const other = b[i];
      return (
        other !== undefined &&
        ramp.part === other.part &&
        ramp.x === other.x &&
        ramp.y === other.y &&
        ramp.z === other.z &&
        ramp.rot === other.rot
      );
    })
  );
}

function rampPose(placeable: Placeable, refId: number, ramp: SeatedRamp): PlacementPose | null {
  const { matrices } = placeable.partTransforms;
  const cos = rot90Cos(ramp.rot);
  const sin = rot90Sin(ramp.rot);
  const localX = matrices[3] ?? 0;
  const localY = matrices[7] ?? 0;
  const localZ = matrices[11] ?? 0;
  const x = ramp.x - (cos * localX + sin * localZ);
  const z = ramp.z - (-sin * localX + cos * localZ);
  const yPlates = (ramp.y - localY) / PLATE_LDU;
  if (!isLatticePose(x, z, 0) || !Number.isInteger(yPlates)) return null;
  return { refId, colorId: 0, x, z, yPlates, rot: ramp.rot };
}

function stepPlatesOf(meeting: RoadMeeting, row: number): number | null {
  if ((meeting.stepped[row] ?? 0) === 0 || meeting.unevenSteps[row] === 1) return null;
  const plates = (meeting.stepSixteenths[row] ?? 0) / (PLATE_LDU * SIXTEENTHS_PER_LDU);
  return Number.isInteger(plates) ? plates : null;
}

function roadPartnerView(meeting: RoadMeeting, row: number, item: string | null): RoadPartnerView {
  return {
    item,
    continues: meeting.continues[row] ?? 0,
    level: meeting.level[row] ?? 0,
    mismatched: meeting.mismatched[row] ?? 0,
    ends: meeting.ends[row] ?? 0,
    stepped: meeting.stepped[row] ?? 0,
    stepPlates: stepPlatesOf(meeting, row),
  };
}

function roadIssueOf(
  segment: RoadEdgeSegment,
  status: RoadIssueView["status"],
  model: PlacedModel,
): RoadIssueView {
  const { minX, minY, minZ, maxX, maxY, maxZ } = model.box;
  return {
    status,
    item: model.placeable.id,
    side: segment.side,
    line: segment.line,
    from: segment.from,
    to: segment.to,
    topLdu: segment.topLdu,
    cells: (segment.to - segment.from) / STUD_LDU,
    frame: { minX, minY, minZ, maxX, maxY, maxZ },
  };
}

interface RoadOverlap {
  readonly reason: Reason;
  readonly counts: RoadCellCounts;
}

class RoadSnapQuery {
  surface: RoadSurface | null = null;
  rot = 0;
  direction = 0;
  turns = 0;
  cursorX = 0;
  cursorZ = 0;
  revision = -1;
  placedRoads: PlacedRoads | null = null;
  readonly snaps = new RoadSnaps();

  answers(
    surface: RoadSurface,
    rot: number,
    direction: number,
    turns: number,
    cursorX: number,
    cursorZ: number,
    revision: number,
    placedRoads: PlacedRoads,
  ): boolean {
    return (
      this.surface === surface &&
      this.rot === rot &&
      this.direction === direction &&
      this.turns === turns &&
      this.cursorX === cursorX &&
      this.cursorZ === cursorZ &&
      this.revision === revision &&
      this.placedRoads === placedRoads
    );
  }

  remember(
    surface: RoadSurface,
    rot: number,
    direction: number,
    turns: number,
    cursorX: number,
    cursorZ: number,
    revision: number,
    placedRoads: PlacedRoads,
  ): void {
    this.surface = surface;
    this.rot = rot;
    this.direction = direction;
    this.turns = turns;
    this.cursorX = cursorX;
    this.cursorZ = cursorZ;
    this.revision = revision;
    this.placedRoads = placedRoads;
  }
}
const WHOLE_GROUP_COMPONENT = 0;
const NO_PIECES: ReadonlyArray<PieceMember> = [];
const NO_COPIED_TRAINS: ReadonlyArray<CopiedTrain> = [];

type NewGroupOf = (copied: number | null) => number | null;

interface CommitGrouping {
  readonly change: GroupTableChange | null;
  readonly groupOf: NewGroupOf;
}

const NO_GROUP: NewGroupOf = () => null;
const LOOSE_GROUPING: CommitGrouping = { change: null, groupOf: NO_GROUP };
const NO_LIFTED: ReadonlyArray<PlacedModel> = [];
const NO_SWAPPING: ReadonlySet<number> = new Set();
const NO_CARRIED_PIECES: ReadonlySet<number> = new Set();
const NO_MATED: ReadonlySet<PlacedModel> = new Set();
const NO_CARRIED_RANGE: readonly [number, number] = [0, 0];
const NO_PLACED_VIEWS: ReadonlyArray<PlacedModelView> = [];
const NO_LEFT_JOINS: ReadonlyArray<LeftJoinView> = [];
const TRACK_KEPT: SupportAfter = { kind: "kept" };

type LiftUnder =
  | { readonly kind: "lifts"; readonly lifted: LiftedModels }
  | { readonly kind: "withheld"; readonly reason: Reason; readonly endsGroup: boolean }
  | { readonly kind: "none" };

const NO_LIFT: LiftUnder = { kind: "none" };

function withheldLift(reason: Reason, endsGroup = false): LiftUnder {
  return { kind: "withheld", reason, endsGroup };
}
const NO_SEARCH_IDS: ReadonlySet<number> = new Set();

class LiftUnderScratch {
  readonly lifted = new LiftedModels();
  readonly lifts: LiftUnder = { kind: "lifts", lifted: this.lifted };
}

class LiftOffered implements LiftOffer {
  pose: LatticePose = { x: 0, z: 0, yPlates: 0, rot: 0 };
  lifts: ReadonlyArray<PlacedModelView> = [];
  withheld: Reason | null = null;
  refills = 0;
  waits = false;
  clear = false;
}

interface RefillPlates {
  readonly catalogSize: number;
  readonly placeables: ReadonlyArray<Placeable>;
  readonly volumes: ReadonlyArray<FrozenVolumes>;
}

interface LiftedClick {
  readonly lifted: ReadonlyArray<PlacedModel>;
  readonly refill: ReadonlyArray<PlacementRequest>;
}

const NO_REFILL_REQUESTS: ReadonlyArray<PlacementRequest> = [];
const THINNEST_PLATES = 1;

function sameLifted(a: LiftedModels, b: LiftedModels): boolean {
  if (a.size !== b.size) return false;
  for (let i = 0; i < a.size; i++) if (!b.hasOwner(a.ownerAt(i))) return false;
  return true;
}

interface OwnerSource {
  ownerAt(index: number): number;
}

class OwnerList implements OwnerSource {
  readonly list: number[] = [];

  ownerAt(index: number): number {
    return this.list[index] ?? -1;
  }
}

class KeptPlacedView {
  constructor(
    readonly handle: PlacementHandle,
    readonly view: PlacedModelView,
  ) {}
}

class PlacedViewList {
  private last: ReadonlyArray<PlacedModelView> = [];

  of(
    owners: OwnerSource,
    count: number,
    viewOf: (owner: number) => PlacedModelView | null,
  ): ReadonlyArray<PlacedModelView> {
    let shown = 0;
    let same = true;
    for (let i = 0; i < count; i++) {
      const view = viewOf(owners.ownerAt(i));
      if (view === null) continue;
      if (this.last[shown] !== view) same = false;
      shown++;
    }
    if (same && shown === this.last.length) return this.last;
    const views: PlacedModelView[] = [];
    for (let i = 0; i < count; i++) {
      const view = viewOf(owners.ownerAt(i));
      if (view !== null) views.push(view);
    }
    this.last = views;
    return views;
  }
}

function foundBefore(found: ReadonlyArray<number>, count: number, value: number): boolean {
  for (let i = 0; i < count; i++) if (found[i] === value) return true;
  return false;
}

type SeatsAfter =
  | { readonly kind: "kept" }
  | { readonly kind: "lost"; readonly model: PlacedModel; readonly plate: PlacedModel }
  | { readonly kind: "pending" };

const SEATS_KEPT: SeatsAfter = { kind: "kept" };
const SEATS_UNKNOWN: SeatsAfter = { kind: "pending" };
const NO_MEMBERS: ReadonlyArray<SelectionMember> = [];
const NO_TRACK_PLACEMENT = -1;

class MemberHit {
  kind: Exclude<SelectionMember["kind"], "child"> | null = null;
  model: PlacedModel | null = null;
  placement = NO_TRACK_PLACEMENT;
  train: ConsistHandle | null = null;
  vehicle = 0;

  clear(): void {
    this.kind = null;
    this.model = null;
    this.placement = NO_TRACK_PLACEMENT;
    this.train = null;
    this.vehicle = 0;
  }

  setModel(model: PlacedModel): void {
    this.clear();
    this.kind = "model";
    this.model = model;
  }

  setTrack(placement: number): void {
    this.clear();
    this.kind = "track";
    this.placement = placement;
  }

  setTrain(train: ConsistHandle): void {
    this.clear();
    this.kind = "train";
    this.train = train;
  }

  setVehicle(train: ConsistHandle, vehicle: number): void {
    this.clear();
    this.kind = "vehicle";
    this.train = train;
    this.vehicle = vehicle;
  }

  copy(other: MemberHit): void {
    this.kind = other.kind;
    this.model = other.model;
    this.placement = other.placement;
    this.train = other.train;
    this.vehicle = other.vehicle;
  }

  same(other: MemberHit): boolean {
    return (
      this.kind === other.kind &&
      this.model === other.model &&
      this.placement === other.placement &&
      this.train === other.train &&
      this.vehicle === other.vehicle
    );
  }

  member(): SelectionMember | null {
    const kind = this.kind;
    switch (kind) {
      case null:
        return null;
      case "model":
        return this.model === null ? null : { kind, model: this.model };
      case "track":
        return { kind, placement: this.placement };
      case "train":
        return this.train === null ? null : { kind, train: this.train };
      case "vehicle":
        return this.train === null ? null : { kind, train: this.train, member: this.vehicle };
      default: {
        const unhandled: never = kind;
        throw new Error(`unhandled selection member ${String(unhandled)}`);
      }
    }
  }
}
const NOTHING_DRAWN = "nothing in the file is drawn";
const ANOTHER_WORLD_OPENED =
  "another world was opened while its parts were loading, so none of it was placed: import it again";
const FOLDER_DROPPED =
  "folders can't be imported: drop the LDraw (.ldr, .mpd, .dat), Studio (.io) or BlueBrick (.bbm) files inside it";

interface CancellableImport {
  cancelled: boolean;
  stop?: () => void;
}

interface LayoutImportBatch extends CancellableImport {
  readonly stopped: Promise<never>;
  readonly mapModels: Set<string>;
}

async function layoutWait<T>(batch: LayoutImportBatch, work: PromiseLike<T> | T): Promise<T> {
  const result = await Promise.race([work, batch.stopped]);
  if (batch.cancelled) throw new ImportCancelled();
  return result;
}

interface ImportBatch extends CancellableImport {
  readonly fromKeyboard: boolean;
  pick: number | null;
  uncancelled: boolean;
  readonly claim: number;
}

interface Hand {
  readonly mode: EditorMode;
  readonly activeItem: string | null;
  readonly gesturing: boolean;
}

const EMPTY_HAND: Hand = { mode: "select", activeItem: null, gesturing: false };

function sameHand(a: Hand, b: Hand): boolean {
  return a.mode === b.mode && a.activeItem === b.activeItem && a.gesturing === b.gesturing;
}

interface PendingCheck {
  readonly announced: boolean;
  readonly skips: Promise<ImportSkips>;
}

interface LandingCheck extends PendingCheck {
  readonly landed: Promise<void>;
}

interface StartedImport {
  readonly chosen: string | null;
  readonly offered: boolean;
  readonly result: Promise<ImportedFileResult | null>;
}

function unreadFile(file: string, error: unknown): ImportedFileResult {
  return {
    kind: "refused",
    file,
    reason: `the file couldn't be read: ${errorText(error)}`,
    retry: false,
    skips: NO_SKIPS,
  };
}

const MODEL_FILE_EXTENSION = /\.(?:io|ldr|mpd)$/iu;

function pickName(file: string): string {
  return file.replace(MODEL_FILE_EXTENSION, "").replaceAll("_", " ");
}

async function readChosen(file: ChosenFile): Promise<Uint8Array | ImportedFileResult> {
  try {
    return await file.read();
  } catch (error) {
    return unreadFile(file.name, error);
  }
}

function cancelledImport(file: ChosenFile): StartedImport {
  const result = { kind: "cancelled", file: file.name } as const;
  return { chosen: null, offered: false, result: Promise.resolve(result) };
}

function retriesImport(result: ImportedFileResult | null): boolean {
  return result?.kind === "cancelled" || (result?.kind === "refused" && result.retry);
}

function checkedSkips(checked: CheckedStuds): ImportSkips {
  const skips = importSkips(checked.report, checked.studio);
  return checked.kind === "failed"
    ? withReason(skips, explained(`stud check failed: ${reasonText(checked.failure)}`))
    : skips;
}
const WORLD_FRAME: PlacementPose = { refId: -1, colorId: -1, x: 0, z: 0, yPlates: 0, rot: 0 };
const PASTE_REFUSED = "Can't paste here.";
const TRAINS_NOT_COPIED = "a train is copied only with all the track it stands on";
const KIT_REFUSED = "Can't place the kit here.";
const HOLDS_NOTHING = "holds no parts or track";
const KIT_SELECTION_REFUSED = "holds no parts or track to save as a kit";
const KIT_UNHELD =
  "isn't joined to the kit's other models and stands on neither the table nor the kit's own track, so placing the kit couldn't check what holds it up. Take in what it rests on, or save it as a kit of its own";
type RegroupAction = Exclude<GroupingAction, "label">;

const GROUPING_REFUSED: Readonly<Record<RegroupAction, string>> = {
  group: "Select two or more parts or groups to group them.",
  ungroup: "Nothing selected is in a group.",
};
const UNGROUP_UNLOADED_REFUSED =
  "Can't ungroup: the group also holds parts that couldn't be loaded here. Remove them in the World section first.";
const DELETE_REFUSED = "Can't delete.";
const MIXED_PLACE_MORE_REFUSED = "Mixed selection · copy and paste instead";
const PART_BOX_INTS = 6;
const NO_INSTANCES: PartInstances = {
  count: 0,
  partIndex: new Int32Array(0),
  matrices: new Float64Array(0),
};
const SELECT_DRAG_MOVE = "select drag move";
const LATE_AIM_FRAMES = 2;
interface SelectionJoinsKey {
  readonly members: ReadonlyArray<SelectionMember>;
  readonly search: number;
  readonly track: number;
  readonly parts: number;
  readonly groups: GroupTable;
}

const LAID_TRACK_NAME = "laid track";
const NO_SELECTED_MODELS: ReadonlyArray<PlacedModel> = [];

const NO_SELECTION_NOTES = {
  selectionRefusal: null,
  selectionNote: null,
  selectionOpensJoins: 0,
  selectionLeaves: NO_LEFT_JOINS,
} as const;
const GROUP_TURN_REFUSED = "Can't turn the group.";
const PIECE_TURN_REFUSED = "Can't turn it.";
const SEATS_PENDING =
  "a model under the track is still checking its studs, so track can't move onto it yet";

function subjectOf(model: PlacedModel, staged: StagedPieces): string {
  return staged === NOTHING_STAGED ? model.placeable.label : staged.subject;
}

function latticePoseOf({ x, z, yPlates, rot }: PlacementPose): LatticePose {
  return { x, z, yPlates, rot };
}

function poseOf(model: PlacedModel): TaggedPose {
  const { handle } = model;
  return {
    refId: handle.refId,
    colorId: handle.colorId,
    x: handle.x,
    z: handle.z,
    yPlates: handle.yPlates,
    rot: handle.rot,
    layer: handle.layer,
    group: handle.group,
    ...labelsOf(handle),
  };
}

const PART_TOPS = new Float64Array(2);
const BASE_TOP = 0;
const HIGHEST_TOP = 1;

function partTopsLdu({
  partBoxes: boxes,
  restDipLdu,
}: Pick<Placeable, "partBoxes" | "restDipLdu">): Float64Array {
  let lowest = Number.POSITIVE_INFINITY;
  let highest = Number.NEGATIVE_INFINITY;
  for (let b = 0; b < boxes.length; b += BOX_FLOATS) {
    const top = boxes[b + 4] ?? 0;
    lowest = Math.min(lowest, top);
    highest = Math.max(highest, top);
  }
  PART_TOPS[BASE_TOP] = restPlaneLdu(restDipLdu, lowest);
  PART_TOPS[HIGHEST_TOP] = restPlaneLdu(restDipLdu, highest);
  return PART_TOPS;
}

function restsOnTopOf(parts: Float64Array, b: number, under: Float64Array): boolean {
  const bottom = parts[b + 1] ?? 0;
  for (let u = 0; u < under.length; u += BOX_FLOATS) {
    if ((under[u + 4] ?? 0) !== bottom) continue;
    if (
      (parts[b] ?? 0) < (under[u + 3] ?? 0) &&
      (under[u] ?? 0) < (parts[b + 3] ?? 0) &&
      (parts[b + 2] ?? 0) < (under[u + 5] ?? 0) &&
      (under[u + 2] ?? 0) < (parts[b + 5] ?? 0)
    ) {
      return true;
    }
  }
  return false;
}

function lowestPartBottomLdu({
  partBoxes: boxes,
  restDipLdu,
}: Pick<Placeable, "partBoxes" | "restDipLdu">): number {
  let lowest = Number.POSITIVE_INFINITY;
  for (let b = 0; b < boxes.length; b += BOX_FLOATS) lowest = Math.min(lowest, boxes[b + 1] ?? 0);
  return restPlaneLdu(restDipLdu, lowest);
}

function topOfLdu(model: PlacedModel): number {
  const highest = partTopsLdu(model.placeable)[HIGHEST_TOP] ?? 0;
  return model.handle.yPlates * PLATE_LDU + highest;
}

function liesUnder(model: PlacedModel, topLdu: number): boolean {
  return topOfLdu(model) <= topLdu;
}

type PieceAction = "take-out" | "delete";
type BlockAction = GroupAction | PieceAction;

interface StagedPieces {
  readonly placed: ReadonlyArray<PlacedPiece>;
  readonly subject: string;
}

const NOTHING_STAGED: StagedPieces = { placed: [], subject: "" };
type FileOffset = readonly [number, number, number];

interface PlacedPiece {
  readonly placeable: Placeable;
  readonly pose: TaggedPose;
}

interface CutPiece {
  readonly placeable: Placeable;
  readonly refId: number;
}

interface PiecesOut {
  readonly rest: CutPiece | null;
  readonly piece: CutPiece | null;
  readonly offset: FileOffset;
}

interface WholeFile {
  readonly whole: Placeable;
  readonly offset: FileOffset;
}

function poseInFile(base: TaggedPose, offset: FileOffset): TaggedPose {
  const rot = isRot90(base.rot) ? base.rot : 0;
  const cos = rot90Cos(rot);
  const sin = rot90Sin(rot);
  return {
    ...base,
    x: base.x + cos * offset[0] + sin * offset[2] + 0,
    z: base.z - sin * offset[0] + cos * offset[2] + 0,
    yPlates: base.yPlates + offset[1] / PLATE_LDU,
  };
}

function shallowestNamed(assembly: ModelAssembly, name: string): number | undefined {
  const queue = [ASSEMBLY_ROOT];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    if (next !== ASSEMBLY_ROOT && assembly.nameOf(next) === name) return next;
    queue.push(...assembly.children(next));
  }
  return undefined;
}

function pieceSpecOf(id: string): PieceSpec {
  return pieceOfRef(id) ?? { keep: WHOLE_FILE_PIECE, without: [] };
}

interface ModuleSwap extends ItemSwap {
  readonly earlier: string;
  readonly numberedWith: string | null;
}

interface OfferedItem {
  readonly item: CatalogItemView;
  readonly credit: ModelCredit;
}

interface LayoutPiece {
  readonly item: string;
  readonly refId: number;
  readonly placeable: Placeable;
  readonly placedAt: AuthoredPlacement | null;
}

interface FramedLayoutPiece extends LayoutPiece {
  readonly offset: ReadonlyArray<number>;
}

interface LayoutCandidate {
  readonly part: LayoutPart;
  readonly plain: LayoutPiece | UnplacedPiece;
  framed: FramedLayoutPiece | null;
}

const LAYOUT_FRAME_ROUNDS = 3;

interface UnplacedPiece {
  readonly part: LayoutPart;
  readonly reason: string;
  readonly noLattice: boolean;
  readonly cause?: Reason;
}

interface LeftOutMember extends LeftOutAt {
  readonly name: string;
  readonly reason: string;
  readonly cause?: Reason;
}

interface HeldLeftOut {
  readonly layout: string;
  readonly pieces: ReadonlyArray<LeftOutMember>;
}

const NO_LEFT_OUT: ReadonlyArray<LeftOutPieceV2> = [];
const NO_PIECE_COUNTS: ReadonlyMap<string, number> = new Map();
const NO_STATIONS: ReadonlyArray<StationRecordV1> = [];
const NO_STATION_ROUTES: ReadonlyArray<StationRouteV1> = [];
const NO_INNER_GROUPS: ReadonlyArray<GroupRecordV2> = [];
const FILE_FRAME: readonly [number, number, number] = [0, 0, 0];

function unplacedMember(
  { part, reason, noLattice, cause }: UnplacedPiece,
  anchor: LayoutPiece | undefined,
): LeftOutMember {
  const placement = anchor && { label: anchor.placeable.label, placedAt: anchor.placedAt };
  const unseated = noLattice ? unseatedReason(part.placedAt, placement ?? null) : null;
  const anchorShift = anchor ? fileShift(anchor.placeable) : FILE_FRAME;
  return {
    name: part.name,
    reason: unseated ?? reason,
    ...(unseated === null && cause !== undefined ? { cause } : {}),
    ...authoredAt(part.placedAt, anchorShift),
  };
}

function leftOutText({ name, reason }: { readonly name: string; readonly reason: string }): string {
  return `${name}: ${reason}`;
}

function leftOutCause({ name, reason, cause }: LeftOutMember): Reason {
  return ledBy(cause ?? explained(reason), layoutPieceSubject(name));
}

interface LayoutMembers {
  readonly members: ReadonlyArray<ModelMember>;
  readonly offLattice: ReadonlyArray<string>;
  readonly leftOut: ReadonlyArray<LeftOutMember>;
}

const NO_SETTLE_POSE = [0, 0, 0, 0] as const;

function fileShift({ frameShift, seatOffset }: Placeable): readonly [number, number, number] {
  return [
    frameShift[0] + seatOffset[0],
    frameShift[1] + seatOffset[1],
    frameShift[2] + seatOffset[2],
  ];
}

function offLatticeText(label: string, x: number, z: number): string | null {
  const along = [
    ...(isStudLatticeLdu(x) ? [] : [`${Number(offStudLatticeLdu(x).toFixed(4))} LDU in x`]),
    ...(isStudLatticeLdu(z) ? [] : [`${Number(offStudLatticeLdu(z).toFixed(4))} LDU in z`]),
  ];
  return along.length === 0 ? null : `${label} by ${along.join(" and ")}`;
}

function layoutAnchor(pieces: ReadonlyArray<LayoutPiece>): LayoutPiece | undefined {
  let anchor = pieces[0];
  for (const piece of pieces) {
    if (piece.placeable.parts.count > (anchor?.placeable.parts.count ?? 0)) anchor = piece;
  }
  return anchor;
}

function isWholeOrHeldStuds(studs: number, heldLdu: number): boolean {
  return Number.isSafeInteger(studs) || studs === heldLdu / STUD_LDU;
}

function typedMove(studs: number, heldLdu: number, wholeStudsOnly: boolean): number {
  if (studs === heldLdu / STUD_LDU) return 0;
  const delta = studs * STUD_LDU - heldLdu;
  return wholeStudsOnly ? nearestStud(delta) : delta;
}

function layoutLeftOutReason(piece: LayoutPiece, anchor: LayoutPiece): string {
  const [anchorX, anchorY, anchorZ] = fileShift(anchor.placeable);
  const [shiftX, shiftY, shiftZ] = fileShift(piece.placeable);
  const anchorLabel = anchor.placeable.label;
  const plates = (anchorY - shiftY) / PLATE_LDU;
  return Math.abs(plates - Math.round(plates)) * PLATE_LDU > IDENTIFICATION_ACCEPTED_DEVIATION_LDU
    ? heightApartReason(anchorY - shiftY, piece.placedAt, anchorLabel)
    : seatApartReason(anchorX - shiftX, anchorZ - shiftZ, piece.placedAt, anchorLabel);
}

function chosenPiece(candidate: LayoutCandidate, member: LayoutFrameMember): LayoutPiece | null {
  switch (member.kind) {
    case "plain":
      return "reason" in candidate.plain ? null : candidate.plain;
    case "frame":
      return candidate.framed;
    case "out":
      return null;
    default: {
      const unhandled: never = member;
      throw new Error(`unhandled layout member ${String(unhandled)}`);
    }
  }
}

function layoutMembers(
  candidates: ReadonlyArray<LayoutCandidate>,
  { anchor: anchorIndex, members: chosen }: LayoutFrames,
  layer: number,
): LayoutMembers {
  const members: ModelMember[] = [];
  const offLattice: string[] = [];
  const leftOut: LeftOutMember[] = [];
  const anchorCandidate = anchorIndex === null ? undefined : candidates[anchorIndex];
  const anchorMember = anchorIndex === null ? undefined : chosen[anchorIndex];
  const anchor =
    anchorCandidate && anchorMember
      ? (chosenPiece(anchorCandidate, anchorMember) ?? undefined)
      : layoutAnchor(candidates.flatMap(({ plain }) => ("reason" in plain ? [] : [plain])));
  for (const [index, candidate] of candidates.entries()) {
    const member: LayoutFrameMember = chosen[index] ?? { kind: "out" };
    const piece = chosenPiece(candidate, member);
    const pose = member.kind === "out" ? null : member.pose;
    if (piece === null || pose === null) {
      const { plain } = candidate;
      if ("reason" in plain) leftOut.push(unplacedMember(plain, anchor));
      else if (anchor) {
        leftOut.push({
          name: plain.placeable.label,
          reason: layoutLeftOutReason(plain, anchor),
          ...authoredAt(plain.placedAt, fileShift(anchor.placeable)),
        });
      }
      continue;
    }
    const { refId, placeable } = piece;
    const [x, yPlates, z] = pose;
    const offGrid = keptPhase(member);
    const [contentX, contentZ] = offGrid === undefined ? [x, z] : contentAt(offGrid, x, z, 0);
    const off = offLatticeText(placeable.label, contentX, contentZ);
    if (off !== null) offLattice.push(off);
    members.push({
      model: null,
      placeable,
      pose: {
        refId,
        colorId: placeable.worldColor,
        x,
        z,
        yPlates,
        rot: 0,
        layer,
        group: null,
        ...(offGrid === undefined ? {} : { offGrid }),
      },
      component: WHOLE_GROUP_COMPONENT,
    });
  }
  return { members, offLattice, leftOut };
}

function layoutFrameInput({ part, plain, framed }: LayoutCandidate): LayoutFramePiece {
  return {
    name: part.name,
    text: part.text,
    plain: "reason" in plain ? null : frameOf(plain.placeable),
    plainOffLattice: "reason" in plain && plain.noLattice,
    framed:
      framed === null
        ? null
        : {
            frame: frameOf(framed.placeable),
            offset: [framed.offset[0] ?? 0, framed.offset[1] ?? 0, framed.offset[2] ?? 0],
          },
  };
}

function droppedLeftOut(held: HeldGroup, placement: GroupPlacement): ReadonlyArray<LeftOutPieceV2> {
  const from = held.models[0]?.pose;
  const to = placement.modelPoses[0];
  const { leftOut } = held;
  if (!leftOut || !from || !to) return NO_LEFT_OUT;
  return leftOut.pieces.map((piece) => {
    const turned = pointTurnedAbout(piece, from, to.rot - from.rot);
    const at = { x: turned.x + to.x - from.x + 0, z: turned.z + to.z - from.z + 0 };
    return leftOutRecord(leftOut.layout, piece.name, piece.reason, at);
  });
}

function layoutHeldReason(offLattice: ReadonlyArray<string>, omitted: string): string | null {
  const notes = [
    ...(offLattice.length === 0
      ? []
      : [`Kept as authored, off the stud grid: ${offLattice.join("; ")}.`]),
    ...(omitted === "" ? [] : [`Left out: ${omitted}.`]),
  ];
  return notes.length === 0 ? null : notes.join(" ");
}

function boxPastReach(
  { min, max }: LocalBox,
  { x, z, rot }: Pick<PlacementPose, "x" | "z" | "rot">,
): boolean {
  if (!isRot90(rot)) return true;
  const cos = rot90Cos(rot);
  const sin = rot90Sin(rot);
  return [min[0], max[0]].some((localX) =>
    [min[2], max[2]].some(
      (localZ) =>
        !isWithinReachLdu(x + cos * localX + sin * localZ) ||
        !isWithinReachLdu(z - sin * localX + cos * localZ),
    ),
  );
}

function unstorablePoseRefusal(label: string, pose: PlacementPose): string {
  const unstorable = [
    ...(isPlacementLdu(pose.x) ? [] : [`x = ${pose.x} LDU`]),
    ...(isPlacementLdu(pose.z) ? [] : [`z = ${pose.z} LDU`]),
    ...(isLatticePose(0, 0, pose.yPlates) ? [] : [`${pose.yPlates} plates up`]),
    ...(isRot90(pose.rot) ? [] : [`turn ${pose.rot}`]),
  ];
  return `${label} would sit at ${unstorable.join(", ")}, which a world can't store (whole LDU within int32, whole plates within int16, a quarter turn), so it can't be placed there.`;
}

function firstByPlacement(
  models: ReadonlyArray<PlacedModel>,
  wanted: (model: PlacedModel) => boolean = () => true,
): PlacedModel | null {
  let first: PlacedModel | null = null;
  for (const model of models) {
    if (!wanted(model)) continue;
    if (
      first === null ||
      placementBefore(model.handle, model.placeable.id, first.handle, first.placeable.id)
    ) {
      first = model;
    }
  }
  return first;
}

function refusedAt(
  item: string,
  at: { readonly x: number; readonly z: number; readonly rot: number },
  reason: string,
  fit: RoadCellCounts = NO_ROAD_CELLS,
  cause: Reason | null = null,
): RefusedClick {
  return {
    item,
    x: at.x,
    z: at.z,
    rot: at.rot,
    mismatchedCells: fit.mismatchedCells,
    overlappingCells: fit.overlappingCells,
    reason,
    cause,
  };
}

const IN_THE_WAY: ReadonlySet<string> = new Set([
  CORE_REASON.collides,
  TRACK_REASON.crossesPiece,
  TRACK_REASON.runsInto,
  TRACK_REASON.onStudlessTop,
  ROAD_REASON.overlap,
  RAIL_REASON.cutsTrain,
]);

function planRefusal(planName: string, { cause, reason }: RefusedClick): PlanOpening {
  if (cause?.code === CORE_REASON.noSupport || cause?.code === REASON.belowTable) {
    return { kind: "refused", issues: [{ path: planName, message: reason }] };
  }
  return { kind: cause !== null && IN_THE_WAY.has(cause.code) ? "overlaps" : "blocked", reason };
}

function shapesWaitText(subject: string, other: string): string {
  return `Waiting for part shapes to check ${subject} against ${other}…`;
}

function lowestOnTable(placeable: Placeable, yPlates: number): boolean {
  return yPlates * PLATE_LDU + placeable.box.min[1] <= RESTS_ON_TABLE_Y_PLATES * PLATE_LDU;
}

function shapesPending(blocker: Subject): Reason {
  return reasonFor(CORE_REASON.shapesPending, [blocker]);
}

function shapeMissing(blocker: Subject, part: Subject): Reason {
  return reasonFor(CORE_REASON.shapeMissing, [blocker, part]);
}

function remedy(action: BlockAction, other: string): string {
  switch (action) {
    case "delete":
      return `Delete ${other} first, or select it too.`;
    case "take-out":
    case "carry":
      return `Move or delete ${other} first.`;
    case "turn":
    case "move":
    case "replace":
      return `Select ${other} too to take it along.`;
    default: {
      const unhandled: never = action;
      throw new Error(`unhandled action ${String(unhandled)}`);
    }
  }
}

const NO_BLOCKER_BOXES: ReadonlyArray<WorldBox> = [];
const NO_TRACK_VERSION = -1;

function sameSubjects(a: ReadonlyArray<Subject>, b: ReadonlyArray<Subject>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i]?.kind !== b[i]?.kind || a[i]?.id !== b[i]?.id) return false;
  }
  return true;
}

function placementKey({ refId, colorId, x, z, yPlates, rot }: PlacementPose): string {
  return [refId, colorId, x, z, yPlates, rot].join(" ");
}

function laidPieceKey({ ref, heading, position, yPlates, rise }: TrackRecordV2): string {
  return JSON.stringify([ref, heading, position, yPlates, rise ?? 0]);
}

function modelView(model: PlacedModel): PlacedModelView {
  const { placeable, handle } = model;
  const { x, z, yPlates, rot } = handle;
  return {
    id: modelSubject(model).id,
    item: placeable.id,
    label: placeable.label,
    pose: { x, z, yPlates, rot },
  };
}

function unloadedItems(items: ReadonlyArray<string>): UnloadedItems | null {
  return items.length === 0 ? null : { count: items.length, parts: countedList(items) };
}

function holdsNothingText(unloaded: ReadonlyArray<UnloadedItems | null>): string {
  const parts = unloaded.flatMap((items) => items?.parts ?? []);
  return parts.length === 0
    ? HOLDS_NOTHING
    : `${HOLDS_NOTHING} this app can load (${parts.join(", ")})`;
}

function countedList(items: ReadonlyArray<string>): string {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1);
  return [...counts]
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([what, count]) => (count === 1 ? what : `${what} ×${count}`))
    .join(", ");
}

function lowestYPlates(members: ReadonlyArray<{ readonly pose: PlacementPose }>): number {
  let lowest = Number.POSITIVE_INFINITY;
  for (const { pose } of members) lowest = Math.min(lowest, pose.yPlates);
  return Number.isFinite(lowest) ? lowest : RESTS_ON_TABLE_Y_PLATES;
}

function samePose(a: PlacementPose, b: PlacementPose): boolean {
  return a.x === b.x && a.z === b.z && a.yPlates === b.yPlates && a.rot === b.rot;
}

function byIndex(a: TrackPieceAt, b: TrackPieceAt): number {
  return a.index - b.index;
}

function moveRefusedText(members: number): string {
  return members === 1 ? "Can't move it there." : "Can't move them there.";
}

function loosePartsAmong(members: ReadonlyArray<{ readonly placeable: PartCount }>): number {
  let looseParts = 0;
  for (const { placeable } of members) if (isLoosePart(placeable)) looseParts++;
  return looseParts;
}

function chosenIn({ models, pieces, riders = NOTHING_CARRIED }: GroupEdit): ChosenCounts {
  const looseParts = loosePartsAmong(models) - loosePartsAmong(riders.models);
  return {
    models: models.length - riders.models.length,
    ...(looseParts > 0 && { looseParts }),
    pieces: pieces.length - riders.pieces.length,
  };
}

function moveRefused(edit: GroupEdit): string {
  const { models, pieces } = chosenIn(edit);
  return moveRefusedText(models + pieces);
}

const OFF_THE_RAILS: RailAim = { kind: "off" };

function railSeatOf(aim: RailAim): RailSeat | null {
  return aim.kind === "off" ? null : aim.seat;
}

type ReplayDirection = "undo" | "redo";

function keptSelection(
  members: ReadonlyArray<SelectionMember>,
  { added, removed }: ViewUpdate,
): SelectionMember[] {
  const replaced = new Map(removed.map((model, index) => [model, added[index]]));
  return members.flatMap((member): SelectionMember[] => {
    if (member.kind !== "model" && member.kind !== "child") return [member];
    if (!replaced.has(member.model)) return member.model.handle.live ? [member] : [];
    const model = replaced.get(member.model);
    return model ? [{ ...member, model }] : [];
  });
}

function withBuilder(pose: TaggedPose, builders: ReadonlyMap<number, number> | null): TaggedPose {
  if (!builders || pose.owner === undefined) return pose;
  const { owner: arrived, ...unowned } = pose;
  const owner = arrived === null ? undefined : builders.get(arrived);
  return owner === undefined ? unowned : { ...unowned, owner };
}

function reselected(
  added: ReadonlyArray<PlacedModel>,
  edit: AppliedEdit,
  direction: ReplayDirection,
): ReadonlyArray<PlacedModel> {
  const everyChange = direction === "redo" || edit.kind === "remove";
  const chosen = new Set(
    edit.changes.flatMap(({ placement, from, ridesAlong }) =>
      ridesAlong || (from === null && !everyChange) ? [] : [placement],
    ),
  );
  return added.filter((model) => chosen.has(model.placement));
}

function restoredMembers(
  added: ReadonlyArray<PlacedModel>,
  track: TrackChange,
  trains: ReadonlyArray<ConsistHandle> = [],
): ReadonlyArray<SelectionMember> {
  return [
    ...trains.map((train): SelectionMember => ({ kind: "train", train })),
    ...added.map((model): SelectionMember => ({ kind: "model", model })),
    ...track.lay.flatMap(({ index }): SelectionMember[] =>
      track.ridesAlong?.has(index) ? [] : [{ kind: "track", placement: index }],
    ),
  ];
}

type Writable<T> = { -readonly [K in keyof T]: T[K] };

function writePieceSeatMove(from: Pose16, to: Pose16, out: Writable<SeatMove>): void {
  const before = zeta16ToStuds(from.position);
  const after = zeta16ToStuds(to.position);
  out.turn = ((to.heading - from.heading) * 2 * HALF_TURN_RADIANS) / HEADINGS_PER_TURN;
  out.fromX = before.x * STUD_LDU;
  out.fromZ = before.z * STUD_LDU;
  out.toX = after.x * STUD_LDU;
  out.toZ = after.z * STUD_LDU;
  out.liftLdu = 0;
}

function movingPieceMember(pieces: ReadonlyArray<PieceMember>, placement: number): number | null {
  for (let member = 0; member < pieces.length; member++) {
    if (pieces[member]?.index === placement) return member;
  }
  return null;
}

function addedTrains(edit: AppliedEdit): ReadonlyArray<ConsistHandle> {
  return edit.consists.flatMap((change) =>
    change.added && !change.ridesAlong ? [change.added] : [],
  );
}

interface EditSample {
  readonly item: string;
  readonly rot: number;
  readonly x: number;
  readonly z: number;
}

interface EditExtra {
  readonly object?: string;
  readonly changes: ReadonlyArray<Change>;
  readonly reasons: ReadonlyArray<Reason>;
}

interface TableLayoutMove {
  readonly carried: { readonly edit: GroupEdit; readonly placement: GroupPlacement } | null;
  readonly reasons: ReadonlyArray<Reason>;
}

interface PendingAction extends EditSample {
  readonly step: HistoryStep;
  readonly action: EditAction;
  readonly startMs: number;
  readonly rebuiltMs: number;
  readonly report: RebuildReport;
}

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

const FILL: OutcomeAction = { name: "Fill", done: "Filled", refused: "Can't fill" };
const LAY_TRACK: OutcomeAction = {
  name: "Lay track",
  done: "Laid",
  refused: "Can't lay track",
};
const PLACE_RAMPS: OutcomeAction = { name: "Place ramps", done: "Placed" };
const DRAW_TRACK: OutcomeAction = { name: "Draw track", done: "Drew track" };
const THROW_SWITCH: OutcomeAction = { name: "Throw the switch", done: "Threw the switch" };
const SWAP_SWITCH_HAND: OutcomeAction = {
  name: "Swap the switch's hand",
  done: "Swapped the switch's hand",
};
const DELETE: OutcomeAction = { name: "Delete", done: "Deleted" };
const RENAME: OutcomeAction = { name: "Rename", done: "Renamed" };
const CARRIED_TRAIN_KEEPS_NAME =
  "This train is part of a model, so it can't be given a name of its own.";
const TAKE_OUT: OutcomeAction = { name: "Take out", done: "Took out" };
const MOVE_TO: OutcomeAction = { name: "Move to", done: "Moved" };
const MOVE_TABLE_AND_LAYOUT: OutcomeAction = {
  name: "Move the table and what stands on it",
  done: "Moved",
};
const TABLE_ALONE = 'untick "Dragging a table moves what stands on it" to move the table alone';

function leavesHeldBack(left: ReadonlyArray<SelectionMember>): string {
  const tracks = left.filter((member) => member.kind === "track").length;
  const models = left.length - tracks;
  const parts: string[] = [];
  if (models > 0) parts.push(counted(models, "model", "models"));
  if (tracks > 0) parts.push(counted(tracks, "track piece", "track pieces"));
  return `leaves ${parts.join(" and ")} because what ${left.length === 1 ? "it stands" : "they stand"} on stays`;
}

const STANDING_UNKNOWN = "what stands on the table isn't known until every model can be read";
const NO_PLACEMENT_KEYS: ReadonlyArray<PlacementKey> = [];
const REPLACE: OutcomeAction = { name: "Replace the placed copies", done: "Replaced" };
const DOESNT_FIT = "it doesn't fit there";
const HELD_LEAD = /^It /u;
const HELD_LEAD_AFTER_COLON = "it ";
const CLEARED_BY_MOVING: ReadonlySet<string> = new Set([
  CORE_REASON.collides,
  TRACK_REASON.runsInto,
  TRACK_REASON.crossesPiece,
]);

function copiedKind(member: SelectionMember): Subject["kind"] {
  switch (member.kind) {
    case "model":
      return placedKind(member.model.placeable);
    case "track":
      return SUBJECT.trackPiece;
    case "child":
    case "train":
    case "vehicle":
      return SUBJECT.placement;
    default: {
      const unhandled: never = member;
      throw new Error(`unhandled selection member ${String(unhandled)}`);
    }
  }
}

function placeAction(placeable: Placeable): OutcomeAction {
  return { name: "Place", done: "Placed", refused: "Can't place", held: placeable.label };
}

function groupAction(kind: EditKind, kitName: string | null): OutcomeAction {
  if (kitName !== null)
    return {
      name: `Place the kit "${kitName}"`,
      done: "Placed",
      refused: `Can't place the kit "${kitName}"`,
    };
  switch (kind) {
    case "move":
      return { name: "Move", done: "Moved", refused: "Can't move" };
    case "rotate":
      return { name: "Rotate", done: "Rotated", refused: "Can't rotate" };
    default:
      return { name: "Paste", done: "Pasted", refused: "Can't paste" };
  }
}

function blueBrickAction(file: string): OutcomeAction {
  return { name: `Import ${file} as a world`, done: `"${file}" opened as a world`, object: "" };
}

function layoutAction(file: string): OutcomeAction {
  return { name: `Import ${file} as a layout`, done: `Holding ${file} as a layout:` };
}

function heldLayoutOutcome(
  placeables: ReadonlyArray<Placeable>,
  omitted: ReadonlyArray<Reason>,
): Outcome {
  const subjects = placeables.map((placeable, index) => ({
    kind: SUBJECT.catalogItem,
    id: `${index}`,
    name: placeable.label,
  }));
  const held: Change = { kind: "extension", code: CHANGE.held, subjects };
  const skipped: Change[] = omitted.map(({ subjects: [piece] }, index) => ({
    kind: "skipped",
    ...(piece ? { subject: piece } : {}),
    count: 1,
    reason: index,
  }));
  return settleOutcome([held, ...skipped], omitted, "refused");
}

interface RaisedChoice {
  readonly view: PlanLevelView;
  readonly plates: number;
  readonly refusal: Reason;
}

function nothingOnLevel(level: string): string {
  return `Nothing on ${level} under the pointer`;
}

function explained(detail: string): Reason {
  return { code: REASON.explained, subjects: [], detail };
}

interface SettledFill {
  readonly text: string | null;
  readonly cause: Reason | null;
}

const NO_EXTRA: EditExtra = { changes: [], reasons: [] };

function withLoopClosed(extra: EditExtra | null): EditExtra {
  const base = extra ?? NO_EXTRA;
  return {
    ...base,
    changes: [...base.changes, { kind: "extension", code: CHANGE.loopClosed, subjects: [] }],
  };
}

function placedKind(placed: PartCount): Subject["kind"] {
  return isLoosePart(placed) ? SUBJECT.loosePart : SUBJECT.placement;
}

function blockedStudsInTables(
  blocks: ReadonlyArray<number>,
  tables: ReadonlyArray<LduRect>,
): number {
  const blockedStuds = new Set<string>();
  for (let b = 0; b < blocks.length; b += 4) {
    const left = blocks[b] ?? 0;
    const top = blocks[b + 1] ?? 0;
    const inTable = tables.some(
      (t) =>
        left >= t.minX && top >= t.minZ && left + STUD_LDU <= t.maxX && top + STUD_LDU <= t.maxZ,
    );
    if (inTable) blockedStuds.add(`${left},${top}`);
  }
  return blockedStuds.size;
}

function fillSkips(
  { refused, alreadyThere, reason: refusal }: FillResult,
  cause: Reason | null,
  tile: PartCount,
): EditExtra {
  const subject = { kind: placedKind(tile), id: "tile" };
  const skipped: Change[] = [];
  const reasons: Reason[] = [];
  if (refused > 0) {
    reasons.push(cause ?? explained(refusal ?? "it doesn't fit there"));
    skipped.push({ kind: "skipped", subject, count: refused, reason: reasons.length - 1 });
  }
  if (alreadyThere > 0) {
    reasons.push(reasonFor(REASON.alreadyThere));
    skipped.push({ kind: "skipped", subject, count: alreadyThere, reason: reasons.length - 1 });
  }
  return { changes: skipped, reasons };
}

function riderLost(rider: string, fresh: Placeable): string {
  return `${rider} rests on it or connects through it, and the new ${fresh.label} wouldn't hold ${rider} there`;
}

function studCount(ldu: number): string {
  const n = Math.round(Math.abs(ldu) / STUD_LDU);
  return `${n} ${n === 1 ? "stud" : "studs"}`;
}

function besideCopy(
  copy: { readonly x: number; readonly z: number },
  other: { readonly x: number; readonly z: number },
): string {
  const dx = other.x - copy.x;
  const dz = other.z - copy.z;
  if (dx === 0 && dz === 0) return "in the same spot";
  const steps = [
    dx === 0 ? null : `${studCount(dx)} to the ${dx > 0 ? "right" : "left"}`,
    dz === 0 ? null : `${studCount(dz)} ${dz > 0 ? "in front" : "behind"}`,
  ].filter((step) => step !== null);
  return `beside it, ${steps.join(" and ")}`;
}

function keptSkips(kept: ReadonlyArray<KeptCopyView>): EditExtra {
  return {
    reasons: kept.map(({ x, z, reason }) => explained(`The copy at ${studsAt(x, z)}: ${reason}`)),
    changes: kept.map((_, index) => ({
      kind: "skipped",
      subject: { kind: SUBJECT.placement, id: `kept ${index}` },
      count: 1,
      reason: index,
    })),
  };
}

function emptyFillOutcome(result: FillResult, { changes: skipped, reasons }: EditExtra): Outcome {
  if (reasons.length === 0) {
    return settleOutcome([], [explained(result.reason ?? "nothing fits there")], "refused");
  }
  return settleOutcome(skipped, reasons, result.refused === 0 ? "no-change" : "refused");
}

function editLabel(edit: EditSummary | null): string | null {
  if (edit === null) return null;
  switch (edit.kind) {
    case "place":
      return "place";
    case "rotate":
      return "rotate";
    case "move":
      return "move";
    case "remove":
      return "delete";
    case "take-out":
      return "take out";
    case "fill":
      return `fill (${counted(edit.placements, "placement", "placements")})`;
    case "replace":
      return edit.pieces > 0
        ? `replace ${counted(edit.pieces, "piece", "pieces")}`
        : `replace ${counted(edit.placements, "placed copy", "placed copies")}`;
    case "lay-track": {
      const laid = `lay ${counted(edit.pieces, "piece", "pieces")}`;
      return edit.lifted === 0 ? laid : `${laid} in place of ${edit.lifted}`;
    }
    case "throw-switch":
      return "throw switch";
    case "swap-switch":
      return "swap switch hand";
    case "plan":
      return "plan edit";
    case "note":
      return "note edit";
    case "event":
      return "event details";
    case "station":
      return "stations";
    case "label":
      return edit.trainRename ? "rename train" : "name and owner";
    case "move-to-layer":
      return `move ${counted(edit.members, "item", "items")} to another layer`;
    case "open-plan":
      return `open plan (${counted(edit.placements, "placement", "placements")}, ${counted(edit.pieces, "track piece", "track pieces")})`;
    case "layer":
      return layerEditLabel(edit.action, edit.name);
    case "group":
      return groupEditLabel(edit.action, edit.names);
    default: {
      const unhandled: never = edit;
      throw new Error(`unhandled edit ${JSON.stringify(unhandled)}`);
    }
  }
}

function layerEditLabel(action: LayerAction, name: string): string {
  switch (action) {
    case "create":
      return `new layer "${name}"`;
    case "rename":
      return `rename layer to "${name}"`;
    case "move":
      return `reorder layer "${name}"`;
    case "show":
      return `show layer "${name}"`;
    case "hide":
      return `hide layer "${name}"`;
    case "lock":
      return `lock layer "${name}"`;
    case "unlock":
      return `unlock layer "${name}"`;
    case "opacity":
      return `layer "${name}" opacity`;
    case "remove":
      return `remove layer "${name}"`;
    default: {
      const unhandled: never = action;
      throw new Error(`unhandled layer action ${String(unhandled)}`);
    }
  }
}

function groupName(table: GroupTable): string {
  return firstNumberedName("Group", new Set(table.groups.map((group) => group.name)));
}

function owningGroups(
  table: GroupTable,
  chosen: ReadonlySet<number>,
  owner: number | null,
): Decoded<GroupTableChange | null> {
  let after = table;
  const changed: number[] = [];
  for (const group of table.groups) {
    if (table.outermost(group.id) !== group.id || !chosen.has(group.id)) continue;
    if ((group.owner ?? null) === owner) continue;
    const next = after.relabelled(group.id, { name: group.name, owner });
    if (!next.ok) return next;
    after = next.value;
    changed.push(group.id);
  }
  if (changed.length === 0) return { ok: true, value: null };
  return { ok: true, value: { action: "label", groups: changed, before: table, after } };
}

export interface BuilderHoldings {
  readonly models: number;
  readonly track: number;
}

const HEX_RADIX_OF_SWATCH = 16;

function swatchSrgb(hex: string): number {
  return Number.parseInt(hex.slice(1), HEX_RADIX_OF_SWATCH);
}

function patchedLabels(labels: PlacementLabels, patch: SelectionLabelPatch): PlacementLabels {
  const name = patch.name === undefined ? labels.name : patch.name.trim() || undefined;
  const owner = patch.owner === undefined ? labels.owner : (patch.owner ?? undefined);
  return {
    ...(owner === undefined ? {} : { owner }),
    ...(name === undefined ? {} : { name }),
    ...(labels.offGrid === undefined ? {} : { offGrid: labels.offGrid }),
  };
}

function groupEditLabel(action: GroupingAction, names: ReadonlyArray<string>): string {
  switch (action) {
    case "group":
      return `group "${names.join('", "')}"`;
    case "ungroup":
      return names.length === 1
        ? `ungroup "${names[0] ?? ""}"`
        : `ungroup ${counted(names.length, "group", "groups")}`;
    case "label":
      return `name and owner of group "${names.join('", "')}"`;
    default: {
      const unhandled: never = action;
      throw new Error(`unhandled group action ${String(unhandled)}`);
    }
  }
}

export interface UnloadedPlace {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly layer: number;
}

export interface UnloadedView {
  readonly id: string;
  readonly what: string;
  readonly label: string;
  readonly at: UnloadedPlace | null;
}

function unloadedLabels(
  unloaded: ReadonlyArray<UnloadedView>,
  layers: Pick<LayerTable, "isHidden">,
): LabelView[] {
  return unloaded.flatMap(({ id, what, at }) => {
    if (!at || layers.isHidden(at.layer)) return [];
    const { x, y, z } = at;
    return [
      { id: `unloaded ${id}`, kind: "unloaded" as const, text: `Not loaded: ${what}`, x, y, z },
    ];
  });
}

function studText(ldu: number): number {
  return ldu / STUD_LDU;
}

function trackRecordSpot({ position }: TrackRecordV2): Pick<UnloadedPlace, "x" | "z"> {
  const studs = zeta16FloorStuds(decodeTrackPosition(position));
  return { x: Number(studs.x) * STUD_LDU, z: Number(studs.z) * STUD_LDU };
}

function withoutRecords<T extends object>(
  current: ReadonlyArray<T>,
  removed: ReadonlyArray<T>,
  key: (record: T) => string,
): T[] {
  const result = [...current];
  for (const record of removed) {
    let index = result.indexOf(record);
    if (index < 0) {
      const wanted = key(record);
      index = result.findLastIndex((candidate) => key(candidate) === wanted);
    }
    if (index >= 0) result.splice(index, 1);
  }
  return result;
}

function quarterTurn(yaw: number): number {
  return ((Math.round(yaw / (Math.PI / 2)) % 4) + 4) % 4;
}

interface RefusedPlacement {
  readonly refId: number;
  readonly colorId: number;
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly rot: number;
}

type StoredRecords = Pick<StoredContents, "shards" | "consists">;
type StoredItem = Pick<PlacementRecordV2, "ref" | "color">;
type ResolveItem = (ref: string, color: number) => PlacementTarget | null;

function storedItems({ shards, consists }: StoredRecords): ReadonlyArray<StoredItem> {
  return [
    ...shards.flatMap((shard) => shard.placements),
    ...consists.flatMap((consist) => [consist, ...(consist.coupled ?? [])]),
  ];
}

interface RestoredConsists {
  readonly poses: ReadonlyArray<ConsistPose>;
  readonly unresolved: ReadonlyArray<ConsistRecordV1>;
}

interface RestoredWorld {
  readonly consists: ReadonlyArray<ConsistPose>;
  readonly world: World;
  readonly handles: ReadonlyArray<PlacementHandle>;
  readonly unresolved: ReadonlyArray<PlacementRecordV2>;
  readonly unresolvedTrack: ReadonlyArray<TrackRecordV2>;
  readonly unresolvedConsists: ReadonlyArray<ConsistRecordV1>;
}

function laidOrder(records: ReadonlyArray<TrackRecordV2>, from = 0): TrackRecordV2[] {
  return records.map((record, position) => ({ ...record, index: from + position }));
}

function sameModels(a: ReadonlyArray<PlacedModel>, b: ReadonlyArray<PlacedModel>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function changesAny<T extends object>(state: T, patch: Partial<T>): boolean {
  for (const key in patch) {
    if (!Object.is(patch[key], state[key])) return true;
  }
  return false;
}

function sameHover(a: HoverView | null, b: HoverView | null): boolean {
  if (a === null || b === null) return a === b;
  return a.x === b.x && a.z === b.z && a.yPlates === b.yPlates;
}

const NO_LOW_CLEARANCE: ReadonlyMap<number, PlateHeights> = new Map();
const NO_RAISED_TRACK: ReadonlyMap<number, number> = new Map();
const NO_PLACEMENT_POSES: ReadonlyArray<PlacementPose> = [];
const AT_ORIGIN: Pose16 = pose16(ZETA16_ZERO, 0);

function pieceBoxOf({ minX, minY, minZ, maxX, maxY, maxZ }: WorldBox): PieceBox {
  return [minX, minY, minZ, maxX, maxY, maxZ];
}

function worldBoxOf(posed: Float64Array): WorldBox {
  const [minX = 0, minY = 0, minZ = 0, maxX = 0, maxY = 0, maxZ = 0] = posed;
  return { minX, minY, minZ, maxX, maxY, maxZ };
}
const NO_LABELS: ReadonlyArray<LabelView> = [];

interface ReachBox {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
}

function footprintMeetsBox(vehicle: VehicleFootprint, box: WorldBox): boolean {
  if (vehicle.topLdu <= box.minY || box.maxY <= vehicle.railTopLdu) return false;
  const rect = Float64Array.of(
    box.minX,
    box.minZ,
    box.maxX,
    box.minZ,
    box.maxX,
    box.maxZ,
    box.minX,
    box.maxZ,
  );
  return outlinesOverlap(vehicle.outline, 0, 0, rect, 0, 0);
}

function labelsNeedUpdate(previous: EditorSnapshot, next: EditorSnapshot): boolean {
  if (next.mode !== previous.mode || next.selection !== previous.selection) return true;
  if (next.unloaded !== previous.unloaded) return true;
  if (next.track !== previous.track) return true;
  return (
    next.mode === "place" &&
    (!sameHover(next.hover, previous.hover) ||
      next.ghostRot !== previous.ghostRot ||
      next.activeItem !== previous.activeItem)
  );
}

const ENVELOPE_STEP_LDU = 4;
const ENVELOPE_LIFT_LDU = 4;

class ClearancePose {
  x = 0;
  z = 0;
  yPlates = 0;
  rot = 0;

  takeFrom(handle: PlacementHandle): void {
    this.x = handle.x;
    this.z = handle.z;
    this.yPlates = handle.yPlates;
    this.rot = handle.rot;
  }

  standsAt(handle: PlacementHandle): boolean {
    return (
      this.x === handle.x &&
      this.z === handle.z &&
      this.yPlates === handle.yPlates &&
      this.rot === handle.rot
    );
  }
}

class ClearanceRecord extends ClearancePose {
  model = -1;
  revision = -1;
  seen = 0;
  verdict: TrainClearance | null = null;
  block: TrainBlock | null = null;
}

class BlockList {
  count = 0;
  readonly ids: number[] = [];
  readonly owners: Array<PlacedModel | null> = [];
  readonly blocks: Array<TrainBlock | null> = [];

  push(model: PlacedModel, block: TrainBlock): void {
    this.ids[this.count] = model.id;
    this.owners[this.count] = model;
    this.blocks[this.count] = block;
    this.count++;
  }

  sameAs(other: BlockList): boolean {
    if (this.count !== other.count) return false;
    for (let k = 0; k < this.count; k++) {
      if (this.ids[k] !== other.ids[k] || this.blocks[k] !== other.blocks[k]) return false;
    }
    return true;
  }

  copy(from: BlockList): void {
    for (let k = 0; k < from.count; k++) {
      this.ids[k] = from.ids[k] ?? -1;
      this.owners[k] = from.owners[k] ?? null;
      this.blocks[k] = from.blocks[k] ?? null;
    }
    for (let k = from.count; k < this.count; k++) {
      this.owners[k] = null;
      this.blocks[k] = null;
    }
    this.count = from.count;
  }
}

class PublishedClearance {
  ever = false;
  kind: TrainClearanceView["state"] = "noTrains";
  trains: ReadonlyArray<string> = NO_TRAIN_NAMES;
  reason: string | null = null;
  checking = false;
  readonly blocks = new BlockList();
}

const CLEARANCE_RECORD_SLOTS = 64;

const NO_TRAIN_NAMES: ReadonlyArray<string> = [];
const CHECKING_GAP: TrainClearanceGap = { kind: "checking" };

function trainBlockOf(verdict: TrainClearance): TrainBlock | null {
  switch (verdict.kind) {
    case "clear":
      return null;
    case "blocks":
      return { train: verdict.train, piece: verdict.where, proved: true };
    case "unsure":
      return { train: verdict.trains.join(", ") || "a train", piece: null, proved: false };
    default: {
      const unhandled: never = verdict;
      throw new Error(`unhandled train clearance ${String(unhandled)}`);
    }
  }
}

function isImportLineOf(result: ImportedFileResult, line: ModelImportView): boolean {
  if (line.item === null) return result.file === line.file;
  return (result.kind === "added" || result.kind === "already") && result.item === line.item;
}

interface ShownMixedRails {
  readonly drawing: TrackDrawing;
  readonly version: number;
  readonly carried: ModelTrackEnds["pieces"];
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
  readonly rot: LatticePose["rot"];
  readonly mixed: TrackMixed | null;
}

interface ShownGroupRails {
  readonly held: HeldGroup;
  readonly drawing: TrackDrawing;
  readonly rails: CarriedRails | null;
  placement: GroupPlacement;
  version: number;
  mixed: RailMismatch | null;
}

interface HeldTrackMiss {
  track: ModelTrackEnds | null;
  drawing: TrackDrawing | null;
  version: number;
  x: number;
  z: number;
  yPlates: number;
  rot: number;
  miss: TrackMissed | null;
}

const LIBRARY_PART_ITEM = /^(?<part>ldraw:.+)@(?<color>\d+)$/u;
const MODEL_HOLDER = "model:";
const TRACK_HOLDER = "track:";

class ItemPartLines implements PartSink {
  private readonly counted = new Map<string, BomLine>();

  constructor(private readonly parts: ReadonlyArray<PartAsset>) {}

  add(partIndex: number, ldrawColor: number, quantity: number): void {
    const part = this.parts[partIndex]?.id;
    if (part === undefined)
      throw new RangeError(`part index ${partIndex} is not in the part table`);
    const key = `${part}\u0000${ldrawColor}`;
    const known = this.counted.get(key);
    this.counted.set(key, { part, ldrawColor, quantity: (known?.quantity ?? 0) + quantity });
  }

  lines(): ReadonlyArray<BomLine> {
    return [...this.counted.values()];
  }
}

const STAMP_TEXT = new TextEncoder();
const STAMP_DIGEST = /^[0-9a-f]{64}$/;
let stampBytes = new Uint8Array(4096);

function digestText(text: string): Promise<string> {
  const bytes = STAMP_TEXT.encodeInto(text, stampBytes);
  if (bytes.read < text.length) {
    stampBytes = new Uint8Array(Math.max(stampBytes.length * 2, text.length * 3));
    return digestText(text);
  }
  return contentSha256(stampBytes.subarray(0, bytes.written));
}

function chunkStamp(world: World, chunk: ChunkView, refs: ReadonlyArray<string>): string {
  const name = world.nameIn(chunk);
  const parts: string[] = [String(chunk.key)];
  for (let slot = 0; slot < chunk.count; slot++) {
    if (((chunk.flags[slot] ?? 0) & SLOT_LIVE) === 0) continue;
    const refId = chunk.refId[slot] ?? 0;
    parts.push(
      `${refs[refId] ?? ""},${chunk.colorId[slot]},${chunk.x[slot]},${chunk.z[slot]},${chunk.yPlates[slot]},${chunk.rot[slot]},${chunk.layer[slot]},${groupAt(chunk, slot)},${ownerAt(chunk, slot)},${name(slot)}`,
    );
  }
  const [key, ...placements] = parts;
  return [key, ...placements.toSorted()].join(";");
}

@injectable()
export class Editor implements IEditor, IEditedWorld {
  private readonly listeners = new Set<() => void>();
  private boxedCause: Reason | null = null;
  private boxedPlaced = -1;
  private boxedTrack = -1;
  private boxedBlockers: ReadonlyArray<WorldBox> = NO_BLOCKER_BOXES;
  private ledMemberCause: LedMemberCause | null = null;
  private readonly blockerModels = new Map<string, PlacedModel>();
  private state: EditorSnapshot = {
    status: "loading",
    error: null,
    startNotice: null,
    loadMs: null,
    backend: null,
    catalog: [],
    catalogSkipped: [],
    trackNotDrawable: [],
    trackTools: [],
    trackBrushes: [],
    trackCategory: null,
    mode: "select",
    activeItem: null,
    importRetry: null,
    openingFile: null,
    worldRetry: null,
    ghostRot: 0,
    hover: null,
    selection: null,
    selectionRefusal: null,
    takingOut: null,
    insideView: "off",
    insideViewMessage: null,
    selectionFilter: ANY_SELECTION,
    keyboardCursor: null,
    hoverPick: null,
    selectionOpensJoins: 0,
    selectionLeaves: NO_LEFT_JOINS,
    selectionNote: null,
    selectionJoins: null,
    gesture: null,
    clipboard: 0,
    placements: 0,
    history: {
      undo: null,
      redo: null,
      undoLabel: null,
      redoLabel: null,
      undoTitle: null,
      redoTitle: null,
      undoDepth: 0,
      redoDepth: 0,
    },
    lastLatency: null,
    joinSerial: 0,
    lastUse: null,
    lastSwap: null,
    lastImport: null,
    holdSerial: 0,
    holdFromKeyboard: false,
    latencies: [],
    studs: null,
    tier: null,
    farTier: "loading",
    farTierError: null,
    pendingItem: null,
    pickCue: null,
    meshes: {
      detailedPartMeshes: NO_MESHES,
      farPartMeshes: NO_MESHES,
      farModelMeshes: NO_MESHES,
      undrawnParts: [],
      requestedMeshFailed: false,
    },
    measuring: false,
    measurement: null,
    credits: null,
    roads: EMPTY_ROADS,
    showJoins: true,
    colourByBuilder: false,
    shadows: false,
    allowThirdParty: false,
    thirdPartyVendors: [],
    thirdPartyCatalog: [],
    thirdPartyRefusal: null,
    showGrid: true,
    display: DEFAULT_DISPLAY,
    snapRoads: true,
    placementMode: "assist",
    placementModeOverride: false,
    snap: null,
    track: null,
    bundleVersion: null,
    world: null,
    worlds: [],
    kits: [],
    fileError: null,
    fileNote: null,
    storageError: null,
    storageWarnings: [],
    readOnly: false,
    savedElsewhere: false,
    opening: null,
    loadingLibrary: null,
    unsavedEdits: false,
    storageKept: "unknown",
    importCompaction: { status: "waiting" },
    catalogError: null,
    frameRefusal: null,
    movedParts: null,
    unloadedParts: null,
    unloaded: [],
    coldStartMs: null,
    modelImport: null,
    importReports: new Map(),
    studChecks: 0,
    engine: { layout: { state: "loading" } },
    trainClearance: { state: "noTrains", trains: [], blocked: [], gap: null, checking: false },
    connectorGaps: [],
    queuedPlacement: null,
    trains: [],
    notRunning: [],
    heldVehicleIssue: null,
    heldVehicleRuns: false,
    rulers: 0,
    rulerDraft: false,
    hoveredTable: null,
    activePlan: null,
    tableDrag: false,
    tablePress: null,
    drawingAisles: false,
    pressedTable: null,
    tableStoppedAt: null,
    armedTable: null,
    noteTool: null,
    fillGridStuds: DEFAULT_FILL_GRID_STUDS,
    fillPlateLoads: 0,
    fillDraft: null,
    lastFill: null,
    labels: [],
    ghostSettled: false,
  };
  private world = new World();
  private consists = new ConsistLayout();
  private readonly carriedTrack: CarriedTrackSource = (placeable, at) =>
    this.trackWorld.carriedTrackAt(placeable, at);
  private readonly heldPlan = new HeldPlanCheck(this.carriedTrack, (placeable) =>
    this.trackWorld.carriedInstances(placeable),
  );
  private readonly heldGroupPlan = new HeldPlanCheck(this.carriedTrack, (placeable) =>
    this.trackWorld.carriedInstances(placeable),
  );
  private readonly movedPlanPieces = new MovedPlanPieces();
  private readonly placedCounts = new PlacedCounts();
  private readonly worldList = new ListRevision();
  private partsRevision = 0;
  private placedRevision = 0;
  private readonly placeableItemParts = new WeakMap<Placeable, ItemParts>();
  private readonly trackItemParts = new Map<string, ItemParts>();
  private selectionRevision = 0;
  private worldsForgotten = 0;
  private holdingsCache: {
    readonly revision: number;
    readonly holdings: ReadonlyMap<number, BuilderHoldings>;
  } | null = null;
  private history: EditHistory;
  private groupTable = GroupTable.empty;
  private unresolved: ReadonlyArray<PlacementRecordV2> = [];
  private readonly unloadedIds = new WeakMap<object, string>();
  private readonly unloadedCounts = new Map<string, number>();
  private leftOut: ReadonlyArray<LeftOutPieceV2> = NO_LEFT_OUT;
  private stationList: ReadonlyArray<StationRecordV1> = NO_STATIONS;
  private stationRouteList: ReadonlyArray<StationRouteV1> = NO_STATION_ROUTES;
  private stationNextId = 0;
  private reportedStranded = new Set<number>();
  private unresolvedTrack: ReadonlyArray<TrackRecordV2> = [];
  private unresolvedConsists: ReadonlyArray<ConsistRecordV1> = [];
  private olderNumbers = false;
  private readonly pickedLayers = {
    isHidden: (layer: number): boolean => {
      const taken = this.state.selectionFilter.layer;
      return (taken !== null && layer !== taken) || this.layers.table().isHidden(layer);
    },
  };
  private readonly layerLocks: LayerLocks = { isLocked: (layer) => this.layers.isLocked(layer) };
  private lockedInBox: ReadonlyArray<SelectionMember> = NO_MEMBERS;
  private boxRule: BoxRule = "inside";
  private readonly consistRefs = new Map<ConsistHandle, ConsistRef>();
  private activeTrain: PlayModel | null = null;
  private railDragging = false;
  private trainAim: RailAim | null = null;
  private playView = false;
  private ghostOnRails = false;
  private readonly ray = new Float64Array(RAY_FLOATS);
  private readonly boxSeatAnswer = new Int32Array(7);
  private readonly tileRay = new Float64Array(RAY_FLOATS);
  private readonly check: PlacementCheck = {
    aim: null,
    yPlates: 0,
    refusal: null,
    trackBlock: null,
  };
  private catalogItems: ReadonlyArray<CatalogItemView> = [];
  private thirdPartyItems: ReadonlyArray<CatalogItemView> = [];
  private bundleColors: ReadonlyArray<BundleColor> | null = null;
  private placed: PlacedChunks;
  private active: Placeable | null = null;
  private activeRefId = -1;
  private readonly tableCover: TilingCover = { bare: 0, tiles: new Int32Array(0) };
  private fillAwaited: { readonly planId: string } | null = null;
  private readonly selection = new Selection();
  private readonly movedEnds = new MovedTrackEnds();
  private readonly grouping = new GroupSelection({
    table: () => this.groupTable,
    models: () => this.placed.models(),
    track: () => this.trackWorld.drawing(),
  });
  private readonly views: SelectionViews = {
    model: (model) => this.modelView(model),
    child: (model, node) => this.childView(model, node),
    piece: (placement) => this.pieceView(placement),
    train: (train) => this.trainView(train),
    vehicle: (train, member) => this.vehicleView(train, member),
    grouping: (members) => this.grouping.summary(members),
    modelSize: (model) => this.catalog.placeableSize(model.placeable),
    labels: (members, grouping) => this.selectionLabels(members, grouping),
    layer: (members) => this.selectionLayer(members),
  };
  private gesture: BoxDrag | HeldGroup | HeldTrain | null = null;
  private pointerPressed = false;
  private shownHeld: {
    held: HeldGroup;
    placement: GroupPlacement;
    cursor: { readonly dx: number; readonly dz: number };
    trackJoins: number;
    gesture: BoxDrag | HeldGroup | HeldTrain | null;
  } | null = null;
  private copied: Copied | null = null;
  private readonly deferredSwaps: Array<[Placeable, Placeable]> = [];
  private readonly retriedSwaps = new WeakSet<Placeable>();
  private stepTitles = new Map<number, string>();
  private readonly stampChunks = new Map<
    number,
    { readonly revision: number; readonly digest: string }
  >();
  private stampWorld: World | null = null;
  private stampRefs: ReadonlyArray<string> | null = null;
  private worldsLoaded = 0;
  private readonly worldClosedListeners: Array<() => void> = [];
  private readonly trainIds = new WeakMap<ConsistHandle, number>();
  private trainSerial = 0;
  private readonly trainSlots = new WeakMap<ConsistRef, number>();
  private readonly looseTrainSlots = new WeakMap<ConsistHandle, number>();
  private trainSlotSerial = 0;
  private readonly subjectNames: EditSubjectNames = {
    placement: (refId) => this.placeableAt(refId).label,
    isLoosePart: (refId) => isLoosePart(this.placeableAt(refId)),
    train: (pose) => this.trainLabelOf(pose),
    trainId: (handle) => {
      const known = this.trainIds.get(handle);
      if (known !== undefined) return String(known);
      this.trainSerial += 1;
      this.trainIds.set(handle, this.trainSerial);
      return String(this.trainSerial);
    },
  };
  private readonly boxQuad = new Float64Array(QUAD_FLOATS);
  private readonly groundScratch = new Float64Array(2);
  private readonly aimGround = new Float64Array(2);
  private readonly reachScratch = new Float64Array(REACH_FLOATS);
  private readonly reachSpan = new Float64Array(2);
  private readonly heldAimShift = new Float64Array(HELD_AIM_FLOATS);
  private readonly cellNdc = new Float64Array(2);
  private readonly screenNdc = new Float64Array(6);
  private readonly probeRay = new Float64Array(RAY_FLOATS);
  private hoveredMember: SelectionMember | null = null;
  private readonly hoverHit = new MemberHit();
  private readonly hoveredHit = new MemberHit();
  private hoverStale = true;
  private readonly clickHit = new MemberHit();
  private readonly trainHit: RailPick = { handle: null, member: 0, t: Number.POSITIVE_INFINITY };
  private readonly pieceHit: TrackPieceHit = {
    placement: NO_TRACK_PLACEMENT,
    distance: Number.POSITIVE_INFINITY,
  };
  private readonly heldStageBox = new Float64Array(BOX_FLOATS);
  private shownTrackRoom: TrackRoom | null = null;
  private readonly carriedHeldBox = new Float64Array(BOX_FLOATS);
  private readonly carriedJoinBox = new Float64Array(BOX_FLOATS);
  private readonly boxedPlacements: number[] = [];
  private ghostRot = 0;
  private placeRot = 0;
  private snapTurnTaken = false;
  private readonly heldFacing = new HeldStreetFacing();
  private readonly heldTurns = new Map<string, number>();
  private turnDirection: TurnDirection = 1;
  private hoverX = 0;
  private hoverZ = 0;
  private railRefusal: string | null = null;
  private railWaiting: string | null = null;
  private queuedClick: QueuedClick | null = null;
  private tippedClickHover: { hovering: boolean; deferred: boolean } | null = null;
  private layoutWaits = false;
  private shownEdits = 0;
  private modelTrackOwed = false;
  private editing = 0;
  private activeEdit: (() => void) | null = null;
  private pendingTrackRaise: {
    owner: (() => void) | null;
    raised: number | null;
    heightApplied: boolean;
  } | null = null;
  private readonly queuedEdits: Array<() => void> = [];
  private roadReportOwed = false;
  private roadFollowUpsOwed = false;
  private readonly deferredWork = new Map<string, () => void>();
  private handSwapAwaitingShapes: AwaitedHandSwap | null = null;
  private queuedGroup: QueuedGroupCommit | null = null;
  private readonly afterQueuedClick: Array<() => void> = [];
  private trackPutDowns = 0;
  private readonly pick = new CursorPick();
  private readonly surface = new Float64Array(3);
  private readonly aimedSurface = new Float64Array(3);
  private readonly topFaceShift = new Float64Array(2);
  private readonly sideRay = new Float64Array(6);
  private readonly sideRayNdc = new Float64Array(RAY_NDC_FLOATS);
  private readonly tilePose = { x: 0, z: 0, yPlates: 0, rot: 0 };
  private readonly tileChoice = placementChoice();
  private readonly groupChoice = placementChoice();
  private readonly memberRanking = new MemberRanking();
  private readonly liftChoice = placementChoice();
  private readonly liftNeighbours: PlacedModel[] = [];
  private readonly liftSupports: PlacedModel[] = [];
  private readonly pierGround = new PierGround({
    touching: (box, out) => this.placed.touching(box, out),
  });
  private readonly liftSupportModels: LiftSupport[] = [];
  private readonly liftPlateBoxes = new Map<number, Float64Array>();
  private readonly liftPartBoxes = new Map<number, Float64Array>();
  private readonly roadIndex = new RoadIndex({ topBoxesOf });
  private readonly liftCover = new LiftVerdicts(this.roadIndex.worldOf);
  private readonly liftRefill = new LiftVerdicts(this.roadIndex.worldOf);
  private readonly refillTiles = new RefillTiles();
  private readonly refillPlateCache = new WeakMap<Placeable, RefillPlates>();
  private readonly refillLoads = new WeakMap<Placeable, "loading" | "settled">();
  private tableFillLoading = false;
  private borrowingFillPlate = false;
  private refillPending = false;
  private refillAwaited = false;
  private readonly flatCover = new LiftVerdicts(this.roadIndex.worldOf);
  private readonly liftNearby: PlacedModel[] = [];
  private liftNearbyCount = 0;
  private liftSteps = new Float64Array(0);
  private readonly liftTrack: number[] = [];
  private readonly liftPieces: number[] = [];
  private readonly liftPiecePlates: PlacedModel[] = [];
  private keptGroupPlacement: {
    readonly source: PlacementHover;
    readonly view: PlacementHover;
  } | null = null;
  private readonly cursorLift = new LiftUnderScratch();
  private readonly stepLift = new LiftUnderScratch();
  private readonly fillLifted = new LiftedModels();
  private readonly fillPose = { x: 0, z: 0, yPlates: 0, rot: 0 };
  private readonly fillRefills: PlacementRequest[] = [];
  private readonly fillHeld: HeldSupport[] = [];
  private readonly fillAlsoHeld: HeldSupport[] = [];
  private readonly fillSpans: FillLiftSpan[] = [];
  private readonly fillStaged: number[] = [];
  private readonly fillSpanTiles = new Set<number>();
  private readonly fillTileMemo = new FillMemoBuckets();
  private fillEarlierKey = 0;
  private fillEarlierKeyBefore = 0;
  private fillEarlierTiles = 0;
  private fillEarlierX = new Int32Array(32);
  private fillEarlierZ = new Int32Array(32);
  private fillEarlierY = new Int32Array(32);
  private fillEarlierState = new Uint8Array(32);
  private fillEarlierSpanX = new Int32Array(32);
  private fillEarlierSpanZ = new Int32Array(32);
  private readonly fillSeenSpans = new Set<number>();
  private readonly fillSpanChunks = new FillSpanChunks();
  private readonly fillRebuiltLifts = new LiftedModels();
  private readonly fillRebuiltRefills: PlacementRequest[] = [];
  private fillFreeHeld: HeldSupport | null = null;
  private fillLiftReason: Reason | null = null;
  private fillRefillBody: Connected | null = null;
  private fillRefillAt: LatticePose | null = null;
  private fillRefillAccepted = false;
  private readonly fillRefillPose = { x: 0, z: 0, yPlates: 0, rot: 0 };
  private readonly fillHeldBox: MutableWorldBox = {
    minX: 0,
    minY: 0,
    minZ: 0,
    maxX: 0,
    maxY: 0,
    maxZ: 0,
  };
  private readonly checkFillRefill = (): void => {
    const connected = this.fillRefillBody;
    const pose = this.fillRefillAt;
    if (!connected || !pose) return;
    this.fillRefillAccepted = this.search.accepts(
      connected,
      pose,
      RESTS_ON_TABLE_Y_PLATES,
      this.fillRefillChoice.overlap,
    );
  };
  private readonly fillRefillChoice = placementChoice();
  private readonly liftTrackStaying: PlacedModel[] = [];
  private readonly liftTrackBox: MutableWorldBox = {
    minX: 0,
    minY: 0,
    minZ: 0,
    maxX: 0,
    maxY: 0,
    maxZ: 0,
  };
  private fillReplaces = false;
  private readonly liftStrandIds = new LiftedModels();
  private readonly liftStrandOne = new LiftedModels();
  private readonly liftStepPose = { x: 0, z: 0, yPlates: 0, rot: 0 };
  private readonly liftQueryBox: MutableWorldBox = {
    minX: 0,
    minY: 0,
    minZ: 0,
    maxX: 0,
    maxY: 0,
    maxZ: 0,
  };
  private readonly liftOffered = new LiftOffered();
  private readonly liftViews = new PlacedViewList();
  private readonly restingViews = new PlacedViewList();
  private readonly restingOwners = new OwnerList();
  private liftHeldSupport: HeldSupport | null = null;
  private liftChecked: Connected | null = null;
  private liftAccepted = false;
  private liftCheckedAt: LatticePose | null = null;
  private liftPlanModel: PlacedModel | null = null;
  private readonly placedViews = new Map<number, KeptPlacedView>();
  private readonly overlappedPartBoxes = new WeakMap<PlacedModel, Float64Array>();
  private readonly checkLiftedPose = (): void => {
    const connected = this.liftChecked;
    const pose = this.liftCheckedAt;
    if (!connected || !pose) return;
    this.liftAccepted = this.search.accepts(
      connected,
      pose,
      RESTS_ON_TABLE_Y_PLATES,
      this.liftChoice.overlap,
    );
  };
  private readonly meetsLiftedInPlan = (box: WorldBox): boolean =>
    this.liftPlanModel?.meetsInPlan(box) ?? false;
  private readonly viewOfPlaced = (owner: number): PlacedModelView | null =>
    this.placedViewOf(owner);
  private readonly memberMates = new MateReport();
  private readonly selectionMates = new MateReport();
  private readonly selectionWithdrawn = new Set<number>();
  private readonly selectionLaid: number[] = [];
  private selectionJoinsKey: SelectionJoinsKey | null = null;
  private readonly selectionSeats: SeatModels = {
    placed: (owner) => this.placedConnectorsOf(owner),
  };
  private readonly viewOfJoined = (owner: number): PlacedModelView | null => {
    const view = this.placedViewOf(owner);
    const model = this.searchModels.get(owner);
    if (!view || !model?.handle.live) return view;
    const group = this.grouping.outermostOf({ kind: "model", model });
    const name = group === null ? "" : (this.groupTable.group(group)?.name ?? "");
    return name === "" ? view : { ...view, label: name };
  };
  private selectionMateList: HoverMateCount[] = [];
  private selectionModelList: ReadonlyArray<PlacedModel> = [];
  private readonly evaluateSelectionMates = (): void => {
    let renumbered = 0;
    for (const model of this.selectionModelList) {
      const connected = this.connectedOf(model.placeable);
      const report = this.selectionMates;
      this.search.evaluate(connected.model, poseOf(model), report);
      const mates = mateCounts(
        report,
        this.shapes,
        this.studShapes,
        this.viewOfJoined,
        connected.model,
        this.selectionSeats,
      );
      const offset = renumbered;
      let highest = 0;
      for (const mate of mates) {
        const jointIds = new Set<number>();
        for (const joint of mate.jointIds) {
          jointIds.add(offset + joint);
          highest = Math.max(highest, joint);
        }
        this.selectionMateList.push({ ...mate, jointIds });
      }
      renumbered += highest + 1;
    }
  };
  private cursorAimX = 0;
  private cursorAimZ = 0;
  private cursorAimYPlates = 0;
  private readonly keptHeldAt = new Float64Array(KEPT_AIM_SLOTS);
  private readonly keptHeldAim: KeptHeldAim = { models: null, mode: "assist", snap: false };
  private readonly jointsBefore = new JointsByPartner();
  private readonly jointsAfter = new JointsByPartner();
  private readonly leftJoints = new PartnerCounts();
  private leftHeld: GroupEdit | null = null;
  private leftTargets: ReadonlyArray<PlacementPose> | null = null;
  private readonly liftWithdrawn = new Set<number>();
  private readonly checkTrackSkip: ScratchTrackSkip = { moving: new Set(), owners: new Set() };
  private modelInsert: {
    readonly pose: LatticePose;
    readonly replaces: ReadonlyArray<number>;
  } | null = null;
  private readonly strandIds = new Set<number>();
  private readonly refusalIds = new Set<number>();
  private readonly componentSupport = new ComponentSupport();
  private readonly heldBoxes = new ReusedBoxes();
  private refusalEdit: GroupEdit | null = null;
  private refusalTargets: GroupTargets | null = null;
  private refusalHeld: ReadonlySet<number> = NO_COMPONENTS;
  private readonly groupLifted = new Set<PlacedModel>();
  private groupLiftStopped: Reason | null = null;
  private readonly groupLiftUnder = new LiftUnderScratch();
  private readonly groupLiftExempt = new Set<PlacedModel>();
  private solidBoxes = new Float64Array(0);
  private solidRects = new Float64Array(0);
  private canvas: HTMLCanvasElement | null = null;
  private pointerNdcX = 0;
  private pointerNdcY = 0;
  private viewMode: ViewMode = "orbit";
  private keptAim = false;
  private keptAimNdcX = 0;
  private keptAimNdcY = 0;
  private keptAimHitX = 0;
  private keptAimHitZ = 0;
  private keptAimHoverX = 0;
  private keptAimHoverZ = 0;
  private readonly keptAimRay = new Float64Array(RAY_FLOATS);
  private readonly keptAimSideRays = new Float64Array(12);
  private keptAimSideAssist = false;
  private keptAimSideTrack = false;
  private keptAimNavigations = 0;
  private keptAimPlaneY = 0;
  private keptAimHolding = false;
  private keptAimMode: EditorMode = "select";
  private keptAimGesture: NonNullable<Editor["gesture"]>["kind"] | null = null;
  private assistLdu = 0;
  private readonly query: PlacementQuery<GroupPlacement>;
  private readonly betweenFrames = new BetweenFrames(() => this.assistUntilLayoutWaits());
  private shownVerdict: GhostVerdict | null = null;
  private dropping = false;
  private groupJoins = false;
  private readonly verdictShownFor: {
    mode: EditorMode | null;
    hovered: boolean;
    refusal: string | null;
    waiting: string | null;
    placement: PlacementHover | null;
    plan: ReadonlyArray<HeldPlanHint>;
    grouped: boolean;
    groupRefusal: string | null;
    groupPlan: ReadonlyArray<HeldPlanHint>;
    groupPlacement: PlacementHover | null;
    filling: boolean;
    settled: boolean;
    placementMode: PlacementMode | null;
    override: boolean;
    track: EditorSnapshot["track"];
  } = {
    mode: null,
    hovered: false,
    refusal: null,
    waiting: null,
    placement: null,
    plan: NO_HELD_PLAN_HINTS,
    grouped: false,
    groupRefusal: null,
    groupPlan: NO_HELD_PLAN_HINTS,
    groupPlacement: null,
    filling: false,
    settled: false,
    placementMode: null,
    override: false,
    track: null,
  };
  private hovering = false;
  private hitX = 0;
  private hitZ = 0;
  private labelsReusable = false;
  private labelsMeasured: ReadonlyArray<LabelView> = NO_LABELS;
  private labelsNoted: ReadonlyArray<LabelView> = NO_LABELS;
  private labelsUnloaded: ReadonlyArray<UnloadedView> = [];
  private labelsLayers: LayerTable | null = null;
  private labelsTabled: ReadonlyArray<LabelView> = NO_LABELS;
  private labelsFilling: LabelView | null = null;
  private labelsSelection: SelectionView | null = null;
  private labelsHeights: ReadonlyArray<LabelView> = NO_LABELS;
  private labelsPreview: ReadonlyArray<LabelView> = NO_LABELS;
  private lastLabels: ReadonlyArray<LabelView> = NO_LABELS;
  private readonly searchIds = new Map<number, number>();
  private readonly liftedWithheldIds = new Set<number>();
  private readonly searchModels = new Map<number, PlacedModel>();
  private readonly importsInFlight = new Map<string, Promise<ModelFileOutcome>>();
  private layoutFiles: ImportFileTally | null = null;
  private readonly connected = new Map<string, Connected>();
  private groupTrack: GroupTrack | null = null;
  private readonly groupJoinPoses = new CandidatePoses();
  private readonly joinShiftDx = new Int32Array(TRIED_TRACK_JOIN_SHIFTS);
  private readonly joinShiftDz = new Int32Array(TRIED_TRACK_JOIN_SHIFTS);
  private readonly joinShiftJoins = new Int32Array(TRIED_TRACK_JOIN_SHIFTS);
  private readonly joinShiftDistance = new Float64Array(TRIED_TRACK_JOIN_SHIFTS);
  private joinShiftCount = 0;
  private joinedDx = 0;
  private joinedDz = 0;
  private readonly joinWindow = { x: 0, z: 0, yPlates: 0, rot: 0, cells: 0, plates: 0, turns: 1 };
  private readonly joinAt = { x: 0, z: 0, yPlates: 0, rot: 0 };
  private joinConnectors: ModelConnectors | null = null;
  private readonly joinMoving = new Set<number>();
  private joinMovingFor: ReadonlyArray<PieceMember> | null = null;
  private readonly joinExempt = new Set<number>();
  private joinExemptFor: ReadonlySet<PlacedModel> | null = null;
  private readonly fillJoinShifts = (): void => {
    this.trackJoinShifts();
  };
  private readonly fillJoinShiftsWithoutLaid = (): void => {
    this.trackWorld.withoutLaid(this.joinMoving, this.fillJoinShifts);
  };
  private joinedCount = 0;
  private readonly countJoins = (): void => {
    const connectors = this.joinConnectors;
    this.joinedCount = connectors ? this.trackEnds.count(connectors, this.joinAt) : 0;
  };
  private readonly countJoinsWithoutLaid = (): void => {
    this.trackWorld.withoutLaid(this.joinMoving, this.countJoins);
  };
  private studShapeFlags = new Uint8Array(0);
  private readonly studShapes: Pick<ReadonlySet<number>, "has"> = {
    has: (shape) => this.studShapeFlags[shape] === 1,
  };
  private readonly isStudShape = (shape: number): boolean => this.studShapeFlags[shape] === 1;
  private readonly frozenVolumes = new WeakMap<Placeable, FrozenVolumes>();
  private replayReachLdu: number | null = null;
  private replayMode: PlacementMode | null = null;
  private readonly studChecks = new Set<Placeable>();
  private readonly studsLanding = new Map<string, Promise<void>>();
  private readonly importBatches = new Set<CancellableImport>();
  private handSeen = EMPTY_HAND;
  private handClaims = 0;
  private handOwner = 0;
  private importTurn: Promise<unknown> = Promise.resolve();
  private retryFiles: ReadonlyArray<ChosenFile> = [];
  private readonly rejoinedNames = new Map<string, string>();
  private readonly pendingChecks = new Map<string, PendingCheck>();
  private readonly offeredItems = new Map<string, OfferedItem>();
  private readonly removedItems = new Set<string>();
  private readonly moduleSwaps = new WeakMap<EditHistory, Map<number, ModuleSwap>>();
  private nextSearchId = 1;
  private pinProbeFirst = 0;
  private pinProbeCount = 0;
  private readonly stagedSearchIds: number[] = [];
  private readonly replacementSearchIds: number[] = [];
  private replacementSearchCount = 0;

  private clearReplacementSearch(): void {
    for (let i = 0; i < this.replacementSearchCount; i++) {
      const id = this.replacementSearchIds[i];
      if (id !== undefined && this.search.has(id)) this.search.remove(id);
    }
  }

  private replacementSearchId(): number {
    return this.pooledSearchId(this.replacementSearchIds, this.replacementSearchCount++);
  }
  private readonly facts: PlanFacts;
  private readonly carriedAlong: CarriedAlongFinder;
  private readonly trackBridges: TrackBridges;
  private readonly bridgedPieces = new Map<string, WorldBox>();
  private syncedSeatPieces: ReadonlyArray<SeatPiece> | null = null;
  private readonly realElements: RealElementsCheck;
  private readonly elementCounts = new PlaceableElementCounts();
  private readonly factUpdates: PlacedModel[] = [];
  private factsQueued = false;
  private mappingRequested = false;
  private catalogFailure: { readonly source: CatalogErrorSource; readonly message: string } | null =
    null;
  private readonly droppedImports = new Map<string, string>();
  private trackSupportLoad: Promise<void> | null = null;
  private readonly liveRoads = new LiveRoads(this.roadIndex.worldOf);
  private joinMarkers = NO_JOIN_MARKERS;
  private joinMarkersOf: ReadonlyArray<RoadEdgeSegment> | null = null;
  private shownMarkers: {
    readonly segments: ReadonlyArray<RoadEdgeSegment>;
    readonly ramps: ReadonlyArray<EdgeMarker>;
    readonly layers: LayerTable;
  } | null = null;
  private placedRoads: PlacedRoads = this.liveRoads.placedRoads;
  private keptRoadSnap: KeptRoadSnap | null = null;
  private shownRoadReadout: ShownRoadReadout | null = null;
  private pendingTurns = HELD_TURN;
  private pendingTurnsAtX = 0;
  private pendingTurnsAtZ = 0;
  private readonly snapMates = new MateReport();
  private shownMixedRails: ShownMixedRails | null = null;
  private shownGroupRails: ShownGroupRails | null = null;
  private readonly unseatableMates = new MateReport();
  private readonly connectorSites = new ConnectorSites();
  private readonly unseatablePlaced: KernelConnectorModel[] = [];
  private readonly unseatableHeld: KernelConnectorModel = {
    owner: 0,
    pose: { x: 0, z: 0, yPlates: 0, rot: 0 },
    shift: [0, 0, 0],
    connectors: { count: 0, floats: new Float64Array(0) },
    sites: { count: 0, floats: new Float64Array(0) },
  };
  private readonly unseatableWarmPose = { x: 0, z: 0, yPlates: 0, rot: 0 };
  private unseatableUnwarmed: Placeable[] = [];
  private unseatableCount = 0;
  private unseatableHeldSites = 0;
  private unseatableLifted: ReadonlySet<PlacedModel> = NO_MODELS;
  private readonly heldTrackMiss: HeldTrackMiss = {
    track: null,
    drawing: null,
    version: -1,
    x: 0,
    z: 0,
    yPlates: 0,
    rot: 0,
    miss: null,
  };
  private matedFor: ReadonlyArray<ModelMember> | null = null;
  private matedGroup: GroupPlacement | null = null;
  private matedOffsets: Int32Array = NO_OFFSETS;
  private matedOffsetsReach = Number.NaN;
  private matedPosesOf: ReadonlyArray<ModelMember> | null = null;
  private readonly matedPoses: ShiftedPose[] = [];
  private readonly matedPiecePoses: Pose16[] = [];
  private readonly matedScratch: MatedTargets = {
    modelPoses: this.matedPoses,
    piecePoses: this.matedPiecePoses,
  };
  private readonly matedJoiners: number[] = [];
  private readonly matedNear: PlacedModel[] = [];
  private readonly matedBox = new Float64Array(BOX_FLOATS);
  private readonly matedReachBox = { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
  private readonly snapQuery = new RoadSnapQuery();
  private readonly restingRoadHeight: RoadHeight = {
    fixedYLdu: null,
    tablePlates: RESTS_ON_TABLE_Y_PLATES,
  };
  private readonly groupRoadHeight: { fixedYLdu: number | null; tablePlates: number } = {
    fixedYLdu: TABLE_ROAD_Y_LDU,
    tablePlates: RESTS_ON_TABLE_Y_PLATES,
  };
  private readonly groupRoadSnaps = new RoadSnaps();
  private readonly roadFit = new RoadFit();
  private readonly roadMeeting = new RoadMeeting();
  private metRoads: MetRoads | null = null;
  private rampPreview: ReadonlyArray<SuggestedCrossing> | null = null;
  private rampPreviewLayers: LayerTable | null = null;
  private rampPreviewParts = 0;
  private rampPreviewChunks: ReadonlyArray<number> = [];
  private rampTicks: ReadonlyArray<EdgeMarker> = NO_RAMP_TICKS;
  private readonly noteNeighbours: PlacedModel[] = [];
  private readonly tileModels: PlacedModel[] = [];
  private readonly copyBoxFloats = new Float64Array(BOX_FLOATS);
  private readonly copyBox = { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
  private readonly fillBeside = { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
  private readonly fillAlignHead = new Int32Array(9);
  private fillAlignNeighbours = new Int32Array(64);
  private readonly fillAligned = new Int32Array(3);
  private fillBaseYPlates = 0;
  private readonly fillCellMin: [number, number, number] = [0, 0, 0];
  private readonly fillCellMax: [number, number, number] = [0, 0, 0];
  private readonly fillCellBox = { min: this.fillCellMin, max: this.fillCellMax };
  private readonly fillAlignInput = {
    head: this.fillAlignHead,
    neighbours: this.fillAlignNeighbours,
    count: 0,
  };
  private readonly solidProbe: SolidProbe = { placeable: null, x: 0, z: 0, rot: 0, yPlates: 0 };
  private readonly laidSets = new Map<string, FixedLaidSet>();
  private syncedLaidSets: ReadonlyArray<LatticeStudSet> | null = null;
  private syncedLaidDrawing: TrackDrawing | null = null;
  private syncedLaidRevision = UNSYNCED_LAID_REVISION;
  private nextLaidOwner = HIGHEST_LAID_OWNER;
  private readonly freeLaidOwners: number[] = [];
  private readonly carriedLaid = new WeakMap<ReadonlyArray<PieceMember>, CarriedLaid>();
  private readonly ownTrackHolds = new WeakMap<ReadonlyArray<PieceMember>, OwnTrackHold>();
  private carriedPieces: ReadonlySet<number> = NO_CARRIED_PIECES;
  private coveredTrack: TrackDrawing | null = null;
  private coveredOwn: ReadonlySet<number> = NO_CARRIED_PIECES;
  private readonly coveredByTrack: TableCellCovered = (cellX, cellZ) =>
    this.coveredTrack?.coversTableCell(cellX, cellZ, RESTS_ON_TABLE_Y_PLATES, this.coveredOwn) ??
    false;
  private readonly planTrack: PlanTrackFacts = {
    overlapOf: (model, mated) => this.trackOverlapOf(model, mated),
    tableCovered: (model) => this.tableCoveredUnder(model),
  };
  private readonly heldTrackPose: HeldTrackPose = { turn: null, xStuds: 0, zStuds: 0, yPlates: 0 };
  private readonly probeSeatsStud = (cellX: number, cellZ: number, baseLdu: number): boolean => {
    const { placeable, x, z, rot, yPlates } = this.solidProbe;
    return (
      placeable !== null &&
      posedStudAt(placeable, x, z, rot, yPlates * PLATE_LDU, cellX, cellZ, baseLdu, "seats")
    );
  };
  private readonly probeTakesStud: StudTakeProbe = (x16, z16, y16, maleShape) => {
    const { placeable } = this.solidProbe;
    if (placeable === null) return false;
    const { model } = this.connectedOf(placeable);
    return takesStudAt(model, this.mating, this.solidProbe, x16, z16, y16, maleShape);
  };
  private readonly solidSpan: [number, number] = [0, 0];
  private readonly trainReach: ReachBox = {
    minX: 0,
    maxX: 0,
    minY: 0,
    maxY: 0,
    minZ: 0,
    maxZ: 0,
  };
  private readonly trainNeighbours: PlacedModel[] = [];
  private readonly ridingCoefficients = new Float64Array(2 * ZETA16_COEFFICIENT_COUNT);
  private readonly ridingStuds = new Float64Array(2);
  private readonly ridingSeatMove: Writable<SeatMove> = {
    turn: 0,
    fromX: 0,
    fromZ: 0,
    toX: 0,
    toZ: 0,
    liftLdu: 0,
  };
  private readonly ridingFootprint: FootprintOut = {
    outline: new Float64Array(FOOTPRINT_OUTLINE_FLOATS),
    railTopLdu: 0,
    topLdu: 0,
  };
  private readonly posedModel = new PosedPlaceable();
  private readonly clash = clashOut();
  private readonly copiedTrainClash = clashOut();
  private readonly modelClash = clashOut();
  private partClash: PartClash | null = null;
  private solidsAwaited = false;
  private heldShapesWait = false;
  private readonly solidHit = { rects: new Float64Array(0), floats: 0 };
  private readonly trackShapes = clashOut();
  private readonly probeMeetsTrack: HeldMeets = (part, xStuds, zStuds, heading, yPlates) => {
    const probe = this.solidProbe;
    const shapes = this.trackShapes;
    if (!probe.placeable) return true;
    this.trackWorld.heldClash(
      probe.placeable,
      probe,
      part,
      xStuds,
      zStuds,
      heading,
      yPlates,
      shapes,
    );
    if (shapes.kind === "waiting") this.heldShapesWait = true;
    return shapes.kind !== "clear";
  };
  private readonly solidRectsIn: SolidRects = (bottomLdu, topLdu) => {
    const { placeable, x, z, rot, yPlates } = this.solidProbe;
    const hit = this.solidHit;
    if (!placeable) {
      hit.floats = 0;
      return hit;
    }
    this.solidSpan[0] = bottomLdu;
    this.solidSpan[1] = topLdu;
    hit.floats = this.solidRectsAt(placeable, x, z, rot, yPlates, this.solidSpan);
    hit.rects = this.solidRects;
    return hit;
  };
  private readonly roadProbeScratch: ProbedRoad = {
    id: -1,
    x: 0,
    z: 0,
    yLdu: 0,
    rot: 0,
    surface: NO_ROAD_SURFACE,
  };
  private readonly planDelta = new PlanDelta();
  private readonly selectionBodyDelta = new PlanDelta();
  private measure: MeasureTool | null = null;
  private tables: TableTool | null = null;
  private tableLayout: TableLayoutMove | null = null;
  private fillTool: FillTool | null = null;
  private reportedPlans: PlanState;
  private guideY = 0;
  private compared: {
    readonly version: number;
    readonly name: string;
    readonly items: VersionItems;
    readonly columns: FootprintColumns;
  } | null = null;
  private readonly versionChanges = new VersionChanges();
  private shownComparison: VersionComparison | null = null;
  private shownVersions: ReadonlyArray<WorldVersionEntry> | null = null;
  private versionGuidesHidden = false;
  private versionStale = false;
  private readonly frameSnap: FrameSnap;
  private readonly heldSides: HeldSides;
  private readonly heldSeam: HeldSeam;
  private readonly carriedConnectors = new WeakMap<ModelTrackEnds, HeldConnectors>();
  private readonly carriedAim: ConnectorAim = {
    xLdu: 0,
    zLdu: 0,
    yPlates: 0,
    heading: 0,
    anchor: NO_ANCHOR,
    reachLdu: 0,
    behindLdu: 0,
    risePlates: 0,
    targetPlacement: NO_TARGET,
    target: NO_TARGET,
    screen: null,
  };
  private readonly carriedSpot: LatticeSpot = { x: 0, z: 0, yPlates: 0, rot: 0 };
  private carriedJoin: LatticePose | null = null;
  private notRunningAt = -1;
  private readonly frameVariants = new FrameVariants({
    build: (source, offset) => this.frameVariantOf(source, offset),
    built: (variant, held) => {
      const pending = this.trackSeatPending.get(held);
      if (pending !== undefined) {
        this.trackSeatPending.delete(held);
        this.trackSeatVariants.set(variant, pending);
      }
      this.resumeModuleUpdate();
      if (this.active?.id !== held) {
        this.replayMovedTippedClick(held);
        return;
      }
      const queued = this.queuedClick?.item === held ? this.queuedClick : null;
      if (queued === null && !this.hovering) return;
      this.holdFrameVariant(variant);
    },
    refused: (_refusal, held) => {
      this.resumeModuleUpdate();
      if (this.active?.id !== held) {
        this.replayMovedTippedClick(held);
        return;
      }
      const queued = this.queuedClick?.item === held ? this.queuedClick : null;
      if (queued !== null) this.replayQueued(queued);
      else this.rehover();
    },
  });
  private readonly trackSeatVariants = new Map<string, Placeable>();
  private readonly trackSeatPending = new Map<string, Placeable>();
  private readonly trackSeat = new Int32Array(NETWORK_SEAT_WORDS);
  private readonly trackSeatOffset = new Int32Array(FRAME_OFFSET_INTS);
  private readonly tippedFrom = new Map<string, TippedFrom>();
  private readonly tipItems = new Map<string, string | null>();
  private unansweredTip: string | null = null;
  private readonly tipAt = new Float64Array(3);
  private readonly turnedFrames = new TurnedFrames({
    build: (source, turned) => this.turnedFrameVariantOf(source, turned),
    fileShiftOf: (item) => {
      const refId = this.catalog.itemRefId(item);
      const placeable = refId === null ? undefined : this.catalog.placeables()[refId];
      return placeable ? fileShift(placeable) : null;
    },
    foldedOf: (variantShift, folded) =>
      this.layoutLink.settle(() => {
        if (this.layoutModule.status.state !== "loaded") return null;
        const settled = this.slantedQuery.settle(
          this.slantedLink,
          NO_SETTLE_POSE,
          variantShift,
          folded,
        );
        return {
          folded: [
            settled[SETTLE_FOLDED] ?? 0,
            settled[SETTLE_FOLDED + 1] ?? 0,
            settled[SETTLE_FOLDED + 2] ?? 0,
          ],
          moved: settled[SETTLE_MOVED] !== 0,
        };
      }),
    built: (variant, held) => {
      if (this.active?.id !== held) return;
      const queued = this.queuedClick?.item === held ? this.queuedClick : null;
      if (queued === null && !this.hovering) return;
      this.holdTurned(variant, 0);
      if (queued === null) this.rehover();
    },
  });
  private readonly slantedSources = new WeakMap<object, Float64Array>();
  private readonly slantedBodies = new WeakMap<object, Connected>();
  private slantedSourcesPending = 0;
  private slantedPartsCount = 0;
  private readonly slantedParts = new WeakMap<object, Placeable>();
  private readonly slantedIds = new Set<string>();
  private readonly slantedModels = new WeakSet<object>();
  private slantedPartsStaged = -1;
  private readonly slantedQuery = new SlantedSeatQuery();
  private tipOnto = -1;
  private tipThatMisfits: TipTried | null = null;
  private readonly slantedLink: SlantedEngine = {
    slantedSeat: (staged) => this.layoutLink.slantedSeat(staged),
    slantedSettle: (staged) => this.layoutLink.slantedSettle(staged),
  };
  private shownFrameRefusal: FrameRefusal | null = null;
  private frameCopyBuilding = false;
  private normalSeatFound = false;
  private readonly startRetry = new RetryWait();
  private readonly frameOffset = new Int32Array(FRAME_OFFSET_INTS);
  private readonly restOffset = new Int32Array(FRAME_OFFSET_INTS);
  private restOffsetOf: Placeable | null = null;
  private readonly frameSeat = new Int32Array(FRAME_OFFSET_INTS);
  private readonly fileShiftSixteenths = new Int32Array(FRAME_OFFSET_INTS);
  private readonly sourceOffset = new Int32Array(FRAME_OFFSET_INTS);
  private readonly frameConnectors: (LinedConnectors | undefined)[] = [];
  private pinsStarted = false;
  private readonly pinOffersMemo = new Map<string, PinOffers>();
  private readonly pinOfferMemo: {
    placeable: Placeable | null;
    x: number;
    z: number;
    yPlates: number;
    rot: number;
    revision: number;
    offers: PinOffers | null;
  } = { placeable: null, x: 0, z: 0, yPlates: 0, rot: 0, revision: 0, offers: null };
  private groupPinMemo: {
    readonly models: ReadonlyArray<ModelMember>;
    readonly poses: string;
    readonly revision: number;
    readonly offers: PinOffers;
  } | null = null;
  private carriedGroup: {
    readonly models: ReadonlyArray<ModelMember>;
    readonly frame: ModelMember;
    readonly anchor: CarriedModel;
    readonly members: ReadonlyArray<CarriedModel>;
  } | null = null;
  private readonly groupPins = new WeakSet<PlacementRef>();
  private readonly joiningPins = new WeakSet<PlacementRef>();
  private awaitedTables: ReadonlyArray<ModelMember> | null = null;
  private failedTables: ReadonlyArray<ModelMember> | null = null;
  private failedTablesReason = "";
  private pinDrop: (() => void) | null = null;
  private readonly replayDeferredGroup = (): void => {
    if (this.queuedGroup === null) {
      this.releaseDeferredGroup();
      this.replayOrRehover();
      return;
    }
    this.replayQueuedGroup();
  };

  private releaseDeferredGroup(): void {
    if (this.pinDrop === this.replayDeferredGroup) this.pinDrop = null;
  }
  private readonly awaitedPins = new Set<string>();
  private pinGateBumps = 0;
  private readonly framePoses: (PlacementHandle | undefined)[] = [];
  private readonly framePlaced: (PlacedModel | undefined)[] = [];
  private frameCount = 0;
  private readonly sight = sightRay();
  private readonly boxHit = new Float64Array(2);
  private readonly partUnderCursorEnd = new Float64Array(1);
  private readonly seatSight: SeatSight = {
    seen: (placed, x16, y16, z16) => this.seatSeen(placed, x16, y16, z16),
  };
  private readonly clearance = new ClearanceEnvelopes({
    kernel: () => (this.layoutModule.status.state === "loaded" ? this.envelopeKernel : null),
    rails: () => this.railYard.rails(),
    trains: () => this.railYard.trains(),
    trainsVersion: () => this.railYard.trainsVersion(),
    namesVersion: () => this.railYard.namesVersion(),
    solids: () => this.catalog.partSolids(),
  });
  private readonly clearanceIds = new IdTable(CLEARANCE_RECORD_SLOTS);
  private readonly clearanceRecords: ClearanceRecord[] = [];
  private readonly freeClearanceRecords: number[] = [];
  private freeClearanceCount = 0;
  private readonly clearancePose = new PosedPlaceable();
  private readonly clearanceQueue: Array<PlacedModel | null> = [];
  private clearanceQueued = 0;
  private clearanceNext = 0;
  private clearanceModel: PlacedModel | null = null;
  private readonly clearanceJobPose = new ClearancePose();
  private clearanceScratch = new Float64Array(SOLID_BOX_FLOATS);
  private obstacleBoxes = this.clearanceScratch;
  private clearanceGeneration = 0;
  private clearanceDirty = true;
  private readonly publishedClearance = new PublishedClearance();
  private readonly blockScratch = new BlockList();
  private gapState: EnvelopeState | null = null;
  private gapTrains = -1;
  private gapReason: string | null = null;
  private verdictRevision = -1;
  private verdictNames = -1;
  private verdictEpoch = 0;
  private shownEnvelope = -1;
  private parallelRevision = -1;
  private parallelNames = -1;
  private parallelDone = false;
  private envelopeDrawn = false;
  private pinnedHeld: ReadonlyArray<ModelMember> | null = null;
  private partlyPinnedHeld: ReadonlyArray<ModelMember> | null = null;
  private partlyPinnedCount = 0;
  private queried: HeldGroup | null = null;
  private shownLeftJoins: {
    readonly placement: GroupPlacement;
    readonly leaves: ReadonlyArray<LeftJoinView>;
  } | null = null;
  private heldWithheld: {
    readonly exempt: ReadonlySet<PlacedModel>;
    readonly ids: ReadonlySet<number>;
  } | null = null;
  private heldJoinTargets: ReadonlyArray<number> = NO_END_TARGETS;

  constructor(
    @inject(PART_BUNDLE_LOADER) private readonly loader: IPartBundleLoader,
    @inject(SCENE_BACKEND) private readonly backend: ISceneBackend,
    @inject(PLAN_SERVICE) private readonly plans: IPlanService,
    @inject(ANNOTATION_SERVICE) private readonly annotations: IAnnotationService,
    @inject(NOTE_EDIT_SESSION) private readonly notes: INoteEditSession,
    @inject(EDITOR_CAMERA) private readonly camera: IEditorCamera,
    @inject(WORLD_SESSION) private readonly session: IWorldSession,
    @inject(EDITOR_FRAME_LOOP) private readonly frames: IEditorFrameLoop,
    @inject(PLACEABLE_CATALOG) private readonly catalog: IPlaceableCatalog,
    @inject(PLACEMENT_SEARCH) private readonly search: IPlacementSearch,
    @inject(SNAP_SHAPES) private readonly shapes: SnapShapes,
    @inject(CONNECTOR_TABLES) private readonly connectorTables: IConnectorTables,
    @inject(TABLE_GROUND) private readonly ground: ITableGround,
    @inject(RAIL_YARD) private readonly railYard: IRailYard,
    @inject(TRACK_WORLD) private readonly trackWorld: ITrackWorld,
    @inject(TRACK_EDIT_SESSION) private readonly tracks: ITrackEditSession,
    @inject(TALLEST_TRAIN) private readonly tallestTrains: ITallestTrain,
    @inject(TRACK_PIERS) private readonly piers: ITrackPiers,
    @inject(TRACK_PATH_SELECTION) private readonly trackPaths: ITrackPathSelection,
    @inject(EVENT_DETAILS) private readonly events: IEventDetails,
    @inject(PLAN_SCENE_BACKEND) plan: IPlanSceneBackend,
    @inject(PLAN_TRACK_HEIGHTS) private readonly levels: IPlanTrackHeights,
    @inject(LAYER_SERVICE) private readonly layers: ILayerService,
    @inject(SNAP_MATING) private readonly mating: SnapMating,
    @inject(VIEW_PREFERENCES_STORE) private readonly viewPreferences: IViewPreferencesStore,
    @inject(HOLE_PINS) private readonly holePins: IHolePins,
    @inject(LINK_PROGRESS) private readonly link: ILinkProgress,
    @inject(LAYOUT_MODULE) private readonly layoutModule: ILayoutModuleInstaller,
    @inject(LAYOUT_LINK) private readonly layoutLink: LayoutLink,
    @inject(LAYOUT_ENVELOPES) private readonly envelopeKernel: EnvelopeKernel,
    @inject(LAYOUT_ROADS) private readonly roadWorld: RoadWorld,
    @inject(MODEL_TABLES) private readonly modelTables: Pick<IModelTables, "prebuilt">,
    @inject(TRACK_END_FINDER) private readonly trackEnds: TrackEndFinder,
    @inject(OUTCOMES) private readonly outcomes: IOutcomes,
    @inject(CONNECTOR_SNAP) private readonly connectorSnap: IConnectorSnap,
    @inject(CONTRIBUTOR_ROSTER)
    private readonly roster: IContributorRoster,
    @inject(BUILDER_COLOURS)
    private readonly builderColours: Pick<
      IBuilderColours,
      "follow" | "wanted" | "show" | "subscribe"
    >,
  ) {
    this.heldSeam = new HeldSeam(this.layoutLink);
    roster.subscribe(this.buildersChanged);
    builderColours.subscribe(this.builderColoursChanged);
    this.frameSnap = new FrameSnap(mating);
    this.trackWorld.setTrackOwners(
      (model) => this.searchIds.get(model.id),
      () => this.search.settleWithdrawn(),
    );
    this.heldSides = new HeldSides(mating);
    this.history = new EditHistory(this.world, this.consists, annotations, this.layerLocks);
    this.placed = new PlacedChunks(backend, plan, this.carriedTrack, null, modelTables.prebuilt);
    this.levels.modelLevelsFrom(() => this.raisedModelLevels());
    this.levels.onChosen(() => this.levelChosen());
    this.placed.listen(this.roadIndex);
    builderColours.follow({
      modelsVersion: () => this.placed.version,
      models: () => this.placed.models(),
      groups: () => this.groupTable,
    });
    this.trackBridges = new TrackBridges(search);
    const searched: SearchedModels = {
      idOf: (model) => this.searchIds.get(model.id),
      modelAt: (id) => this.searchModels.get(id),
      recheckNeighbours: (id) => this.search.recheckNeighbours(id),
    };
    this.carriedAlong = new CarriedAlongFinder({
      searched,
      bridges: this.trackBridges,
      riders: (query) => {
        const payload = Int32Array.from([
          query.moving.length,
          query.staying.length,
          ...query.moving,
          ...query.staying,
          ...query.loose,
        ]);
        const answer = this.layoutLink.editCheck("riders", payload, payload.length);
        return Array.from(answer.subarray(0, this.layoutLink.editAnswered));
      },
      drawing: () => this.trackWorld.drawing(),
      laidOwner: (placement) => this.laidOwnerOf(placement),
      modelsTouching: (box) => {
        const touching: PlacedModel[] = [];
        this.placed.touching(box, touching);
        return touching;
      },
      isLocked: this.layerLocks.isLocked,
    });
    this.facts = new PlanFacts(
      this.placed,
      search,
      searched,
      catalog,
      RESTS_ON_TABLE_Y_PLATES,
      this.planTrack,
      this.trackBridges,
      this.layoutLink,
    );
    this.realElements = new RealElementsCheck(loader, catalog, EDITOR_LOD);
    plans.checkConnectionsWith(this.connectionCheck);
    this.state = { ...this.state, ...session.view(), ...frames.view(), ...ground.view() };
    this.reportedPlans = {
      regions: plans.plans(),
      activePlanId: plans.activePlanId(),
      tableTypes: plans.tableTypes(),
    };
    session.subscribe(() => this.sessionChanged());
    this.viewMode = camera.snapshot().mode;
    camera.subscribe(() => this.viewModeChanged());
    frames.subscribe(() => this.update(this.frames.view()));
    ground.subscribe(() => this.update(this.ground.view()));
    this.query = new PlacementQuery(search, this.placementHost());
    railYard.watchGear(() => {
      if (this.carriedKey === null) return;
      this.carriedKey = null;
      this.refreshTrains();
    });
    railYard.watchModels({
      models: () => this.placed.models(),
      carriedParts: (placeable) => this.trackWorld.carriedParts(placeable),
      hideRiding: (riding) => {
        this.placed.sendAway(riding);
      },
    });
    frames.setFrameWork(this.frameWork);
    frames.holdRender(() => this.query.unanswered && !this.ghostMoved);
    frames.setBeforeRender(this.flushLayoutEdits);
    layoutLink.onAnswers(this.layoutAnswered);
    layoutLink.onFailure(this.layoutFailed);
    catalog.onSwap((previous, next) => this.undrawnMerged(previous, next));
    catalog.onUndrawnFailure((message) => this.update({ catalogError: message }));
    catalog.subscribe(() => {
      this.update({ meshes: catalog.meshProgress() });
      if (this.solidsAwaited) void Promise.resolve().then(() => this.solidsArrived());
      if (this.trackWorld.solidsAwaited())
        void Promise.resolve().then(() => this.trackSolidsArrived());
    });
    plans.subscribe(() => this.plansChanged());
    runJudge.subscribe(this, Editor.runsJudged);
    this.update({ activePlan: plans.activePlanId() });
    plans.onEdit((change) => this.planEdited(change));
    plans.onEditsWaiting(() => {
      if (!plans.editsWaiting() && !this.layoutLink.waiting && this.queuedEdits.length > 0) {
        queueMicrotask(this.layoutAnswered);
      }
      this.noteLayoutWaiting();
    });
    annotations.onEdit((change) => this.notesEdited(change));
    events.onEdit((change) => this.eventEdited(change));
    layers.onEdit((change) => this.layerEdited(change));
    layers.contentsRefusal((layer) => this.layerContentsText(layer));
    layers.subscribe(() => this.layerTableChanged());
    layers.subscribe(() => this.forgetMatedGroup());
    notes.subscribe(() => this.noteToolChanged());
  }

  private layerTableChanged(): void {
    this.hoverStale = true;
    this.showLayers();
    this.dropGoneFilterLayer();
    this.update({ labels: this.labelsOf(this.state) });
  }

  private showLayers(): void {
    const table = this.layers.table();
    this.placed.showLayers(table);
    this.trackWorld.showLayers(table);
    this.railYard.showLayers(table);
    this.tracks.layersChanged();
    this.plans.showLayers(this.planLayersOf(table));
    this.labelsReusable = false;
    this.shownEnvelope = -1;
    this.reshowRailGhost();
    this.showMarkers();
    this.showGuides();
    this.reselectShown();
    this.update({ ...this.tracks.view(), labels: this.labelsOf(this.state) });
  }

  private planLayersOf(table: LayerTable): PlanLayers {
    const placed = this.placed;
    const trackWorld = this.trackWorld;
    return {
      tablesShown: !table.layers.some((layer) => layer.kind === "plan" && !layer.visible),
      modelShown: (id) => !table.isHidden(placed.layerOfModel(id)),
      pieceShown: (piece) => {
        const track = trackWorld.drawing();
        return !track || piece >= track.pieceCount || !table.isHidden(track.pieceLayer(piece));
      },
      layerShown: (layer) => !table.isHidden(layer),
    };
  }

  private dropGoneFilterLayer(): void {
    const filter = this.state.selectionFilter;
    if (filter.layer === null || this.isPartsLayer(filter.layer)) return;
    this.update({ selectionFilter: { ...filter, layer: null } });
  }

  private isPartsLayer(layer: number): boolean {
    return this.layers.table().layer(layer)?.kind === "parts";
  }

  private noteToolChanged(): void {
    this.update({ noteTool: this.shownNoteTool(), labels: this.labelsOf(this.state) });
  }

  private refusedWhy(): ReturnType<typeof readOnlyReason> | null {
    return this.state.readOnly ? readOnlyReason(this.state) : null;
  }

  private shownNoteTool(): NoteToolView | null {
    const { noteTool } = this.notes.view();
    if (noteTool === null || !this.state.readOnly) return noteTool;
    return { ...noteTool, refusal: reasonText(reasonFor(readOnlyReason(this.state))) };
  }

  private sessionChanged(): void {
    const view = this.session.view();
    const refusedBefore = this.refusedWhy();
    const versions = this.session.versions;
    const versionsChanged = versions !== this.shownVersions;
    this.shownVersions = versions;
    const before = this.state;
    this.update({ ...view, readOnly: worldReadOnly(view) });
    if (versionsChanged && this.state === before) {
      this.state = { ...this.state };
      for (const listener of this.listeners) listener();
    }
    if (this.refusedWhy() !== refusedBefore) this.update({ noteTool: this.shownNoteTool() });
    if (!this.state.readOnly) return;
    if (this.active || this.tracks.holding() || this.gesture) {
      this.chooseItemNow(null);
    }
    if (this.state.mode === "table") this.setTableTool(false);
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  layoutWaiting(): boolean {
    return this.waitingNow && this.state.status !== "error";
  }

  subscribeLayoutWaiting(listener: () => void): () => void {
    this.waitingListeners.add(listener);
    return () => this.waitingListeners.delete(listener);
  }

  snapshot(): EditorSnapshot {
    return this.state;
  }

  frameStats(): EditorStats | null {
    return this.frames.stats();
  }

  renderedFrames(): number {
    return this.frames.renderedFrames();
  }

  frameOwed(): boolean {
    return this.frames.frameOwed();
  }

  subscribeFrameStats(listener: () => void): () => void {
    return this.frames.subscribeStats(listener);
  }

  private update(unjoined: Partial<EditorSnapshot>, moduleUpdate?: ModuleUpdateView | null): void {
    const before = this.state;
    let joins: SelectionJoinsView | null;
    try {
      joins = this.selectionJoinsOf(before.selectionJoins);
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      this.selectionJoinsKey = null;
      joins = null;
      this.deferredWork.set("selection joins", this.refreshSelectionJoins);
      this.noteLayoutWaiting();
    }
    const patch =
      joins === before.selectionJoins ? unjoined : { ...unjoined, selectionJoins: joins };
    if (
      !changesAny(before, patch) &&
      (moduleUpdate === undefined || moduleUpdate === this.shownModuleUpdate) &&
      ghostSettles(before, before, this.dropping) === before.ghostSettled
    ) {
      return;
    }
    this.countPlacedModels(before, patch, moduleUpdate);
    const merged = { ...before, ...patch };
    const ghostSettled = ghostSettles(before, merged, this.dropping);
    const next = merged.ghostSettled === ghostSettled ? merged : { ...merged, ghostSettled };
    this.state =
      patch.labels === undefined && labelsNeedUpdate(before, next)
        ? { ...next, labels: this.labelsOf(next) }
        : next;
    if (this.hoveredMember !== null && !this.picksOnHover(this.state)) {
      this.hoveredMember = null;
      this.hoverStale = true;
      this.backend.setHoverBoxes([]);
      this.state = { ...this.state, hoverPick: null };
    }
    this.showGhostVerdict();
    for (const listener of this.listeners) listener();
  }

  private readonly refreshSelectionJoins = (): void => {
    this.update({});
  };

  private static runsJudged(editor: Editor): void {
    if (editor.active && editor.hovering) editor.update({ hover: editor.hoverView() });
    const shown = editor.shownHeld;
    if (shown !== null && editor.gesture === shown.gesture)
      editor.update({
        gesture: editor.heldGroupView(shown.held, shown.placement, shown.cursor, shown.trackJoins),
      });
  }

  private picksOnHover(state: EditorSnapshot): boolean {
    return state.mode === "select" && state.gesture === null && !this.playView;
  }

  private showHoverPick(): void {
    const hit = this.hoverHit;
    if (!this.picksOnHover(this.state) || !this.pickOnRay(this.ray, hit)) hit.clear();
    if (!this.hoverStale && hit.same(this.hoveredHit)) return;
    this.hoverStale = false;
    this.hoveredHit.copy(hit);
    const picked = hit.member();
    const whole = picked === null ? NO_MEMBERS : this.selectableWhole([picked]);
    const member = whole.length > 0 ? picked : null;
    this.hoveredMember = member;
    const hoverBoxes = boxesOf(whole, this.views);
    this.backend.setHoverBoxes(
      this.placed.upperPartsHidden() === 0 || hoverBoxes.length !== whole.length
        ? hoverBoxes
        : hoverBoxes.map((box, i) => {
            const hovered = whole[i];
            return hovered?.kind === "model" ? this.placed.visibleBox(hovered.model, box) : box;
          }),
    );
    this.update({ hoverPick: member === null ? null : this.memberItem(member) });
  }

  private memberItem(member: SelectionMember): string | null {
    switch (member.kind) {
      case "model":
        return member.model.placeable.id;
      case "child":
        return this.childView(member.model, member.node).item;
      case "track":
        return this.pieceView(member.placement).item;
      case "train":
        return this.trainView(member.train)?.item ?? null;
      case "vehicle":
        return this.vehicleView(member.train, member.member)?.item ?? null;
      default: {
        const unhandled: never = member;
        throw new Error(`unhandled selection member ${String(unhandled)}`);
      }
    }
  }

  surfaceAt(ndcX: number, ndcY: number, out: Float64Array): boolean {
    const ray = this.probeRay;
    this.backend.rayThrough(ndcX, ndcY, ray);
    const t = this.nearestSurface(ray);
    if (t === Number.POSITIVE_INFINITY) return false;
    out[0] = (ray[0] ?? 0) + (ray[3] ?? 0) * t;
    out[1] = (ray[1] ?? 0) + (ray[4] ?? 0) * t;
    out[2] = (ray[2] ?? 0) + (ray[5] ?? 0) * t;
    return true;
  }

  surfaceAtPointer(out: Float64Array): boolean {
    if (
      !(
        this.keptAim &&
        this.aimStillKept() &&
        this.pointerNdcX === this.keptAimNdcX &&
        this.pointerNdcY === this.keptAimNdcY
      )
    ) {
      return this.surfaceAt(this.pointerNdcX, this.pointerNdcY, out);
    }
    const ray = this.keptAimRay;
    const t = this.nearestSurface(ray);
    if (t === Number.POSITIVE_INFINITY) return false;
    for (let i = 0; i < 3; i++) out[i] = (ray[i] ?? 0) + (ray[i + 3] ?? 0) * t;
    return true;
  }

  private readonly holdsLevel: LevelHold = (bottomLdu) => this.levels.holds(bottomLdu);
  private readonly levelOwners: number[] = [];
  private aimedOnLevel = false;
  private raisedLevel: RaisedChoice | null = null;
  private tableLevel: RaisedChoice | null = null;
  private levelVersion = -1;
  private levelOrigins: ReadonlyArray<number> = [];

  private raisedFloorLdu(): number {
    const chosen = this.levels.levels()?.chosen ?? null;
    return chosen !== null && chosen > RESTS_ON_TABLE_Y_PLATES ? chosen * PLATE_LDU : Number.NaN;
  }

  private levelHold(): LevelHold | null {
    return this.levels.levels()?.chosen == null ? null : this.holdsLevel;
  }

  private raisedModelLevels(): ReadonlyArray<number> {
    const version = this.placed.version;
    if (version === this.levelVersion) return this.levelOrigins;
    this.levelVersion = version;
    const origins = new Set<number>();
    for (const model of this.placed.models()) {
      if (model.handle.yPlates > 0) origins.add(model.handle.yPlates);
    }
    this.levelOrigins = [...origins].toSorted((a, b) => a - b);
    return this.levelOrigins;
  }

  private levelChosen(): void {
    this.hoverStale = true;
    if (this.levelHold() !== null) {
      for (const model of this.placed.models()) this.requestMeshes(model.placeable);
    }
    const kept = this.selection.members.filter((member) => this.selectable(member));
    if (kept.length !== this.selection.members.length) this.select(kept);
    else this.showHoverPick();
    this.update({ labels: this.labelsOf(this.state) });
  }

  private trainOnLevel(handle: ConsistHandle): boolean {
    const holds = this.levelHold();
    if (holds === null) return true;
    const box = this.railYard.box(handle);
    return box === null || holds(box.minY);
  }

  private nearestSurface(ray: Float64Array): number {
    const layers = this.layers.table();
    const models = this.placed.models();
    const holds = this.levelHold();
    let nearest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < models.length; i++) {
      const model = models[i];
      if (!model || layers.isHidden(model.handle.layer)) continue;
      nearest = Math.min(nearest, model.rayHit(ray, holds));
    }
    if (this.railYard.pick(ray, this.trainHit, holds)) nearest = Math.min(nearest, this.trainHit.t);
    if (this.trackWorld.drawing()?.pieceOnRay(ray, layers, this.pieceHit, holds)) {
      nearest = Math.min(nearest, this.pieceHit.distance);
    }
    return Math.min(nearest, this.ground.topHit(ray));
  }

  private labelsOf(state: EditorSnapshot): ReadonlyArray<LabelView> {
    const measured = this.measure?.labels() ?? NO_LABELS;
    const tabled = state.mode === "table" && this.tables ? this.tables.labels() : NO_LABELS;
    const filling = this.fillTool?.label() ?? null;
    const active = this.active;
    const ghostAt = state.mode === "place" && active && !filling ? state.hover : null;
    const { selection } = state;
    const track = this.trackWorld.drawing();
    const drawn = state.mode === "track" ? track : null;
    const heights = drawn ? drawn.heightLabels() : (track?.raisedRunLabels() ?? NO_LABELS);
    const preview = drawn ? drawn.previewLabels() : NO_LABELS;
    const noted = this.notes.labels();
    const { unloaded } = state;
    const layers = this.layers.table();
    if (
      this.labelsReusable &&
      ghostAt === null &&
      noted === this.labelsNoted &&
      unloaded === this.labelsUnloaded &&
      layers === this.labelsLayers &&
      measured === this.labelsMeasured &&
      tabled === this.labelsTabled &&
      filling === this.labelsFilling &&
      selection === this.labelsSelection &&
      heights === this.labelsHeights &&
      preview === this.labelsPreview
    ) {
      return this.lastLabels;
    }
    const labels = [...measured, ...tabled];
    if (filling) labels.push(filling);
    if (active && ghostAt) {
      const { x, z, yPlates } = ghostAt;
      labels.push(
        sizedBoxLabel(
          "ghost",
          "ghost",
          posedBox(active.box, x, z, yPlates * PLATE_LDU, state.ghostRot),
          turnedSize(this.catalog.placeableSize(active), state.ghostRot),
        ),
      );
    }
    if (selection) {
      labels.push(sizedBoxLabel("selection", "selection", selection.box, selection.size));
    }
    labels.push(...preview, ...heights, ...noted, ...unloadedLabels(unloaded, layers));
    this.labelsReusable = ghostAt === null;
    this.labelsNoted = noted;
    this.labelsUnloaded = unloaded;
    this.labelsLayers = layers;
    this.labelsMeasured = measured;
    this.labelsTabled = tabled;
    this.labelsFilling = filling;
    this.labelsSelection = selection;
    this.labelsHeights = heights;
    this.labelsPreview = preview;
    this.lastLabels = labels;
    return labels;
  }

  private showGhostVerdict(): void {
    const { mode, hover, ghostSettled, placementMode, placementModeOverride } = this.state;
    const { gesture, fillDraft, track } = this.state;
    const hovered = hover !== null;
    const refusal = hover?.refusal ?? null;
    const waiting = hover?.waiting ?? null;
    const placement = hover?.placement ?? null;
    const plan = hover?.plan ?? NO_HELD_PLAN_HINTS;
    const grouped = gesture !== null && gesture.kind !== "box";
    const groupRefusal = gesture !== null && gesture.kind !== "box" ? gesture.refusal : null;
    const groupPlan =
      gesture?.kind === "move" || gesture?.kind === "paste" ? gesture.plan : NO_HELD_PLAN_HINTS;
    const groupPlacement =
      gesture?.kind === "move" || gesture?.kind === "paste" ? gesture.placement : null;
    const filling = fillDraft !== null;
    const trackBlock = track?.drag?.blocked ?? null;
    const shown = this.verdictShownFor;
    if (
      shown.mode === mode &&
      shown.hovered === hovered &&
      shown.refusal === refusal &&
      shown.waiting === waiting &&
      shown.placement === placement &&
      shown.plan === plan &&
      shown.grouped === grouped &&
      shown.groupRefusal === groupRefusal &&
      shown.groupPlan === groupPlan &&
      shown.groupPlacement === groupPlacement &&
      shown.filling === filling &&
      shown.settled === ghostSettled &&
      shown.placementMode === placementMode &&
      shown.override === placementModeOverride &&
      shown.track === track
    ) {
      return;
    }
    shown.mode = mode;
    shown.hovered = hovered;
    shown.refusal = refusal;
    shown.waiting = waiting;
    shown.placement = placement;
    shown.plan = plan;
    shown.grouped = grouped;
    shown.groupRefusal = groupRefusal;
    shown.groupPlan = groupPlan;
    shown.groupPlacement = groupPlacement;
    shown.filling = filling;
    shown.settled = ghostSettled;
    shown.placementMode = placementMode;
    shown.override = placementModeOverride;
    shown.track = track;
    const verdict =
      ghostVerdict(this.state, this.blockerBoxes(this.shownCause())) ??
      heldTrackVerdict(track) ??
      this.trackBlockVerdict(trackBlock);
    if (sameVerdict(verdict, this.shownVerdict)) return;
    this.shownVerdict = verdict;
    this.backend.setGhostVerdict(verdict);
  }

  async start(canvas: HTMLCanvasElement, options: EditorOptions): Promise<void> {
    this.canvas = canvas;
    try {
      const started = performance.now();
      const layoutInstall = this.layoutModule.install();
      const firstIndexLoad = this.loader.loadIndex(EDITOR_LOD);
      firstIndexLoad.catch(() => undefined);
      const backend = await this.startDrawing(canvas, options);
      if (backend === null) return;
      const shadows = this.viewPreferences.load().shadows ?? backend.shadows;
      this.backend.setShadows(shadows);
      this.update({ shadows });
      this.frames.forceTier(options.tier);
      const index = await this.reachLibrary((attempt) =>
        attempt === 0 ? firstIndexLoad : this.loader.loadIndex(EDITOR_LOD),
      );
      if (!(await this.installLayoutModule(layoutInstall))) return;
      const display = this.viewPreferences.load().display;
      if (display) this.ground.setDisplay(display);
      this.ground.lay(index.tablePlane);
      this.canvas = canvas;
      this.guideY = -index.tablePlane.depthBelowTopLdu;
      this.measure = new MeasureTool(this.guideY);
      this.tables = new TableTool(this.plans, -index.tablePlane.depthBelowTopLdu, this.moveTable);
      this.fillTool = new FillTool(-index.tablePlane.depthBelowTopLdu);
      this.notes.start(NOTE_PLANE_Y_LDU);
      const startFiles = await this.reachLibrary(() => this.catalog.readStartFiles(index));
      const catalog = await this.catalog.start(index, startFiles);
      this.catalogItems = catalog.items;
      this.bundleColors = index.colors;
      this.plans.setTableTopY(-index.tablePlane.depthBelowTopLdu);
      this.trackWorld.start(index, this.placed);
      this.loadTrackSupport();
      const trackItems = await this.layoutLink.settle(() => this.tracks.start());
      this.thirdPartyItems = trackItems.filter((item) => item.thirdPartyVendor !== undefined);
      this.update({
        catalog: [
          ...catalog.items,
          ...trackItems.filter((item) => item.thirdPartyVendor === undefined),
        ],
        thirdPartyVendors: [
          ...new Set(this.thirdPartyItems.flatMap((item) => item.thirdPartyVendor ?? [])),
        ],
        thirdPartyCatalog: this.thirdPartyItems,
      });
      const loadMs = performance.now() - started;
      await this.session.start(this, index.bundleVersion);
      this.update({
        status: "ready",
        loadMs,
        bundleVersion: index.bundleVersion,
        backend,
        catalogSkipped: catalog.skipped,
        ...this.tracks.view(),
        credits: { partFiles: 0, partFilesLod: EDITOR_LOD, models: catalog.credits },
      });
      this.frames.start(canvas, options, (error) =>
        this.update({ status: "stopped", error: String(error) }),
      );
      void this.startFarTier();
      void this.countCreditedFiles();
      this.startPins();
    } catch (error) {
      this.update({ status: "error", error: String(error), startNotice: null });
    }
  }

  dispose(): void {
    this.crossingChecker?.dispose();
    this.session.dispose();
    this.link.close?.();
  }

  private async startDrawing(
    canvas: HTMLCanvasElement,
    options: EditorOptions,
  ): Promise<BackendInfo | null> {
    try {
      return await this.backend.init({
        canvas,
        api: options.api,
        pixelRatio: options.pixelRatio,
        antialias: true,
        look: options.look,
      });
    } catch (error) {
      this.update({ status: "error", error: String(error), startNotice: "graphics" });
      return null;
    }
  }

  retryMeshes(): void {
    this.catalog.retryMeshes();
  }

  retryStart(): void {
    this.startRetry.now();
  }

  private async reachLibrary<T>(read: (attempt: number) => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const stopWatching = watchSilence(this.link, () => {
        if (this.state.status === "loading") this.update({ startNotice: "waiting" });
      });
      try {
        const files = await read(attempt);
        this.update({ status: "loading", error: null, startNotice: null });
        return files;
      } catch (error) {
        if (!(error instanceof PartBundleUnreachable)) throw error;
        this.update({ status: "error", error: String(error), startNotice: "unreachable" });
      } finally {
        stopWatching();
      }
      await this.startRetry.wait(retryDelayMs(attempt));
    }
  }

  private async installLayoutModule(install: Promise<LayoutModuleStatus>): Promise<boolean> {
    let layout = await install;
    for (let attempt = 0; layout.state === "unreachable"; attempt++) {
      this.update({ engine: { layout }, startNotice: "engine-waiting" });
      await this.startRetry.wait(retryDelayMs(attempt));
      layout = await this.layoutModule.install();
    }
    this.update({ engine: { layout }, startNotice: null });
    if (layout.state !== "loaded") {
      this.update({ status: "error", error: layoutModuleError(layout), startNotice: "engine" });
      return false;
    }
    this.roadIndex.useWorld(this.roadWorld, this.placed.models());
    this.refreshTrains();
    this.flushSlanted();
    this.placed.useLayoutVolumes(this.layoutVolumes);
    this.heldPlan.useLayoutVolumes(this.layoutVolumes);
    this.heldGroupPlan.useLayoutVolumes(this.layoutVolumes);
    for (const placeable of this.unseatableUnwarmed.splice(0)) {
      const connected = this.connected.get(placeable.id);
      if (connected !== undefined) this.warmUnseatable(placeable, connected.model);
    }
    return true;
  }

  private async startFarTier(): Promise<void> {
    try {
      await this.catalog.startFarTier();
      for (const model of this.placed.models()) this.requestFarModel(model.placeable);
      this.update({ farTier: "ready" });
    } catch (error) {
      this.update({ farTier: "unavailable", farTierError: errorText(error) });
    }
  }

  private requestFarModel(placeable: Placeable): void {
    this.catalog.claimFarModel(placeable, ({ farModel, loaded }) => {
      const refId = this.catalog.itemRefId(placeable.id);
      const current = refId === null ? null : (this.catalog.placeables()[refId] ?? null);
      this.placed.useFarModel(current ?? placeable, farModel);
      void loaded.then(
        (drawn) => {
          if (!drawn) this.placed.dropFarModel(farModel);
        },
        (error: unknown) => {
          this.placed.dropFarModel(farModel);
          this.update({ farTierError: errorText(error) });
        },
      );
    });
  }

  private async countCreditedFiles(): Promise<void> {
    try {
      const manifest = await this.loader.loadManifest(EDITOR_LOD);
      const credits = this.state.credits;
      if (credits) this.update({ credits: { ...credits, partFiles: manifest.credits.length } });
    } catch (error) {
      this.catalogFailed("credits", `the part credits can't be loaded: ${errorText(error)}`);
    }
  }

  private loadedPlaceables(): ReadonlyArray<Placeable> {
    return this.catalog.placeables().filter((placeable) => placeable !== null);
  }

  async addImportedModel(
    file: LibraryImport,
    notice: ModelImportNotice,
    forPlacement = true,
    onFiles?: ImportProgressWatcher,
  ): Promise<ModelFileOutcome> {
    const id = importRef(file.sha256);
    const announced = notice === "announce";
    if (this.catalog.itemRefId(id) !== null) {
      const removed = this.removedItems.has(id);
      if (notice !== "offer") this.keepOffered(id);
      const pending =
        this.pendingChecks.get(id) ??
        (announced ? this.recheckFailedStuds(id, forPlacement) : undefined);
      if (announced && pending !== undefined) {
        this.rejoinCheckingImport(file, id, pending.announced);
        return pending.announced
          ? { kind: "added", item: id, joined: true }
          : { kind: "added", item: id, skips: pending.skips };
      }
      if (announced) this.showAlreadyImported(file, id);
      return { kind: "added", item: id, ...(removed ? {} : { already: true }) };
    }
    const importing = {
      file: file.name,
      status: "importing",
      item: null,
      reason: null,
      report: null,
      studio: null,
      offLattice: NO_OFF_LATTICE_PARTS,
      restTie: null,
    } as const;
    const inFlight = this.importsInFlight.get(id);
    if (inFlight) {
      const outcome = await inFlight;
      if (notice !== "offer") this.keepOffered(id);
      const recorded = this.state.importReports.get(id);
      if (announced && recorded) this.update({ modelImport: recorded });
      return outcome;
    }
    if (announced) this.update({ modelImport: importing });
    let shown: ModelImportView = importing;
    const onProgress = (progress: ImportProgress): void => {
      if (this.state.modelImport !== shown) return;
      shown = { ...importing, progress };
      this.update({ modelImport: shown });
    };
    const watch = announced ? onProgress : onFiles;
    const adopting = this.adoptImport(file, importing, notice, forPlacement, watch);
    this.importsInFlight.set(id, adopting);
    try {
      return await adopting;
    } catch (error) {
      if (connectionFailed(error) || error instanceof ImporterUnloaded) {
        this.droppedImports.set(file.name, errorText(error));
      }
      if (this.state.modelImport === shown) {
        this.update({
          modelImport:
            error instanceof ImportCancelled
              ? null
              : {
                  ...importing,
                  status: "refused",
                  reason: modelImportFailureSentence(file.name, error),
                },
        });
      }
      throw error;
    } finally {
      this.importsInFlight.delete(id);
    }
  }

  private recheckFailedStuds(item: string, forPlacement: boolean): PendingCheck | undefined {
    const recheck = this.catalog.recheckStuds(item);
    if (recheck === null) return undefined;
    if (forPlacement) this.studChecks.add(recheck.pending);
    const recorded = this.state.importReports.get(item);
    if (recorded) this.recordReport({ ...recorded, status: "checking", reason: null });
    this.update({ studChecks: this.studChecks.size });
    return this.landStudCheck(recheck.pending, recheck.checked, false);
  }

  private landStudCheck(
    pending: Placeable,
    checked: Promise<CheckedStuds>,
    announced: boolean,
  ): LandingCheck {
    const landed = checked.then(async (studs) => {
      try {
        if (studs.kind === "checked") await this.trackWorld.loadModelTrack(studs.placeable);
      } finally {
        this.studsChecked(pending, studs);
      }
    });
    const check = { announced, skips: checked.then(checkedSkips), landed };
    this.studsLanding.set(pending.id, landed);
    this.pendingChecks.set(pending.id, check);
    void landed.finally(() => {
      this.studsLanding.delete(pending.id);
      this.pendingChecks.delete(pending.id);
    });
    return check;
  }

  private rejoinCheckingImport(file: LibraryImport, item: string, reportedByOwner: boolean): void {
    if (reportedByOwner) this.rejoinedNames.set(item, file.name);
    const refId = this.catalog.itemRefId(item);
    const pending = refId === null ? null : this.catalog.placeables()[refId];
    const listed = this.state.catalog.find((entry) => entry.id === item);
    this.update({
      modelImport: {
        file: file.name,
        status: "checking",
        item,
        reason: null,
        report: null,
        studio: null,
        offLattice: NO_OFF_LATTICE_PARTS,
        restTie: pending?.restTie ?? null,
        ...(listed ? listedAs(listed) : {}),
      },
      lastImport: this.importLanded(item),
    });
    if (reportedByOwner) return;
    const moduleUpdate = this.moduleUpdateOffer(item);
    if (moduleUpdate) this.update({}, moduleUpdate);
  }

  private showAlreadyImported(file: LibraryImport, item: string): void {
    const refId = this.catalog.itemRefId(item);
    const imported = refId === null ? null : this.catalog.placeables()[refId];
    const view = {
      file: file.name,
      item,
      reason: null,
      report: null,
      studio: null,
      offLattice: NO_OFF_LATTICE_PARTS,
      restTie: imported?.restTie ?? null,
    } as const;
    const recorded = this.state.importReports.get(item);
    this.update({
      modelImport: recorded ? { ...recorded, file: file.name } : { ...view, status: "placeable" },
      lastImport: this.importLanded(item),
    });
  }

  private importLanded(item: string): ItemUse {
    return { item, serial: (this.state.lastImport?.serial ?? 0) + 1 };
  }

  private async adoptImport(
    file: LibraryImport,
    importing: ModelImportView,
    notice: ModelImportNotice,
    forPlacement: boolean,
    onProgress: ImportProgressWatcher | undefined,
  ): Promise<ModelFileOutcome> {
    const announced = notice === "announce";
    const outcome = await this.catalog.addImported(
      file,
      onProgress,
      announced ? "required" : "optional",
    );
    switch (outcome.kind) {
      case "refused": {
        const reported = { ...importing, report: outcome.report, studio: outcome.studio };
        const reason = reasonText(outcome.refusal);
        if (announced) {
          this.update({ modelImport: { ...reported, status: "refused", reason } });
        }
        return {
          kind: "refused",
          reason,
          cause: outcome.refusal,
          ...(outcome.lattice ? { noLattice: true } : {}),
          skips: importSkips(outcome.report, outcome.studio),
        };
      }
      case "placeable": {
        const refId = this.catalog.itemRefId(outcome.item.id);
        const imported = refId === null ? null : this.catalog.placeables()[refId];
        if (imported) await this.readyToPlace(imported);
        this.remeasureTrains(imported);
        const reported: ModelImportView = {
          ...importing,
          ...listedAs(outcome.item),
          report: outcome.report,
          studio: outcome.studio,
          status: "placeable",
          item: outcome.item.id,
          offLattice: this.offLatticeOf(imported, outcome),
          restTie: imported?.restTie ?? null,
          ...unreadRealSet(outcome.realSetUnread),
        };
        this.recordReport(reported);
        this.registerImportedItem(
          outcome.item,
          outcome.credit,
          notice,
          announced ? reported : null,
        );
        if (announced && imported) void this.reportRealElements(imported);
        return {
          kind: "added",
          item: outcome.item.id,
          skips: Promise.resolve(importSkips(outcome.report, outcome.studio)),
        };
      }
      case "checking": {
        await this.readyToPlace(outcome.pending);
        this.remeasureTrains(outcome.pending);
        if (forPlacement) this.studChecks.add(outcome.pending);
        const checking: ModelImportView = {
          ...importing,
          ...listedAs(outcome.item),
          status: "checking",
          item: outcome.item.id,
          restTie: outcome.pending.restTie,
          ...unreadRealSet(outcome.realSetUnread),
        };
        this.recordReport(checking);
        this.registerImportedItem(
          outcome.item,
          outcome.credit,
          notice,
          announced ? checking : null,
        );
        if (announced) void this.reportRealElements(outcome.pending);
        const { landed, skips } = this.landStudCheck(outcome.pending, outcome.checked, announced);
        if (notice === "offer" && forPlacement) await landed;
        return { kind: "added", item: outcome.item.id, skips };
      }
      default: {
        const unhandled: never = outcome;
        throw new Error(`unhandled import outcome ${String(unhandled)}`);
      }
    }
  }

  private moduleUpdatedBy(fresh: Placeable): ModuleUpdate | null {
    if (fresh.credit === null || !wholeImport(fresh.id)) return null;
    const earlier = this.placed
      .models()
      .map(({ placeable }) => placeable)
      .filter((placeable) => wholeImport(placeable.id));
    const order = this.state.catalog;
    return moduleUpdatedBy(fresh, earlier, (id) => order.findIndex((entry) => entry.id === id));
  }

  private olderCopies(earlier: ReadonlyArray<string>): ReadonlyArray<PlacedModel> {
    return this.placed
      .models()
      .filter(({ placeable }) => earlier.includes(placeable.id))
      .toSorted((a, b) => a.handle.yPlates - b.handle.yPlates);
  }

  private moduleUpdateOffer(item: string): ModuleUpdateView | null {
    const refId = this.catalog.itemRefId(item);
    const fresh = refId === null ? null : this.catalog.placeables()[refId];
    if (!fresh || fresh.credit === null) return null;
    const updated = this.moduleUpdatedBy(fresh);
    if (updated === null) return null;
    return {
      item,
      file: fresh.label,
      earlier: updated.earlier,
      declined: updated.declined,
      earlierCredit: updated.earlierCredit,
      earlierName: updated.earlierName,
      earlierAuthor: updated.earlierAuthor,
      match: updated.match,
      copies: this.olderCopies(updated.earlier).length,
      dismissed: false,
      replaced: null,
    };
  }

  private countPlacedModels(
    before: EditorSnapshot,
    patch: Partial<EditorSnapshot>,
    moduleUpdate: ModuleUpdateView | null | undefined,
  ): void {
    if (patch.placements === undefined && moduleUpdate === undefined) return;
    if (
      moduleUpdate === undefined &&
      patch.catalog === undefined &&
      this.placed === this.countedPlaced &&
      this.placed.version === this.countedVersion
    ) {
      return;
    }
    this.countedPlaced = this.placed;
    this.countedVersion = this.placed.version;
    const catalog = patch.catalog ?? before.catalog;
    this.shownPlacedModels = placedModelCounts(this.placed.models(), this.shownPlacedModels);
    const standing = moduleUpdate === undefined ? this.shownModuleUpdate : moduleUpdate;
    const freshRef = standing === null ? null : this.catalog.itemRefId(standing.item);
    const fresh = freshRef === null ? null : (this.catalog.placeables()[freshRef] ?? null);
    this.shownModuleUpdate = moduleUpdateNow(
      standing === null ? null : withLaterCopies(standing, this.placed.models(), catalog, fresh),
      this.shownPlacedModels,
    );
  }

  get moduleUpdate(): ModuleUpdateView | null {
    return this.shownModuleUpdate;
  }

  get placedModels(): ReadonlyMap<string, number> {
    return this.shownPlacedModels;
  }

  get refusedClicks(): number {
    return this.refusals;
  }

  get lastRefusal(): RefusedClick | null {
    return this.lastRefused;
  }

  private refusals = 0;
  private lastRefused: RefusedClick | null = null;

  private shownModuleUpdate: ModuleUpdateView | null = null;
  private shownPlacedModels: ReadonlyMap<string, number> = new Map();

  private countedPlaced: PlacedChunks | null = null;
  private countedVersion = -1;

  private readonly offeredReplacements = new Map<string, () => void>();
  private readonly chosenReplacements = new Map<string, () => void>();

  private resumeModuleUpdate(): void {
    const retries = [...this.offeredReplacements.values(), ...this.chosenReplacements.values()];
    if (retries.length === 0) return;
    this.forgetReplacements();
    queueMicrotask(() => {
      for (const retry of retries) retry();
    });
  }

  private forgetReplacements(): void {
    this.offeredReplacements.clear();
    this.chosenReplacements.clear();
  }

  dismissModuleUpdate(): void {
    this.offeredReplacements.clear();
    const standing = this.shownModuleUpdate;
    if (standing !== null && !standing.dismissed) {
      this.update({}, { ...standing, dismissed: true });
    }
  }

  replacePlacedCopies(item: string, eventTimeMs: number): void {
    this.settleEdit(() => this.replacePlacedCopiesNow(item, eventTimeMs));
  }

  private replacePlacedCopiesNow(item: string, eventTimeMs: number): void {
    const fresh = this.importedPlaceable(item);
    if (fresh === null || fresh.credit === null) return;
    const standing = this.shownModuleUpdate;
    const earlier =
      standing?.item === item ? standing.earlier : (this.moduleUpdatedBy(fresh)?.earlier ?? []);
    const copies = this.olderCopies(earlier);
    if (copies.some((copy) => this.framedLike(copy.placeable, fresh).kind === "building")) {
      this.offeredReplacements.set(item, () => {
        const now = this.shownModuleUpdate;
        if (now?.item !== item || now.dismissed) return;
        this.replacePlacedCopies(item, eventTimeMs);
      });
      return;
    }
    const done = this.replaceCopies(copies, fresh, eventTimeMs, earlier);
    if (done === null) return;
    const name = standing?.item === item ? standing.earlierName : fresh.credit.name;
    const replaced = { name, ...done };
    const after = this.shownModuleUpdate;
    if (after?.item === item) this.update({}, { ...after, replaced });
    const current = this.state.modelImport;
    if (current?.item !== item) return;
    this.update({ modelImport: { ...current, replaced } });
  }

  replaceCopiesWith(from: string, to: string, eventTimeMs: number): void {
    this.settleEdit(() => this.replaceCopiesWithNow(from, to, eventTimeMs));
  }

  private replaceCopiesWithNow(from: string, to: string, eventTimeMs: number): void {
    if (from.startsWith(TRACK_PIECE_PREFIX)) {
      this.replaceTrack(from, to, eventTimeMs);
      return;
    }
    const fresh = this.importedPlaceable(to);
    if (fresh === null || from === to || importedSha256(from) === null) return;
    const copies = this.placed
      .models()
      .filter(({ placeable }) => placeable.id === from)
      .toSorted((a, b) => a.handle.yPlates - b.handle.yPlates);
    if (copies.some((copy) => this.framedLike(copy.placeable, fresh).kind === "building")) {
      this.chosenReplacements.set(`${from} ${to}`, () =>
        this.replaceCopiesWith(from, to, eventTimeMs),
      );
      return;
    }
    this.replaceCopies(copies, fresh, eventTimeMs);
  }

  private replaceTrack(from: string, to: string, eventTimeMs: number): void {
    if (this.state.readOnly || this.gesture || this.tracks.piering()) return;
    const replaced = this.tracks.replacePieces(from, to);
    if (replaced === null) return;
    const extra = keptSkips(replaced.kept);
    if (replaced.change.lay.length > 0) {
      this.show(
        this.history.commit("replace", [], replaced.change),
        eventTimeMs,
        undefined,
        undefined,
        extra,
      );
    } else if (replaced.kept.length > 0) {
      this.outcomes.report(REPLACE, settleOutcome(extra.changes, extra.reasons, "refused"));
    }
    this.update(this.tracks.view());
  }

  private importedPlaceable(item: string): Placeable | null {
    const refId = this.catalog.itemRefId(item);
    const fresh = refId === null ? null : this.catalog.placeables()[refId];
    if (this.state.readOnly || !fresh || importedSha256(fresh.id) === null) return null;
    return fresh;
  }

  private replaceCopies(
    copies: ReadonlyArray<PlacedModel>,
    fresh: Placeable,
    eventTimeMs: number,
    earlier: ReadonlyArray<string> | null = null,
  ): Pick<ReplacedCopiesView, "replaced" | "kept"> | null {
    const refId = this.catalog.itemRefId(fresh.id);
    if (refId === null) return null;
    if (copies.some((copy) => this.framedLike(copy.placeable, fresh).kind === "building")) {
      return null;
    }
    if (this.holdsVersionOf(fresh.id)) this.chooseItemNow(null);
    else this.cancelGestureNow();
    this.select([]);
    const { replaced, kept } = this.replacements(copies, fresh, refId);
    const extra = keptSkips(kept);
    if (replaced.length > 0) {
      const requests = replaced.flatMap((copy) => {
        const counterpart = this.framedLike(copy.placeable, fresh);
        const found =
          counterpart.kind === "variant"
            ? (this.importedPlaceable(counterpart.item) ?? fresh)
            : fresh;
        const to = replacementPose(copy, found, this.catalog.itemRefId(found.id) ?? refId);
        return to === null ? [] : [{ placement: copy.placement, to }];
      });
      const swap =
        earlier === null ? null : this.moduleSwap(replaced, fresh, earlier, kept.length === 0);
      if (swap !== null) this.followModuleSwap(swap, "do");
      const edit = this.history.commit("replace", requests);
      if (swap !== null) this.rememberModuleSwap(swap);
      this.show(edit, eventTimeMs, undefined, undefined, extra);
    } else if (kept.length > 0) {
      this.outcomes.report(REPLACE, settleOutcome(extra.changes, extra.reasons, "refused"));
    }
    return { replaced: replaced.length, kept };
  }

  private listedItem(id: string): string {
    const view = this.catalog.itemView(id);
    return view === undefined ? id : catalogItemOf(view);
  }

  private moduleSwap(
    replaced: ReadonlyArray<PlacedModel>,
    fresh: Placeable,
    earlier: ReadonlyArray<string>,
    whole: boolean,
  ): ModuleSwap | null {
    const to = this.listedItem(fresh.id);
    const from = [...new Set(earlier.map((id) => this.listedItem(id)))].filter((id) => id !== to);
    const [first] = replaced;
    if (first === undefined || from.length === 0) return null;
    return {
      from,
      to,
      earlier: this.listedItem(first.placeable.id),
      numberedWith: whole ? this.plainerVersion(to, from, fresh) : null,
    };
  }

  private plainerVersion(
    item: string,
    earlier: ReadonlyArray<string>,
    { credit }: Placeable,
  ): string | null {
    let lowest = this.session.modelNumber(item);
    let plainer: string | null = null;
    if (credit === null || lowest === null) return null;
    for (const placeable of this.loadedPlaceables()) {
      const number = this.session.modelNumber(placeable.id);
      if (number === null || number >= lowest || placeable.credit === null) continue;
      if (placeable.credit.name !== credit.name) continue;
      if (!earlier.includes(placeable.id) && !sameAsFile(placeable.credit, credit)) continue;
      lowest = number;
      plainer = placeable.id;
    }
    return plainer;
  }

  private rememberModuleSwap(swap: ModuleSwap): void {
    const serial = this.history.nextUndoSerial();
    if (serial === null) return;
    const swaps = this.moduleSwaps.get(this.history) ?? new Map<number, ModuleSwap>();
    this.moduleSwaps.set(this.history, swaps.set(serial, swap));
  }

  private followModuleSwap(swap: ModuleSwap, step: HistoryStep): void {
    if (swap.numberedWith !== null) {
      this.renumberModels(this.session.swapModelNumbers(swap.to, swap.numberedWith));
    }
    const { from, to, earlier } = swap;
    this.update({ lastSwap: step === "undo" ? { from: [to], to: earlier } : { from, to } });
  }

  private renumberModels(numbers: ReadonlyMap<string, number>): void {
    if (numbers.size === 0) return;
    const views = this.catalog.renumberImports(numbers);
    const relisted = (item: CatalogItemView): CatalogItemView => views.get(item.id) ?? item;
    const reported = (report: ModelImportView): ModelImportView => {
      const view = report.item === null ? undefined : views.get(report.item);
      if (view === undefined) return report;
      const { numbered: _before, ...kept } = report;
      return { ...kept, ...listedAs(view) };
    };
    this.catalogItems = this.catalogItems.map(relisted);
    for (const [id, offered] of this.offeredItems) {
      this.offeredItems.set(id, { ...offered, item: relisted(offered.item) });
    }
    const { catalog, importReports, modelImport } = this.state;
    const standing = this.shownModuleUpdate;
    const listed = standing === null ? undefined : views.get(standing.item);
    this.update(
      {
        catalog: catalog.map(relisted),
        importReports: new Map([...importReports].map(([id, report]) => [id, reported(report)])),
        ...(modelImport === null ? {} : { modelImport: reported(modelImport) }),
      },
      standing === null || listed === undefined ? undefined : { ...standing, file: listed.label },
    );
    const placed = this.placed.models().filter(({ placeable }) => views.has(placeable.id));
    if (placed.length === 0) return;
    this.flushQueuedFacts();
    const delta = this.planDelta;
    delta.reset();
    writeModelUpdates(delta, placed, placed.length);
    this.plans.apply(delta);
  }

  private holdsVersionOf(item: string): boolean {
    return [this.state.activeItem, this.state.pendingItem].some(
      (held) => held !== null && this.frameVariants.sourceOf(held) === item,
    );
  }

  private frameSourceOf(fresh: Placeable): string | null {
    let known = fresh.id;
    for (let next = this.frameVariants.sourceOf(known); next !== known;) {
      known = next;
      next = this.frameVariants.sourceOf(known);
    }
    if (known !== fresh.id) {
      const refId = this.catalog.itemRefId(known);
      const source = refId === null ? null : this.catalog.placeables()[refId];
      return source && frameSourceTag(source.credit) !== null ? this.frameSourceOf(source) : known;
    }
    if (pieceOfRef(fresh.id) !== null) return null;
    const tag = frameSourceTag(fresh.credit);
    if (tag === null) return fresh.id;
    const source = this.state.catalog.find(
      (entry) => entry.id.startsWith(importRef(tag)) && entry.listing === undefined,
    );
    return source?.id ?? fresh.id;
  }

  private framedLike(copy: Placeable, fresh: Placeable): FrameVariantLookup {
    const offset = frameOffsetSixteenths(copy.credit);
    const own = frameOffsetSixteenths(fresh.credit);
    if (offset === null && own === null) return { kind: "variant", item: fresh.id };
    if (offset !== null && own !== null && offset.every((v, i) => v === own[i])) {
      return { kind: "variant", item: fresh.id };
    }
    const source = this.frameSourceOf(fresh);
    if (source === null) return { kind: "variant", item: fresh.id };
    if (offset === null) return { kind: "variant", item: source };
    return this.frameVariants.variantOf(source, offset);
  }

  private replacements(
    copies: ReadonlyArray<PlacedModel>,
    offered: Placeable,
    offeredRef: number,
  ): { readonly replaced: ReadonlyArray<PlacedModel>; readonly kept: ReadonlyArray<KeptCopyView> } {
    const replaced: PlacedModel[] = [];
    const kept: KeptCopyView[] = [];
    const standing = new Map<PlacedModel, SupportRider>();
    this.clearReplacementSearch();
    this.replacementSearchCount = 0;
    try {
      for (const copy of copies) {
        const { x: atX, z: atZ } = copy.handle;
        const keep = (reason: string) =>
          kept.push({ label: copy.placeable.label, x: atX, z: atZ, reason });
        const counterpart = this.framedLike(copy.placeable, offered);
        if (counterpart.kind === "refused") {
          keep(
            `${offered.label} can't be seated the way this copy is: ${counterpart.refusal.reason}`,
          );
          continue;
        }
        const found =
          counterpart.kind === "variant" && counterpart.item !== offered.id
            ? this.importedPlaceable(counterpart.item)
            : offered;
        const foundRef = found === null ? null : this.catalog.itemRefId(found.id);
        if (counterpart.kind === "building" || found === null || foundRef === null) {
          keep(`${offered.label} is still being made to sit the way this copy is seated`);
          continue;
        }
        const fresh = found;
        const refId = found.id === offered.id ? offeredRef : foundRef;
        const pose = replacementPose(copy, fresh, refId);
        if (pose === null) {
          keep(
            `${fresh.label} doesn't share its stud grid and plate height, so it can't take its place exactly`,
          );
          continue;
        }
        const around = this.acceptedAround(copy, fresh, pose, replaced);
        const refusal = this.replacementRefusal(copy, fresh, pose, around);
        if (refusal !== null) {
          keep(refusal);
          continue;
        }
        const id = this.replacementSearchId();
        const { x, z, yPlates, rot } = pose;
        const at = { x, z, yPlates, rot };
        this.search.add(id, this.connectedOf(fresh), at, fresh.id);
        standing.set(copy, { placeable: fresh, pose: at, searchId: id });
        const stranding = this.strandedBy(
          new Set([...around, copy]),
          new Set([
            ...this.searchIdsOf(new Set(replaced)),
            ...[...standing.values()].map((rider) => rider.searchId),
          ]),
          NO_LAID_SUPPORTS,
        );
        if (stranding.kind === "stranded") {
          this.search.remove(id);
          standing.delete(copy);
          const rider = stranding.rider.placeable.label;
          keep(riderLost(rider, fresh));
          continue;
        }
        replaced.push(copy);
      }
      this.keepStrandedReplacements(replaced, kept, standing, offered);
    } finally {
      this.clearReplacementSearch();
    }
    return { replaced, kept };
  }

  private keepStrandedReplacements(
    replaced: PlacedModel[],
    kept: KeptCopyView[],
    standing: Map<PlacedModel, SupportRider>,
    fresh: Placeable,
  ): void {
    const trialOf = new Map<PlacedModel, number>();
    const riders = new Map<number, SupportRider>();
    for (const [copy, rider] of standing) {
      trialOf.set(copy, rider.searchId);
      riders.set(rider.searchId, rider);
    }
    const closure = this.replacementClosure(replaced, standing, riders);
    for (;;) {
      let refusedOne = false;
      for (const copy of replaced.slice()) {
        const own = standing.get(copy);
        const version = own?.placeable ?? fresh;
        const pose = replacementPose(copy, version, copy.handle.refId);
        if (own) this.search.remove(own.searchId);
        const refusal =
          pose === null
            ? null
            : this.replacementRefusal(
                copy,
                version,
                pose,
                replaced.filter((other) => other !== copy),
                true,
              );
        if (own) {
          this.search.add(
            own.searchId,
            this.connectedOf(own.placeable),
            own.pose,
            own.placeable.id,
          );
        }
        if (refusal === null) continue;
        this.keepCopy(copy, refusal, replaced, kept, standing, riders, closure);
        refusedOne = true;
      }
      if (refusedOne) continue;
      const anchors = [...standing.values()].map((trial) => {
        const id = this.replacementSearchId();
        this.search.add(id, this.connectedOf(trial.placeable), trial.pose, trial.placeable.id);
        return id;
      });
      const swapping = this.searchIdsOf(new Set(replaced));
      let stranding: ModelStranding;
      try {
        stranding = this.strandedBy(
          replaced,
          swapping,
          NO_LAID_SUPPORTS,
          NOTHING_STAGED.placed,
          riders,
          anchors,
        );
      } finally {
        for (const id of anchors) this.search.remove(id);
      }
      if (stranding.kind === "none") stranding = this.ungroundedReplacement(standing, closure);
      if (stranding.kind === "none") return;
      const { rider } = stranding;
      const culprit = this.strandingReplacement(rider, replaced, trialOf);
      const strandingCopies =
        culprit === null ? this.involvedReplacements(rider, replaced, standing) : [culprit];
      const reason = riderLost(rider.placeable.label, fresh);
      for (const copy of strandingCopies) {
        this.keepCopy(copy, reason, replaced, kept, standing, riders, closure);
      }
    }
  }

  private replacementClosure(
    replaced: ReadonlyArray<PlacedModel>,
    standing: ReadonlyMap<PlacedModel, SupportRider>,
    riders: ReadonlyMap<number, SupportRider>,
  ): ReplacementClosure {
    const closure: ReplacementClosure = {
      bodies: new Map(),
      holders: new Map(),
      holdees: new Map(),
      copies: new Map(),
      oldOf: new Map(),
      kept: new Set(),
      before: new Set(),
      after: new Set(),
      riders,
      trials: new Set([...standing.values()].map((trial) => trial.searchId)),
    };
    const seeds: number[] = [];
    for (const copy of replaced) {
      const oldId = this.searchIds.get(copy.id);
      const trial = standing.get(copy);
      if (oldId === undefined || !trial) continue;
      closure.copies.set(oldId, copy);
      closure.copies.set(trial.searchId, copy);
      closure.oldOf.set(copy, oldId);
      seeds.push(oldId, trial.searchId);
    }
    this.growClosure(closure, seeds);
    this.groundClosure(closure, closure.before, true);
    this.groundClosure(closure, closure.after, false);
    return closure;
  }

  private growClosure(closure: ReplacementClosure, seeds: ReadonlyArray<number>): void {
    const open = [...seeds];
    const partners = new Set<number>();
    const above: PlacedModel[] = [];
    while (open.length > 0) {
      const id = open.pop() ?? 0;
      if (closure.bodies.has(id)) continue;
      const body = closure.riders.get(id) ?? (this.searchModels.has(id) ? this.riderOf(id) : null);
      if (!body) continue;
      closure.bodies.set(id, body);
      if (lowestOnTable(body.placeable, body.pose.yPlates)) continue;
      const holders = new Set<number>();
      this.search.holdingMates(id, holders);
      for (const carrier of this.carriersOf(body)) holders.add(carrier);
      holders.delete(id);
      closure.holders.set(id, holders);
      for (const holder of holders) {
        let holdees = closure.holdees.get(holder);
        if (!holdees) {
          holdees = new Set();
          closure.holdees.set(holder, holdees);
        }
        holdees.add(id);
        open.push(holder);
      }
      partners.clear();
      this.search.matedPartners(id, partners);
      for (const partner of partners) open.push(partner);
      const { x, z, yPlates, rot } = body.pose;
      const box = posedBox(body.placeable.box, x, z, yPlates * PLATE_LDU, rot);
      const count = this.placed.over(box, above);
      for (let n = 0; n < count; n++) {
        const model = above[n];
        const other = model ? this.searchIds.get(model.id) : undefined;
        if (other !== undefined && !closure.bodies.has(other)) open.push(other);
      }
      for (const trial of closure.trials) {
        if (closure.bodies.has(trial) || !closure.riders.has(trial)) continue;
        const rider = closure.riders.get(trial);
        if (!rider) continue;
        const at = rider.pose;
        if (
          boxesTouch(box, posedBox(rider.placeable.box, at.x, at.z, at.yPlates * PLATE_LDU, at.rot))
        ) {
          open.push(trial);
        }
      }
    }
  }

  private closurePresent(closure: ReplacementClosure, id: number, original: boolean): boolean {
    const copy = closure.copies.get(id);
    if (!copy) return true;
    const old = closure.oldOf.get(copy) === id;
    if (original || closure.kept.has(copy)) return old;
    return !old;
  }

  private groundClosure(
    closure: ReplacementClosure,
    grounded: Set<number>,
    original: boolean,
  ): void {
    grounded.clear();
    const open: number[] = [];
    for (const [id, body] of closure.bodies) {
      if (!this.closurePresent(closure, id, original)) continue;
      if (lowestOnTable(body.placeable, body.pose.yPlates)) {
        grounded.add(id);
        open.push(id);
        continue;
      }
      for (const holder of closure.holders.get(id) ?? NO_CLOSURE_IDS) {
        if (closure.bodies.has(holder)) continue;
        grounded.add(id);
        open.push(id);
        break;
      }
    }
    while (open.length > 0) {
      const id = open.pop() ?? 0;
      for (const holdee of closure.holdees.get(id) ?? NO_CLOSURE_IDS) {
        if (grounded.has(holdee) || !this.closurePresent(closure, holdee, original)) continue;
        grounded.add(holdee);
        open.push(holdee);
      }
    }
  }

  private ungroundedReplacement(
    standing: ReadonlyMap<PlacedModel, SupportRider>,
    closure: ReplacementClosure,
  ): ModelStranding {
    for (const [copy, trial] of standing) {
      const oldId = closure.oldOf.get(copy);
      if (oldId !== undefined && closure.before.has(oldId) && !closure.after.has(trial.searchId)) {
        return { kind: "stranded", rider: trial };
      }
    }
    for (const [id, body] of closure.bodies) {
      if (closure.copies.has(id)) continue;
      if (closure.before.has(id) && !closure.after.has(id))
        return { kind: "stranded", rider: body };
    }
    return NOT_STRANDED;
  }

  private keepCopy(
    copy: PlacedModel,
    reason: string,
    replaced: PlacedModel[],
    kept: KeptCopyView[],
    standing: Map<PlacedModel, SupportRider>,
    riders: Map<number, SupportRider>,
    closure: ReplacementClosure,
  ): void {
    const trial = standing.get(copy);
    if (trial) {
      this.search.remove(trial.searchId);
      riders.delete(trial.searchId);
      standing.delete(copy);
      closure.trials.delete(trial.searchId);
    }
    closure.kept.add(copy);
    const oldId = closure.oldOf.get(copy);
    if (oldId !== undefined && !closure.bodies.has(oldId)) this.growClosure(closure, [oldId]);
    this.groundClosure(closure, closure.after, false);
    replaced.splice(replaced.indexOf(copy), 1);
    kept.push({ label: copy.placeable.label, x: copy.handle.x, z: copy.handle.z, reason });
  }

  private involvedReplacements(
    rider: SupportRider,
    replaced: ReadonlyArray<PlacedModel>,
    standing: ReadonlyMap<PlacedModel, SupportRider>,
  ): ReadonlyArray<PlacedModel> {
    const { x, z, yPlates, rot } = rider.pose;
    const region = [posedBox(rider.placeable.box, x, z, yPlates * PLATE_LDU, rot)];
    const bodies = [
      ...this.placed
        .models()
        .filter(
          (model) =>
            !replaced.includes(model) && !lowestOnTable(model.placeable, model.handle.yPlates),
        )
        .map((model) => ({ copy: null, boxes: [model.box] })),
      ...replaced.map((copy) => {
        const trial = standing.get(copy);
        return {
          copy,
          boxes: trial
            ? [
                copy.box,
                posedBox(
                  trial.placeable.box,
                  trial.pose.x,
                  trial.pose.z,
                  trial.pose.yPlates * PLATE_LDU,
                  trial.pose.rot,
                ),
              ]
            : [copy.box],
        };
      }),
    ];
    const open = new Set(bodies);
    const involved: PlacedModel[] = [];
    for (let reached = 0; reached < region.length; reached++) {
      const near = region[reached];
      if (!near) continue;
      for (const body of open) {
        if (!body.boxes.some((box) => boxesTouch(box, near))) continue;
        open.delete(body);
        region.push(...body.boxes);
        if (body.copy) involved.push(body.copy);
      }
    }
    return involved.length > 0 ? involved : [...replaced];
  }

  private strandingReplacement(
    rider: SupportRider,
    replaced: ReadonlyArray<PlacedModel>,
    trialOf: ReadonlyMap<PlacedModel, number>,
  ): PlacedModel | null {
    const own = replaced.find((copy) => trialOf.get(copy) === rider.searchId);
    if (own) return own;
    const { x, z, yPlates, rot } = rider.pose;
    const box = posedBox(rider.placeable.box, x, z, yPlates * PLATE_LDU, rot);
    const carriers = this.carriersOf(rider);
    return (
      this.carrierAmong(rider, replaced) ??
      firstByPlacement(replaced, (copy) => {
        const trial = trialOf.get(copy);
        return trial !== undefined && carriers.includes(trial);
      }) ??
      firstByPlacement(replaced, (copy) => plansTouch(copy.box, box))
    );
  }

  private acceptedAround(
    copy: PlacedModel,
    fresh: Placeable,
    pose: TaggedPose,
    replaced: ReadonlyArray<PlacedModel>,
  ): ReadonlyArray<PlacedModel> {
    if (replaced.length === 0) return replaced;
    const region = [
      copy.box,
      posedBox(fresh.box, pose.x, pose.z, pose.yPlates * PLATE_LDU, pose.rot),
    ];
    const touching = this.placed
      .models()
      .flatMap(({ box }) => (region.some((near) => plansTouch(box, near)) ? [box] : []));
    return replaced.filter(({ box }) =>
      [...region, ...touching].some((near) => plansTouch(box, near)),
    );
  }

  private replacementRefusal(
    copy: PlacedModel,
    fresh: Placeable,
    pose: TaggedPose,
    alongside: ReadonlyArray<PlacedModel>,
    onlyOverlap = false,
  ): string | null {
    const layers = this.layers.table();
    if (!onlyOverlap && layers.isLocked(copy.handle.layer)) {
      return `layer "${layers.layer(copy.handle.layer)?.name ?? copy.handle.layer}" is locked`;
    }
    const exempt = new Set<PlacedModel>([...alongside, copy]);
    const edit: GroupEdit = {
      action: "replace",
      models: [{ model: copy, placeable: fresh, pose, component: WHOLE_GROUP_COMPONENT }],
      pieces: NO_PIECES,
      exempt,
      placedRoads: this.roadsWithout(exempt),
      block: this.replacedTrackBlock(copy),
      trackSkip: this.trackSkip(NO_PIECES, exempt),
      landing: null,
      copiedTrains: NO_COPIED_TRAINS,
      copiedGroups: null,
      trains: [],
      riding: NO_RIDING_TRAINS,
    };
    const refused = this.groupRefusal(edit, { modelPoses: [pose], piecePoses: [] });
    if (refused === null) return null;
    const { overlapped } = refused;
    if (overlapped === undefined) return onlyOverlap ? null : refused.reason;
    const beside = besideCopy(copy.handle, overlapped.pose);
    return `the new version would overlap the ${overlapped.label} ${beside}`;
  }

  private async reportRealElements(placeable: Placeable): Promise<void> {
    let realElements: RealElementsView;
    try {
      realElements = await this.realElements.view(placeable);
    } catch (error) {
      realElements = { kind: "unchecked", reason: errorText(error) };
    }
    const recorded = this.state.importReports.get(placeable.id);
    if (recorded) this.recordReport({ ...recorded, realElements });
    const current = this.state.modelImport;
    if (current === null || current.item !== placeable.id) return;
    this.update({ modelImport: { ...current, realElements } });
  }

  private recordReport(view: ModelImportView): void {
    if (view.item === null) return;
    const { replaced: _done, outcome: _told, ...report } = view;
    const reports = new Map(this.state.importReports);
    reports.set(view.item, report);
    this.update({ importReports: reports });
  }

  private registerImportedItem(
    item: CatalogItemView,
    credit: ModelCredit,
    notice: ModelImportNotice,
    modelImport: ModelImportView | null,
  ): void {
    this.catalogItems = [...this.catalogItems, item];
    if (notice !== "offer") {
      this.showImportedItem(item, credit, modelImport);
      return;
    }
    this.offeredItems.set(item.id, { item, credit });
    this.update({ studChecks: this.studChecks.size });
  }

  private keepPlacedChain(item: string): void {
    for (let kept = item; ;) {
      this.keepOffered(kept);
      const framedFrom = this.frameVariants.sourceOf(kept);
      const source = framedFrom === kept ? this.tippedFrom.get(kept)?.source : framedFrom;
      if (source === undefined || source === kept) return;
      kept = source;
    }
  }

  private keepOffered(item: string): void {
    const offered = this.offeredItems.get(item);
    if (!offered) return;
    this.offeredItems.delete(item);
    this.removedItems.delete(item);
    this.showImportedItem(offered.item, offered.credit, null);
    this.session.keepModelFile(item);
  }

  private listedFamily(item: string): ReadonlyArray<CatalogItemView> {
    return this.state.catalog.filter(
      (view) =>
        view.id === item || (view.listing?.kind === "variant" && view.listing.item === item),
    );
  }

  removableModels(): ReadonlySet<string> {
    const { readOnly, catalog, opening } = this.state;
    if (readOnly || opening !== null) return new Set();
    const placed = new Set(this.placedImports());
    const blocked = new Set<string>();
    for (const view of catalog) {
      if (placed.has(importedSha256(view.id) ?? "")) {
        blocked.add(view.id);
        if (view.listing?.kind === "variant") blocked.add(view.listing.item);
      }
    }
    return new Set(
      catalog
        .filter(
          (view) => view.listing === undefined && wholeImport(view.id) && !blocked.has(view.id),
        )
        .map((view) => view.id),
    );
  }

  removeFromLibrary(item: string): void {
    if (!this.removableModels().has(item)) return;
    const removed = this.listedFamily(item);
    const ids = new Set(removed.map(({ id }) => id));
    const { activeItem, pendingItem, modelImport } = this.state;
    if (ids.has(activeItem ?? "") || ids.has(pendingItem ?? "")) this.chooseItem(null);
    const credits = new Set<ModelCredit>();
    for (const view of removed) {
      const refId = this.catalog.itemRefId(view.id);
      const credit = refId === null ? null : this.catalog.placeables()[refId]?.credit;
      if (!credit) continue;
      credits.add(credit);
      this.offeredItems.set(view.id, { item: view, credit });
      this.removedItems.add(view.id);
    }
    const listed = this.state.credits;
    this.update(
      {
        catalog: this.state.catalog.filter(({ id }) => !ids.has(id)),
        ...(ids.has(modelImport?.item ?? "") ? { modelImport: null } : {}),
        ...(listed
          ? {
              credits: {
                ...listed,
                models: listed.models.filter((credit) => !credits.has(credit)),
              },
            }
          : {}),
      },
      ids.has(this.shownModuleUpdate?.item ?? "") ? null : undefined,
    );
    this.session.forgetModelFiles([...ids]);
    const label = this.labelOf(item);
    this.outcomes.report(
      { name: "Remove", done: "Removed", object: `${label} from Your models` },
      settleOutcome(
        [{ kind: "removed", subject: { kind: SUBJECT.catalogItem, id: item, name: label } }],
        [],
        "refused",
      ),
      "document",
    );
  }

  private relistPlacedAgain(): void {
    if (this.removedItems.size === 0) return;
    const placed = new Set(this.placedImports());
    for (const item of this.removedItems) {
      if (placed.has(importedSha256(item) ?? "")) this.keepPlacedChain(item);
    }
  }

  private showImportedItem(
    item: CatalogItemView,
    credit: ModelCredit,
    modelImport: ModelImportView | null,
  ): void {
    const credits = this.state.credits;
    const moduleUpdate = modelImport ? this.moduleUpdateOffer(item.id) : null;
    this.update(
      {
        catalog: [...this.state.catalog, item],
        ...(modelImport ? { modelImport, lastImport: this.importLanded(item.id) } : {}),
        studChecks: this.studChecks.size,
        ...(credits ? { credits: { ...credits, models: [...credits.models, credit] } } : {}),
      },
      moduleUpdate ?? undefined,
    );
  }

  private studsChecked(pending: Placeable, checked: CheckedStuds): void {
    this.studChecks.delete(pending);
    const current = this.state.modelImport;
    const ours = current !== null && current.item === pending.id;
    const recorded = this.state.importReports.get(pending.id);
    switch (checked.kind) {
      case "checked": {
        this.studsLanded(pending, checked.placeable);
        const { report, studio } = checked;
        const offLattice = this.offLatticeOf(checked.placeable, checked);
        const { restTie } = checked.placeable;
        if (recorded) {
          this.recordReport({
            ...recorded,
            status: "placeable",
            report,
            studio,
            offLattice,
            restTie,
          });
        }
        if (ours) {
          this.update({
            modelImport: { ...current, status: "placeable", report, studio, offLattice, restTie },
          });
        }
        break;
      }
      case "failed": {
        const { report, studio, instanceReference } = checked;
        const reason = `stud check failed: ${reasonText(checked.failure)}`;
        const offLattice =
          report && instanceReference
            ? this.offLatticeOf(pending, { report, instanceReference })
            : ((ours ? current?.offLattice : recorded?.offLattice) ?? NO_OFF_LATTICE_PARTS);
        const { restTie } = pending;
        if (recorded) {
          this.recordReport({
            ...recorded,
            status: "check-failed",
            reason,
            report,
            studio,
            offLattice,
            restTie,
          });
        }
        if (ours) {
          this.update({
            modelImport: {
              ...current,
              status: "check-failed",
              reason,
              report,
              studio,
              offLattice,
              restTie,
            },
          });
        }
        break;
      }
      default: {
        const unhandled: never = checked;
        throw new Error(`unhandled stud check ${String(unhandled)}`);
      }
    }
    this.update({
      studChecks: this.studChecks.size,
      studs: this.placed.studTotals(),
      hover: this.hoverView(),
    });
  }

  private offLatticeOf(
    placeable: Placeable | null | undefined,
    imported: ImportedReferences,
  ): ReadonlyArray<OffLatticePart> {
    const tables = placeable && this.connectorTables.loaded(placeable);
    if (!placeable || !tables) return NO_OFF_LATTICE_PARTS;
    return offLatticeParts(placeable, tables.tables, this.catalog.parts(), imported);
  }

  private undrawnMerged(previous: Placeable, next: Placeable): Promise<void> {
    return this.connectorTables
      .load(previous)
      .catch(() => undefined)
      .then(() => this.connectorTables.load(next, true))
      .then(() => {
        if (this.gesture !== null) {
          this.deferredSwaps.push([previous, next]);
          return;
        }
        this.swapMerged(previous, next);
      });
  }

  private swapMerged(previous: Placeable, next: Placeable): void {
    const after = this.catalog.assembly(next);
    const stale = new Set<Placeable>([previous]);
    for (const model of this.placed.models()) {
      if (model.placeable.id === next.id && model.placeable !== next) stale.add(model.placeable);
    }
    if (this.active !== null && this.active.id === next.id && this.active !== next) {
      stale.add(this.active);
    }
    for (const member of this.copied?.models ?? []) {
      if (member.placeable.id === next.id && member.placeable !== next) stale.add(member.placeable);
    }
    this.placed.forgetShapes(next.id);
    this.heldPlan.forget(next.id);
    this.heldGroupPlan.forget(next.id);
    for (const held of stale) {
      const before = this.catalog.assembly(held);
      this.studsLanded(held, next, (node) => {
        for (let at = node; at !== NO_NODE; at = before.parentOf(at)) {
          const mapped = after.nodeWithToken(before.tokenOf(at));
          if (mapped !== NO_NODE) return mapped;
        }
        return ASSEMBLY_ROOT;
      });
    }
    const copied = this.copied;
    if (copied !== null) {
      this.copied = {
        ...copied,
        models: copied.models.map((member) =>
          stale.has(member.placeable) ? { ...member, placeable: next } : member,
        ),
      };
    }
    if (this.active === next) {
      this.activeTrain =
        this.trackWorld.carriedParts(next).size === 0 ? this.catalog.playModel(next) : null;
      this.holdChecked(next);
    }
    this.requestMeshes(next);
    this.requestFarModel(next);
  }

  private flushDeferredSwaps(): void {
    if (this.gesture !== null || this.deferredSwaps.length === 0) return;
    const swaps = this.deferredSwaps.splice(0);
    for (const [previous, next] of swaps) {
      try {
        this.swapMerged(previous, next);
      } catch (error) {
        this.update({
          catalogError: `${next.label}'s custom parts can't be added, so it shows only the parts its bundle draws: ${errorText(error)}`,
        });
        if (this.retriedSwaps.has(next)) return;
        this.retriedSwaps.add(next);
        void idleTime().then(() => {
          this.deferredSwaps.push([previous, next]);
          this.flushDeferredSwaps();
        });
      }
    }
  }

  private studsLanded(
    pending: Placeable,
    checked: Placeable,
    nodeOf?: (node: number) => number,
  ): void {
    this.flushQueuedFacts();
    const view = this.placed.replacePlaceable(pending, checked);
    const gesture = this.gesture;
    if (gesture?.kind === "move" && view.removed.some((model) => gesture.exempt.has(model))) {
      this.cancelGestureNow();
    }
    let swapped = false;
    const previous = this.connected.get(checked.id);
    if (previous !== undefined) {
      this.layoutLink.slantedRelease(previous);
      this.slantedBodies.delete(previous.studs.model);
      this.slantedSources.delete(previous.studs.model);
      this.slantedParts.delete(previous.studs.model);
      this.slantedModels.delete(previous.studs.model);
      this.slantedIds.delete(checked.id);
    }
    this.connected.delete(checked.id);
    this.releaseUnseatable(checked.id);
    view.removed.forEach((model, index) => {
      const replaced = view.added[index];
      if (!replaced) return;
      const id = this.searchIds.get(replaced.id);
      if (id !== undefined) this.researched(id, replaced);
      this.blockerModels.delete(placementSubjectId(model.handle));
      this.blockerModels.set(placementSubjectId(replaced.handle), replaced);
      if (this.selection.swap(model, replaced, nodeOf)) swapped = true;
    });
    const connected = this.connected.get(checked.id);
    if (connected) this.noteStudShapes(checked, connected.model);
    this.facts.noteReplaced(view.removed, view.added);
    this.queueFactFlush();
    this.settleOr("roads", () => this.refreshRoads());
    const carriedTrackChanged = this.syncModelTrack();
    if (swapped && !this.gesture) this.showSelection();
    if (carriedTrackChanged) {
      this.facts.noteTrackChanged();
      this.queueFactFlush();
    }
    this.refreshTrains();
    if (this.active === pending) this.holdChecked(checked);
    this.settleOr("ghost", () => this.placeGhost());
    const delta = this.planDelta;
    delta.reset();
    writeModelUpdates(delta, view.added, view.added.length);
    if (carriedTrackChanged) this.trackWorld.writeIssues(delta);
    this.plans.apply(delta);
    this.trackWorld.invalidateObstacles();
    const trackMode = this.trackWorld.drawing() !== null && this.state.mode === "track";
    if (trackMode) this.trackWorld.ensureObstacles();
    this.layoutChanged();
    this.recheckHeldGroup(pending, checked, view.removed.length > 0);
    if (!trackMode) {
      this.update(this.tracks.view());
      return;
    }
    if (this.tracks.dragging()) this.update(this.tracks.moveDrag(this.hitX, this.hitZ));
    else this.update(this.tracks.view());
    this.repaintTrackPreview();
  }

  private catalogFailed(source: CatalogErrorSource, catalogError: string): void {
    this.catalogFailure = { source, message: catalogError };
    this.update({ catalogError });
  }

  private catalogRecovered(source: CatalogErrorSource): void {
    const failure = this.catalogFailure;
    if (failure?.source !== source) return;
    this.catalogFailure = null;
    if (this.state.catalogError === failure.message) this.update({ catalogError: null });
  }

  private loadTrackSupport(): void {
    const loading = this.trackWorld.loadSupport();
    if (!loading) return;
    this.trackSupportLoad = loading.then(
      () => {
        this.catalogRecovered("track-support");
        this.layoutChanged();
        if (this.tracks.dragging()) {
          this.settleOr("drag move", () => {
            this.resumeDragStart();
            if (this.tracks.dragging()) this.moveStroke();
          });
        } else {
          this.settleOr("track view", () => {
            this.update(this.tracks.view());
            this.repaintTrackPreview();
          });
        }
      },
      (error: unknown) => {
        this.catalogFailed(
          "track-support",
          `track connector records can't be read: ${errorText(error)}`,
        );
      },
    );
  }

  private syncLaidTrack(): void {
    const drawing = this.trackWorld.drawing();
    const revision = drawing?.laidSetsRevision ?? NO_LAID_DRAWING_REVISION;
    if (drawing === this.syncedLaidDrawing && revision === this.syncedLaidRevision) return;
    const sets = drawing?.laidConnectorSets() ?? NO_LAID_SETS;
    if (sets !== this.syncedLaidSets) {
      const wanted = new Set(sets.map((set) => set.key));
      let supportChanged = false;
      try {
        for (const [key, fixed] of this.laidSets) {
          if (wanted.has(key)) continue;
          this.search.removeFixed(fixed.owner);
          this.releaseLaidOwner(fixed.owner);
          this.laidSets.delete(key);
          if (fixed.supports) {
            this.facts.noteSupportChanged(fixed.supports);
            supportChanged = true;
          }
        }
        for (const set of sets) {
          if (this.laidSets.has(set.key)) continue;
          const model = this.studSetModel(set.table);
          const owner = this.takeLaidOwner();
          this.search.insertFixed(owner, model);
          const supports = set.box;
          this.laidSets.set(set.key, { owner, supports });
          if (supports) {
            this.facts.noteSupportChanged(supports);
            supportChanged = true;
          }
        }
      } finally {
        if (supportChanged) this.queueFactFlush();
      }
      this.syncedLaidSets = sets;
    }
    this.syncedLaidDrawing = drawing;
    this.syncedLaidRevision = revision;
  }

  private takeLaidOwner(): number {
    return this.freeLaidOwners.pop() ?? this.nextLaidOwner--;
  }

  private releaseLaidOwner(owner: number): void {
    this.freeLaidOwners.push(owner);
  }

  private studSetModel(table: ConnectorTable): ModelConnectors {
    return this.search.model([table], ONE_PART, NO_TRACK_ENDS);
  }

  private syncTrackBridges(): void {
    const pieces = this.trackWorld.drawing()?.seatPieces() ?? NO_SEAT_PIECES;
    if (pieces === this.syncedSeatPieces) return;
    const wanted = seatSignatures(pieces);
    this.syncedSeatPieces = pieces;
    let changed = false;
    for (const [signature, box] of this.bridgedPieces) {
      if (wanted.has(signature)) continue;
      this.bridgedPieces.delete(signature);
      this.facts.noteTouching(box);
      changed = true;
    }
    for (const [signature, box] of wanted) {
      if (this.bridgedPieces.has(signature)) continue;
      this.bridgedPieces.set(signature, box);
      this.facts.noteTouching(box);
      changed = true;
    }
    this.trackBridges.layWith(pieces);
    if (changed) this.queueFactFlush();
  }

  private layoutChanged(): void {
    this.partsRevision++;
    this.placedRevision++;
    this.snapTurnTaken = false;
    if (this.trackWorld.drawing() !== null && this.trackWorld.support() === null) {
      this.loadTrackSupport();
    }
    this.clearanceDirty = true;
    this.settleOr("layout checks", this.checkLayoutNow);
    if (this.deferredWork.has("layout checks"))
      this.deferredWork.set("layout checks", this.finishDeferredLayoutChecks);
  }

  private readonly finishDeferredLayoutChecks = (): void => {
    this.checkLayoutNow();
    this.settleOr("checked track view", this.publishCheckedTrack);
  };

  private readonly publishCheckedTrack = (): void => {
    this.tracks.refreshLaySupport();
    this.update(this.tracks.view());
  };

  private readonly checkLayoutNow = (): void => {
    this.syncLaidTrack();
    this.syncTrackBridges();
    this.trackWorld.measureSupport();
    this.pushUnsupported();
    this.reportClearance();
    this.publishTrainClearance();
    this.refreshCrossings();
    this.showMarkers();
  };

  private crossingChecker: CrossingChecker | null = null;

  private refreshCrossings(force = false): void {
    this.trackWorld.refreshCrossings();
    const { laid, carriers } = this.trackWorld.trackOverRoad();
    this.plans.setTrackOverRoad(laid, carriers);
    this.crossingChecker ??= new CrossingChecker(this.trackWorld, this.plans);
    this.crossingChecker.refresh(laid.size + carriers.size > 0, force);
  }

  private forgetLayout(): void {
    this.forgetParallelTracks();
    this.partsRevision++;
    this.placedRevision++;
    this.worldsForgotten++;
    this.pushUnsupported();
    if (this.trackWorld.drawing() !== null) {
      this.plans.setLowClearance(NO_LOW_CLEARANCE, NO_LOW_CLEARANCE, "");
      this.plans.setRaisedTrack(NO_RAISED_TRACK, NO_RAISED_TRACK);
    }
    this.crossingChecker?.dispose();
    this.crossingChecker = null;
    this.plans.setCrossings(null);
    this.settleOr("crossings", this.showCrossingsNow);
  }

  private readonly showCrossingsNow = (): void => {
    this.refreshCrossings();
    this.showMarkers();
  };

  private writeObstacleBoxes(
    placeable: Placeable,
    x: number,
    z: number,
    yPlates: number,
    rot: number,
  ): number {
    const posed = this.clearancePose;
    posed.place(placeable, x, z, yPlates * PLATE_LDU, rot, this.catalog.partSolids());
    const carried = this.trackWorld.carriedParts(placeable);
    const riding = this.clearanceModel
      ? this.railYard.ridingInstances().get(this.clearanceModel)
      : undefined;
    if (carried.size === 0) {
      this.obstacleBoxes = posed.boxes;
      return posed.count;
    }
    const needed = (posed.count - carried.size) * SOLID_BOX_FLOATS;
    if (this.clearanceScratch.length < needed) this.clearanceScratch = new Float64Array(needed * 2);
    const out = this.clearanceScratch;
    this.obstacleBoxes = out;
    const from = posed.boxes;
    let at = 0;
    for (let i = 0; i < posed.count; i++) {
      if (carried.has(i) || riding?.has(i)) continue;
      const box = i * SOLID_BOX_FLOATS;
      for (let k = 0; k < SOLID_BOX_FLOATS; k++) out[at + k] = from[box + k] ?? 0;
      at += SOLID_BOX_FLOATS;
    }
    return at / SOLID_BOX_FLOATS;
  }

  private trainClearanceGap(state: EnvelopeState): string | null {
    switch (state.kind) {
      case "noTrains":
        return null;
      case "noEngine":
        return this.railYard.trains().length > 0
          ? "the layout engine didn't load in this browser"
          : null;
      case "ready": {
        const unmeasured = state.unmeasured[0];
        if (unmeasured !== undefined) return `${unmeasured}'s running gear couldn't be measured`;
        if (state.refusedPieces > 0) {
          return `${state.refusedPieces} track ${state.refusedPieces === 1 ? "piece has" : "pieces have"} no exact centreline`;
        }
        return null;
      }
      case "failed":
        return `the layout module couldn't build the trains' envelope: ${state.reason}`;
      default: {
        const unhandled: never = state;
        throw new Error(`unhandled envelope state ${String(unhandled)}`);
      }
    }
  }

  private clearanceStartMs = 0;

  private readonly clearanceFrameNow = (): void => {
    this.clearanceFrame(this.clearanceStartMs);
  };

  private clearanceFrame(startMs: number): void {
    const revision = this.clearance.revision();
    const names = this.clearance.namesRevision();
    if (revision !== this.verdictRevision || names !== this.verdictNames) {
      this.verdictRevision = revision;
      this.verdictNames = names;
      this.verdictEpoch++;
      this.clearanceModel = null;
      this.clearanceDirty = true;
    }
    if (this.clearanceModel !== null && !this.clearance.checkInProgress()) {
      this.clearanceModel = null;
      this.clearanceDirty = true;
    }
    if (this.publishedClearance.kind === "building" && this.clearance.peek() !== null) {
      this.clearanceDirty = true;
    }
    if (this.clearanceDirty) {
      this.clearanceDirty = false;
      this.queueTrainClearance();
      this.publishTrainClearance();
    }
    const deadlineMs = startMs + CLEARANCE_FRAME_BUDGET_MS;
    let settled = false;
    for (;;) {
      let model = this.clearanceModel;
      let verdict: TrainClearance | null;
      if (model === null) {
        if (this.clearanceNext >= this.clearanceQueued) break;
        model = this.clearanceQueue[this.clearanceNext] ?? null;
        this.clearanceNext++;
        if (model === null) continue;
        this.clearanceModel = model;
        const pose = this.clearanceJobPose;
        pose.takeFrom(model.handle);
        const count = this.writeObstacleBoxes(
          model.placeable,
          pose.x,
          pose.z,
          pose.yPlates,
          pose.rot,
        );
        verdict = this.clearance.startCheck(this.obstacleBoxes, count);
      } else {
        verdict = this.clearance.continueCheck();
      }
      if (verdict === null) break;
      this.recordVerdict(model, verdict);
      this.clearanceModel = null;
      settled = true;
      if (performance.now() >= deadlineMs) break;
    }
    if (settled) this.publishTrainClearance();
  }

  private recordOf(model: PlacedModel): ClearanceRecord | undefined {
    const index = this.clearanceIds.get(model.id);
    return index === NO_ID ? undefined : this.clearanceRecords[index];
  }

  private newRecord(model: PlacedModel): ClearanceRecord {
    let index: number;
    if (this.freeClearanceCount > 0) {
      this.freeClearanceCount--;
      index = this.freeClearanceRecords[this.freeClearanceCount] ?? 0;
    } else {
      index = this.clearanceRecords.length;
      this.clearanceRecords.push(new ClearanceRecord());
    }
    const record = this.clearanceRecords[index] ?? new ClearanceRecord();
    record.model = model.id;
    record.verdict = null;
    record.block = null;
    this.clearanceIds.set(model.id, index);
    return record;
  }

  private forgetUnseenRecords(): void {
    const records = this.clearanceRecords;
    for (let index = 0; index < records.length; index++) {
      const record = records[index];
      if (!record || record.model === -1 || record.seen === this.clearanceGeneration) continue;
      this.clearanceIds.delete(record.model);
      record.model = -1;
      record.verdict = null;
      record.block = null;
      this.freeClearanceRecords[this.freeClearanceCount] = index;
      this.freeClearanceCount++;
    }
  }

  private recordVerdict(model: PlacedModel, verdict: TrainClearance): void {
    const record = this.recordOf(model) ?? this.newRecord(model);
    const pose = this.clearanceJobPose;
    record.x = pose.x;
    record.z = pose.z;
    record.yPlates = pose.yPlates;
    record.rot = pose.rot;
    record.revision = this.verdictEpoch;
    record.seen = this.clearanceGeneration;
    if (record.verdict !== verdict) {
      record.verdict = verdict;
      record.block = trainBlockOf(verdict);
    }
  }

  private settledAt(record: ClearanceRecord, handle: PlacementHandle): boolean {
    return record.revision === this.verdictEpoch && record.standsAt(handle);
  }

  private clearanceBusy(): boolean {
    return this.clearanceModel !== null || this.clearanceNext < this.clearanceQueued;
  }

  private queueTrainClearance(): void {
    const queue = this.clearanceQueue;
    for (let k = 0; k < this.clearanceQueued; k++) queue[k] = null;
    this.clearanceQueued = 0;
    this.clearanceNext = 0;
    this.clearanceGeneration++;
    const ready = this.clearance.state().kind === "ready";
    const running = this.clearanceModel;
    let runningLive = false;
    const models = this.placed.models();
    for (let i = 0; i < models.length; i++) {
      const model = models[i];
      if (model === undefined) continue;
      const record = this.recordOf(model);
      if (record !== undefined) record.seen = this.clearanceGeneration;
      if (!ready) continue;
      if (record !== undefined && this.settledAt(record, model.handle)) continue;
      if (running?.id === model.id && this.clearanceJobPose.standsAt(model.handle)) {
        runningLive = true;
        continue;
      }
      queue[this.clearanceQueued] = model;
      this.clearanceQueued++;
    }
    this.forgetUnseenRecords();
    if (!runningLive) this.clearanceModel = null;
  }

  private publishTrainClearance(): void {
    const state = this.clearance.peek();
    this.hideStaleEnvelope(state);
    const scratch = this.blockScratch;
    for (let k = 0; k < scratch.count; k++) {
      scratch.owners[k] = null;
      scratch.blocks[k] = null;
    }
    scratch.count = 0;
    let checking = false;
    if (state === null || state.kind === "ready") {
      const models = this.placed.models();
      for (let i = 0; i < models.length; i++) {
        const model = models[i];
        if (model === undefined) continue;
        const record = state === null ? undefined : this.recordOf(model);
        if (record === undefined || !this.settledAt(record, model.handle)) {
          checking = true;
          continue;
        }
        if (record.block !== null) scratch.push(model, record.block);
      }
    }
    const kind = state === null ? "building" : state.kind;
    const trains =
      state !== null && (state.kind === "ready" || state.kind === "failed")
        ? state.trains
        : NO_TRAIN_NAMES;
    const reason = this.gapReasonOf(state);
    const published = this.publishedClearance;
    if (
      published.ever &&
      published.kind === kind &&
      published.trains === trains &&
      published.reason === reason &&
      published.checking === checking &&
      published.blocks.sameAs(scratch)
    ) {
      return;
    }
    published.ever = true;
    published.kind = kind;
    published.trains = trains;
    published.reason = reason;
    published.checking = checking;
    published.blocks.copy(scratch);
    this.announceTrainClearance();
  }

  private announceTrainClearance(): void {
    const { kind, trains, reason, checking, blocks } = this.publishedClearance;
    const blockMap = new Map<number, TrainBlock>();
    const blocked: BlockedModelView[] = [];
    for (let k = 0; k < blocks.count; k++) {
      const block = blocks.blocks[k];
      if (!block) continue;
      blockMap.set(blocks.ids[k] ?? -1, block);
      blocked.push({
        model: blocks.owners[k]?.placeable.label ?? "",
        train: block.train,
        proved: block.proved,
      });
    }
    const gap: TrainClearanceGap | null = checking
      ? CHECKING_GAP
      : reason === null
        ? null
        : { kind: "unchecked", reason };
    this.plans.setTrainClearance(blockMap, gap);
    this.plans.setTrains(this.railYard.trains().length);
    this.update({ trainClearance: { state: kind, trains, blocked, gap: reason, checking } });
  }

  private gapReasonOf(state: EnvelopeState | null): string | null {
    if (state === null) return null;
    const trains = this.railYard.trainsVersion();
    if (state !== this.gapState || trains !== this.gapTrains) {
      this.gapState = state;
      this.gapTrains = trains;
      this.gapReason = this.trainClearanceGap(state);
    }
    return this.gapReason;
  }

  private hideStaleEnvelope(state: EnvelopeState | null): void {
    if (!this.envelopeDrawn || (state !== null && state.kind === "ready")) return;
    this.envelopeDrawn = false;
    this.shownEnvelope = -1;
    this.backend.setEnvelope(null);
  }

  private envelopeFrame(): void {
    if (this.clearanceBusy()) return;
    const revision = this.clearance.revision();
    if (this.shownEnvelope === revision) return;
    const segments = this.clearance.outline(ENVELOPE_STEP_LDU);
    if (!segments) return;
    this.shownEnvelope = revision;
    const rails = this.railYard.rails();
    const shape =
      rails && segments.length > 0 ? { y: rails.railTopY + ENVELOPE_LIFT_LDU, segments } : null;
    this.envelopeDrawn = shape !== null;
    this.backend.setEnvelope(shape);
  }

  private forgetParallelTracks(): void {
    this.parallelRevision = -1;
    this.parallelDone = false;
    this.plans.setParallelTracks(NO_PARALLEL_TRAINS);
  }

  private parallelTracksFrame(): void {
    const revision = this.clearance.revision();
    const names = this.clearance.namesRevision();
    if (revision === this.parallelRevision && names === this.parallelNames && this.parallelDone) {
      return;
    }
    const state = this.clearance.peek();
    if (state === null) {
      this.parallelRevision = -1;
      this.plans.setParallelTracks(PARALLEL_CHECKING);
      return;
    }
    if (revision !== this.parallelRevision || names !== this.parallelNames) {
      this.parallelRevision = revision;
      this.parallelNames = names;
      this.parallelDone = false;
      switch (state.kind) {
        case "noTrains":
          this.plans.setParallelTracks(NO_PARALLEL_TRAINS);
          this.parallelDone = true;
          return;
        case "noEngine":
          this.plans.setParallelTracks(
            this.railYard.trains().length > 0
              ? { kind: "failed", reason: "the layout engine didn't load in this browser" }
              : NO_PARALLEL_TRAINS,
          );
          this.parallelDone = true;
          return;
        case "failed":
          this.plans.setParallelTracks({ kind: "failed", reason: state.reason });
          this.parallelDone = true;
          return;
        case "ready":
          this.plans.setParallelTracks(PARALLEL_CHECKING);
          break;
        default: {
          const unhandled: never = state;
          throw new Error(`unhandled envelope state ${String(unhandled)}`);
        }
      }
    }
    if (state.kind !== "ready") return;
    try {
      const result = this.clearance.passing();
      if (result === null) return;
      const track = this.trackWorld.drawing();
      const laid = track?.pieceCount ?? 0;
      const groups: ParallelTrackGroup[] = [];
      for (const group of result) {
        const owners: ParallelTrackOwner[] = [];
        let complete = true;
        for (const piece of group.pieces) {
          if (piece < laid) {
            owners.push({ carried: false, source: piece });
          } else {
            const carrier = this.trackWorld.carrierOf(piece);
            if (carrier) owners.push({ carried: true, source: carrier.id });
            else complete = false;
          }
        }
        if (complete) {
          groups.push({
            owners,
            trains: group.trains,
            distanceLdu: group.distanceLdu,
            proved: group.proved,
          });
        }
      }
      this.plans.setParallelTracks({
        kind: "checked",
        groups,
        gap: this.trainClearanceGap(state),
      });
    } catch (error) {
      if (isLayoutPending(error)) throw error;
      this.plans.setParallelTracks({
        kind: "failed",
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    this.parallelDone = true;
  }

  private reportClearance(): void {
    const track = this.trackWorld.drawing();
    if (!track) return;
    const raised = this.trackWorld.raisedTrack();
    this.plans.setRaisedTrack(raised.laid, raised.carriers);
    if (track.raisedCount() > 0 || track.drawingPlates > 0) this.measureTallestTrain();
    const low = this.trackWorld.measureClearance();
    if (!low) {
      this.plans.setLowClearance(NO_LOW_CLEARANCE, NO_LOW_CLEARANCE, "");
      return;
    }
    this.plans.setLowClearance(low.laid, low.carriers, track.tallestTrain?.model ?? "");
  }

  private measureTallestTrain(): void {
    const track = this.trackWorld.drawing();
    if (!track) return;
    this.tallestTrains.measure(track.playTrack().railPart).then(
      () => {
        this.catalogRecovered("clearance");
        this.applyTallestTrain();
      },
      (error: unknown) =>
        this.catalogFailed(
          "clearance",
          `trains can't be measured for clearance: ${errorText(error)}`,
        ),
    );
  }

  private applyTallestTrain(): void {
    const track = this.trackWorld.drawing();
    const tallest = this.tallestTrains.current();
    if (!track || track.tallestTrain === tallest) return;
    track.setTallestTrain(tallest);
    this.layoutChanged();
    this.repaintTrackPreview();
    this.update(this.tracks.view());
  }

  private remeasureTrains(placeable: Placeable | undefined | null): void {
    if (!placeable || !this.catalog.playModel(placeable)) return;
    this.tallestTrains.invalidate();
    if (this.trackWorld.drawing()?.tallestTrain) this.measureTallestTrain();
  }

  private async loadedSupport(): Promise<TrackSupport | null> {
    if (!this.trackWorld.support()) this.loadTrackSupport();
    await this.trackSupportLoad;
    return this.trackWorld.support();
  }

  private async piersFor(
    track: TrackDrawing,
    raised: ReadonlyArray<RaisedPiece>,
    change: TrackChange,
  ): Promise<ReadonlyArray<PlacementPose>> {
    const support = await this.loadedSupport();
    if (!support) return NO_PLACEMENT_POSES;
    const asked: {
      request: PierRequest | null;
      piers: ReadonlyArray<PlacementPose> | null;
    } = { request: null, piers: null };
    for (;;) {
      asked.request = null;
      asked.piers = null;
      await this.whenLayoutAnswers(() => {
        asked.request = this.pierRequest(track, support, raised, change);
        asked.piers = asked.request && this.piers.chosen(asked.request);
      });
      if (!asked.request) return NO_PLACEMENT_POSES;
      if (asked.piers) return asked.piers;
      try {
        return await this.piers.piersFor(asked.request);
      } catch (error) {
        if (!isLayoutPending(error)) throw error;
      }
    }
  }

  private trackColorOf(track: TrackDrawing, catalogIndices: ReadonlyArray<number>): number | null {
    const colors = this.catalog.colors();
    const codes = new Set(catalogIndices.map((i) => colors.codeAt(track.pieceByIndex(i).color)));
    const [only] = codes;
    return codes.size === 1 && only !== undefined ? only : null;
  }

  private preparePiers(): void {
    const track = this.trackWorld.drawing();
    if (!track || track.drawingPlates <= 0 || this.state.readOnly) return;
    if (!this.tracks.buildsPiers()) return;
    void this.loadedSupport().then((support) => {
      const drawing = this.trackWorld.drawing();
      if (!support || !drawing) return;
      const bottomLdu = drawing.bandBottomLdu(drawing.drawingPlates);
      const active = drawing.systems().find(({ system }) => system === drawing.activeSystem);
      const wants = [active?.straight, active?.curve].flatMap((part) => {
        if (!part) return [];
        const { partFrame } = part.piece;
        const heldAntiStuds = support.antiStudCells(part.catalogIndex, partFrame, AT_ORIGIN);
        const restPoints = support.antiStudPoints(
          part.catalogIndex,
          partFrame,
          AT_ORIGIN,
          WORLD_TRACK_FRAME,
        );
        const trackColor = this.trackColorOf(drawing, [part.catalogIndex]);
        if (heldAntiStuds.length === 0 && restPoints.length === 0) return [];
        return [{ heldAntiStuds, restPoints, bottomLdu, trackColor }];
      });
      this.piers.prepare(wants);
    });
  }

  private pierRequest(
    track: TrackDrawing,
    support: TrackSupport,
    raised: ReadonlyArray<RaisedPiece>,
    change: TrackChange,
  ): PierRequest | null {
    const unseated = raised.filter((piece) => !track.seated(piece));
    const rampEnds = track.rampEndsAbove(change).filter((rest) => !track.rampEndSeated(rest));
    if (unseated.length === 0 && rampEnds.length === 0) return null;
    const trackColor = (catalogIndices: ReadonlyArray<number>) =>
      this.trackColorOf(track, catalogIndices);
    const levelPieces = unseated.map((piece): PierPiece => {
      const { partFrame } = track.pieceByIndex(piece.catalogIndex).piece;
      const box = track.pieceBox(piece.catalogIndex, piece.placement);
      const antiStuds = support.antiStudCells(piece.catalogIndex, partFrame, piece.placement);
      return {
        indices: [piece.index],
        bottomLdu: track.bandBottomLdu(piece.yPlates),
        antiStuds,
        heldAntiStuds: antiStuds,
        restPoints: support.antiStudPoints(
          piece.catalogIndex,
          partFrame,
          piece.placement,
          WORLD_TRACK_FRAME,
        ),
        trackColor: trackColor([piece.catalogIndex]),
        centreX: (box.minX + box.maxX) / 2,
        centreZ: (box.minZ + box.maxZ) / 2,
      };
    });
    const rampPieces = rampEnds.map((rest): PierPiece => ({
      indices: rest.indices,
      bottomLdu: track.bandBottomLdu(rest.yPlates),
      antiStuds: rest.antiStuds,
      heldAntiStuds: rest.heldAntiStuds,
      restPoints: rest.restPoints,
      trackColor: trackColor(rest.catalogIndices),
      centreX: rest.xLdu,
      centreZ: rest.zLdu,
    }));
    const pieces = [...levelPieces, ...rampPieces];
    const trains = this.railYard.standingFootprints();
    return {
      pieces,
      ground: this.pierGround,
      fits: (pier, pose, posedFloats, piece) => {
        const posed = worldBoxOf(posedFloats);
        if (track.changeOverlaps(change, piece.indices, posed)) return false;
        if (trains.some((train) => footprintMeetsBox(train, posed))) return false;
        const layered = this.asNewPlacement(pose);
        const member = { model: null, placeable: pier, pose: layered, component: 0 };
        const check: ModelCheck = {
          models: [member],
          exempt: NO_MODELS,
          placedRoads: this.placedRoads,
          trackSkip: NO_TRACK_SKIP,
          riding: NO_RIDING_TRAINS,
        };
        return this.modelRefusal(check, [layered]) === null;
      },
    };
  }

  async placeCrossingRamps(crossing: number, eventTimeMs: number): Promise<number> {
    const suggested = this.trackWorld.crossings()[crossing];
    const [first] = suggested?.ramps ?? [];
    if (!suggested || !first || this.state.readOnly) return 0;
    const layerReason = this.layers.activeLayerReason();
    if (layerReason !== null) {
      this.refuse(this.refusedFor(first.part, first, layerReason), null, PLACE_RAMPS);
      return 0;
    }
    const refs = new Map<string, number | null>();
    for (const { part } of suggested.ramps) {
      if (!refs.has(part)) refs.set(part, await this.rampRef(part));
    }
    let placed = 0;
    await this.whenLayoutAnswers(() => {
      const current = this.trackWorld.crossings()[crossing];
      if (!current || !sameRamps(current.ramps, suggested.ramps)) return;
      const requests: Array<{ readonly placement: null; readonly to: TaggedPose }> = [];
      for (const ramp of suggested.ramps) {
        const refId = refs.get(ramp.part) ?? null;
        const placeable = refId === null ? undefined : this.catalog.placeables()[refId];
        const pose = refId !== null && placeable ? rampPose(placeable, refId, ramp) : null;
        if (!placeable || !pose) continue;
        const layered = this.asNewPlacement(pose);
        const check: ModelCheck = {
          models: [{ model: null, placeable, pose: layered, component: 0 }],
          exempt: NO_MODELS,
          placedRoads: this.placedRoads,
          trackSkip: NO_TRACK_SKIP,
          riding: NO_RIDING_TRAINS,
        };
        if (this.modelRefusal(check, [layered]) === null)
          requests.push({ placement: null, to: layered });
      }
      if (requests.length === 0) return;
      placed = requests.length;
      this.show(this.history.commit("place", requests, NO_TRACK_CHANGE), eventTimeMs);
    });
    return placed;
  }

  private async rampRef(part: string): Promise<number | null> {
    const facts = this.trackWorld.crossingRampPart(part);
    if (!facts) return null;
    const name = this.catalog.colors().nameOfCode(facts.colorCode) ?? String(facts.colorCode);
    const file = libraryPartFile(
      { id: part.replace(/^ldraw:/u, ""), title: facts.title },
      { code: facts.colorCode, name, rgb: "" },
    );
    const added = await this.session.addModelFile(file, "quiet");
    if (added.kind === "refused") return null;
    await (this.studsLanding.get(added.item) ?? Promise.resolve());
    return this.catalog.itemRefId(added.item);
  }

  private pushUnsupported(): void {
    const unsupported = this.trackWorld.unsupported();
    this.plans.setUnsupported(
      unsupported.laid,
      this.facts.unsupported,
      unsupported.carriers,
      this.facts.heldByUnheld,
    );
  }

  async importModelFile(
    file: ModelFileInput,
    fromKeyboard = this.keyboardPickNow(),
    pick?: number,
  ): Promise<boolean> {
    const files = [{ name: file.name, read: () => Promise.resolve(file.bytes) }];
    const imported = await this.startImport(files, pick ?? null, fromKeyboard);
    if (imported.offered === 0) await imported.reported;
    return imported.offered > 0;
  }

  importModelFiles(
    files: ReadonlyArray<ChosenFile>,
    fromKeyboard = this.keyboardPickNow(),
  ): Promise<ImportedFiles> {
    return this.startImport(files, null, fromKeyboard);
  }

  private startImport(
    files: ReadonlyArray<ChosenFile>,
    begun: number | null,
    fromKeyboard: boolean,
  ): Promise<ImportedFiles> {
    const model = files.findLast((file) => chosenFileKind(file.name) === "model");
    const pick = begun ?? (model === undefined ? null : this.beginPick(pickName(model.name)));
    const batch: ImportBatch = {
      cancelled: false,
      fromKeyboard,
      pick,
      uncancelled: false,
      claim: this.claimHand(),
    };
    this.importBatches.add(batch);
    return this.importBatch(files, batch);
  }

  private async importBatch(
    files: ReadonlyArray<ChosenFile>,
    batch: ImportBatch,
  ): Promise<ImportedFiles> {
    const turn = this.importTurn.then(() => this.startBatch(files, batch));
    this.importTurn = turn.catch(() => undefined);
    try {
      const imported = await turn;
      if (batch.pick !== null) {
        this.endPick(batch.pick, imported.offered === 0 && !batch.cancelled && batch.uncancelled);
      }
      return imported;
    } catch (error) {
      if (batch.pick !== null) this.endPick(batch.pick, true);
      throw error;
    } finally {
      this.importBatches.delete(batch);
    }
  }

  private ownsPick(batch: ImportBatch): boolean {
    return batch.pick === null || this.pickSerial === batch.pick;
  }

  private chooseForBatch(batch: ImportBatch, item: string | null): void {
    const cue = this.state.pickCue;
    this.handOver(batch.claim, item, batch.fromKeyboard);
    if (batch.pick === null) return;
    batch.pick = this.pickSerial;
    if (item === null && cue !== null) this.update({ pickCue: cue });
  }

  private async startBatch(
    chosenFiles: ReadonlyArray<ChosenFile>,
    batch: ImportBatch,
  ): Promise<ImportedFiles> {
    const files = await withPartFiles(chosenFiles, this.catalog);
    const started: StartedImport[] = [];
    const packed = await withFolderModels(files);
    for (const file of packed) {
      started.push(batch.cancelled ? cancelledImport(file) : await this.importChosen(file, batch));
    }
    const offered = started.filter((start) => start.offered).length;
    if (offered === 0 && files.length > 0 && !this.state.readOnly && this.ownsPick(batch)) {
      this.chooseForBatch(batch, null);
    }
    const chosen = started.findLast((start) => start.chosen !== null)?.chosen ?? null;
    if (chosen !== null) await this.whenLayoutAnswers(() => undefined);
    const held = chosen !== null && this.state.activeItem === chosen ? chosen : null;
    const reported = Promise.all(started.map((start) => start.result)).then((results) => {
      this.offerRetry(packed.filter((_, at) => retriesImport(results[at] ?? null)));
      const told = results.flatMap((result) =>
        result === null ? [] : [this.namedAsChosen(result)],
      );
      if (told.length > 0) this.reportImports(told, held);
    });
    return { held, offered, reported };
  }

  private namedAsChosen(result: ImportedFileResult): ImportedFileResult {
    if (result.kind !== "added") return result;
    const name = this.rejoinedNames.get(result.item);
    if (name === undefined) return result;
    this.rejoinedNames.delete(result.item);
    return { ...result, file: name };
  }

  private reportImports(results: ReadonlyArray<ImportedFileResult>, held: string | null): void {
    const told = this.outcomes.report(
      importAction(results),
      importOutcome(results, held),
      "document",
    );
    const current = this.state.modelImport;
    if (current === null || !results.some((result) => isImportLineOf(result, current))) return;
    if (current.status === "importing" || current.status === "checking") return;
    this.update({ modelImport: { ...current, outcome: told } });
  }

  reportUnreadFile(file: string, error: unknown): void {
    this.reportImports([unreadFile(file, error)], null);
  }

  cancelImport(): boolean {
    if (this.importBatches.size === 0 || this.state.modelImport?.status !== "importing") {
      return false;
    }
    for (const batch of this.importBatches) {
      batch.cancelled = true;
      batch.stop?.();
    }
    this.catalog.cancelImports();
    return true;
  }

  retryImport(): Promise<ImportedFiles> {
    const files = this.retryFiles;
    this.offerRetry([]);
    return this.importModelFiles(files);
  }

  private offerRetry(files: ReadonlyArray<ChosenFile>): void {
    this.retryFiles = files;
    const importRetry = files.length === 0 ? null : files.map((file) => file.name);
    if (importRetry !== null || this.state.importRetry !== null) this.update({ importRetry });
  }

  private async importChosen(file: ChosenFile, batch: ImportBatch): Promise<StartedImport> {
    if (file.folder === true) {
      batch.uncancelled = true;
      const result = {
        kind: "refused",
        file: file.name,
        reason: FOLDER_DROPPED,
        retry: false,
        skips: NO_SKIPS,
      } as const;
      return { chosen: null, offered: false, result: Promise.resolve(result) };
    }
    const kind = chosenFileKind(file.name);
    if (kind !== "model") {
      const result = { kind: "not-a-model", file: file.name, holds: kind } as const;
      batch.uncancelled = true;
      return { chosen: null, offered: false, result: Promise.resolve(result) };
    }
    const bytes = await readChosen(file);
    if (!(bytes instanceof Uint8Array)) {
      batch.uncancelled = true;
      return { chosen: null, offered: false, result: Promise.resolve(bytes) };
    }
    const added = this.orWorthRetrying(
      file.name,
      await this.session.addModelFile({ name: file.name, bytes }, "announce"),
    );
    if (added.kind === "refused") {
      if (added.retry !== "cancelled") batch.uncancelled = true;
      const skips = added.skips ?? NO_SKIPS;
      const result: ImportedFileResult =
        added.retry === "cancelled"
          ? { kind: "cancelled", file: file.name }
          : {
              kind: "refused",
              file: file.name,
              reason: added.reason,
              ...(added.cause === undefined ? {} : { cause: added.cause }),
              retry: added.retry === "network",
              skips,
            };
      return { chosen: null, offered: false, result: Promise.resolve(result) };
    }
    const chosen = this.state.readOnly ? null : added.item;
    if (chosen !== null) this.chooseForBatch(batch, chosen);
    if (added.joined === true) return { chosen, offered: true, result: Promise.resolve(null) };
    if (added.already === true) {
      const unread = unreadConnectorParts(this.state.importReports.get(added.item)?.report ?? null);
      const refId = this.catalog.itemRefId(added.item);
      const imported = refId === null ? null : this.catalog.placeables()[refId];
      const vehicleIssue = imported ? this.catalog.vehicleIssue(imported) : null;
      const result = {
        kind: "already",
        file: file.name,
        item: added.item,
        unread,
        ...(vehicleIssue === null ? {} : { vehicleIssue }),
        ...(imported && vehicleIssue !== null && this.catalog.playModel(imported)
          ? { vehicleRuns: true }
          : {}),
      } as const;
      return { chosen, offered: true, result: Promise.resolve(result) };
    }
    const item = this.state.catalog.find((entry) => entry.id === added.item);
    const numbered = item?.numbered;
    const view = this.state.modelImport;
    const ours = view?.item === added.item ? view : undefined;
    const realSetUnread = ours?.realSetUnread;
    const refId = this.catalog.itemRefId(added.item);
    const imported = refId === null ? null : this.catalog.placeables()[refId];
    const vehicleIssue =
      ours?.report?.vehicleIssue ?? (imported ? this.catalog.vehicleIssue(imported) : null);
    const listed = {
      kind: "added",
      file: file.name,
      item: added.item,
      ...recognisedAs(item),
      ...(realSetUnread === undefined ? {} : { realSetUnread }),
      ...(vehicleIssue === null ? {} : { vehicleIssue }),
      ...(vehicleIssue !== null &&
      (ours?.report?.vehicleRuns || (imported && this.catalog.playModel(imported)))
        ? { vehicleRuns: true }
        : {}),
    } as const;
    const listedName = numbered === undefined ? null : numberedText(numbered);
    return {
      chosen,
      offered: true,
      result: (added.skips ?? Promise.resolve(NO_SKIPS)).then(
        (skips) => ({ ...listed, listedAs: listedName, skips }),
        () => ({ ...listed, listedAs: listedName, skips: NO_SKIPS }),
      ),
    };
  }

  private orWorthRetrying(name: string, added: ModelFileOutcome): ModelFileOutcome {
    const reason = this.droppedImports.get(name);
    this.droppedImports.delete(name);
    if (reason === undefined || added.kind !== "refused" || added.retry !== undefined) return added;
    return { ...added, reason, retry: "network" };
  }

  private pickSerial = 0;
  private beginPick(name: string): number {
    if (!this.state.readOnly && !this.clickQueued()) this.chooseItem(null);
    const serial = ++this.pickSerial;
    if (!this.state.readOnly) this.update({ pickCue: { name, failed: false } });
    return serial;
  }

  private endPick(serial: number, failed: boolean): void {
    const cue = this.state.pickCue;
    if (serial !== this.pickSerial || cue === null) return;
    this.update({ pickCue: failed ? { name: cue.name, failed: true } : null });
  }

  private dismissFailedPick(): void {
    if (this.state.pickCue?.failed === true) this.forgetPick();
  }

  private forgetPick(): void {
    this.pickSerial++;
    if (this.state.pickCue !== null) this.update({ pickCue: null });
  }

  private async duringPick<T>(
    serial: number,
    load: () => Promise<T>,
    failed: (result: T) => boolean,
  ): Promise<T> {
    let result: T;
    try {
      result = await load();
    } catch (error) {
      this.endPick(serial, true);
      throw error;
    }
    this.endPick(serial, failed(result));
    return result;
  }

  loadingPick(name: string): number {
    return this.beginPick(name);
  }

  failLoadingPick(pick: number): void {
    this.endPick(pick, true);
  }

  pickLibraryModel(file: ModelFileInput): Promise<ModelFileOutcome> {
    const fromKeyboard = this.keyboardPickNow();
    const libraryPick = this.beginPick(pickName(file.name));
    const claim = this.claimHand();
    return this.duringPick(
      libraryPick,
      async () => {
        const added = this.orWorthRetrying(
          file.name,
          await this.session.addModelFile(file, "quiet"),
        );
        if (added.kind === "added" && !this.state.readOnly) {
          this.handOver(claim, added.item, fromKeyboard);
        }
        return added;
      },
      (added) => added.kind === "refused" && added.retry !== "cancelled",
    );
  }

  pickSetPiece(set: string, submodel: string): Promise<ModelFileOutcome> {
    const fromKeyboard = this.keyboardPickNow();
    const pick = this.beginPick(assemblyTitle(submodel).replaceAll("_", " "));
    const claim = this.claimHand();
    return this.duringPick(
      pick,
      () => this.setPiece(set, submodel, claim, fromKeyboard),
      (outcome) => outcome.kind === "refused",
    );
  }

  private async setPiece(
    set: string,
    submodel: string,
    claim: number,
    fromKeyboard: boolean,
  ): Promise<ModelFileOutcome> {
    const refId = this.catalog.itemRefId(set);
    if (refId === null) return { kind: "refused", reason: `${set} isn't in the catalog` };
    const file = await this.wholeFileOf(await this.catalog.load(refId));
    if ("reason" in file) {
      const { reason, transient } = file;
      return { kind: "refused", reason, ...(transient ? { retry: "network" } : {}) };
    }
    const assembly = this.catalog.assembly(file.whole);
    const node = shallowestNamed(assembly, submodel);
    if (node === undefined) {
      return { kind: "refused", reason: `${file.whole.label} places no ${submodel}` };
    }
    const piece = await this.catalog.piece(file.whole, {
      keep: assembly.tokenOf(node),
      without: [],
      seat: "own",
    });
    if (piece.kind === "refused") return piece;
    if (piece.kind === "empty") return { kind: "refused", reason: `${submodel} draws nothing` };
    this.listPiece(piece.placeable.id);
    if (!this.state.readOnly) this.handOver(claim, piece.placeable.id, fromKeyboard);
    return { kind: "added", item: piece.placeable.id };
  }

  private listPiece(id: string): void {
    const view = this.catalog.itemView(id);
    if (view === undefined || this.state.catalog.some((item) => item.id === id)) return;
    this.catalogItems = [...this.catalogItems, view];
    this.update({ catalog: [...this.state.catalog, view] });
  }

  prepareModelFile(file: ModelFileInput): void {
    if (this.state.readOnly) return;
    void this.session.prepareModelFile(file);
  }

  prefetchImportedModels(files: ReadonlyArray<ImportedFile>): void {
    this.catalog.prefetchImports(files);
  }

  async connectorsUnreadIn(models: Iterable<string>): Promise<ReadonlyArray<Subject>> {
    const items = [...models].map(importRef);
    await Promise.all(items.map((item) => this.studsLanding.get(item)));
    const unread = new Map<string, Subject>();
    for (const item of items) {
      for (const record of this.state.importReports.get(item)?.report?.refusedConnectorRecords ??
        []) {
        if (record.unread !== true) continue;
        const name = record.partId.slice(record.partId.lastIndexOf("/") + 1);
        if (!unread.has(name)) unread.set(name, { kind: SUBJECT.part, id: record.partId, name });
      }
    }
    return [...unread.values()];
  }

  prepareImportedModel(file: ImportedFile): void {
    this.catalog.prepareImport(file);
  }

  frameSource(file: ImportedFile, copyOf: string | null): Promise<FrameSource> {
    return this.catalog.frameSource(file, copyOf);
  }

  warmModelImports(reach: PartReach): void {
    if (!this.state.readOnly) this.catalog.warmImports(reach);
  }

  async importLayoutFile(file: ModelFileInput): Promise<boolean> {
    const action = layoutAction(file.name);
    if (this.state.readOnly) {
      reportRefused(this.outcomes, action, reasonFor(readOnlyReason(this.state)), "document");
      return false;
    }
    const layout = {
      file: file.name,
      item: null,
      report: null,
      studio: null,
      offLattice: NO_OFF_LATTICE_PARTS,
      restTie: null,
    } as const;
    try {
      return await this.countingFiles({ ...layout, status: "importing", reason: null }, (batch) =>
        this.layOutFile(file, layout, batch),
      );
    } catch (error) {
      if (!(error instanceof ImportCancelled)) throw error;
      return this.layoutCancelled(action);
    }
  }

  private async countingFiles<T>(
    importing: ModelImportView,
    work: (batch: LayoutImportBatch) => Promise<T>,
  ): Promise<T> {
    let shown = importing;
    this.update({ modelImport: shown });
    const outer = this.layoutFiles;
    const { promise: stopped, reject } = Promise.withResolvers<never>();
    stopped.catch(() => undefined);
    const batch: LayoutImportBatch = {
      cancelled: false,
      stopped,
      mapModels: new Set(),
      stop: () => reject(new ImportCancelled()),
    };
    this.layoutFiles = new ImportFileTally((progress) => {
      if (this.state.modelImport !== shown) return;
      shown = { ...importing, progress };
      this.update({ modelImport: shown });
    });
    this.importBatches.add(batch);
    try {
      return await work(batch);
    } finally {
      this.layoutFiles = outer;
      this.importBatches.delete(batch);
    }
  }

  private layoutCancelled(action: OutcomeAction): false {
    this.update({ modelImport: null });
    reportUnchanged(this.outcomes, action, reasonFor(REASON.importCancelled), "document");
    return false;
  }

  private async layOutFile(
    file: ModelFileInput,
    layout: Omit<ModelImportView, "status" | "reason">,
    batch: LayoutImportBatch,
  ): Promise<boolean> {
    const action = layoutAction(file.name);
    const read = await layoutWait(batch, this.catalog.layoutParts(file.name, file.bytes)).then(
      (parts) => ({ parts, refused: null }),
      (error: unknown) => ({
        parts: [],
        refused: reasonOfError(error) ?? explained(errorText(error)),
      }),
    );
    if (batch.cancelled) throw new ImportCancelled();
    if (read.refused !== null) {
      const told = reportRefused(this.outcomes, action, read.refused, "document");
      const reason = reasonText(read.refused);
      this.update({ modelImport: { ...layout, status: "refused", reason, outcome: told } });
      return false;
    }
    const sha256 = await layoutWait(batch, contentSha256(file.bytes));
    const errata = await layoutWait(batch, this.catalog.pinnedOmrErrata());
    const omr = await layoutWait(
      batch,
      derivedOmrSource({ sha256, name: file.name, bytes: file.bytes }, errata),
    );
    const candidates: LayoutCandidate[] = [];
    for (const part of read.parts) {
      candidates.push({ part, plain: await this.layoutPiece(part, omr), framed: null });
      if (batch.cancelled) throw new ImportCancelled();
    }
    const frames = await this.layoutFrames(candidates, omr, batch).then(
      (decided) => ({ decided, refused: null }),
      (error: unknown) => ({
        decided: null,
        refused: reasonOfError(error) ?? explained(errorText(error)),
      }),
    );
    if (batch.cancelled) throw new ImportCancelled();
    if (frames.refused !== null) {
      const told = reportRefused(this.outcomes, action, frames.refused, "document");
      const reason = reasonText(frames.refused);
      this.update({ modelImport: { ...layout, status: "refused", reason, outcome: told } });
      return false;
    }
    const {
      members,
      offLattice,
      leftOut: omitted,
    } = layoutMembers(candidates, frames.decided, this.layers.activeLayer());
    const omittedTexts = omitted.map(leftOutText);
    const omittedText = omittedTexts.join("; ");
    const reported =
      omitted.length === 0
        ? layout
        : {
            ...layout,
            leftOut: groupedLeftOut(
              omitted.map(({ name, reason, x, z }) =>
                leftOutRecord(file.name, name, reason, { x, z }),
              ),
            ),
          };
    const [frame] = members;
    if (!frame) {
      const reason = omittedText === "" ? NOTHING_DRAWN : omittedText;
      const told = reportRefused(this.outcomes, action, explained(reason), "document");
      this.update({ modelImport: { ...reported, status: "refused", reason, outcome: told } });
      return false;
    }
    const reason = layoutHeldReason(offLattice, omittedText);
    const told = this.outcomes.report(
      action,
      heldLayoutOutcome(
        members.map(({ placeable }) => placeable),
        omitted.map(leftOutCause),
      ),
      "document",
    );
    this.update({ modelImport: { ...reported, status: "held", reason, outcome: told } });
    await this.whenLayoutAnswers(() => this.holdLayout(file.name, members, frame, omitted));
    return true;
  }

  private holdLayout(
    layout: string,
    members: ReadonlyArray<ModelMember>,
    frame: ModelMember,
    omitted: ReadonlyArray<LeftOutMember>,
  ): void {
    if (this.clickQueued()) {
      this.afterQueuedClick.push(() => this.holdLayout(layout, members, frame, omitted));
      return;
    }
    this.forgetPick();
    this.holdItem(null);
    for (const { placeable } of members) this.requestMeshes(placeable);
    const boxes = members.map(({ placeable, pose }) =>
      posedBox(placeable.box, pose.x, pose.z, pose.yPlates * PLATE_LDU, pose.rot),
    );
    const pivot = latticeCentre(unionBox(boxes));
    this.holdGroup({
      kind: "paste",
      ...this.pasteEdit(members, NO_PIECES),
      frameModel: 0,
      frame: frame.pose,
      grabX: pivot.x,
      grabZ: pivot.z,
      grabYPlates: lowestYPlates(members),
      placement: null,
      kitName: null,
      ...(omitted.length === 0 ? {} : { leftOut: { layout, pieces: omitted } }),
    });
  }

  async openBlueBrickFile(file: ModelFileInput): Promise<boolean> {
    const shown = {
      file: file.name,
      item: null,
      report: null,
      studio: null,
      offLattice: NO_OFF_LATTICE_PARTS,
      restTie: null,
    } as const;
    const importing = { ...shown, status: "importing", reason: null } as const;
    const opened = await this.countingFiles(importing, (batch) =>
      this.openedBlueBrick(file, batch),
    ).catch((error: unknown) => (error instanceof ImportCancelled ? error : errorText(error)));
    const action = blueBrickAction(file.name);
    if (opened instanceof ImportCancelled) return this.layoutCancelled(action);
    if (typeof opened === "string") {
      this.update({ modelImport: { ...shown, status: "refused", reason: opened } });
      reportRefused(this.outcomes, action, explained(opened), "document");
      return false;
    }
    this.update({ modelImport: { ...shown, status: "opened", reason: opened.reason } });
    this.outcomes.report(
      action,
      settleOutcome(
        [
          {
            kind: "added",
            subject: { kind: SUBJECT.world, id: this.state.world?.id ?? file.name },
          },
        ],
        opened.reason === null ? [] : [explained(opened.reason)],
        "refused",
      ),
      "document",
    );
    return true;
  }

  private async openedBlueBrick(
    file: ModelFileInput,
    batch: LayoutImportBatch,
  ): Promise<{ readonly reason: string | null }> {
    const layout = await layoutWait(batch, this.catalog.blueBrickLayout(file.bytes));
    if (batch.cancelled) throw new ImportCancelled();
    if (layout.parts.length + layout.track.length === 0) throw new Error(NOTHING_DRAWN);
    await layoutWait(batch, this.refuseBlueBrickAhead(file, layout, batch)).catch(
      (error: unknown) => {
        if (batch.cancelled) throw new ImportCancelled();
        throw error;
      },
    );
    if (batch.cancelled) throw new ImportCancelled();
    const stem = file.name.replace(BLUEBRICK_MAP_FILE, "");
    const name = this.worldNameIssue(stem) === null ? stem : "";
    const left = this.state.world?.id ?? null;
    if (!(await this.newWorld(name))) {
      throw new Error(this.state.fileError ?? "a new world couldn't be made");
    }
    const made = this.state.world?.id ?? null;
    const madeName = this.state.world?.name ?? "";
    try {
      return await this.landedBlueBrick(file, layout, batch);
    } catch (error: unknown) {
      if (
        this.state.world?.id === made &&
        (await this.session.blank(madeName, batch.mapModels)) &&
        this.state.world?.id === made
      ) {
        await this.backToWorld(left, made);
      }
      throw error;
    }
  }

  private async backToWorld(left: string | null, made: string | null): Promise<void> {
    if (left === null || made === null || left === made) return;
    if (await this.openWorld(left)) await this.deleteWorld(made);
  }

  private async refuseBlueBrickAhead(
    file: ModelFileInput,
    layout: BlueBrickLayout,
    batch: LayoutImportBatch,
  ): Promise<void> {
    const siteOf = new Map(layout.sites.map((site) => [brickKey(site.brick), site]));
    const tooFar = (brick: BlueBrickBrickRef): never => {
      throw new Error(blueBrickTooFar(siteOf.get(brickKey(brick))?.drawnAs ?? "a brick"));
    };
    const drawing = this.trackWorld.drawing();
    let laysTrack = false;
    for (const piece of layout.track.flatMap((component) => component.pieces)) {
      const outcome = layout.mapping[piece.entry]?.outcome;
      const offered =
        outcome?.kind === "part" &&
        (drawing?.brushColor(piece.catalogIndex, outcome.color).offered ?? true);
      if (!offered) continue;
      laysTrack = true;
      if (siteOf.get(brickKey(piece.brick))?.beyondReach) tooFar(piece.brick);
    }
    const targets = new Map<number, Placeable | null>();
    const planning: BlueBrickPartTarget[] = [];
    const placeableOf = new Map<string, Placeable>();
    for (const { brick, entry } of layout.parts) {
      const key = brickKey(brick);
      if (laysTrack && !siteOf.get(key)?.beyondReach) continue;
      if (batch.cancelled) throw new ImportCancelled();
      if (!targets.has(entry))
        targets.set(entry, await layoutWait(batch, this.blueBrickPreflight(layout, entry)));
      const placeable = targets.get(entry);
      if (!placeable) continue;
      placeableOf.set(key, placeable);
      planning.push({ brick, plan: framedPlan(placeable) });
    }
    if (batch.cancelled) throw new ImportCancelled();
    const placed =
      planning.length === 0
        ? null
        : await layoutWait(batch, this.catalog.blueBrickParts(file.bytes, planning));
    for (const placement of placed?.placements ?? []) {
      const key = brickKey(placement.brick);
      const placeable = placeableOf.get(key);
      if (placeable && siteOf.get(key)?.beyondReach && boxPastReach(placeable.box, placement))
        tooFar(placement.brick);
    }
    if (!laysTrack && (placed?.placements.length ?? 0) === 0) throw new Error(NOTHING_DRAWN);
  }

  private async blueBrickPreflight(
    layout: BlueBrickLayout,
    entry: number,
  ): Promise<Placeable | null> {
    const outcome = layout.mapping[entry]?.outcome;
    if (outcome?.kind === "model") {
      const refId = this.catalog.itemRefId(`omr:${outcome.model}`);
      return refId === null ? null : this.catalog.load(refId);
    }
    if (outcome?.kind !== "part") return null;
    const ref = `ldraw:${outcome.part}`;
    const palette = this.catalog.resolveRef(ref, outcome.color);
    if (palette) return this.catalog.load(palette.refId);
    if (this.catalog.offersPart(ref)) return null;
    return this.catalog.detachedPlaceable(
      `${outcome.part} in ${this.catalog.colorName(outcome.color)}.ldr`,
      libraryPartBytes(outcome.part, outcome.color),
    );
  }

  private async landedBlueBrick(
    file: ModelFileInput,
    layout: BlueBrickLayout,
    batch: LayoutImportBatch,
  ): Promise<{ readonly reason: string | null }> {
    const madeWorld = this.worldsLoaded;
    if (batch.cancelled) throw new ImportCancelled();
    const { group, reason, leftOut } = await this.blueBrickGroup(file, layout, batch);
    if (batch.cancelled) throw new ImportCancelled();
    if (this.worldsLoaded !== madeWorld) throw new Error(ANOTHER_WORLD_OPENED);
    for (const { placeable } of group.models) this.requestMeshes(placeable);
    await this.whenLayoutAnswers(() => {
      const placement = this.placeGroup(
        group,
        {
          modelPoses: group.models.map(({ pose }) => pose),
          piecePoses: group.pieces.map(({ pose }) => pose),
        },
        false,
      );
      if (placement.refusal) throw new Error(placement.refusal.reason);
      this.commitGroup(
        "place",
        group,
        placement,
        performance.now(),
        PASTE_REFUSED,
        null,
        null,
        leftOut,
      );
      this.select([]);
    });
    this.camera.fitAll();
    return { reason };
  }

  private async blueBrickGroup(
    file: ModelFileInput,
    layout: BlueBrickLayout,
    batch: LayoutImportBatch,
  ): Promise<{
    readonly group: HeldGroup;
    readonly reason: string | null;
    readonly leftOut: ReadonlyArray<LeftOutPieceV2>;
  }> {
    const targets = new Map<number, BlueBrickTarget | BlueBrickOmission>();
    for (const { entry } of layout.parts) {
      if (!targets.has(entry)) targets.set(entry, await this.blueBrickTarget(layout, entry, batch));
      if (batch.cancelled) throw new ImportCancelled();
    }
    const leftOut: BlueBrickLeftOut[] = layout.sites.flatMap(({ brick, entry }) => {
      const outcome = layout.mapping[entry]?.outcome;
      return outcome?.kind === "part" || outcome?.kind === "model"
        ? []
        : [{ kind: "unmapped" as const, entry, brick }];
    });
    const placing: Array<{ readonly brick: BlueBrickBrickRef; readonly target: BlueBrickTarget }> =
      [];
    for (const { brick, entry } of layout.parts) {
      const target = targets.get(entry);
      if (!target) continue;
      if ("placeable" in target) placing.push({ brick, target });
      else leftOut.push({ ...target, brick });
    }
    const placed = await layoutWait(
      batch,
      this.catalog.blueBrickParts(
        file.bytes,
        placing.map(({ brick, target }) => ({ brick, plan: framedPlan(target.placeable) })),
      ),
    );
    if (batch.cancelled) throw new ImportCancelled();
    const entryOf = new Map(layout.parts.map(({ brick, entry }) => [brickKey(brick), entry]));
    for (const issue of placed.issues) {
      if (issue.kind !== "notQuarterTurn") continue;
      const entry = entryOf.get(brickKey(issue.brick));
      if (entry !== undefined) leftOut.push({ kind: "notQuarterTurn", entry, brick: issue.brick });
    }
    const targetOf = new Map(placing.map(({ brick, target }) => [brickKey(brick), target]));
    const active = this.layers.activeLayer();
    const models: ModelMember[] = [];
    const modelLayers: number[] = [];
    const memberOf = new Map<string, number>();
    for (const { brick, x, z, rot } of placed.placements) {
      const target = targetOf.get(brickKey(brick));
      if (!target) continue;
      memberOf.set(brickKey(brick), models.length);
      models.push({
        model: null,
        placeable: target.placeable,
        pose: {
          refId: target.refId,
          colorId: target.placeable.worldColor,
          x,
          z,
          yPlates: RESTS_ON_TABLE_Y_PLATES,
          rot,
          layer: active,
          group: null,
        },
        component: WHOLE_GROUP_COMPONENT,
      });
      modelLayers.push(brick.layer);
    }
    const { pieces, pieceLayers } = this.blueBrickPieces(layout, active, leftOut);
    if (models.length + pieces.length === 0) throw new Error(NOTHING_DRAWN);
    const anchors: RulerAnchor[] = [];
    let unattached = 0;
    for (const issue of layout.notes.issues) {
      if (issue.kind !== "detached") continue;
      const member = memberOf.get(brickKey(issue.brick));
      if (member === undefined) unattached++;
      else anchors.push({ note: issue.note, end: issue.end, member });
    }
    const boxes = this.placedBoxes(pieces, {
      modelPoses: models.map(({ pose }) => pose),
      piecePoses: pieces.map(({ pose }) => pose),
    });
    const pivot = latticeCentre(unionBox(boxes));
    const landing = {
      layers: layout.notes,
      modelLayers,
      pieceLayers,
      notes: layout.notes.notes,
      anchors,
      event: layout.notes.event,
    };
    return {
      group: {
        kind: "paste",
        ...this.pasteEdit(models, pieces),
        landing,
        frameModel: models.length > 0 ? 0 : null,
        frame: models[0]?.pose ?? WORLD_FRAME,
        grabX: pivot.x,
        grabZ: pivot.z,
        grabYPlates: lowestYPlates(models),
        placement: null,
        kitName: null,
      },
      reason: blueBrickReport(layout, leftOut, placed.issues, unattached),
      leftOut: blueBrickLeftOutPieces(file.name, layout, leftOut),
    };
  }

  private blueBrickPieces(
    layout: BlueBrickLayout,
    layer: number,
    leftOut: BlueBrickLeftOut[],
  ): { readonly pieces: PieceMember[]; readonly pieceLayers: number[] } {
    const pieces: PieceMember[] = [];
    const pieceLayers: number[] = [];
    const laid = layout.track.flatMap((component) => component.pieces);
    if (laid.length === 0) return { pieces, pieceLayers };
    const drawing = this.trackWorld.drawing();
    if (drawing === null) throw new Error("the map has track, but no track catalog is loaded");
    for (const piece of laid) {
      const outcome = layout.mapping[piece.entry]?.outcome;
      if (outcome?.kind !== "part") {
        throw new Error(`the map's track brick ${piece.brick.brick} maps to no part`);
      }
      const brush = drawing.brushColor(piece.catalogIndex, outcome.color);
      if (!brush.offered) {
        const colorName = this.catalog.colorName(outcome.color);
        leftOut.push({
          kind: "colorNotOffered",
          entry: piece.entry,
          colorName,
          brick: piece.brick,
        });
        continue;
      }
      pieces.push({
        index: null,
        piece: piece.catalogIndex,
        pose: piece.placement,
        yPlates: RESTS_ON_TABLE_Y_PLATES,
        rise: 0,
        layer,
        group: null,
        color: brush.color,
      });
      pieceLayers.push(piece.brick.layer);
    }
    return { pieces, pieceLayers };
  }

  private async catalogTarget(refId: number, batch: LayoutImportBatch): Promise<BlueBrickTarget> {
    const loaded = await layoutWait(batch, this.catalog.load(refId));
    const placeable = await layoutWait(batch, this.catalog.merged(loaded));
    await layoutWait(batch, this.readyToPlace(placeable));
    return { refId, placeable };
  }

  private async blueBrickTarget(
    layout: BlueBrickLayout,
    entry: number,
    batch: LayoutImportBatch,
  ): Promise<BlueBrickTarget | BlueBrickOmission> {
    const outcome = layout.mapping[entry]?.outcome;
    if (outcome?.kind === "model") {
      const refId = this.catalog.itemRefId(`omr:${outcome.model}`);
      if (refId === null) throw new Error(`OMR set ${outcome.model} isn't in the catalog`);
      return this.catalogTarget(refId, batch);
    }
    if (outcome?.kind !== "part") return { kind: "unmapped", entry };
    const ref = `ldraw:${outcome.part}`;
    const palette = this.catalog.resolveRef(ref, outcome.color);
    if (palette) return this.catalogTarget(palette.refId, batch);
    const colorName = this.catalog.colorName(outcome.color);
    if (this.catalog.offersPart(ref)) return { kind: "colorNotOffered", entry, colorName };
    const added = await this.session.addModelFile(
      {
        name: `${outcome.part} in ${colorName}.ldr`,
        bytes: libraryPartBytes(outcome.part, outcome.color),
      },
      "quiet",
      this.layoutFiles?.piece(),
    );
    if (added.kind === "refused") return { kind: "refused", entry, reason: added.reason };
    batch.mapModels.add(added.item);
    await layoutWait(batch, this.studsLanding.get(added.item));
    const refId = this.catalog.itemRefId(added.item);
    if (refId === null) throw new Error(`${added.item} isn't in the catalog`);
    return { refId, placeable: this.placeableAt(refId) };
  }

  private async layoutPiece(
    part: LayoutPart,
    omr: string | null,
  ): Promise<LayoutPiece | UnplacedPiece> {
    const written = new TextEncoder().encode(part.text);
    const bytes = omr === null ? written : withOmrSource(written, omr);
    const added = await this.session.addModelFile(
      { name: part.name, bytes },
      "offer",
      this.layoutFiles?.piece(),
    );
    if (added.kind === "refused") {
      return {
        part,
        reason: added.reason,
        noLattice: added.noLattice === true,
        ...(added.cause === undefined ? {} : { cause: added.cause }),
      };
    }
    const refId = this.catalog.itemRefId(added.item);
    if (refId === null) throw new Error(`${added.item} isn't in the catalog`);
    return { item: added.item, refId, placeable: this.placeableAt(refId), placedAt: part.placedAt };
  }

  private async layoutFrames(
    candidates: ReadonlyArray<LayoutCandidate>,
    omr: string | null,
    batch: LayoutImportBatch,
  ): Promise<LayoutFrames> {
    let decided = await layoutWait(
      batch,
      this.catalog.layoutFrames(candidates.map(layoutFrameInput)),
    );
    for (let round = 0; round < LAYOUT_FRAME_ROUNDS; round++) {
      const wanted = wrappersWanted(decided);
      if (wanted.length === 0) break;
      for (const index of wanted) {
        const candidate = candidates[index];
        const member = decided.members[index];
        if (candidate && member?.kind === "frame") {
          const own =
            candidate.framed?.item ??
            ("reason" in candidate.plain ? undefined : candidate.plain.item);
          const shared = candidates.some(
            (other) =>
              other !== candidate &&
              (other.framed?.item === own ||
                (!("reason" in other.plain) && other.plain.item === own)),
          );
          const replaced = shared ? undefined : own;
          if (batch.cancelled) throw new ImportCancelled();
          candidate.framed = await this.framedLayoutPiece(
            candidate.part,
            member.text,
            member.offset,
            replaced,
            omr,
          );
        }
      }
      if (batch.cancelled) throw new ImportCancelled();
      decided = await layoutWait(
        batch,
        this.catalog.layoutFrames(candidates.map(layoutFrameInput)),
      );
    }
    if (batch.cancelled) throw new ImportCancelled();
    for (const [index, candidate] of candidates.entries()) {
      const member = decided.members[index];
      const chosen = member === undefined ? null : chosenPiece(candidate, member);
      if (chosen) this.keepOffered(chosen.item);
    }
    return decided;
  }

  private async framedLayoutPiece(
    part: LayoutPart,
    text: string,
    offset: ReadonlyArray<number>,
    standsInFor: string | undefined,
    omr: string | null,
  ): Promise<FramedLayoutPiece | null> {
    const written = new TextEncoder().encode(text);
    const bytes = omr === null ? written : withOmrSource(written, omr);
    const added = await this.session.addModelFile(
      { name: part.name, bytes, ...(standsInFor === undefined ? {} : { standsInFor }) },
      "offer",
    );
    if (added.kind === "refused") return null;
    const refId = this.catalog.itemRefId(added.item);
    if (refId === null) throw new Error(`${added.item} isn't in the catalog`);
    return {
      item: added.item,
      refId,
      placeable: this.placeableAt(refId),
      placedAt: part.placedAt,
      offset,
    };
  }

  private requestMeshes(placeable: Placeable): void {
    this.catalog.requestMeshes(new Set(placeable.parts.partIndex));
  }

  private async ensureStoredPlaceables(stored: StoredRecords): Promise<void> {
    const placed = storedItems(stored);
    await this.catalog.ensurePieces(placed);
    const refIds = this.storedRefIds(placed);
    const placeables = await Promise.all([...refIds].map((refId) => this.catalog.load(refId)));
    await Promise.all(placeables.map((placeable) => this.readyToPlace(placeable)));
  }

  private async loadStoredPlaceables(stored: StoredRecords): Promise<void> {
    const placed = storedItems(stored);
    await this.catalog.ensurePieces(placed).catch(() => undefined);
    const refIds = this.storedRefIds(placed);
    const loads = await Promise.allSettled([...refIds].map((refId) => this.catalog.load(refId)));
    await Promise.allSettled(
      loads.flatMap((load) => (load.status === "fulfilled" ? [this.readyToPlace(load.value)] : [])),
    );
  }

  private storedRefIds(placed: ReadonlyArray<StoredItem>): ReadonlySet<number> {
    const refIds = new Set<number>();
    for (const { ref, color } of placed) {
      const target = this.catalog.resolveRef(ref, color);
      if (target) refIds.add(target.refId);
      if (this.catalog.itemView(ref)?.listing?.kind === "assembly") this.listPiece(ref);
    }
    return refIds;
  }

  private readyTarget(ref: string, color: number): PlacementTarget | null {
    const target = this.catalog.resolveRef(ref, color);
    const placeable = target && this.catalog.placeables()[target.refId];
    return placeable && this.connectorTables.loaded(placeable) ? target : null;
  }

  async compareWith(
    compared: {
      readonly version: number;
      readonly name: string;
      readonly stored: StoredContents;
    } | null,
  ): Promise<void> {
    if (compared === null) {
      if (this.compared !== null) this.layoutLink.releaseFootprints();
      this.compared = null;
      this.versionChanges.segmentCount = 0;
      this.sendVersionGuides();
      this.versionStale = false;
      this.showComparison(null);
      this.showGuides();
      return;
    }
    const { stored } = compared;
    await this.loadStoredPlaceables(stored);
    const items = new VersionItems(
      (ref, color) => {
        const target = this.catalog.resolveRef(ref, color);
        const box = target ? this.catalog.placeables()[target.refId]?.box : undefined;
        return box ? [box.min[0], box.min[2], box.max[0], box.max[2]] : null;
      },
      (ref) => this.trackWorld.drawing()?.pieceOutline(ref) ?? null,
      (ref) => this.currentRef(ref),
    );
    const held = new FootprintColumns();
    held.reset();
    for (const shard of stored.shards)
      writeRecordFootprints(held, items, shard.placements, shard.track);
    const trains = this.restoredConsists(stored.consists, (ref, color) =>
      this.readyTarget(ref, color),
    );
    this.writeTrainFootprints(held, items, trains.poses);
    this.layoutLink.holdFootprints(
      held.words.subarray(0, held.wordCount),
      held.floats.subarray(0, held.floatCount),
    );
    this.compared = {
      version: compared.version,
      name: compared.name,
      items,
      columns: new FootprintColumns(),
    };
    this.versionStale = true;
    this.showGuides();
  }

  private writeTrainFootprints(
    columns: FootprintColumns,
    items: VersionItems,
    poses: ReadonlyArray<ConsistPose>,
  ): void {
    const refs = this.catalog.refs();
    for (let i = 0; i < poses.length; i++) {
      const pose = poses[i];
      if (pose) this.writeTrainFootprint(columns, items, refs, pose, null);
    }
  }

  private writeTrainFootprint(
    columns: FootprintColumns,
    items: VersionItems,
    refs: ReadonlyArray<string>,
    pose: ConsistPose,
    standing: RailSeat | null,
  ): void {
    let item = items.knownTrain(pose);
    if (item < 0) {
      items.beginTrain();
      items.vehicle(refs[pose.refId] ?? "", pose.colorId, pose.leadReversed);
      const coupled = pose.coupled;
      for (let c = 0; c < coupled.length; c++) {
        const member = coupled[c];
        if (member) items.vehicle(refs[member.refId] ?? "", member.colorId, member.reversed);
      }
      item = items.endTrain();
      items.rememberTrain(pose, item);
    }
    const { anchor } = pose;
    const track = anchor.track;
    let seat = standing;
    if (seat === null) {
      const members = this.trainMembers(pose);
      if (members) seat = this.railYard.seatOnRails(members, anchor);
    }
    let count = 0;
    if (seat) {
      for (let v = 0; v < seat.consist.vehicles.length; v++) {
        if ((count + 1) * FOOTPRINT_OUTLINE_FLOATS > this.trainOutlines.length) {
          const grown = new Float64Array(this.trainOutlines.length * 2);
          grown.set(this.trainOutlines);
          this.trainOutlines = grown;
        }
        this.railYard.planOutlineInto(
          seat,
          v,
          this.trainOutlines,
          count * FOOTPRINT_OUTLINE_FLOATS,
        );
        count++;
      }
    }
    switch (track.kind) {
      case "laid":
        columns.field(
          item,
          track.placement.position,
          track.placement.heading,
          track.yPlates,
          0,
          1,
          NO_RINGS,
        );
        if (count === 0) {
          columns.localBox(
            items.box(item, 0),
            items.box(item, 1),
            items.box(item, 2),
            items.box(item, 3),
          );
        }
        break;
      case "carried": {
        const { carrier } = track;
        const lead = count > 0;
        columns.lattice(
          item,
          carrier.x,
          carrier.z,
          carrier.yPlates,
          carrier.rot,
          lead ? 0 : items.box(item, 0),
          lead ? 0 : items.box(item, 1),
          lead ? -1 : items.box(item, 2),
          lead ? -1 : items.box(item, 3),
        );
        break;
      }
      default: {
        const unknown: never = track;
        throw new Error(`unknown train anchor ${String(unknown)}`);
      }
    }
    const bits = (anchor.route << 2) | (anchor.reversed ? 1 : 0) | (pose.leadReversed ? 2 : 0);
    columns.seat(anchor.offsetLdu, bits | (track.kind === "carried" ? track.piece << 16 : 0));
    if (count > 0) columns.placed(this.trainOutlines, FOOTPRINT_OUTLINE_FLOATS, count);
  }

  private trainOutlines = new Float64Array(FOOTPRINT_OUTLINE_FLOATS * 16);

  private markVersionStale(): void {
    if (this.compared === null || this.versionStale) return;
    this.versionStale = true;
    queueMicrotask(() => {
      if (this.versionStale) this.showGuides();
    });
  }

  private refreshVersionMarks(): void {
    this.versionStale = false;
    const compared = this.compared;
    if (compared === null) return;
    const { items, columns } = compared;
    columns.reset();
    const refs = this.catalog.refs();
    writeWorldFootprints(columns, items, this.world, refs);
    writeRecordFootprints(columns, items, this.unresolved, this.unresolvedTrack);
    this.trackWorld.drawing()?.writeLaidFootprints(columns, items, TRACK_OUTLINE_UNITS);
    const handles = this.consists.consists();
    for (let i = 0; i < handles.length; i++) {
      const handle = handles[i];
      if (handle)
        this.writeTrainFootprint(columns, items, refs, handle.pose, this.railYard.seatOf(handle));
    }
    const changes = this.versionChanges;
    const comparedNow = this.layoutLink.compareFootprints(
      columns.words,
      columns.floats,
      this.guideY,
      columns.wordCount,
      columns.floatCount,
    );
    changes.added = comparedNow.added;
    changes.removed = comparedNow.removed;
    changes.moved = comparedNow.moved;
    const segments = comparedNow.segments;
    if (changes.segments.length !== segments.length)
      changes.segments = new Float64Array(segments.length);
    changes.segments.set(segments);
    changes.segmentCount = comparedNow.segments.length / FOOTPRINT_SEGMENT_FLOATS;
    this.sendVersionGuides();
    const shown = this.shownComparison;
    if (
      shown !== null &&
      shown.version === compared.version &&
      shown.added === changes.added &&
      shown.removed === changes.removed &&
      shown.moved === changes.moved
    ) {
      return;
    }
    this.showComparison({
      version: compared.version,
      name: compared.name,
      added: changes.added,
      removed: changes.removed,
      moved: changes.moved,
    });
  }

  private showComparison(comparison: VersionComparison | null): void {
    if (this.shownComparison === comparison) return;
    this.shownComparison = comparison;
    this.state = { ...this.state };
    for (const listener of this.listeners) listener();
  }

  private sendVersionGuides(): void {
    const changes = this.versionChanges;
    const shown = this.compared !== null && !this.versionGuidesHidden;
    this.backend.setVersionGuides(changes.segments, shown ? changes.segmentCount : 0);
  }

  cycleTier(): void {
    this.frames.cycleTier();
  }

  measureFrames(): void {
    if (this.state.status !== "ready") return;
    this.frames.measureFrames();
  }

  private timeEdit(pending: PendingAction): void {
    this.frames.timeNextFrame((frame) => this.recordLatency(pending, frame));
  }

  private recordLatency(pending: PendingAction, frame: FrameTimes): void {
    const sample: LatencySample = {
      step: pending.step,
      action: pending.action,
      item: pending.item,
      rot: pending.rot,
      x: pending.x,
      z: pending.z,
      ms: frame.presentedMs - pending.startMs,
      rebuildMs: pending.rebuiltMs - pending.startMs,
      queueMs: frame.startMs - pending.rebuiltMs,
      submitMs: frame.submittedMs - frame.startMs,
      gpuWaitMs: frame.presentedMs - frame.submittedMs,
      rebuiltChunks: pending.report.chunks,
      rebuiltInstances: pending.report.instances,
      rebuiltStuds: pending.report.studs,
    };
    this.update({ lastLatency: sample, latencies: [...this.state.latencies, sample] });
  }

  private refreshTrackPreview(): void {
    const view = this.trackPreviewView();
    if (view) this.update(view);
  }

  private trackPreviewView(): TrackEditView | null {
    if (this.state.mode !== "track") return null;
    return this.tracks.refreshPreview(true, this.hovering, this.hitX, this.hitZ);
  }

  private repaintTrackPreview(): void {
    this.settleOr("track preview", this.repaintTrackPreviewNow);
  }

  private readonly repaintTrackPreviewNow = (): void => {
    const view = this.tracks.repaint(
      this.state.mode === "track",
      this.hovering,
      this.hitX,
      this.hitZ,
    );
    if (view) this.update(view);
  };

  dragStart(ndcX: number, ndcY: number): boolean {
    this.dismissFailedPick();
    if (
      this.keptAim &&
      this.aimStillKept() &&
      (ndcX !== this.keptAimNdcX || ndcY !== this.keptAimNdcY)
    ) {
      this.keptAim = false;
    }
    this.cancelFill();
    this.fillTool?.end();
    if (noteToolOf(this.state.mode) !== null) return this.noteDragStart(ndcX, ndcY);
    if (this.state.mode === "measure") return this.rulerDragStart(ndcX, ndcY);
    if (this.state.mode === "table") return this.tableDragStart(ndcX, ndcY);
    if (this.state.mode === "place") {
      return this.onRails() ? this.railDragStart() : this.fillDragStart(ndcX, ndcY);
    }
    if (this.state.mode !== "track" || this.trackWorld.drawing() === null) return false;
    if (this.state.readOnly || this.tracks.holding()) return false;
    if (this.tracks.piering() || !this.groundHit(ndcX, ndcY)) return false;
    const hitX = this.hitX;
    const hitZ = this.hitZ;
    const hoverX = this.hoverX;
    const hoverZ = this.hoverZ;
    this.settleOr("drag start", () => {
      this.preparePiers();
      this.tracks.beginDrag(hitX, hitZ, hoverX, hoverZ, this.state.allowThirdParty);
    });
    this.settleOr("track view", () => this.update(this.tracks.view()));
    return true;
  }

  private onRails(): boolean {
    const aim = this.trainAim;
    return this.activeTrain !== null && aim !== null && aim.kind !== "off";
  }

  private railDragStart(): boolean {
    this.railDragging = this.active !== null && !this.state.readOnly;
    return this.railDragging;
  }

  dragMove(ndcX: number, ndcY: number): void {
    if (
      this.keptAim &&
      this.aimStillKept() &&
      (ndcX !== this.keptAimNdcX || ndcY !== this.keptAimNdcY)
    ) {
      this.keptAim = false;
    }
    if (this.railDragging) return;
    if (noteToolOf(this.state.mode) !== null) {
      const pointer = this.notePointer(ndcX, ndcY);
      if (pointer) this.notes.drag(pointer);
      return;
    }
    const fill = this.fillTool;
    if (fill?.drafting) {
      if (this.groundHit(ndcX, ndcY)) {
        const moved = fill.drag(this.hitX, this.hitZ);
        this.settleOr("fill preview", () => {
          const aligned = fill.previewing && this.alignFill(fill);
          if (moved || aligned) this.previewFill(fill);
        });
      }
      return;
    }
    if (this.measure?.drafting) {
      if (this.groundHit(ndcX, ndcY) && this.measure.drag(this.hoverX, this.hoverZ)) {
        this.showGuides();
      }
      return;
    }
    if (this.state.mode === "table") {
      const tables = this.tables;
      if (tables?.dragging && this.groundHit(ndcX, ndcY) && tables.move(this.hitX, this.hitZ)) {
        this.showGuides();
      }
      return;
    }
    if (!this.tracks.dragging() && !this.deferredWork.has("drag start")) return;
    if (!this.groundHit(ndcX, ndcY)) return;
    const { hitX, hitZ } = this;
    this.settleOr("drag move", () => {
      this.resumeDragStart();
      if (!this.tracks.dragging()) return;
      this.moveStroke(hitX, hitZ);
    });
  }

  private moveStroke(x = this.hitX, z = this.hitZ): void {
    const view = this.tracks.moveDrag(x, z);
    const layerReason = this.layers.activeLayerReason();
    const stroke = view.track?.drag ?? null;
    if (layerReason === null || stroke === null || (stroke.pieces === 0 && !stroke.blocked)) {
      this.update(view);
      return;
    }
    this.tracks.interruptDrag();
    this.refuseLay(layerReason, null);
    this.update(this.tracks.view());
  }

  private refuseLay(layerReason: LayerReason, sample: EditSample | null): void {
    this.tracks.refuseOnLayer(layerReason);
    const at = sample ?? { x: this.hoverX, z: this.hoverZ, rot: 0 };
    const item = sample?.item ?? this.activeTrackTool() ?? "";
    this.refuse(this.refusedFor(item, at, layerReason), null, LAY_TRACK);
  }

  private resumeDragStart(): void {
    const start = this.deferredWork.get("drag start");
    if (!start) return;
    this.deferredWork.delete("drag start");
    try {
      start();
    } catch (error) {
      this.deferredWork.set("drag start", start);
      throw error;
    }
  }

  dragEnd(ndcX: number, ndcY: number, eventTimeMs: number): void {
    if (
      this.keptAim &&
      this.aimStillKept() &&
      (ndcX !== this.keptAimNdcX || ndcY !== this.keptAimNdcY)
    ) {
      this.keptAim = false;
    }
    if (this.railDragging) {
      this.railDragging = false;
      this.click(ndcX, ndcY, eventTimeMs);
      return;
    }
    if (noteToolOf(this.state.mode) !== null) {
      this.notes.release(this.notePointer(ndcX, ndcY));
      return;
    }
    const fill = this.fillTool;
    if (fill?.drafting) {
      this.fillDragEnd(fill, ndcX, ndcY, eventTimeMs);
      return;
    }
    const measure = this.measure;
    if (measure?.drafting) {
      if (this.groundHit(ndcX, ndcY)) measure.drag(this.hoverX, this.hoverZ);
      measure.end();
      this.showGuides();
      return;
    }
    if (this.state.mode === "table") {
      const tables = this.tables;
      if (tables?.dragging) {
        if (this.groundHit(ndcX, ndcY)) tables.move(this.hitX, this.hitZ);
        this.settleOr("table end", () => {
          if (tables.dragging) tables.end();
          this.showGuides();
        });
        return;
      }
      this.showGuides();
      return;
    }
    this.settleOr("drag end", () => this.trackDragEnd(ndcX, ndcY, eventTimeMs));
  }

  private trackDragEnd(ndcX: number, ndcY: number, eventTimeMs: number): void {
    this.resumeDragStart();
    const hit = this.tracks.dragging() && this.groundHit(ndcX, ndcY);
    const end = this.tracks.endDrag(hit, this.hitX, this.hitZ, this.hoverX, this.hoverZ);
    switch (end.kind) {
      case "idle":
        this.repaintTrackPreview();
        return;
      case "click":
        this.hovering = true;
        this.trackClick(eventTimeMs);
        return;
      case "settled":
        this.update(this.tracks.view());
        this.repaintTrackPreview();
        return;
      case "lay": {
        const used = this.state.activeItem;
        this.settleEdit(() => {
          try {
            this.commitLay(end.lay, eventTimeMs, used);
          } finally {
            this.tracks.settleLay(end.lay);
          }
          this.settleOr("track view", () => {
            this.update(this.tracks.view());
            this.repaintTrackPreview();
          });
        });
        return;
      }
      default: {
        const unhandled: never = end;
        throw new Error(`unhandled drag end ${String(unhandled)}`);
      }
    }
  }

  dragCancel(): void {
    this.railDragging = false;
    if (noteToolOf(this.state.mode) !== null) {
      this.notes.dropPress();
      return;
    }
    if (this.tracks.dragging()) {
      this.dropTrackEnd();
      return;
    }
    this.cancelFill();
    this.fillTool?.end();
    const { measure, tables } = this;
    if (!measure?.drafting && !tables?.dragging) return;
    measure?.cancel();
    tables?.cancel();
    this.showGuides();
  }

  private commitLay(lay: TrackLayRequest, eventTimeMs: number, used: string | null): void {
    const track = this.trackWorld.drawing();
    if (!track) return;
    const layerReason = this.layers.activeLayerReason();
    if (layerReason !== null) {
      this.refuseLay(layerReason, lay.sample);
      return;
    }
    const layer = this.layers.activeLayer();
    const change = layOnLayer(lay.change, layer);
    const raised = this.tracks.buildsPiers() ? track.levelRaisedPieces(change) : [];
    const ready = this.trackWorld.support() !== null;
    const rampEnds = this.tracks.buildsPiers() ? track.rampEndsAbove(change) : [];
    const rampsWaiting =
      this.tracks.buildsPiers() && !ready && change.lay.some((at) => at.rise !== 0);
    const allSeated =
      ready &&
      raised.every((piece) => track.seated(piece)) &&
      rampEnds.every((rest) => track.rampEndSeated(rest));
    if ((raised.length === 0 && rampEnds.length === 0 && !rampsWaiting) || allSeated) {
      try {
        this.show(
          this.history.commit("lay-track", [], change),
          eventTimeMs,
          lay.sample ?? undefined,
          used,
        );
      } finally {
        this.finishLay(lay, change);
      }
      return;
    }
    const support = this.trackWorld.support();
    const request = support && this.pierRequest(track, support, raised, change);
    const prepared = request && this.piers.chosen(request);
    if (prepared) {
      this.layOnPiers(prepared, layer, change, lay, eventTimeMs, used);
      return;
    }
    const depth = this.history.undoDepth;
    const redo = this.history.redoDepth;
    this.tracks.setPiering(true);
    this.catalogRecovered("piers");
    this.update(this.tracks.view());
    this.piersFor(track, raised, change).then(
      (piers) =>
        this.whenLayoutAnswers(() => {
          this.tracks.setPiering(false);
          const unchanged =
            this.trackWorld.drawing() === track &&
            this.history.undoDepth === depth &&
            this.history.redoDepth === redo;
          if (!unchanged) {
            this.tracks.abandonLay();
            this.update(this.tracks.view());
            return;
          }
          this.layOnPiers(piers, layer, change, lay, eventTimeMs, used);
          this.update(this.tracks.view());
          this.repaintTrackPreview();
        }),
      (error: unknown) => {
        this.tracks.setPiering(false);
        this.tracks.refuseWithoutPiers();
        this.update(this.tracks.view());
        this.catalogFailed("piers", `track piers can't be built: ${errorText(error)}`);
      },
    );
  }

  private layOnPiers(
    piers: ReadonlyArray<PlacementPose>,
    layer: number,
    change: TrackChange,
    lay: TrackLayRequest,
    eventTimeMs: number,
    used: string | null,
  ): void {
    const requests = piers.map((to) => ({ placement: null, to: { ...to, layer, group: null } }));
    this.tracks.notePiers(requests.length);
    try {
      this.show(
        this.history.commit("lay-track", requests, change),
        eventTimeMs,
        lay.sample ?? undefined,
        used,
      );
      for (const { refId } of piers) {
        const pier = this.catalog.placeables()[refId];
        if (pier) this.keepOffered(pier.id);
      }
    } finally {
      this.finishLay(lay, change);
    }
  }

  private finishLay(lay: TrackLayRequest, change: TrackChange): void {
    const outcome = this.tracks.layOutcome();
    this.settleOr("lay outcome", () => {
      if (this.tracks.layOutcome() !== outcome) return;
      this.tracks.finishLay(lay, change);
      this.update(this.tracks.view());
    });
  }

  private commitThrow(thrown: SwitchThrowRequest, eventTimeMs: number): void {
    this.show(this.history.commit("throw-switch", [], thrown.change), eventTimeMs, thrown.sample);
    this.tracks.finishThrow(thrown);
  }

  private refuseTrack(refusal: TrackClickRefusal, action: OutcomeAction): void {
    const at = { x: refusal.x, z: refusal.z, rot: 0 };
    this.refuse(
      this.refusedFor(refusal.item, at, refusal.cause, NO_ROAD_CELLS, refusal.subject),
      null,
      action,
    );
  }

  private trackClick(eventTimeMs: number): void {
    if (this.trackWorld.drawing() === null) return;
    this.repaintTrackPreview();
    if (this.tracks.onExtension(this.hitX, this.hitZ)) {
      this.extendTrack(null, eventTimeMs);
      return;
    }
    if (this.throwSwitchAt(this.hitX, this.hitZ, eventTimeMs)) return;
    const deselected = this.selection.pieces.length > 0;
    if (deselected) this.select([]);
    const dropped = this.tracks.dropExtension();
    if (dropped) this.refreshTrackPreview();
    if (!deselected && !dropped) {
      reportUnchanged(this.outcomes, DRAW_TRACK, reasonFor(REASON.dragToLay));
    }
  }

  private activeTrackTool(): string | null {
    return this.tracks.view().trackTools.find((tool) => tool.active)?.item ?? null;
  }

  extendTrack(turn: ExtensionTurn | null, eventTimeMs: number): void {
    this.settleEdit(() => {
      if (this.state.mode !== "track" || this.state.readOnly || this.tracks.holding()) return;
      if (this.tracks.dragging() || this.tracks.piering()) return;
      if (!this.state.track?.extend && this.tracks.armNear(this.hitX, this.hitZ)) {
        this.repaintTrackPreview();
        return;
      }
      this.layExtension(this.tracks.extend(turn), eventTimeMs, this.state.activeItem);
    });
  }

  private appendTrackPiece(id: string): boolean {
    if (this.state.mode !== "track") return false;
    return this.layExtension(this.tracks.appendPiece(id), performance.now(), id);
  }

  private layExtension(
    attempt: ExtensionAttempt,
    eventTimeMs: number,
    used: string | null,
  ): boolean {
    switch (attempt.kind) {
      case "none":
        return false;
      case "blocked":
        this.update(this.tracks.view());
        return true;
      case "lay":
        this.commitLay(attempt.lay, eventTimeMs, used);
        this.repaintTrackPreview();
        return true;
      default: {
        const unhandled: never = attempt;
        throw new Error(`unhandled extension attempt ${String(unhandled)}`);
      }
    }
  }

  raiseTrack(plates: number): void {
    this.settleEdit(() => {
      if (this.state.mode !== "track") return;
      const change = (this.pendingTrackRaise ??= {
        owner: this.activeEdit,
        raised: null,
        heightApplied: false,
      });
      if (!change.heightApplied) {
        const before = this.tracks.drawingPlates();
        try {
          change.raised =
            change.raised === null
              ? this.tracks.raise(plates)
              : this.tracks.raise(plates, change.raised);
        } finally {
          const after = this.tracks.drawingPlates();
          if (change.raised === null && after !== before) change.raised = after;
        }
        change.heightApplied = true;
      }
      const height = change.raised;
      if (height === null) {
        this.pendingTrackRaise = null;
        return;
      }
      if (height > 0) {
        this.measureTallestTrain();
        this.preparePiers();
      }
      if (this.hovering) this.hovering = this.groundHit(this.pointerNdcX, this.pointerNdcY);
      if (!this.tracks.dragging()) this.refreshTrackPreview();
      else if (this.hovering) this.update(this.tracks.moveDrag(this.hitX, this.hitZ));
      this.update({ ...this.tracks.view(), hover: this.hoverView() });
      this.pendingTrackRaise = null;
    });
  }

  setTrackRampPlates(plates: number): void {
    if (!this.tracks.setRampPlates(plates)) return;
    if (this.tracks.dragging()) this.update(this.tracks.moveDrag(this.hitX, this.hitZ));
    else this.repaintTrackPreview();
    this.update(this.tracks.view());
  }

  setTrackBuildPiers(on: boolean): void {
    if (this.state.readOnly) return;
    this.tracks.setBuildPiers(on);
    this.preparePiers();
    this.update(this.tracks.view());
  }

  cycleTrackChoice(step: 1 | -1): void {
    this.settleEdit(() => {
      if (this.state.mode !== "track") return;
      if (this.tracks.resizeHeld(step)) {
        this.showHeldPiece();
        return;
      }
      const view = this.tracks.cycleChoice(step);
      if (view) this.update(view);
    });
  }

  downToTable(eventTimeMs: number): void {
    if (this.state.mode !== "track" || this.state.readOnly) return;
    if (this.tracks.dragging()) {
      this.raiseTrack(-this.tracks.drawingPlates());
      return;
    }
    if (!this.state.track?.extend) this.tracks.armNear(this.hitX, this.hitZ);
    const descent = this.tracks.selectDescent();
    if (descent) {
      this.update(descent);
      this.layExtension(this.tracks.extend(null), eventTimeMs, this.state.activeItem);
      return;
    }
    this.raiseTrack(-this.tracks.drawingPlates());
  }

  selectTrackChoice(index: number): void {
    this.settleEdit(() => {
      if (this.state.mode !== "track") return;
      const view = this.tracks.selectChoice(index);
      if (view) this.update(view);
    });
  }

  dropTrackEnd(): boolean {
    if (this.state.mode === "track" && this.tracks.dragging()) {
      this.tracks.interruptDrag();
      this.update(this.tracks.view());
      this.repaintTrackPreview();
      return true;
    }
    if (this.state.mode !== "track" || !this.tracks.dropExtension()) return false;
    this.repaintTrackPreview();
    return true;
  }

  previewTrackLoop(key: string | null): void {
    this.settleEdit(() => {
      if (this.state.mode !== "track") return;
      const view = this.tracks.previewLoop(key);
      if (view) this.update(view);
    });
  }

  closeTrackLoop(key: string | null, eventTimeMs: number): void {
    this.settleEdit(() => {
      if (this.state.mode !== "track" || this.state.readOnly || this.tracks.holding()) return;
      if (this.tracks.dragging() || this.tracks.piering()) return;
      const lay = this.tracks.closeLoop(key);
      if (!lay) return;
      this.commitLay(lay, eventTimeMs, this.state.activeItem);
      this.repaintTrackPreview();
    });
  }

  chooseTrackBrush(brush: string): void {
    const choice = this.state.trackBrushes.find((candidate) => candidate.brush === brush);
    if (!choice) return;
    if (this.state.mode === "track" && choice.tool !== null) {
      this.chooseItemNow(choice.tool);
      return;
    }
    if (this.tracks.chooseBrush(brush)) this.update(this.tracks.view());
  }

  chooseItem(id: string | null): void {
    this.forgetPick();
    this.settleEdit(() => this.chooseItemNow(id));
  }

  private chooseItemNow(id: string | null): void {
    if (id === null && this.queuedClick !== null && !this.queuedClick.waitsOnLayout) {
      this.queueClick(null);
      this.settleQueuedClick();
    }
    if (this.clickQueued()) {
      const fromKeyboard = this.heldFromKeyboard ?? this.keyboardPicks();
      this.afterQueuedClick.push(() => {
        if (id === null) this.chooseItem(null);
        else this.chooseItemFrom(id, fromKeyboard);
      });
      return;
    }
    this.update({ lastFill: null });
    if (id !== null && id !== this.state.activeItem) this.dropRefusal();
    this.holdItem(id);
    if (id !== null) {
      this.update({
        holdSerial: this.state.holdSerial + 1,
        holdFromKeyboard: this.heldFromKeyboard ?? this.keyboardPicks(),
      });
    }
  }

  followKeyboardPicks(keyboardPicks: () => boolean): void {
    this.keyboardPicks = keyboardPicks;
  }

  private keyboardPicks: () => boolean = () => false;
  private heldFromKeyboard: boolean | null = null;

  keyboardPickNow(): boolean {
    return this.keyboardPicks();
  }

  private chooseItemFrom(id: string, fromKeyboard: boolean): void {
    this.forgetPick();
    this.heldFromKeyboard = fromKeyboard;
    try {
      this.settleEdit(() => {
        const outer = this.heldFromKeyboard;
        this.heldFromKeyboard = fromKeyboard;
        try {
          this.chooseItemNow(id);
        } finally {
          this.heldFromKeyboard = outer;
        }
      });
    } finally {
      this.heldFromKeyboard = null;
    }
  }

  putDownTrack(): void {
    this.trackPutDowns += 1;
    this.putDownTrackInOrder();
  }

  heldMark(): number {
    return this.trackPutDowns;
  }

  restoreHeld(id: string | null, mark: number): void {
    this.chooseItem(id);
    if (mark !== this.trackPutDowns) this.putDownTrackInOrder();
  }

  private putDownTrackInOrder(): void {
    if (this.clickQueued()) {
      this.afterQueuedClick.push(() => this.putDownTrackInOrder());
      return;
    }
    if (this.state.mode === "track") this.holdItem(null);
  }

  private retryUnreachedPins(): void {
    if (!this.holePins.retryUnreached()) return;
    this.pinOffersMemo.clear();
    this.groupPinMemo = null;
  }

  private handNow(): Hand {
    const { mode, activeItem } = this.state;
    return { mode, activeItem, gesturing: this.gesture !== null };
  }

  private countBuilderClaim(): void {
    const hand = this.handNow();
    if (sameHand(hand, this.handSeen)) return;
    this.handSeen = hand;
    this.handClaims += 1;
    this.handOwner = this.handClaims;
  }

  private claimHand(): number {
    this.countBuilderClaim();
    this.handClaims += 1;
    return this.handClaims;
  }

  private handOver(claim: number, id: string | null, fromKeyboard: boolean): void {
    this.countBuilderClaim();
    if (this.handOwner > claim) return;
    if (id === null) this.chooseItem(null);
    else this.chooseItemFrom(id, fromKeyboard);
    this.handSeen = this.handNow();
    this.handOwner = claim;
  }

  private holdItem(id: string | null, automaticVariant = false): void {
    const queued = this.queuedClick;
    const carried =
      automaticVariant && queued !== null && this.active !== null && queued.item === this.active.id
        ? queued
        : null;
    if (carried === null) {
      this.holdItemNow(id);
      return;
    }
    try {
      this.holdItemNow(id);
    } finally {
      this.carryClick(carried);
    }
  }

  private carryClick(carried: QueuedClick): void {
    const next = this.active?.id ?? this.state.pendingItem;
    if (next === null) {
      this.settleQueuedClick();
      return;
    }
    carried.item = next;
    this.queueClick(carried);
    if (this.active?.id === next) {
      queueMicrotask(() => {
        if (this.queuedClick === carried) this.replayFrameClick(carried);
      });
    }
  }

  private holdItemNow(id: string | null): void {
    this.retryUnreachedPins();
    if (noteToolOf(this.state.mode) !== null) this.setNoteTool(null);
    if (this.state.mode === "measure") this.setMeasuring(false);
    if (this.state.mode === "table") this.setTableTool(false);
    this.cancelFill();
    if (id !== null && this.state.readOnly) return;
    if (id !== null) this.catalogRecovered("item");
    const refusedPiece =
      id === null || this.state.allowThirdParty ? null : this.thirdPartyPiece(id);
    if (refusedPiece?.thirdParty) {
      this.update({ thirdPartyRefusal: thirdPartyRefusal(refusedPiece, refusedPiece.thirdParty) });
      return;
    }
    if (this.state.thirdPartyRefusal !== null) this.update({ thirdPartyRefusal: null });
    this.showFrameRefusal(null);
    this.queueClick(null);
    this.cancelGestureNow();
    if (id !== null && this.appendTrackPiece(id)) return;
    const toolBefore = this.activeTrackTool();
    if (id !== null && this.tracks.pick(id)) {
      this.active = null;
      this.select([]);
      const entering = this.state.mode !== "track";
      if (entering) this.trackWorld.setObstacles();
      if (entering || this.activeTrackTool() !== toolBefore) {
        this.tracks.armNear(this.hitX, this.hitZ);
      }
      this.update({
        mode: "track",
        activeItem: id,
        pendingItem: null,
        heldVehicleIssue: null,
        ...this.tracks.view(),
      });
      this.showHeldPiece();
      this.repaintTrackPreview();
      return;
    }
    if (this.state.mode === "track") {
      this.tracks.drop();
      this.update({
        mode: "select",
        activeItem: null,
        heldVehicleIssue: null,
        ...this.tracks.view(),
      });
      if (id === null) return;
    }
    const refId = id === null ? null : this.catalog.itemRefId(id);
    const loaded = refId === null ? null : (this.catalog.placeables()[refId] ?? null);
    if (id !== null && refId !== null && (!loaded || !this.connectorTables.loaded(loaded))) {
      this.choosePending(id, refId);
      return;
    }
    if (id === null && this.state.pendingItem !== null) {
      this.update({ mode: "select", activeItem: null, pendingItem: null, heldVehicleIssue: null });
    }
    if (id === null && !this.active) {
      this.select([]);
      return;
    }
    const placeable = refId === null ? null : (this.catalog.placeables()[refId] ?? null);
    if (id !== null && refId !== null && placeable && !this.connectedSettled(placeable)) {
      this.choosePending(id, refId);
      return;
    }
    if (placeable) {
      this.requestMeshes(placeable);
      this.requestFarModel(placeable);
      this.prepareRefill(placeable);
    }
    this.active = placeable;
    this.activeRefId = placeable && refId !== null ? refId : -1;
    this.activeTrain =
      placeable && this.trackWorld.carriedParts(placeable).size === 0
        ? this.catalog.playModel(placeable)
        : null;
    this.trainAim = null;
    this.ghostOnRails = false;
    if (placeable) this.showHeldGhost(placeable);
    else this.backend.setGhost(null);
    if (placeable) this.select([]);
    this.keptRoadSnap = null;
    if (placeable) this.takeHeldTurn(placeable.id);
    this.placeRot = this.ghostRot;
    this.unlessLayoutWaits(() => this.placeGhost());
    const heldSwitched = this.active !== placeable;
    if (heldSwitched) return;
    let snap: RoadSnapView | null = null;
    this.unlessLayoutWaits(() => {
      snap = this.roadFallback(this.pendingTurns) ?? this.roadReadout();
    });
    this.update({
      mode: placeable ? "place" : "select",
      activeItem: placeable?.id ?? null,
      pendingItem: null,
      heldVehicleIssue: placeable ? this.catalog.vehicleIssue(placeable) : null,
      heldVehicleRuns: placeable ? this.catalog.playModel(placeable) !== null : false,
      hover: this.hoverView(),
      snap,
      ghostRot: this.placeRot,
      connectorGaps: placeable
        ? (this.connectorTables.loaded(placeable)?.withoutRecords ?? [])
        : [],
    });
  }

  private async readyToPlace(placeable: Placeable): Promise<void> {
    await this.connectorTables.load(placeable);
    await this.layoutLink.settle(() => this.connectedOf(placeable));
  }

  private connectedSettled(placeable: Placeable): boolean {
    return this.unlessLayoutWaits(() => this.connectedOf(placeable));
  }

  private choosePending(id: string, refId: number): void {
    this.active = null;
    this.takeHeldTurn(id);
    this.placeRot = this.ghostRot;
    this.backend.setGhost(null);
    this.placeGhost();
    this.select([]);
    this.update({
      mode: "place",
      activeItem: id,
      pendingItem: id,
      heldVehicleIssue: null,
      hover: this.hoverView(),
      snap: null,
      ghostRot: this.placeRot,
      connectorGaps: [],
    });
    void this.catalog
      .load(refId)
      .then((placeable) => this.readyToPlace(placeable))
      .then(
        () => {
          if (this.state.pendingItem !== id) return;
          const queued = this.queuedClick;
          let holding = true;
          this.settleEdit(() => {
            if (holding) {
              const pending = this.state.pendingItem;
              if (pending !== id && !(pending === null && this.active?.id === id)) {
                holding = false;
                return;
              }
              if (pending === id) this.continueHold(id);
              holding = false;
            }
            if (queued?.item === id) this.replayClick(queued);
          });
        },
        (error: unknown) => {
          if (this.state.pendingItem !== id) return;
          this.queueClick(null);
          this.update({
            mode: "select",
            activeItem: null,
            pendingItem: null,
            ...(this.state.pickCue === null
              ? { pickCue: { name: this.labelOf(id), failed: true } }
              : {}),
          });
          this.catalogFailed("item", `${this.labelOf(id)} can't be loaded: ${errorText(error)}`);
          this.settleQueuedClick();
        },
      );
  }

  private takeHeldTurn(item: string): void {
    this.ghostRot = this.heldTurns.get(this.frameVariants.sourceOf(item)) ?? 0;
    this.pendingTurns = HELD_TURN;
    this.snapTurnTaken = false;
  }

  private setHeldTurn(rot: number): void {
    this.ghostRot = rot;
    if (this.active) this.heldTurns.set(this.frameVariants.sourceOf(this.active.id), rot);
  }

  private holdFrameVariant(variant: string): void {
    this.heldTurns.set(this.frameVariants.sourceOf(variant), this.ghostRot);
    this.continueHold(variant, true);
  }

  private continueHold(id: string, automaticVariant = false): void {
    const cursor = this.state.keyboardCursor;
    this.holdItem(id, automaticVariant);
    if (cursor === null || this.state.keyboardCursor !== null) return;
    if (this.state.mode !== "place" || this.state.activeItem === null) return;
    this.aimKeyboard({ kind: "keyboard-step", cell: cursor, dx: 0, dz: 0 });
  }

  private replayFrameClick(queued: QueuedClick): void {
    const current = this.state.pendingItem ?? this.active?.id;
    if (this.active?.id === queued.item) this.replayQueued(queued);
    else if (this.state.pendingItem === queued.item) this.queueClick(queued);
    else if (current !== undefined && this.continuesTippedModel(queued.item, current)) {
      this.replayFrameClick({ ...queued, item: current });
    } else this.settleQueuedClick();
  }

  private showHeldPiece(): void {
    this.settleOr("held piece", this.showHeldPieceNow);
  }

  private readonly showHeldPieceNow = (): void => {
    const view = this.heldPieceView();
    if (view) this.update(view);
  };

  private heldPieceView(): TrackEditView | null {
    return this.tracks.showHeld(this.hovering, this.hitX, this.hitZ, this.hoverX, this.hoverZ);
  }

  private placeHeldPiece(eventTimeMs: number): void {
    const placement = this.tracks.placeHeld(this.hoverX, this.hoverZ);
    switch (placement.kind) {
      case "none":
        return;
      case "refused":
        this.refuseTrack(placement.refusal, LAY_TRACK);
        this.update(this.tracks.view());
        return;
      case "lay":
        this.commitLay(placement.lay, eventTimeMs, this.state.activeItem);
        this.tracks.settleLay(placement.lay);
        this.showHeldPiece();
        this.update(this.tracks.view());
        return;
      default: {
        const unhandled: never = placement;
        throw new Error(`unhandled held placement ${String(unhandled)}`);
      }
    }
  }

  private applyTrackChange(change: TrackChange): RebuildReport {
    if (this.trackWorld.drawing() === null || change.lift.length + change.lay.length === 0) {
      return NOTHING_REBUILT;
    }
    this.tracks.interruptDrag();
    const report = this.trackWorld.apply(change);
    this.tracks.clearEnds();
    return report;
  }

  private throwRefusal(next: EditSummary): TrackClickRefusal | null {
    if (next.kind !== "throw-switch" && next.kind !== "swap-switch") return null;
    const levers = this.trackWorld.drawing()?.switchLevers() ?? [];
    for (const placement of next.switches) {
      const lever = levers.find((view) => view.placement === placement);
      const refusal = this.tracks.switchRefusal(placement, lever?.xLdu ?? 0, lever?.zLdu ?? 0);
      if (refusal !== null) return refusal;
    }
    return null;
  }

  private throwSwitchAt(xLdu: number, zLdu: number, eventTimeMs: number): boolean {
    return this.attemptThrow(this.tracks.throwSwitchAt(xLdu, zLdu), eventTimeMs);
  }

  throwSelectedSwitches(eventTimeMs: number): void {
    this.settleEdit(() => {
      if (this.state.mode !== "select" || this.gesture || this.state.readOnly) return;
      this.attemptThrow(this.tracks.throwSwitches(this.selection.pieces), eventTimeMs);
    });
  }

  private attemptThrow(attempt: SwitchAttempt, eventTimeMs: number): boolean {
    switch (attempt.kind) {
      case "none":
        return false;
      case "refused":
        this.refuseTrack(attempt.refusal, THROW_SWITCH);
        return true;
      case "throw":
        this.commitThrow(attempt.thrown, eventTimeMs);
        this.update(this.tracks.view());
        return true;
      default: {
        const unhandled: never = attempt;
        throw new Error(`unhandled switch attempt ${String(unhandled)}`);
      }
    }
  }

  cycleConnector(): void {
    this.settleEdit(() => {
      if (this.tracks.holding()) {
        this.tracks.nextConnector();
        this.showHeldPiece();
        return;
      }
      if (this.state.mode !== "track" || this.state.readOnly) return;
      const view = this.tracks.nextPreviewEnd();
      if (!view) return;
      this.update(view);
      this.repaintTrackPreview();
    });
  }

  mirrorPiece(eventTimeMs: number): void {
    const item = this.tracks.mirror();
    if (item !== null) {
      this.update({ activeItem: item });
      this.showHeldPiece();
      return;
    }
    const members = this.selection.members;
    this.settleEdit(() => {
      if (this.selection.members === members) this.swapSelectedSwitchHand(eventTimeMs);
    });
  }

  private swapSelectedSwitchHand(eventTimeMs: number): void {
    this.handSwapAwaitingShapes = null;
    if (this.state.mode !== "select" || this.gesture || this.state.readOnly) return;
    const attempt = this.tracks.swapSwitchHand(this.selection.pieces);
    switch (attempt.kind) {
      case "none":
        return;
      case "shapes-awaited":
        this.handSwapAwaitingShapes = { members: this.selection.members, eventTimeMs };
        return;
      case "refused":
        this.refuseTrack(attempt.refusal, SWAP_SWITCH_HAND);
        return;
      case "swap":
        this.show(this.history.commit("swap-switch", [], attempt.change), eventTimeMs);
        return;
      default: {
        const unhandled: never = attempt;
        throw new Error(`unhandled hand swap ${String(unhandled)}`);
      }
    }
  }

  private replayHandSwap(): void {
    const awaited = this.handSwapAwaitingShapes;
    if (!awaited) return;
    this.handSwapAwaitingShapes = null;
    if (awaited.members === this.selection.members)
      this.settleEdit(() => {
        if (awaited.members === this.selection.members)
          this.swapSelectedSwitchHand(awaited.eventTimeMs);
      });
  }

  private groundPoint(
    ndcX: number,
    ndcY: number,
    out: Float64Array,
    at: number,
    planeY = 0,
  ): boolean {
    this.backend.rayThrough(ndcX, ndcY, this.ray);
    const originY = this.ray[1] ?? 0;
    const directionY = this.ray[4] ?? 0;
    if (directionY >= 0 || originY <= planeY) return false;
    const t = (planeY - originY) / directionY;
    out[at] = (this.ray[0] ?? 0) + (this.ray[3] ?? 0) * t;
    out[at + 1] = (this.ray[2] ?? 0) + (this.ray[5] ?? 0) * t;
    return true;
  }

  private drawingTrack(): TrackDrawing | null {
    return this.state.mode === "track" ? this.trackWorld.drawing() : null;
  }

  private viewModeChanged(): void {
    const mode = this.camera.snapshot().mode;
    if (mode === this.viewMode) return;
    this.viewMode = mode;
    if (!this.camera.swapsOnly()) return;
    if (this.aimStillKept() || !this.hovering || this.state.keyboardCursor !== null) return;
    if (!this.holdsAim()) return;
    this.keptAimNdcX = this.pointerNdcX;
    this.keptAimNdcY = this.pointerNdcY;
    this.keptAimHitX = this.hitX;
    this.keptAimHitZ = this.hitZ;
    this.keptAimHoverX = this.hoverX;
    this.keptAimHoverZ = this.hoverZ;
    this.keptAimRay.set(this.ray);
    this.keptAimSideAssist = this.castSideRay(ASSIST_TOLERANCE_PX);
    this.keptAimSideRays.set(this.sideRay, 0);
    this.keptAimSideTrack = this.castSideRay(TRACK_END_PICK_PX);
    this.keptAimSideRays.set(this.sideRay, 6);
    this.keptAimNavigations = this.camera.navigations();
    const drawing = this.drawingTrack();
    this.keptAimPlaneY = drawing ? drawing.bandBottomLdu(drawing.drawingPlates) : 0;
    this.keptAimHolding = this.active !== null || this.state.pendingItem !== null;
    this.keptAimMode = this.state.mode;
    this.keptAimGesture = this.gesture?.kind ?? null;
    this.keptAim = true;
  }

  private aimStillKept(): boolean {
    if (!this.keptAim) return false;
    if (
      this.camera.navigations() !== this.keptAimNavigations ||
      this.state.mode !== this.keptAimMode ||
      (this.active !== null || this.state.pendingItem !== null) !== this.keptAimHolding ||
      !this.gestureKeepsAim()
    ) {
      this.keptAim = false;
    }
    return this.keptAim;
  }

  private gestureKeepsAim(): boolean {
    const gesture = this.gesture?.kind ?? null;
    if (gesture === this.keptAimGesture) return true;
    if (this.keptAimGesture !== null || gesture === "box") return false;
    this.keptAimGesture = gesture;
    return true;
  }

  private keptAimFrame(): void {
    if (!this.keptAim || this.aimStillKept() || !this.hovering) return;
    const ndcX = this.keptAimNdcX;
    const ndcY = this.keptAimNdcY;
    this.pointerMove(ndcX, ndcY);
    this.dragMove(ndcX, ndcY);
    if (this.gesture !== null && this.gesture.kind !== "box") this.selectDragMove(ndcX, ndcY);
  }

  private holdsAim(): boolean {
    const mode = this.state.mode;
    return (
      this.active !== null ||
      this.state.pendingItem !== null ||
      mode === "track" ||
      mode === "table" ||
      mode === "measure" ||
      noteToolOf(mode) !== null ||
      (this.gesture !== null && this.gesture.kind !== "box")
    );
  }

  private groundHit(ndcX: number, ndcY: number): boolean {
    this.pointerNdcX = ndcX;
    this.pointerNdcY = ndcY;
    const drawing = this.drawingTrack();
    if (
      this.keptAim &&
      this.aimStillKept() &&
      ndcX === this.keptAimNdcX &&
      ndcY === this.keptAimNdcY
    ) {
      const ray = this.keptAimRay;
      const planeY = drawing ? drawing.bandBottomLdu(drawing.drawingPlates) : 0;
      this.ray.set(ray);
      if (planeY === this.keptAimPlaneY) {
        this.hitX = this.keptAimHitX;
        this.hitZ = this.keptAimHitZ;
        this.hoverX = this.keptAimHoverX;
        this.hoverZ = this.keptAimHoverZ;
      } else {
        const originY = ray[1] ?? 0;
        const directionY = ray[4] ?? 0;
        if (directionY >= 0 || originY <= planeY) return false;
        const t = (planeY - originY) / directionY;
        this.hitX = (ray[0] ?? 0) + (ray[3] ?? 0) * t;
        this.hitZ = (ray[2] ?? 0) + (ray[5] ?? 0) * t;
        this.hoverX = nearestStud(this.hitX);
        this.hoverZ = nearestStud(this.hitZ);
      }
      drawing?.setEndReach(this.screenReachLdu(TRACK_END_PICK_PX, planeY));
      return true;
    }
    const planeY = drawing ? drawing.bandBottomLdu(drawing.drawingPlates) : 0;
    if (!this.groundPoint(ndcX, ndcY, this.groundScratch, 0, planeY)) return false;
    this.hitX = this.groundScratch[0] ?? 0;
    this.hitZ = this.groundScratch[1] ?? 0;
    this.hoverX = nearestStudAt(this.groundScratch, 0);
    this.hoverZ = nearestStudAt(this.groundScratch, 1);
    drawing?.setEndReach(this.screenReachLdu(TRACK_END_PICK_PX, planeY));
    if (drawing) this.writeSnapScreen(drawing.snapScreen, this.hitX, planeY, this.hitZ);
    return true;
  }

  private writeSnapScreen(screen: Float64Array, x: number, planeY: number, z: number): void {
    const widthPx = this.canvas?.clientWidth ?? 0;
    const heightPx = this.canvas?.clientHeight ?? 0;
    if (widthPx <= 0 || heightPx <= 0) {
      screen[SCREEN_REACH.px] = 0;
      return;
    }
    const ndc = this.screenNdc;
    this.backend.projectToNdc(x, planeY, z, ndc, 0);
    this.backend.projectToNdc(x + STUD_LDU, planeY, z, ndc, 2);
    this.backend.projectToNdc(x, planeY, z + STUD_LDU, ndc, 4);
    const xPx = widthPx / (NDC_SPAN * STUD_LDU);
    const yPx = heightPx / (NDC_SPAN * STUD_LDU);
    const ox = ndc[0] ?? 0;
    const oy = ndc[1] ?? 0;
    screen[SCREEN_REACH.xToX] = ((ndc[2] ?? 0) - ox) * xPx;
    screen[SCREEN_REACH.xToY] = ((ndc[3] ?? 0) - oy) * yPx;
    screen[SCREEN_REACH.zToX] = ((ndc[4] ?? 0) - ox) * xPx;
    screen[SCREEN_REACH.zToY] = ((ndc[5] ?? 0) - oy) * yPx;
    screen[SCREEN_REACH.px] = TRACK_END_PICK_PX;
  }

  private checkPlacement(
    placeable: Placeable,
    x: number,
    z: number,
    rot: number,
    aimRay: Float64Array,
    placedRoads: PlacedRoads,
  ): PlacementCheck {
    const check = this.check;
    const train = this.activeTrain;
    check.aim = train ? this.aimTrain(train, aimRay, rot % 2 === 1) : null;
    check.yPlates = RESTS_ON_TABLE_Y_PLATES;
    check.refusal = null;
    check.trackBlock = null;
    if (check.aim && check.aim.kind !== "off") return check;
    const connected = this.connectedOf(placeable);
    this.syncLaidTrack();
    const pose = this.tilePose;
    pose.x = x;
    pose.z = z;
    pose.rot = rot;
    pose.yPlates = this.restingYPlatesAt(x, z);
    const choice = this.tileChoice;
    this.search.check(connected, pose, RESTS_ON_TABLE_Y_PLATES, choice);
    check.yPlates = pose.yPlates;
    if (!choice.accepted) {
      check.refusal = hitReason(
        this.refusalHit(choice.overlap, placeable),
        pose.yPlates,
        this.unsupportedOf(choice),
      );
      return check;
    }
    check.trackBlock = this.modelTrackBlock(placeable, x, z, rot, check.yPlates, NO_TRACK_SKIP);
    const unjudged = check.trackBlock === null ? null : this.unjudgedTrackReason(check.trackBlock);
    if (unjudged !== null) {
      check.refusal = unjudged;
      return check;
    }
    if (train) {
      check.refusal = check.trackBlock ? offRails(check.trackBlock) : this.awayFromRails();
      return check;
    }
    check.refusal = this.roadOverlap(placeable, placedRoads, pose)?.reason ?? null;
    return check;
  }

  private verdictX = Number.NaN;
  private verdictZ = Number.NaN;

  private hoverMoved(): boolean {
    if (this.verdictX === this.hoverX && this.verdictZ === this.hoverZ) return false;
    this.verdictX = this.hoverX;
    this.verdictZ = this.hoverZ;
    return true;
  }

  private placeGhost(): void {
    this.layoutLink.hold();
    try {
      this.placeHeldGhost();
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      this.settleOr("held ghost", this.placeHeldGhostNow);
    } finally {
      this.layoutLink.release();
    }
  }

  private readonly placeHeldGhostNow = (): void => this.placeHeldGhost();

  private placeHeldGhost(): void {
    const placeable = this.active;
    this.frameCopyBuilding = false;
    this.frameVariants.startAim();
    const waiting =
      placeable !== null &&
      this.hovering &&
      this.fillTool?.drafting === true &&
      !this.fillTool.cancelled &&
      this.fillPress?.fill === this.fillTool &&
      !this.resolvingFillPress;
    if (
      !placeable ||
      !this.hovering ||
      waiting ||
      (this.fillTool?.previewing && !this.resolvingFillPress)
    ) {
      if (this.queried === null && !(waiting && !this.fillPress?.reaim)) this.query.cancel();
      this.releaseHeldJoins();
      this.railRefusal = null;
      this.railWaiting = null;
      this.showFrameRefusal(null);
      return;
    }
    this.ghostAimX = this.hitX;
    this.ghostAimZ = this.hitZ;
    this.startPins();
    this.betweenFrames.cancel();
    if (this.placeOnRails(placeable)) {
      this.releaseHeldJoins();
      this.showFrameRefusal(null);
      return;
    }
    const connected = this.connectedOf(placeable);
    const mode = this.placementMode();
    this.syncLaidTrack();
    this.aimPick(this.placeRot, HELD_TURN_ONLY, mode);
    this.normalSeatFound = false;
    const turned = this.turnedFrames.familyOf(placeable.id) !== null;
    const trackSeated = this.trackSeatVariants.has(placeable.id);
    if (this.followTrackSeat(placeable, mode)) return;
    let refusal: FrameRefusal | null = null;
    if (!turned) {
      const framed = this.catalog.baked(placeable)?.lattice?.framed === true;
      const seatsByConnector =
        mode === "assist" && !framed && !this.keepsUpright(placeable, connected.model);
      refusal = trackSeated
        ? null
        : framed
          ? this.followFrame(placeable, connected.model, mode === "assist")
          : seatsByConnector
            ? this.followConnectorSeat(placeable, connected.model)
            : null;
      if (this.active !== placeable) return;
    }
    if (!this.normalSeatFound && !this.frameCopyBuilding && this.followSlanted(placeable)) {
      if (this.active !== placeable) return;
      refusal = null;
    } else if (this.active !== placeable) return;
    else if (this.followTip(placeable, connected.model, mode)) return;
    const heldSwitched = this.active !== placeable;
    if (heldSwitched) return;
    if (!this.query.holds(placeable, this.pick, mode)) {
      this.prepareLiftCover(placeable, connected);
      if (this.layoutLink.deferred && this.hoverMoved()) {
        this.query.forget();
        this.checkingShown = false;
        this.armChecking();
      }
      this.query.propose(
        { kind: "item", placeable, connected, mode },
        { kind: "pointer", aim: this.pick },
        performance.now(),
      );
      if (this.query.unanswered) {
        this.backend.placeGhost(
          this.pick.x,
          this.query.yPlates * PLATE_LDU,
          this.pick.z,
          this.pick.rot,
        );
        this.ghostMoved = true;
      }
    }
    if (this.query.searching) this.betweenFrames.continueIfSlow();
    this.showFrameRefusal(refusal);
    this.standsBackUpWhereItsTipMisfits();
  }

  private restOffsetFor(placeable: Placeable): Int32Array {
    if (this.restOffsetOf !== placeable) {
      restFrameOffset(placeable.box.min[1], this.restOffset);
      this.restOffsetOf = placeable;
    }
    return this.restOffset;
  }

  private keepsUpright(placeable: Placeable, model: ModelConnectors): boolean {
    const untipped = this.tippedFrom.get(this.frameVariants.sourceOf(placeable.id))?.model ?? model;
    return placeable.parts.count > 1 && this.holePins.builtStudsUp(untipped);
  }

  private followTip(placeable: Placeable, model: ModelConnectors, mode: PlacementMode): boolean {
    if (mode !== "assist") return false;
    const held = this.frameVariants.sourceOf(placeable.id);
    const family = this.tippedFrom.get(held);
    const source = family?.source ?? held;
    const tipping = family?.model ?? model;
    if (this.keepsUpright(placeable, model)) return false;
    const wanted = this.wantedTip(source, tipping);
    if (wanted === (family?.orientation ?? UPRIGHT)) {
      this.retryUnansweredTip();
      return false;
    }
    const item = wanted === UPRIGHT ? source : this.tipItem(source, tipping, wanted);
    if (item === null) return false;
    this.holdAutomaticTip(item, false);
    return true;
  }

  private wantedTip(source: string, model: ModelConnectors): number {
    const onto = this.aimedSearchId();
    this.tipOnto = onto;
    const misfit = this.tipThatMisfits;
    if (misfit !== null && (misfit.source !== source || misfit.onto !== onto)) {
      this.tipThatMisfits = null;
    }
    const tip = onto === -1 ? null : this.holePins.tip(model, onto, this.tipAt);
    if (tip === null || tip === this.tipThatMisfits?.orientation) return UPRIGHT;
    return tip;
  }

  private standsBackUpWhereItsTipMisfits(): boolean {
    const held = this.active;
    const shown = this.query.placement;
    if (!held || !shown || shown.accepted || shown.hit === null || !shown.turnSettled) return false;
    if (this.frameCopyBuilding || this.query.searching) return false;
    const family = this.tippedFrom.get(this.frameVariants.sourceOf(held.id));
    if (!family) return false;
    this.tipThatMisfits = {
      source: family.source,
      orientation: family.orientation,
      onto: this.tipOnto,
    };
    this.holdAutomaticTip(family.source, true);
    return true;
  }

  private holdAutomaticTip(item: string, replay: boolean): void {
    const queued = this.queuedClick;
    const held = this.state.pendingItem ?? this.active?.id;
    const kept = queued !== null && queued.item === held ? queued : null;
    if (kept === null) {
      this.holdItem(item, true);
      return;
    }
    const following = this.afterQueuedClick.splice(0);
    try {
      this.holdItem(item);
    } finally {
      this.afterQueuedClick.unshift(...following);
      const current = this.state.pendingItem ?? this.active?.id;
      if (current === undefined || !this.continuesTippedModel(kept.item, current)) {
        this.settleQueuedClick();
      } else {
        kept.item = current;
        this.trackTippedClick();
        if (replay) this.carryClick(kept);
        else this.queueClick(kept);
      }
    }
  }

  private trackTippedClick(): void {
    this.tippedClickHover ??= { hovering: this.hovering, deferred: false };
  }

  private replayMovedTippedClick(held: string): void {
    const queued = this.queuedClick;
    const active = this.active;
    if (
      queued !== null &&
      active !== null &&
      queued.item === active.id &&
      this.continuesTippedModel(held, active.id)
    ) {
      this.replayQueued(queued);
    }
  }

  private tippedModelSource(item: string): string {
    let current = item;
    for (;;) {
      const framed = this.frameVariants.sourceOf(current);
      const base = this.turnedFrames.familyOf(framed)?.source ?? framed;
      const source = this.tippedFrom.get(base)?.source ?? base;
      if (source === current) return current;
      current = source;
    }
  }

  private continuesTippedModel(from: string, to: string): boolean {
    if (from === to) return true;
    const tipped =
      this.tippedFrom.has(this.frameVariants.sourceOf(from)) ||
      this.tippedFrom.has(this.frameVariants.sourceOf(to));
    return tipped && this.tippedModelSource(from) === this.tippedModelSource(to);
  }

  private aimedSearchId(): number {
    const ground = this.aimedGround();
    let nearest = Number.POSITIVE_INFINITY;
    let aimed = -1;
    for (const model of this.placed.models()) {
      if (!model.aimedTop(this.ray, ground, this.surface)) continue;
      const t = this.surface[0] ?? Number.POSITIVE_INFINITY;
      if (t >= nearest) continue;
      nearest = t;
      aimed = this.searchIds.get(model.id) ?? -1;
    }
    const ray = this.ray;
    for (let k = 0; k < 3; k++) this.tipAt[k] = (ray[k] ?? 0) + (ray[k + 3] ?? 0) * nearest;
    return aimed;
  }

  private retryUnansweredTip(): void {
    if (this.unansweredTip === null) return;
    this.tipItems.delete(this.unansweredTip);
    this.unansweredTip = null;
  }

  private tipItem(source: string, model: ModelConnectors, orientation: number): string | null {
    const key = `${source} ${orientation}`;
    const known = this.tipItems.get(key);
    if (known !== undefined) return known;
    this.tipItems.set(key, null);
    this.session.addTippedVariant(source, orientation).then(
      (outcome) => {
        if (outcome.kind !== "added") {
          if (outcome.retry === undefined) return;
          this.retryUnansweredTip();
          this.unansweredTip = key;
          return;
        }
        this.tipItems.set(key, outcome.item);
        this.tippedFrom.set(outcome.item, { source, model, orientation });
        if (this.hovering && this.frameVariants.sourceOf(this.active?.id ?? "") === source) {
          this.rehover();
        }
      },
      () => undefined,
    );
    return null;
  }

  private showFrameRefusal(refusal: FrameRefusal | null): void {
    if (refusal === this.shownFrameRefusal) return;
    this.shownFrameRefusal = refusal;
    this.update({
      frameRefusal:
        refusal &&
        frameRefusalText(this.labelOf(refusal.source), refusal.offsetSixteenths, refusal.reason),
    });
  }

  private carriesUprightStud(model: ModelConnectors): boolean {
    for (let c = 0; c < model.count; c++) {
      if (model.gender[c] !== GENDER_MALE || model.axis[c] !== COMPILER_WIRE.axis.posY) continue;
      if (this.isStudShape(model.shape[c] ?? NO_SHAPE)) return true;
    }
    return false;
  }

  private followTrackSeat(placeable: Placeable, mode: PlacementMode): boolean {
    const held = this.trackSeatVariants.get(placeable.id);
    const source = held ?? placeable;
    const seat = this.trackSeat;
    const pick = this.pick;
    const found =
      mode === "assist" &&
      this.trackWorld.trackSeat(
        source,
        pick.x,
        pick.z,
        pick.yPlates,
        pick.rot,
        Math.max(1, pick.cells),
        seat,
      );
    if (!found) {
      if (held === undefined) return false;
      this.holdFrameVariant(held.id);
      return true;
    }
    pick.x = seat[SEAT_POSE_X] ?? 0;
    pick.z = seat[SEAT_POSE_Z] ?? 0;
    if (held !== undefined) return false;
    this.trackSeatOffset[0] = seat[SEAT_X] ?? 0;
    this.trackSeatOffset[1] = 0;
    this.trackSeatOffset[2] = seat[SEAT_Z] ?? 0;
    const lookup = this.frameVariants.variantFor(placeable.id, this.trackSeatOffset);
    switch (lookup.kind) {
      case "variant":
        if (this.catalog.itemRefId(lookup.item) === null) return false;
        this.trackSeatVariants.set(lookup.item, placeable);
        this.holdFrameVariant(lookup.item);
        return true;
      case "building":
        this.trackSeatPending.set(placeable.id, placeable);
        this.frameCopyBuilding = true;
        return false;
      case "refused":
        return false;
      default: {
        const unhandled: never = lookup;
        throw new Error(`unhandled frame variant lookup ${String(unhandled)}`);
      }
    }
  }

  private holdTurned(item: string, rot: number): void {
    this.heldTurns.set(item, rot);
    this.holdItem(item, true);
    this.ghostRot = rot;
    this.placeRot = rot;
    this.update({ ghostRot: rot });
  }

  private slantedHeld(held: { readonly studs: { readonly model: object } }): boolean {
    if (this.slantedIds.size === 0) return false;
    if (this.slantedModels.has(held.studs.model)) return true;
    const models = this.placed.models();
    const reach = this.pick.radiusLdu;
    for (let i = 0; i < models.length; i++) {
      const model = models[i];
      if (model === undefined || !model.handle.live) continue;
      if (!this.slantedIds.has(model.placeable.id)) continue;
      if (rayNearBox(this.ray, model.box, reach)) return true;
    }
    return false;
  }

  private placedSlantedNear(): boolean {
    if (this.slantedIds.size === 0) return false;
    const models = this.placed.models();
    const reach = this.pick.radiusLdu;
    for (let i = 0; i < models.length; i++) {
      const model = models[i];
      if (model === undefined || !model.handle.live) continue;
      if (!this.slantedIds.has(model.placeable.id)) continue;
      if (rayNearBox(this.ray, model.box, reach)) return true;
    }
    return false;
  }

  private followSlanted(placeable: Placeable): boolean {
    const family = this.turnedFrames.familyOf(placeable.id);
    if (family === null && !this.placedSlantedNear()) return false;
    const sourceId = family?.source ?? placeable.id;
    const heldRot = isRot90(this.placeRot) ? this.placeRot : 0;
    const sourceRot = ((family?.sourceRot ?? 0) + heldRot) & 3;
    const sourceRef = family === null ? null : this.catalog.itemRefId(sourceId);
    const source =
      family === null
        ? placeable
        : sourceRef === null
          ? undefined
          : this.catalog.placeables()[sourceRef];
    if (!source || this.layoutModule.status.state !== "loaded") return false;
    this.flushSlanted();
    const heldConnected = this.connectedOf(source);
    const reach = this.pick.radiusLdu;
    const nearby: PlacedModel[] = [];
    const nearbyBodies: Connected[] = [];
    const models = this.placed.models();
    for (let i = 0; i < models.length; i++) {
      const model = models[i];
      if (model === undefined) continue;
      const handle = model.handle;
      if (!handle.live || !isRot90(handle.rot) || !rayNearBox(this.ray, model.box, reach)) continue;
      if (!this.slantedIds.has(model.placeable.id)) continue;
      const placedConnected = this.connected.get(model.placeable.id);
      if (placedConnected === undefined) continue;
      nearby.push(model);
      nearbyBodies.push(placedConnected);
    }
    const openings = this.layoutLink.slantedOpen(heldConnected, nearbyBodies);
    const heldOpening = openings[0];
    const held = heldOpening?.open ?? null;
    const heldBody = heldOpening?.body ?? null;
    if (held === null || held.length === 0 || heldBody === null)
      return this.leaveSlanted(family, sourceId, sourceRot);
    const query = this.slantedQuery;
    query.begin(held, heldBody, sourceRot, this.ray, reach);
    for (let i = 0; i < nearby.length; i++) {
      const model = nearby[i];
      const opening = openings[i + 1];
      const placedBody = opening?.body ?? null;
      if (model === undefined || placedBody === null || placedBody[0] !== heldBody[0]) continue;
      if (opening === undefined || opening.openCount === 0) continue;
      const handle = model.handle;
      query.place(model.id, placedBody, handle.x, handle.yPlates * PLATE_LDU, handle.z, handle.rot);
    }
    const seat = query.seat(this.slantedLink, source.frameShift, source.seatOffset);
    if (seat === null) return this.leaveSlanted(family, sourceId, sourceRot);
    if (this.slantedPartsStaged !== this.slantedPartsCount) {
      this.stageSlantedParts();
      this.slantedPartsStaged = this.slantedPartsCount;
    }
    if (seat[SEAT_WRAPPED] === 0) {
      const rot = seat[SEAT_POSE + 3] ?? 0;
      if (family !== null) {
        this.holdTurned(sourceId, rot);
        return true;
      }
      this.pinSlanted(
        seat[SEAT_POSE] ?? 0,
        seat[SEAT_POSE + 1] ?? 0,
        seat[SEAT_POSE + 2] ?? 0,
        rot,
      );
      return true;
    }
    const turn = Array.from(seat.subarray(SEAT_TURN, SEAT_SHIFT));
    const shift = Array.from(seat.subarray(SEAT_WRAPPER_SHIFT, SEAT_WRAPPER_SHIFT + 3));
    const lookup = this.turnedFrames.variantFor(placeable.id, sourceId, sourceRot, { turn, shift });
    switch (lookup.kind) {
      case "variant": {
        if (lookup.item !== placeable.id) {
          this.holdTurned(lookup.item, 0);
          return true;
        }
        const folded = this.turnedFrames.familyOf(placeable.id)?.compensation ?? [0, 0, 0];
        const settled = query.settle(
          this.slantedLink,
          seat.subarray(SEAT_POSE, SEAT_POSE + 4),
          fileShift(placeable),
          folded,
        );
        this.pinSlanted(
          settled[SETTLE_POSE] ?? 0,
          settled[SETTLE_POSE + 1] ?? 0,
          settled[SETTLE_POSE + 2] ?? 0,
          settled[SETTLE_POSE + 3] ?? 0,
        );
        return true;
      }
      case "building":
        this.frameCopyBuilding = true;
        return true;
      case "refused":
        return this.leaveSlanted(family, sourceId, sourceRot);
      default: {
        const unhandled: never = lookup;
        throw new Error(`unhandled turned frame lookup ${String(unhandled)}`);
      }
    }
  }

  private pinSlanted(x: number, z: number, yPlates: number, rot: number): void {
    this.pick.x = x;
    this.pick.z = z;
    this.pick.yPlates = yPlates;
    this.pick.rot = rot;
    this.pick.radiusLdu = 0;
    this.pick.cells = cellsWithin(0);
    this.pick.plates = platesWithin(0);
  }

  private flushSlanted(): void {
    if (this.slantedSourcesPending === 0) return;
    for (const connected of this.connected.values()) {
      const model = connected.studs.model;
      const raw = this.slantedSources.get(model);
      if (raw === undefined) continue;
      this.layoutLink.slantedHold(connected, raw, rawHasSlanted(raw));
      this.slantedSources.delete(model);
    }
    this.slantedSourcesPending = 0;
  }

  private stageSlantedParts(): void {
    let solids: ReturnType<typeof this.catalog.partSolids>;
    try {
      solids = this.catalog.partSolids();
    } catch {
      return;
    }
    const waiting = new Set<number>();
    for (const connected of this.connected.values()) {
      const model = connected.studs.model;
      const placeable = this.slantedParts.get(model);
      if (placeable === undefined || !this.slantedIds.has(placeable.id)) continue;
      const { count, partIndex, matrices } = placeable.partTransforms;
      const parts = new Float64Array(1 + count * SLANTED_PART_FLOATS);
      const ready: Array<readonly [number, PartSolid]> = [];
      parts[0] = count;
      for (let i = 0; i < count; i++) {
        const part = partIndex[i] ?? 0;
        const at = 1 + i * SLANTED_PART_FLOATS;
        parts[at] = part;
        parts.set(matrices.subarray(i * 12, i * 12 + 12), at + 1);
        const state = solids.readiness(part);
        if (state === "ready") ready.push([part, solids.solid(part)]);
        else if (state === "loading") waiting.add(part);
      }
      this.layoutLink.slantedParts(connected, parts, ready);
    }
    if (waiting.size > 0) {
      void this.catalog.loadPartSolids(waiting).then(() => {
        if (this.layoutModule.status.state === "loaded") {
          this.stageSlantedParts();
          this.slantedPartsStaged = this.slantedPartsCount;
        }
      });
    }
  }

  private leaveSlanted(
    family: { readonly source: string } | null,
    sourceId: string,
    sourceRot: number,
  ): boolean {
    if (family !== null) this.holdTurned(sourceId, sourceRot);
    return false;
  }

  private followFrame(
    placeable: Placeable,
    held: ModelConnectors,
    seeksConnectors: boolean,
  ): FrameRefusal | null {
    const { frameOffset, frameSeat } = this;
    const boxSeated =
      seeksConnectors &&
      this.layoutLink.boxSeat(
        held,
        isRot90(this.placeRot) ? this.placeRot : 0,
        this.ray,
        this.assistLdu,
        this.boxSeatAnswer,
      );
    if (boxSeated) {
      frameOffset.set(this.boxSeatAnswer.subarray(0, 3));
      frameSeat.set(this.boxSeatAnswer.subarray(3, 6));
    }
    const seated =
      boxSeated || (seeksConnectors && this.seatOnConnector(held, this.carriesUprightStud(held)));
    this.normalSeatFound = seated;
    if (seated && isZeroOffset(frameOffset)) {
      this.pick.x = frameSeat[0] ?? this.pick.x;
      this.pick.yPlates = frameSeat[1] ?? this.pick.yPlates;
      this.pick.z = frameSeat[2] ?? this.pick.z;
      return null;
    }
    if (!seated) {
      frameOffset.set(this.restOffsetFor(placeable));
      if (isZeroOffset(frameOffset)) return null;
    }
    return this.holdVariantAt(placeable, frameOffset, seated);
  }

  private followConnectorSeat(placeable: Placeable, held: ModelConnectors): FrameRefusal | null {
    if (!this.seatOnConnector(held, true)) return null;
    this.normalSeatFound = true;
    const { frameShift, seatOffset } = placeable;
    for (let d = 0; d < FRAME_OFFSET_INTS; d++) {
      this.fileShiftSixteenths[d] = Math.round(
        ((frameShift[d] ?? 0) + (seatOffset[d] ?? 0)) * SIXTEENTHS_PER_LDU,
      );
    }
    addFrameOffsets(this.frameOffset, this.fileShiftSixteenths, this.sourceOffset);
    if (isZeroOffset(this.sourceOffset)) return null;
    return this.holdVariantAt(placeable, this.sourceOffset, true);
  }

  private holdVariantAt(
    placeable: Placeable,
    offset: Int32Array,
    seated: boolean,
  ): FrameRefusal | null {
    const lookup = this.frameVariants.variantFor(placeable.id, offset);
    switch (lookup.kind) {
      case "variant":
        if (this.catalog.itemRefId(lookup.item) !== null) this.holdFrameVariant(lookup.item);
        return null;
      case "building":
        this.frameCopyBuilding = true;
        return null;
      case "refused":
        return seated ? lookup.refusal : null;
      default: {
        const unhandled: never = lookup;
        throw new Error(`unhandled frame variant lookup ${String(unhandled)}`);
      }
    }
  }

  private seatOnConnector(held: ModelConnectors, pegsAndHolesOnly: boolean): boolean {
    const count = this.connectorsNearRay(this.assistLdu);
    this.measurePartUnderCursor(count);
    const rot = isRot90(this.placeRot) ? this.placeRot : 0;
    const found = this.frameSnap.nearest(
      held,
      rot,
      this.frameConnectors,
      this.framePoses,
      count,
      this.ray,
      this.partUnderCursorEnd,
      this.seatSight,
      this.assistLdu,
      RESTS_ON_TABLE_Y_PLATES,
      this.frameOffset,
      this.frameSeat,
      pegsAndHolesOnly ? this.isStudShape : undefined,
    );
    this.releaseNearRay(count);
    return found;
  }

  private measurePartUnderCursor(count: number): void {
    let entry = Number.POSITIVE_INFINITY;
    let end = Number.POSITIVE_INFINITY;
    const holds = this.levelHold();
    for (let k = 0; k < count; k++) {
      const placed = this.framePlaced[k];
      if (!placed) continue;
      placed.rayHitRange(this.ray, this.boxHit, holds);
      const boxEntry = this.boxHit[0] ?? Number.POSITIVE_INFINITY;
      if (boxEntry < entry) {
        entry = boxEntry;
        end = this.boxHit[1] ?? Number.POSITIVE_INFINITY;
      }
    }
    this.partUnderCursorEnd[0] = end;
  }

  private connectorsNearRay(reachLdu: number): number {
    let count = 0;
    const holds = this.levelHold();
    const floorLdu = this.raisedFloorLdu();
    for (const model of this.placed.models()) {
      if (!rayNearBox(this.ray, model.box, reachLdu)) continue;
      if (holds !== null && !model.onLevel(holds) && !model.supports(floorLdu)) continue;
      const connected = this.connected.get(model.placeable.id);
      const handle = model.handle;
      if (!connected || !handle.live) continue;
      this.frameConnectors[count] = connected.studs;
      this.framePoses[count] = handle;
      this.framePlaced[count] = model;
      count++;
    }
    this.frameCount = count;
    return count;
  }

  private releaseNearRay(count: number): void {
    for (let k = 0; k < count; k++) {
      this.frameConnectors[k] = undefined;
      this.framePoses[k] = undefined;
      this.framePlaced[k] = undefined;
    }
    this.frameCount = 0;
  }

  private seatSeen(placed: number, x16: number, y16: number, z16: number): boolean {
    const holds = this.levelHold();
    const target = this.framePlaced[placed];
    if (
      holds !== null &&
      target !== undefined &&
      !target.seatsOnLevel(
        x16 / SIXTEENTHS_PER_LDU,
        y16 / SIXTEENTHS_PER_LDU,
        z16 / SIXTEENTHS_PER_LDU,
        holds,
        this.raisedFloorLdu(),
      )
    )
      return false;
    const depth = sightThrough(this.ray, x16, y16, z16, this.sight);
    if (Number.isNaN(depth)) return true;
    for (let other = 0; other < this.frameCount; other++) {
      if (other === placed) continue;
      if (
        (this.framePlaced[other]?.rayHit(this.sight, holds) ?? Number.POSITIVE_INFINITY) < depth
      ) {
        return false;
      }
    }
    return true;
  }

  private readonly flushLayoutEdits = (): void => {
    this.layoutLink.flush();
  };

  private readonly frameWork = (startMs: number): void => {
    if (this.layoutLink.engineStopped) throw new Error("the layout engine stopped");
    this.keptAimFrame();
    this.betweenFrames.frame(startMs);
    this.clearanceStartMs = startMs;
    this.unlessLayoutWaits(this.clearanceFrameNow);
    this.unlessLayoutWaits(this.parallelTracksFrameNow);
    this.unlessLayoutWaits(this.envelopeFrameNow);
    this.unlessLayoutWaits(this.assistFrameNow);
    this.unlessLayoutWaits(this.closureFrameNow);
    this.unlessLayoutWaits(this.loopScanFrameNow);
    this.unlessLayoutWaits(this.facingFrame);
    this.replayPublishedClick();
    this.showOwedHover();
    this.showLateAim();
    if (!this.layoutLink.waiting && (this.deferredWork.size > 0 || this.queuedEdits.length > 0)) {
      this.layoutAnswered();
    } else {
      this.unlessLayoutWaits(this.settleTrackGraph);
      this.noteLayoutWaiting();
    }
  };

  private readonly parallelTracksFrameNow = (): void => {
    this.parallelTracksFrame();
  };

  private readonly envelopeFrameNow = (): void => {
    this.envelopeFrame();
  };

  private readonly assistFrameNow = (): void => {
    this.assistFrame(this.clearanceStartMs);
  };

  private readonly closureFrameNow = (): void => {
    this.closureFrame(this.clearanceStartMs);
  };

  private readonly loopScanFrameNow = (): void => {
    this.loopScanFrame(this.clearanceStartMs);
  };

  private readonly facingFrame = (): void => {
    const shown = this.state.hover;
    if (shown === null || shown.streetFacing === null) return;
    const facing = this.heldStreetFacing(shown.placement?.pose.rot ?? this.placeRot);
    if (facing === shown.streetFacing) return;
    this.update({ hover: { ...shown, streetFacing: facing } });
  };

  private aimWaitFrames = 0;

  private showLateAim(): void {
    if (!this.deferredWork.has("aim")) {
      this.aimWaitFrames = 0;
      return;
    }
    this.aimWaitFrames++;
    if (this.aimWaitFrames === LATE_AIM_FRAMES) this.showHoverWhileAiming();
  }

  private replayPublishedClick(): void {
    const queued = this.queuedClick;
    if (!queued?.waitsOnLayout || this.query.awaitsPublish) return;
    const active = this.active;
    if (
      queued.waitsOnTurns &&
      this.query.searching &&
      active !== null &&
      active.id === queued.item &&
      this.tippedFrom.has(this.frameVariants.sourceOf(active.id))
    ) {
      return;
    }
    this.replayQueued(queued);
  }

  private unlessLayoutWaitsFor<T>(run: () => T): T | null {
    try {
      return run();
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      return null;
    }
  }

  private unlessLayoutWaits(run: () => void): boolean {
    try {
      run();
      return true;
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      this.layoutWaits = true;
      return false;
    }
  }

  private settleOr(key: string, run: () => void): void {
    this.deferredWork.delete(key);
    const shown = this.shownEdits;
    if (this.unlessLayoutWaits(run) || this.shownEdits !== shown) return;
    this.deferredWork.set(key, run);
    this.noteLayoutWaiting();
  }

  private settleEdit(run: () => void): void {
    if (this.editing > 0) run();
    else if (this.queuedEdits.length > 0 || !this.editSettled(run)) {
      this.queuedEdits.push(run);
      this.noteLayoutWaiting();
    }
  }

  private readonly queuedEditListeners = new Set<() => void>();
  private queuedEditsShown = false;
  private queuedEditsStopped = false;

  queuedEditsWaiting(): boolean {
    return this.queuedEdits.length > 0;
  }

  layoutStopped(): boolean {
    return this.layoutLink.status.state === "failed";
  }

  onQueuedEdits(listener: () => void): () => void {
    this.queuedEditListeners.add(listener);
    return () => {
      this.queuedEditListeners.delete(listener);
    };
  }

  private noteQueuedEdits(): void {
    const waiting = this.queuedEdits.length > 0;
    const stopped = this.layoutStopped();
    if (waiting === this.queuedEditsShown && stopped === this.queuedEditsStopped) return;
    this.queuedEditsShown = waiting;
    this.queuedEditsStopped = stopped;
    for (const listener of this.queuedEditListeners) listener();
  }

  resumeQueuedEdits(): void {
    if (this.queuedEdits.length === 0 || this.layoutLink.waiting || this.layoutStopped()) return;
    queueMicrotask(() => {
      if (this.queuedEdits.length > 0 && !this.layoutLink.waiting && !this.layoutStopped()) {
        this.layoutAnswered();
      }
    });
  }

  private readonly noteLayoutWaiting = (): void => {
    this.noteQueuedEdits();
    const waiting =
      this.hoverOwed ||
      this.connectionsOwed ||
      this.layoutLink.waiting ||
      this.queuedEdits.length > 0 ||
      this.deferredWork.size > 0 ||
      this.plans.editsWaiting() ||
      this.queuedClick?.waitsOnLayout === true;
    if (waiting === this.waitingNow) return;
    this.waitingNow = waiting;
    this.waitingListeners.forEach(callListener);
  };

  private waitingNow = false;
  private readonly waitingListeners = new Set<() => void>();

  private whenLayoutAnswers(run: () => void): Promise<void> {
    return new Promise((resolve, reject) => {
      this.settleEdit(() => {
        const shown = this.shownEdits;
        try {
          run();
          resolve();
        } catch (error) {
          if (!isLayoutPending(error)) reject(error);
          else if (this.shownEdits !== shown) resolve();
          else throw error;
        }
      });
    });
  }

  private editSettled(run: () => void): boolean {
    const shown = this.shownEdits;
    const previous = this.activeEdit;
    this.activeEdit = run;
    if (this.pendingTrackRaise !== null && this.pendingTrackRaise.owner !== run)
      this.pendingTrackRaise = null;
    this.editing++;
    let retry = false;
    try {
      retry = !(this.unlessLayoutWaits(run) || this.shownEdits !== shown);
      return !retry;
    } finally {
      this.editing--;
      this.activeEdit = previous;
      if (!retry) this.pendingTrackRaise = null;
    }
  }

  private drainEdits(): void {
    try {
      for (let next = this.queuedEdits[0]; next; next = this.queuedEdits[0]) {
        if (!this.editSettled(next)) return;
        this.queuedEdits.shift();
      }
    } finally {
      this.noteQueuedEdits();
    }
  }

  private connectionsOwed = false;

  private readonly connectionCheck = (key: PlacementKey, dxLdu: number, dzLdu: number): boolean => {
    try {
      return this.facts.keepsConnections(key, dxLdu, dzLdu);
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      if (!this.connectionsOwed) queueMicrotask(this.noteLayoutWaiting);
      this.connectionsOwed = true;
      return true;
    }
  };

  private readonly layoutFailed = (reason: string): void => {
    this.query.leave();
    this.noteQueuedEdits();
    if (reason === "the layout engine stopped" && this.state.status === "ready") {
      this.update({ status: "stopped", error: String(new Error(reason)) });
      return;
    }
    this.update({
      status: "error",
      error: `The layout engine stopped: ${reason}. Reload the page to keep building.`,
      startNotice: "engine",
      hover: null,
    });
  };

  private ghostMoved = false;
  private checkingShown = false;
  private checkingTimer: ReturnType<typeof setTimeout> | null = null;

  private armChecking(): void {
    if (this.checkingTimer !== null) return;
    this.checkingTimer = setTimeout(this.showChecking, CHECKING_AFTER_MS);
  }

  private readonly showChecking = (): void => {
    this.checkingTimer = null;
    if (!this.query.unanswered || this.active === null) return;
    this.checkingShown = true;
    this.update({ hover: this.hoverView() });
  };

  private dropChecking(): void {
    this.checkingShown = false;
    if (this.checkingTimer === null) return;
    clearTimeout(this.checkingTimer);
    this.checkingTimer = null;
  }

  private readonly layoutAnswered = (): void => {
    if (this.query.searching) this.unlessLayoutWaits(this.assistBetweenAnswers);
    if (this.layoutLink.waiting) return;
    if (this.connectionsOwed) {
      this.connectionsOwed = false;
      this.plans.checkConnectionsWith(this.connectionCheck);
    }
    this.unlessLayoutWaits(this.settleTrackGraph);
    this.drainEdits();
    this.runDeferredWork();
    if (this.facts.owes) this.queueFactFlush();
    if (this.layoutWaits) {
      this.layoutWaits = false;
      this.unlessLayoutWaits(this.replayOrRehoverNow);
    }
    if (this.hoverOwed && !this.query.unanswered) {
      this.publishOwedHover();
    } else if (this.state.hover?.waiting != null && !this.query.unanswered) {
      this.unlessLayoutWaits(this.showSettledHover);
    }
    if (!this.query.unanswered) {
      this.ghostMoved = false;
      this.dropChecking();
    }
    this.noteLayoutWaiting();
  };

  private readonly showOwedHoverNow = (): void => {
    this.update({ hover: this.hoverView(), snap: this.owedHoverSnap, ghostRot: this.placeRot });
  };

  private readonly showSettledHover = (): void => {
    this.update({ hover: this.hoverView() });
  };

  private readonly assistBetweenAnswers = (): void => {
    this.assistBetweenFrames();
  };

  private readonly settleTrackGraph = (): void => {
    if (this.trackWorld.settleGraph()) this.settleOr("track graph", this.trackGraphSettledNow);
    this.finishTrackJoinSound();
  };

  private readonly trackGraphSettledNow = (): void => {
    this.trackGraphSettled();
  };

  private readonly replayOrRehoverNow = (): void => {
    this.replayOrRehover();
  };

  private readonly deferredKeys: string[] = [];
  private readonly deferredRuns: Array<() => void> = [];

  private readonly collectDeferred = (run: () => void, key: string): void => {
    this.deferredKeys.push(key);
    this.deferredRuns.push(run);
  };

  private runDeferredWork(): void {
    if (this.deferredWork.size === 0) return;
    const keys = this.deferredKeys;
    const runs = this.deferredRuns;
    keys.length = 0;
    runs.length = 0;
    this.deferredWork.forEach(this.collectDeferred);
    this.deferredWork.clear();
    for (let k = 0; k < keys.length; k++) {
      const key = keys[k];
      const run = runs[k];
      if (key !== undefined && run !== undefined) this.settleOr(key, run);
    }
    keys.length = 0;
    runs.length = 0;
  }

  private trackGraphSettled(): void {
    this.facts.noteTrackChanged();
    const delta = this.planDelta;
    delta.reset();
    this.trackWorld.writeIssues(delta);
    this.plans.apply(delta);
    this.railsChanged();
    this.tracks.graphSettled();
    this.repaintTrackPreview();
    this.settleOr("crossings", this.showCrossingsNow);
    this.update(this.tracks.view());
  }

  private closureFrame(startMs: number): void {
    if (this.state.mode !== "track") return;
    const view = this.tracks.continueClosure(startMs + CLOSURE_FRAME_BUDGET_MS);
    if (view) this.update(view);
  }

  private loopScanUpdateOwed = false;

  private loopScanFrame(startMs: number): void {
    if (this.state.mode !== "track") return;
    const view = this.tracks.scanLoops(startMs + LOOP_SCAN_FRAME_BUDGET_MS);
    if (view || this.loopScanUpdateOwed) {
      this.loopScanUpdateOwed = true;
      this.update(view ?? this.tracks.view());
      this.loopScanUpdateOwed = false;
    }
  }

  private assistFrame(startMs: number): void {
    this.showAssist(this.query.frame(startMs));
    if (this.query.searching) this.betweenFrames.continueIfSlow();
  }

  private assistBetweenFrames(): boolean {
    this.showAssist(this.query.between(performance.now()));
    return this.query.searching;
  }

  private assistUntilLayoutWaits(): boolean {
    try {
      return this.assistBetweenFrames();
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      this.layoutWaits = true;
      return false;
    }
  }

  private showAssist(outcome: QueryFrameOutcome): void {
    const gesture = this.gesture;
    const moving =
      this.queried !== null && (gesture?.kind === "move" || gesture?.kind === "paste")
        ? gesture
        : null;
    switch (outcome) {
      case "quiet":
        return;
      case "published": {
        const placement = this.query.group;
        if (moving && placement) {
          const cursor = this.cursorShift(moving);
          const shown =
            this.failedTablesGroup(moving, cursor) ?? this.matedFallback(moving, placement, cursor);
          this.showHeld(moving, this.heldOnLevel(moving, shown), cursor);
          return;
        }
        if (this.standsBackUpWhereItsTipMisfits()) {
          this.update({ hover: this.hoverView() });
          return;
        }
        const snap = this.roadFallback(this.pendingTurns) ?? this.roadReadout();
        this.hoverOwed = false;
        this.update({ hover: this.hoverView(), snap, ghostRot: this.placeRot });
        this.noteLayoutWaiting();
        return;
      }
      case "restart":
        if (moving) {
          this.keptHeldAim.models = null;
          this.aimHeld(moving);
          return;
        }
        this.placeGhost();
        this.update({ hover: this.hoverView() });
        return;
      default: {
        const unhandled: never = outcome;
        throw new Error(`unhandled assist frame ${String(unhandled)}`);
      }
    }
  }

  private placementHost(): PlacementHost<GroupPlacement> {
    const placedView = (owner: number) => this.placedViewOf(owner);
    const seats: SeatModels = { placed: (owner) => this.placedConnectorsOf(owner) };
    return {
      slantedJoints: (held, pose) => {
        const body = this.slantedBodies.get(held.studs.model);
        if (body === undefined || !this.slantedHeld(held)) return 0;
        const joints = this.layoutLink.slantedJoints(body, pose).length / SLANTED_JOINT_FLOATS;
        if (joints > 0 && this.slantedPartsStaged !== this.slantedPartsCount) {
          this.stageSlantedParts();
          this.slantedPartsStaged = this.slantedPartsCount;
        }
        return joints;
      },
      mateCounts: (report, held, connected, pose) => {
        const counts = mateCounts(report, this.shapes, this.studShapes, placedView, held, seats);
        if (connected === undefined || pose === undefined || !this.slantedHeld(connected))
          return counts;
        const body = this.slantedBodies.get(connected.studs.model);
        if (body === undefined) return counts;
        const slanted = this.layoutLink.slantedJoints(body, pose);
        return withSlantedMates(
          counts,
          slanted,
          slanted.length,
          this.shapes,
          this.studShapes,
          placedView,
        );
      },
      bridgeCounts: (connected, pose) => this.pinOffers(this.active, connected, pose).counts,
      refusalHit: (overlap, held) => this.refusalHit(overlap, held),
      liftable: (overlap) => this.refusalHitAsset(overlap) !== null,
      heldPoseRefusal: (placeable, pose) => this.heldPoseRefusal(placeable, pose),
      unseatableRefusal: (placeable, pose) => this.unseatableReason(placeable, pose, NO_MODELS),
      levelRefusal: (placeable, pose) => this.levelSupportRefusal(placeable, pose),
      heldPoseWaits: () => this.heldShapesWait,
      restsOn: (connected, pose) => this.restingViewsOf(connected, pose),
      unsupported: (choice) => this.unsupportedOf(choice),
      trackJoins: (placeable, pose, out) => this.carriedTrackJoins(placeable, pose, out),
      trackMiss: (placeable, pose) => this.carriedTrackMiss(placeable, pose),
      trackEnds: (placeable) => this.trackWorld.modelTrack(placeable)?.openEnds.length ?? 0,
      seam: (connected, pose, except) => this.seamShortfalls(connected.model, pose, except),
      mixedRails: (placeable, pose) => this.carriedMixedRails(placeable, pose),
      trackJoinPose: (placeable, connected, cursor, yPlates, kept) =>
        this.trackJoinPose(placeable, connected, cursor, yPlates, kept),
      modelInsertion: (placeable, connected, cursor, yPlates) =>
        this.modelInsertion(placeable, connected, cursor, yPlates),
      liftBase: (placeable) => partTopsLdu(placeable)[BASE_TOP] ?? 0,
      lift: (placeable, connected, window, pose) =>
        this.liftOffer(placeable, connected, window, pose),
      groupAt: (pose) => this.queriedGroupAt(pose),
      carryGroup: (subject) => this.carryGroup(subject === null ? null : this.queried),
      groupBridges: (_subject, group) =>
        this.queried ? this.groupPinOffers(this.queried, group).counts : NO_BRIDGES,
      withoutLaid: (pieces, during) => this.trackWorld.withoutLaid(pieces, during),
      neighbourhood: () => ({
        ldu: this.assistLdu,
        cells: cellsWithin(this.assistLdu),
        plates: platesWithin(this.assistLdu),
      }),
      showGhost: (pose) => {
        this.backend.placeGhost(pose.x, pose.yPlates * PLATE_LDU, pose.z, pose.rot);
        this.targetHeldJoins(pose);
      },
    };
  }

  private unsupportedOf(choice: PlacementChoice): Unsupported | null {
    switch (choice.footing) {
      case "tips": {
        const under = this.searchModels.get(choice.footedBy);
        return { kind: "tips", off: under ? modelSubject(under) : null };
      }
      case "below-table":
        return { kind: "below-table" };
      case "mated":
      case "table":
      case "loose":
      case "nothing":
        return null;
      default: {
        const unhandled: never = choice.footing;
        throw new Error(`unhandled footing ${String(unhandled)}`);
      }
    }
  }

  private targetHeldJoins(pose: LatticePose): void {
    const drawing = this.trackWorld.drawing();
    const carried = this.active && drawing ? this.trackWorld.modelTrack(this.active) : null;
    const frame = carried?.openEnds.length ? latticeFrame(pose.x, pose.z, pose.rot) : null;
    this.showJoinTargets(
      drawing && carried && frame
        ? drawing.openEndsJoining(heldOpenEnds(carried, frame, pose.yPlates))
        : NO_END_TARGETS,
    );
    const fit =
      drawing && carried && frame && this.active
        ? this.carriedTrackMiss(this.active, pose)?.trackFit
        : null;
    this.backend.placeFitGhost(
      fit ? { x: fit.x, yLdu: fit.yPlates * PLATE_LDU, z: fit.z, rot: fit.rot } : null,
    );
  }

  private showJoinTargets(targets: ReadonlyArray<number>): void {
    if (targets.length === 0) {
      this.releaseHeldJoins();
      return;
    }
    if (!sameNumbers(targets, this.heldJoinTargets)) this.heldJoinTargets = targets;
    this.tracks.targetEnds(this.heldJoinTargets);
  }

  private releaseHeldJoins(): void {
    this.backend.placeFitGhost(null);
    if (this.heldJoinTargets === NO_END_TARGETS) return;
    this.heldJoinTargets = NO_END_TARGETS;
    this.tracks.clearEnds();
  }

  private heldPoseRefusal(
    placeable: Placeable,
    pose: LatticePose,
    lifted: ReadonlySet<PlacedModel> = NO_MODELS,
  ): Reason | null {
    this.heldShapesWait = false;
    const trainOffRails = this.activeTrain !== null && this.active === placeable;
    return (
      this.layers.activeLayerReason() ??
      this.heldTrackReason(placeable, pose, lifted) ??
      (trainOffRails ? this.awayFromRails() : null) ??
      this.roadOverlapWithout(placeable, lifted, pose)?.reason ??
      this.standingTrainCut(placeable, pose) ??
      this.unseatableReason(placeable, pose, lifted)
    );
  }

  private connectorSitesOf(placeable: Placeable): UnseatableConnectors | undefined {
    return this.catalog.baked(placeable)?.cells?.unseatable;
  }

  private unseatableReason(
    placeable: Placeable,
    pose: LatticePose,
    lifted: ReadonlySet<PlacedModel>,
  ): Reason | null {
    const connected = this.connected.get(placeable.id);
    if (this.layoutModule.status.state !== "loaded" || connected === undefined) return null;
    const sites = this.connectorSites;
    const heldSites = sites.tilted(this.connectorSitesOf(placeable));
    this.unseatableCount = 0;
    this.unseatableHeldSites = heldSites.count;
    this.unseatableLifted = lifted;
    this.searchModels.forEach(this.gatherUnseatable);
    if (this.unseatableCount === 0) return null;
    this.search.evaluate(connected.model, pose, this.unseatableMates);
    if (this.unseatableMates.jointCount > 0) return null;
    const held = this.unseatableHeld;
    held.pose = pose;
    held.shift = placeable.frameShift;
    held.connectors = sites.model(connected.model, this.shapes);
    held.sites = heldSites;
    const owner = this.layoutLink.unseatableOwner(
      held,
      this.unseatablePlaced,
      this.unseatableCount,
    );
    const model = owner < 0 ? undefined : this.searchModels.get(owner);
    return model === undefined ? null : reasonFor(REASON.cannotSeatExactly, [modelSubject(model)]);
  }

  private readonly gatherUnseatable = (model: PlacedModel, owner: number): void => {
    if (this.unseatableLifted.has(model)) return;
    const sites = this.connectorSites.tilted(this.connectorSitesOf(model.placeable));
    if (sites.count === 0 && this.unseatableHeldSites === 0) return;
    const theirs = this.connected.get(model.placeable.id);
    if (theirs === undefined) return;
    let staged = this.unseatablePlaced[this.unseatableCount];
    if (staged === undefined) {
      staged = {
        owner,
        pose: model.handle,
        shift: model.placeable.frameShift,
        connectors: sites,
        sites,
      };
      this.unseatablePlaced.push(staged);
    }
    staged.owner = owner;
    staged.pose = model.handle;
    staged.shift = model.placeable.frameShift;
    staged.connectors = this.connectorSites.model(theirs.model, this.shapes);
    staged.sites = sites;
    this.unseatableCount++;
  };

  private liftOffer(
    placeable: Placeable,
    connected: Connected,
    window: PlacementWindow,
    pose: LatticePose,
  ): LiftOffer {
    const tops = partTopsLdu(placeable);
    const baseTopLdu = tops[BASE_TOP] ?? 0;
    const topLdu = tops[HIGHEST_TOP] ?? 0;
    if (topLdu <= baseTopLdu) {
      return this.flatOffer(placeable, connected, window, pose, baseTopLdu);
    }
    if (window.cells === 0) {
      const lift = this.liftUnder(placeable, connected, pose, this.cursorLift);
      return this.refilledOffer(placeable, connected, pose, lift, window, 0);
    }
    const steps = this.measureLiftCover(placeable, connected, pose, window, baseTopLdu);
    let cursorLift: LiftUnder | undefined;
    if (this.mayLiftCleanly(CURSOR_LIFT_STEP)) {
      cursorLift = this.liftUnder(placeable, connected, pose, this.cursorLift);
      if (cursorLift.kind === "lifts" && this.liftCovered(cursorLift.lifted, CURSOR_LIFT_STEP)) {
        return this.offerOf(pose, cursorLift);
      }
    }
    for (let s = 0; s < steps; s++) {
      if (!this.mayLiftCleanly(s + 1)) continue;
      const at = this.liftStepAt(pose, s, window);
      const clean = this.liftUnder(placeable, connected, at, this.stepLift);
      if (clean.kind === "lifts" && this.liftCovered(clean.lifted, s + 1)) {
        return this.offerOf(at, clean);
      }
    }
    return this.refilledOffer(
      placeable,
      connected,
      pose,
      cursorLift ?? this.liftUnder(placeable, connected, pose, this.cursorLift),
      window,
      steps,
    );
  }

  private flatOffer(
    placeable: Placeable,
    connected: Connected,
    window: PlacementWindow,
    pose: LatticePose,
    baseTopLdu: number,
  ): LiftOffer {
    const cursorLift = this.liftUnder(placeable, connected, pose, this.cursorLift);
    if (cursorLift.kind === "lifts" || window.cells === 0) return this.offerOf(pose, cursorLift);
    const steps = this.measureLiftCover(placeable, connected, pose, window, baseTopLdu);
    for (let s = 0; s < steps; s++) {
      const cover = this.stepCover(s + 1);
      if (cover === "exposed") continue;
      const at = this.liftStepAt(pose, s, window);
      if (cover === "covered") {
        const swap = this.liftUnder(placeable, connected, at, this.stepLift);
        if (swap.kind !== "lifts") continue;
        const clear = this.clearStepAsNear(placeable, connected, pose, window, s, steps);
        return clear === null
          ? this.offerOf(this.liftStepAt(pose, s, window), swap)
          : this.clearOffer(clear);
      }
      if (this.fitsClear(placeable, connected, at)) return this.clearOffer(at);
    }
    return this.offerOf(pose, cursorLift);
  }

  private clearStepAsNear(
    placeable: Placeable,
    connected: Connected,
    pose: LatticePose,
    window: PlacementWindow,
    swapStep: number,
    steps: number,
  ): LatticePose | null {
    const reach = this.liftStepReach(swapStep, window);
    for (let s = swapStep + 1; s < steps && this.liftStepReach(s, window) === reach; s++) {
      if (this.stepCover(s + 1) !== "apart") continue;
      const at = this.liftStepAt(pose, s, window);
      if (this.fitsClear(placeable, connected, at)) return at;
    }
    return null;
  }

  private liftStepReach(s: number, window: PlacementWindow): number {
    const across = 2 * window.cells + 1;
    return Math.floor((this.liftSteps[s] ?? 0) / (across * across));
  }

  private clearOffer(at: LatticePose): LiftOffer {
    const offer = this.offerOf(at, NO_LIFT);
    offer.clear = true;
    return offer;
  }

  private fitsClear(placeable: Placeable, connected: Connected, pose: LatticePose): boolean {
    return (
      this.search.accepts(connected, pose, RESTS_ON_TABLE_Y_PLATES, this.liftChoice.overlap) &&
      this.heldPoseRefusal(placeable, pose) === null
    );
  }

  private refilledOffer(
    placeable: Placeable,
    connected: Connected,
    pose: LatticePose,
    lift: LiftUnder,
    window: PlacementWindow,
    steps: number,
  ): LiftOffer {
    if (lift.kind !== "lifts") return this.offerOf(pose, lift);
    const refill = this.liftRefill;
    refill.begin();
    refill.step(0, 0);
    for (let s = 0; s < steps; s++) {
      const at = this.liftStepAt(pose, s, window);
      refill.step((at.x - pose.x) / STUD_LDU, (at.z - pose.z) / STUD_LDU);
    }
    this.refillPending = false;
    const found = this.refillUnder(connected, pose, lift.lifted);
    if (found > 0) {
      const at = this.liftStepAt(pose, found - 1, window);
      const moved = this.liftUnder(placeable, connected, at, this.stepLift);
      if (moved.kind === "lifts" && sameLifted(moved.lifted, lift.lifted)) {
        const shifted = this.offerOf(at, moved);
        shifted.refills = this.refillTiles.count;
        return shifted;
      }
    }
    const offer = this.offerOf(pose, lift);
    offer.waits = found === NO_REFILL && this.refillPending;
    if (found === 0) offer.refills = this.refillTiles.count;
    return offer;
  }

  private liftStepAt(pose: LatticePose, s: number, window: PlacementWindow): LatticePose {
    const across = 2 * window.cells + 1;
    const step = this.liftSteps[s] ?? 0;
    const at = this.liftStepPose;
    at.x = pose.x + ((Math.floor(step / across) % across) - window.cells) * STUD_LDU;
    at.z = pose.z + ((step % across) - window.cells) * STUD_LDU;
    at.yPlates = pose.yPlates;
    at.rot = pose.rot;
    return at;
  }

  private refillUnder(connected: Connected, pose: LatticePose, lifted: LiftedModels): number {
    const plates = this.refillPlatesUnder(lifted);
    if (plates === null) return NO_REFILL;
    const refill = this.liftRefill;
    for (let i = 0; i < lifted.size; i++) {
      const model = lifted.modelAt(i);
      if (!model) return NO_REFILL;
      const { x, z, rot } = model.handle;
      refill.footprint(this.volumesOf(model.placeable), x, z, rot);
    }
    return refill.refill(
      connected.volumes,
      pose.x,
      pose.z,
      pose.rot,
      plates.volumes,
      this.refillTiles,
    );
  }

  private refillPlatesUnder(lifted: LiftedModels): RefillPlates | null {
    const first = lifted.modelAt(0);
    if (!first) return null;
    const { layer, yPlates } = first.handle;
    const { heightPlates } = first.placeable.cells;
    const colour = this.plateColourOf(first.placeable);
    for (let i = 0; i < lifted.size; i++) {
      const model = lifted.modelAt(i);
      if (
        model?.placeable.parts.count !== 1 ||
        model.placeable.cells.heightPlates !== heightPlates ||
        this.plateColourOf(model.placeable) !== colour ||
        model.handle.layer !== layer ||
        model.handle.yPlates !== yPlates
      ) {
        return null;
      }
    }
    const plates = this.refillPlatesOf(first.placeable);
    if (plates === null) {
      this.refillPending = true;
      this.refillAwaited = true;
    }
    return plates;
  }

  private prepareRefill(placeable: Placeable): void {
    if (placeable.parts.count === 1 && placeable.cells.heightPlates <= THINNEST_PLATES) {
      this.refillPlatesOf(placeable);
    }
  }

  private refillPlatesOf(plate: Placeable): RefillPlates | null {
    const catalog = this.catalog.placeables();
    const known = this.refillPlateCache.get(plate);
    if (known?.catalogSize === catalog.length) return known;
    return this.gatherRefillPlates(plate, catalog);
  }

  private gatherRefillPlates(
    plate: Placeable,
    catalog: ReadonlyArray<Placeable | null>,
  ): RefillPlates | null {
    const colour = this.plateColourOf(plate);
    const { heightPlates } = plate.cells;
    const placeables: Placeable[] = [];
    const starting: Placeable[] = [];
    let loading = false;
    for (const placeable of catalog) {
      if (
        placeable?.parts.count !== 1 ||
        placeable.cells.heightPlates !== heightPlates ||
        this.plateColourOf(placeable) !== colour
      ) {
        continue;
      }
      if (this.connectorTables.loaded(placeable)) {
        placeables.push(placeable);
        continue;
      }
      const load = this.refillLoads.get(placeable);
      if (load === undefined) starting.push(placeable);
      loading ||= load !== "settled";
    }
    if (starting.length > 0) this.loadRefillPlates(starting);
    if (loading) return null;
    const plates = {
      catalogSize: catalog.length,
      placeables,
      volumes: placeables.map((placeable) => this.volumesOf(placeable)),
    };
    this.refillPlateCache.set(plate, plates);
    return plates;
  }

  private loadRefillPlates(plates: ReadonlyArray<Placeable>): void {
    for (const plate of plates) this.refillLoads.set(plate, "loading");
    void Promise.allSettled(plates.map((plate) => this.connectorTables.load(plate))).then(() => {
      for (const plate of plates) this.refillLoads.set(plate, "settled");
      this.refillLoaded();
    });
  }

  private plateColourOf(placeable: Placeable): number {
    return this.catalog.colors().codeAt(placeable.parts.colorIndex[0] ?? 0);
  }

  private refillLoaded(): void {
    const awaited = this.fillAwaited;
    if (awaited !== null) {
      this.fillAwaited = null;
      if (this.plans.activePlanId() === awaited.planId) {
        this.fillTables(performance.now());
      }
    }
    if (!this.refillAwaited) return;
    this.refillAwaited = false;
    const gesture = this.gesture;
    if (gesture?.kind === "move" || gesture?.kind === "paste") {
      this.query.leave();
      this.proposeHeld(gesture);
    } else if (this.active && this.hovering) {
      this.query.leave();
      this.rehover();
    }
    this.replayShapesWaits();
  }

  private refillRequests(lifted: LiftedModels): ReadonlyArray<PlacementRequest> {
    const first = lifted.modelAt(0);
    const plates = this.refillPlatesUnder(lifted);
    if (!first || !plates) return NO_REFILL_REQUESTS;
    const tiles = this.refillTiles;
    const requests: PlacementRequest[] = [];
    for (let t = 0; t < tiles.count; t++) {
      const plate = plates.placeables[tiles.plate[t] ?? -1];
      const refId = plate ? this.catalog.itemRefId(plate.id) : null;
      if (!plate || refId === null) return NO_REFILL_REQUESTS;
      requests.push({
        placement: null,
        to: {
          refId,
          colorId: plate.worldColor,
          x: tiles.x[t] ?? 0,
          z: tiles.z[t] ?? 0,
          yPlates: first.handle.yPlates,
          rot: tiles.rot[t] ?? 0,
          layer: first.handle.layer,
          group: null,
        },
      });
    }
    return requests;
  }

  private offerOf(pose: LatticePose, lift: LiftUnder): LiftOffered {
    const offer = this.liftOffered;
    offer.pose = pose;
    offer.refills = 0;
    offer.waits = false;
    offer.clear = false;
    switch (lift.kind) {
      case "lifts":
        offer.lifts = this.liftViews.of(lift.lifted, lift.lifted.size, this.viewOfPlaced);
        offer.withheld = null;
        return offer;
      case "withheld":
        offer.lifts = NO_PLACED_VIEWS;
        offer.withheld = lift.reason;
        return offer;
      case "none":
        offer.lifts = NO_PLACED_VIEWS;
        offer.withheld = null;
        return offer;
      default: {
        const exhaustive: never = lift;
        throw new Error(`unhandled lift ${String(exhaustive)}`);
      }
    }
  }

  private readonly flatOwners: number[] = [];

  private coverFor: Placeable | null = null;
  private coverRevision = -1;
  private coverX = 0;
  private coverZ = 0;
  private coverRot = 0;
  private coverReach = 0;

  private prepareLiftCover(placeable: Placeable, connected: Connected): void {
    const tops = partTopsLdu(placeable);
    const baseTopLdu = tops[BASE_TOP] ?? 0;
    if (!this.layoutLink.deferred) return;
    const revision = this.search.revision();
    if (
      this.coverFor === placeable &&
      this.coverRevision === revision &&
      Math.abs(this.coverX - this.pick.x) <= this.coverReach &&
      Math.abs(this.coverZ - this.pick.z) <= this.coverReach &&
      this.coverRot === this.pick.rot
    ) {
      this.layoutLink.reuseRoadLift();
      return;
    }
    this.coverFor = placeable;
    this.coverRevision = revision;
    this.coverX = this.pick.x;
    this.coverZ = this.pick.z;
    this.coverRot = this.pick.rot;
    this.coverReach = Math.max(0, this.pick.radiusLdu);
    try {
      this.measureLiftCover(placeable, connected, this.pick, this.pick, baseTopLdu);
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
    }
    const cover = this.flatCover;
    cover.begin();
    this.flatOwners.length = 0;
    const yLdu = this.pick.yPlates * PLATE_LDU;
    const box = writePosedWorldBox(
      placeable.box,
      this.pick.x,
      this.pick.z,
      yLdu,
      this.pick.rot,
      this.liftQueryBox,
    );
    const touching = this.placed.touchingInto(box, this.liftNearby);
    let kept = 0;
    for (let n = 0; n < touching; n++) {
      const model = this.liftNearby[n];
      if (!model || !liesUnder(model, yLdu + baseTopLdu)) continue;
      const { x, z, rot } = model.handle;
      cover.footprint(this.volumesOf(model.placeable), x, z, rot);
      this.flatOwners.push(this.searchIds.get(model.id) ?? -1);
      kept++;
    }
    if (kept === 0) return;
    cover.step(0, 0);
    this.layoutLink.flatOwners(this.flatOwners);
    try {
      cover.judge(connected.volumes, this.pick.x, this.pick.z, this.pick.rot);
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
    }
  }

  private measureLiftCover(
    placeable: Placeable,
    connected: Connected,
    pose: LatticePose,
    window: PlacementWindow,
    baseTopLdu: number,
  ): number {
    const cover = this.liftCover;
    const reachLdu = window.radiusLdu;
    cover.begin();
    const yLdu = pose.yPlates * PLATE_LDU;
    const box = writePosedWorldBox(
      placeable.box,
      pose.x,
      pose.z,
      yLdu,
      pose.rot,
      this.liftQueryBox,
    );
    box.minX -= reachLdu;
    box.minZ -= reachLdu;
    box.maxX += reachLdu;
    box.maxZ += reachLdu;
    const touching = this.placed.touchingInto(box, this.liftNearby);
    const bottomLdu = yLdu + lowestPartBottomLdu(placeable);
    const nearby = this.liftNearby;
    let kept = 0;
    for (let n = 0; n < touching; n++) {
      const model = nearby[n];
      if (!model || !liesUnder(model, yLdu + baseTopLdu) || topOfLdu(model) <= bottomLdu) continue;
      nearby[kept++] = model;
      const { x, z, rot } = model.handle;
      cover.footprint(this.volumesOf(model.placeable), x, z, rot);
    }
    this.liftNearbyCount = kept;
    cover.step(0, 0);
    const across = 2 * window.cells + 1;
    const steps = this.orderLiftSteps(window);
    for (let s = 0; s < steps; s++) {
      const step = this.liftSteps[s] ?? 0;
      cover.step(
        (Math.floor(step / across) % across) - window.cells,
        (step % across) - window.cells,
      );
    }
    cover.judge(connected.volumes, pose.x, pose.z, pose.rot);
    return steps;
  }

  private orderLiftSteps(window: PlacementWindow): number {
    const across = 2 * window.cells + 1;
    if (this.liftSteps.length < across * across) this.liftSteps = new Float64Array(across * across);
    const radiusSquared = window.radiusLdu * window.radiusLdu;
    let count = 0;
    for (let i = 0; i < across; i++) {
      const dx = (i - window.cells) * STUD_LDU;
      for (let j = 0; j < across; j++) {
        const dz = (j - window.cells) * STUD_LDU;
        const reach = dx * dx + dz * dz;
        if (reach === 0 || reach > radiusSquared) continue;
        this.liftSteps[count++] = (reach * across + i) * across + j;
      }
    }
    this.liftSteps.fill(Number.POSITIVE_INFINITY, count);
    this.liftSteps.sort();
    return count;
  }

  private mayLiftCleanly(step: number): boolean {
    return this.stepCover(step) === "covered";
  }

  private stepCover(step: number): LiftVerdict {
    let cover: LiftVerdict = "apart";
    for (let f = 0; f < this.liftNearbyCount; f++) {
      const verdict = this.liftCover.verdict(f, step);
      if (verdict === "exposed") return verdict;
      if (verdict === "covered") cover = verdict;
    }
    return cover;
  }

  private liftCovered(lifted: LiftedModels, step: number): boolean {
    for (let i = 0; i < lifted.size; i++) {
      const footprint = this.liftNearbyIndexOf(lifted.modelAt(i));
      if (footprint < 0 || this.liftCover.verdict(footprint, step) !== "covered") return false;
    }
    return true;
  }

  private liftNearbyIndexOf(model: PlacedModel | undefined): number {
    for (let f = 0; f < this.liftNearbyCount; f++) if (this.liftNearby[f] === model) return f;
    return -1;
  }

  private liftUnder(
    placeable: Placeable,
    connected: Connected,
    pose: LatticePose,
    into: LiftUnderScratch,
    withheld: ReadonlySet<number> = NO_SEARCH_IDS,
    earlier: LiftedModels | null = null,
  ): LiftUnder {
    const tops = partTopsLdu(placeable);
    const baseTopLdu = tops[BASE_TOP] ?? 0;
    const flat = (tops[HIGHEST_TOP] ?? 0) <= baseTopLdu;
    const lifted = into.lifted;
    lifted.clear();
    const choice = this.liftChoice;
    this.liftChecked = connected;
    this.liftCheckedAt = pose;
    try {
      for (;;) {
        this.search.withdrawn(this.liftWithdrawnFor(withheld, lifted), this.checkLiftedPose);
        if (this.liftAccepted) break;
        const blocker = this.searchModels.get(choice.overlap.owner);
        if (blocker && earlier?.has(blocker)) return NO_LIFT;
        if (!blocker || !liesUnder(blocker, pose.yPlates * PLATE_LDU + baseTopLdu)) {
          return this.stoppedLift(placeable, pose, lifted, blocker);
        }
        lifted.set(choice.overlap.owner, blocker);
      }
    } finally {
      this.liftChecked = null;
      this.liftCheckedAt = null;
    }
    if (
      !this.liftAccepted ||
      lifted.size === 0 ||
      (flat && !this.swapsForCoveredPlates(placeable, connected.volumes, pose, lifted))
    ) {
      return NO_LIFT;
    }
    const blocked = this.lockedLift(lifted) ?? this.heldPoseRefusal(placeable, pose, lifted);
    if (blocked !== null) return withheldLift(blocked);
    const support = (this.liftHeldSupport ??= new HeldSupport(placeable));
    const held = support.at(placeable, pose.x, pose.z, pose.yPlates * PLATE_LDU, pose.rot);
    const alsoHeld = earlier ? this.fillAlsoHeld : NO_HELD_SUPPORTS;
    const seats = this.seatsAfterLift(held, lifted, alsoHeld, earlier);
    if (seats.kind === "pending") return NO_LIFT;
    if (seats.kind === "lost") {
      return withheldLift(
        liftStrandsReason(modelSubject(seats.model), this.plateSubject(seats.plate)),
        true,
      );
    }
    const stranded = this.liftBlocked(lifted, earlier);
    if (stranded !== null) return withheldLift(stranded);
    const track = this.trackAfterLift(held, lifted, alsoHeld, earlier);
    switch (track.kind) {
      case "kept":
        return into.lifts;
      case "pending":
        return NO_LIFT;
      case "lost":
        return withheldLift(
          "plate" in track
            ? liftStrandsReason(this.pieceSubject(track.piece), this.plateSubject(track.plate))
            : liftStrandsReason(this.pieceSubject(track.piece)),
          true,
        );
      default: {
        const exhaustive: never = track;
        throw new Error(`unhandled support verdict ${String(exhaustive)}`);
      }
    }
  }

  private liftWithdrawnFor(
    withheld: ReadonlySet<number>,
    lifted: LiftedModels,
  ): ReadonlySet<number> {
    if (withheld.size === 0) return lifted.owners;
    const withdrawn = this.liftWithdrawn;
    withdrawn.clear();
    for (const id of withheld) withdrawn.add(id);
    for (let i = 0; i < lifted.size; i++) withdrawn.add(lifted.ownerAt(i));
    return withdrawn;
  }

  private stoppedLift(
    placeable: Placeable,
    pose: LatticePose,
    lifted: LiftedModels,
    blocker: PlacedModel | undefined,
  ): LiftUnder {
    if (lifted.size === 0) return NO_LIFT;
    const reason = blocker
      ? hitReason(this.refusalHit(this.liftChoice.overlap, placeable), pose.yPlates)
      : this.heldPoseRefusal(placeable, pose, lifted);
    return reason === null ? NO_LIFT : withheldLift(reason);
  }

  private lockedLift(lifted: LiftedModels): Reason | null {
    for (let i = 0; i < lifted.size; i++) {
      const lift = lifted.modelAt(i);
      if (!lift || !this.layers.isLocked(lift.handle.layer)) continue;
      const id = lift.handle.layer;
      return reasonFor(REASON.replaceLocked, [
        modelSubject(lift),
        layerSubject(id, this.layers.table().layer(id)?.name ?? ""),
      ]);
    }
    return null;
  }

  private liftBlocked(lifted: LiftedModels, earlier: LiftedModels | null = null): Reason | null {
    if (lifted.size === 0) return null;
    const ids = this.liftStrandIds;
    ids.clear();
    for (let i = 0; i < lifted.size; i++) {
      const model = lifted.modelAt(i);
      const id = model && this.searchIds.get(model.id);
      if (model && id !== undefined) ids.set(id, model);
    }
    if (earlier) {
      const box = this.liftReachBox(lifted);
      const count = this.placed.touchingInto(box, this.liftTrackStaying);
      for (let i = 0; i < count; i++) {
        const model = this.liftTrackStaying[i];
        if (!model || !earlier.has(model)) continue;
        const id = this.searchIds.get(model.id);
        if (id !== undefined) ids.set(id, model);
      }
    }
    if (ids.size > 0) {
      const stranding = this.search.strandedByRemoval(ids.owners, NO_OVERRIDES);
      if (stranding.kind === "stranded") {
        const rider = modelSubject(this.searchModel(stranding.placement));
        let plate: PlacedModel | undefined;
        for (let i = 0; i < lifted.size; i++) {
          const model = lifted.modelAt(i);
          const id = model && this.searchIds.get(model.id);
          if (!model || id === undefined) continue;
          this.liftStrandOne.clear();
          this.liftStrandOne.add(id, model);
          const alone = this.search.strandedByRemoval(this.liftStrandOne.owners, NO_OVERRIDES);
          if (alone.kind === "stranded" && alone.placement === stranding.placement) {
            plate = model;
            break;
          }
        }
        return plate
          ? liftStrandsReason(rider, this.plateSubject(plate))
          : liftStrandsReason(rider);
      }
    }
    for (let i = 0; i < lifted.size; i++) {
      const model = lifted.modelAt(i);
      const train = model ? this.trainOnTrackOf(model) : null;
      if (train !== null) return reasonFor(TRACK_REASON.trainOnPiece, [trainSubject(train)]);
    }
    return null;
  }

  private trainOnTrackOf(model: PlacedModel): string | null {
    const range = this.trackWorld.carriedRange(model);
    if (!range) return null;
    const laid = this.trackWorld.pieceCount;
    for (let p = laid + range[0]; p < laid + range[1]; p++) {
      const standing = this.railYard.standingOn(p);
      if (standing) return this.trainLabelOf(standing.pose);
    }
    return null;
  }

  private swapsForCoveredPlates(
    placeable: Placeable,
    held: FrozenVolumes,
    pose: LatticePose,
    lifted: LiftedModels,
  ): boolean {
    const cover = this.flatCover;
    cover.begin();
    for (let i = 0; i < lifted.size; i++) {
      const model = lifted.modelAt(i);
      if (!model) continue;
      if (model.placeable.id === placeable.id && sameLatticePose(poseOf(model), pose)) return false;
      const { x, z, rot } = model.handle;
      cover.footprint(this.volumesOf(model.placeable), x, z, rot);
    }
    cover.step(0, 0);
    cover.judge(held, pose.x, pose.z, pose.rot);
    for (let footprint = 0; footprint < lifted.size; footprint++) {
      if (cover.verdict(footprint, CURSOR_LIFT_STEP) !== "covered") return false;
    }
    return true;
  }

  private seatsAfterLift(
    held: LiftSupport,
    lifted: LiftedModels,
    alsoHeld: ReadonlyArray<LiftSupport> = NO_HELD_SUPPORTS,
    earlier: LiftedModels | null = null,
  ): SeatsAfter {
    for (let i = 0; i < lifted.size; i++) {
      const plate = lifted.modelAt(i);
      if (!plate) continue;
      const plateBoxes = this.posedPartBoxesOf(plate, "plate");
      const neighbours = this.placed.touchingInto(plate.box, this.liftNeighbours);
      for (let n = 0; n < neighbours; n++) {
        const model = this.liftNeighbours[n];
        if (!model || lifted.has(model) || earlier?.has(model)) continue;
        const parts = this.posedPartBoxesOf(model, "part");
        for (let b = 0; b < parts.length; b += BOX_FLOATS) {
          if (!restsOnTopOf(parts, b, plateBoxes)) continue;
          const seat = this.seatAfter(parts, b, held, lifted, alsoHeld, earlier);
          if (seat === "pending") return SEATS_UNKNOWN;
          if (seat === "lost") return { kind: "lost", model, plate };
        }
      }
    }
    return SEATS_KEPT;
  }

  private seatAfter(
    parts: Float64Array,
    b: number,
    held: LiftSupport,
    lifted: LiftedModels,
    alsoHeld: ReadonlyArray<LiftSupport>,
    earlier: LiftedModels | null,
  ): "kept" | "lost" | "pending" {
    const x0 = parts[b] ?? 0;
    const bottom = parts[b + 1] ?? 0;
    const z0 = parts[b + 2] ?? 0;
    const x1 = parts[b + 3] ?? 0;
    const z1 = parts[b + 5] ?? 0;
    const box = this.liftQueryBox;
    box.minX = x0;
    box.minY = bottom;
    box.minZ = z0;
    box.maxX = x1;
    box.maxY = parts[b + 4] ?? bottom;
    box.maxZ = z1;
    const touching = this.placed.touchingInto(box, this.liftSupports);
    const supports = this.liftSupportModels;
    let count = 0;
    for (let t = 0; t < touching; t++) {
      const model = this.liftSupports[t];
      if (model && !lifted.has(model) && !earlier?.has(model)) supports[count++] = model;
    }
    supports[count++] = held;
    for (let h = 0; h < alsoHeld.length; h++) {
      const other = alsoHeld[h];
      if (other) supports[count++] = other;
    }
    for (let m = 0; m < count; m++) if (supports[m]?.placeable.studsPending) return "pending";
    const cellX0 = Math.floor((x0 - HALF_STUD_LDU) / STUD_LDU) + 1;
    const cellX1 = Math.ceil((x1 - HALF_STUD_LDU) / STUD_LDU) - 1;
    const cellZ0 = Math.floor((z0 - HALF_STUD_LDU) / STUD_LDU) + 1;
    const cellZ1 = Math.ceil((z1 - HALF_STUD_LDU) / STUD_LDU) - 1;
    for (let cellZ = cellZ0; cellZ <= cellZ1; cellZ++) {
      for (let cellX = cellX0; cellX <= cellX1; cellX++) {
        for (let m = 0; m < count; m++) {
          if (supports[m]?.seatsStudAt(cellX, cellZ, bottom)) return "kept";
        }
      }
    }
    return "lost";
  }

  private posedPartBoxesOf(model: PlacedModel, scratch: "plate" | "part"): Float64Array {
    const local = model.placeable.partBoxes;
    const { x, z, yPlates, rot } = model.handle;
    const kept = scratch === "plate" ? this.liftPlateBoxes : this.liftPartBoxes;
    let out = kept.get(local.length);
    if (!out) {
      out = new Float64Array(local.length);
      kept.set(local.length, out);
    }
    return writePosedPartBoxes(local, x, z, yPlates * PLATE_LDU, rot, out);
  }

  private partInModel(model: PlacedModel, instance: number): string {
    const partIndex = model.placeable.partTransforms.partIndex[instance];
    const part = this.catalog.parts()[partIndex ?? -1];
    return `${part?.title ?? part?.id ?? "a part"} in ${model.placeable.label}`;
  }

  private trackAfterLift(
    held: SupportModel,
    lifted: LiftedModels,
    alsoHeld: ReadonlyArray<SupportModel> = NO_HELD_SUPPORTS,
    earlier: LiftedModels | null = null,
  ): SupportAfter | { readonly kind: "lost"; readonly piece: number; readonly plate: PlacedModel } {
    const track = this.trackWorld.drawing();
    if (!track) return TRACK_KEPT;
    const found = this.liftPieces;
    const holders = this.liftPiecePlates;
    let count = 0;
    for (let i = 0; i < lifted.size; i++) {
      const model = lifted.modelAt(i);
      if (!model) continue;
      this.liftPlanModel = model;
      const within = track.placementsWithinInto(this.meetsLiftedInPlan, this.liftTrack);
      this.liftPlanModel = null;
      for (let w = 0; w < within; w++) {
        const piece = this.liftTrack[w] ?? 0;
        if (!foundBefore(found, count, piece)) {
          holders[count] = model;
          found[count++] = piece;
        }
      }
    }
    if (count === 0) return TRACK_KEPT;
    const pieces = found.slice(0, count);
    const staying = earlier
      ? this.stayingNear(lifted, earlier)
      : this.placed.models().filter((model) => !lifted.has(model));
    const vacated = earlier ? this.vacatedNear(lifted, earlier) : [...lifted];
    const trackParts: TrackPartsOf<SupportModel> = (model) =>
      this.trackWorld.carriedParts(model.placeable);
    const after = track.supportAfter(pieces, (range, reach) => {
      const within = PlanReach.of(reach);
      const models: SupportModel[] = staying.filter((model) => within.reaches(model.box));
      if (within.reaches(held.box)) models.push(held);
      for (let h = 0; h < alsoHeld.length; h++) {
        const other = alsoHeld[h];
        if (other && within.reaches(other.box)) models.push(other);
      }
      const reaching = new Uint8Array(models.length).fill(REACHES);
      return {
        obstacles: withVacated(obstaclesOver(models, range, trackParts, reaching), vacated, range),
        pending: seatsPending(models, range),
      };
    });
    if (after.kind !== "lost") return after;
    const plate = holders[pieces.indexOf(after.piece)];
    return plate ? { kind: "lost", piece: after.piece, plate } : after;
  }

  private plateSubject(plate: PlacedModel): Subject {
    const subject = modelSubject(plate);
    const { x, z, yPlates } = plate.handle;
    return {
      ...subject,
      at: {
        x: x * SIXTEENTHS_PER_LDU,
        y: yPlates * PLATE_LDU * SIXTEENTHS_PER_LDU,
        z: z * SIXTEENTHS_PER_LDU,
      },
    };
  }

  private assistReachLdu(): number {
    this.assistReachInto(this.reachScratch, REACH_RESULT);
    return this.reachScratch[REACH_RESULT] ?? 0;
  }

  private stayingNear(lifted: LiftedModels, earlier: LiftedModels): PlacedModel[] {
    const staying: PlacedModel[] = [];
    const box = this.liftReachBox(lifted);
    const count = this.placed.touchingInto(box, this.liftTrackStaying);
    for (let i = 0; i < count; i++) {
      const model = this.liftTrackStaying[i];
      if (model && !lifted.has(model) && !earlier.has(model)) staying.push(model);
    }
    return staying;
  }

  private vacatedNear(lifted: LiftedModels, earlier: LiftedModels): PlacedModel[] {
    const vacated: PlacedModel[] = [...lifted];
    const box = this.liftReachBox(lifted);
    const count = this.placed.touchingInto(box, this.liftTrackStaying);
    for (let i = 0; i < count; i++) {
      const model = this.liftTrackStaying[i];
      if (model && earlier.has(model)) vacated.push(model);
    }
    return vacated;
  }

  private liftReachBox(lifted: LiftedModels): MutableWorldBox {
    const box = this.liftTrackBox;
    box.minX = Number.POSITIVE_INFINITY;
    box.minY = Number.NEGATIVE_INFINITY;
    box.minZ = Number.POSITIVE_INFINITY;
    box.maxX = Number.NEGATIVE_INFINITY;
    box.maxY = Number.POSITIVE_INFINITY;
    box.maxZ = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < lifted.size; i++) {
      const model = lifted.modelAt(i);
      if (!model) continue;
      box.minX = Math.min(box.minX, model.box.minX - LIFT_TRACK_REACH_LDU);
      box.minZ = Math.min(box.minZ, model.box.minZ - LIFT_TRACK_REACH_LDU);
      box.maxX = Math.max(box.maxX, model.box.maxX + LIFT_TRACK_REACH_LDU);
      box.maxZ = Math.max(box.maxZ, model.box.maxZ + LIFT_TRACK_REACH_LDU);
    }
    return box;
  }

  private assistReachInto(out: Float64Array, at: number): void {
    const reach = this.reachScratch;
    this.screenReachInto(ASSIST_TOLERANCE_PX, 0, reach, REACH_SCREEN);
    reach[REACH_LIMIT] = Math.min(
      Math.max(reach[REACH_SCREEN] ?? 0, ASSIST_FLOOR_LDU),
      ASSIST_BASIN_LDU,
    );
    farthestLatticeReachInto(reach, REACH_LIMIT, out, at);
  }

  private screenReachLdu(px: number, planeY: number): number {
    this.screenReachInto(px, planeY, this.reachScratch, REACH_RESULT);
    return this.reachScratch[REACH_RESULT] ?? 0;
  }

  private screenReachInto(px: number, planeY: number, out: Float64Array, at: number): void {
    if (!this.castSideRay(px)) {
      out[at] = 0;
      return;
    }
    const side = this.sideRay;
    const directionY = side[4] ?? 0;
    if (directionY >= 0) {
      out[at] = Number.POSITIVE_INFINITY;
      return;
    }
    const t = (planeY - (side[1] ?? 0)) / directionY;
    const span = this.reachSpan;
    span[0] = (side[0] ?? 0) + (side[3] ?? 0) * t - this.hitX;
    span[1] = (side[2] ?? 0) + (side[5] ?? 0) * t - this.hitZ;
    planeHypotInto(span, 0, out, at);
  }

  private castSideRay(px: number): boolean {
    if (
      this.keptAim &&
      this.aimStillKept() &&
      this.pointerNdcX === this.keptAimNdcX &&
      this.pointerNdcY === this.keptAimNdcY
    ) {
      const track = px === TRACK_END_PICK_PX;
      const at = track ? 6 : 0;
      for (let i = 0; i < 6; i++) this.sideRay[i] = this.keptAimSideRays[at + i] ?? 0;
      return track ? this.keptAimSideTrack : this.keptAimSideAssist;
    }
    const widthPx = this.canvas?.clientWidth ?? 0;
    if (widthPx <= 0) return false;
    const sideNdc = this.sideRayNdc;
    sideNdc[RAY_NDC_X] = this.pointerNdcX + (NDC_SPAN * px) / widthPx;
    sideNdc[RAY_NDC_Y] = this.pointerNdcY;
    this.backend.rayThroughNdc(sideNdc, this.sideRay);
    return true;
  }

  private aimPick(rot: number, turns: number, mode: PlacementMode): void {
    const pick = this.pick;
    pick.x = this.hoverX;
    pick.z = this.hoverZ;
    pick.yPlates = RESTS_ON_TABLE_Y_PLATES;
    pick.rot = rot;
    pick.turns = turns;
    this.assistLdu = this.replayReachLdu ?? this.assistReachLdu();
    const reach = mode === "assist" ? this.assistLdu : PRECISE_RADIUS;
    pick.radiusLdu = reach;
    pick.cells = cellsWithin(reach);
    pick.plates = platesWithin(reach);
    pick.yPlates = this.aimedYPlates(this.ray, this.aimedGround());
    pick.x = this.onTopFaceX(this.hoverX);
    pick.z = this.onTopFaceZ(this.hoverZ);
  }

  private onTopFaceX(cellX: number): number {
    return cellX + nearestStudAt(this.topFaceShift, 0);
  }

  private onTopFaceZ(cellZ: number): number {
    return cellZ + nearestStudAt(this.topFaceShift, 1);
  }

  private aimedGround(): Float64Array {
    const ground = this.aimGround;
    ground[0] = this.hitX;
    ground[1] = this.hitZ;
    return ground;
  }

  private aimedYPlates(
    ray: Float64Array,
    ground: Float64Array,
    skip: ReadonlySet<PlacedModel> = NO_MODELS,
  ): number {
    const groundX = ground[0] ?? 0;
    const groundZ = ground[1] ?? 0;
    const best = this.aimedSurface;
    best[0] = Number.POSITIVE_INFINITY;
    best[1] = Number.NaN;
    best[2] = Number.NaN;
    const holds = this.levelHold();
    const chosen = this.levels.levels()?.chosen ?? null;
    const floor = chosen ?? RESTS_ON_TABLE_Y_PLATES;
    const floorLdu = floor > RESTS_ON_TABLE_Y_PLATES ? floor * PLATE_LDU : Number.NaN;
    for (const model of this.placed.models()) {
      if (skip.has(model)) continue;
      const exact = this.trackWorld.exactLayerParts(model);
      if (model.aimedTop(ray, ground, this.surface, exact, holds, floorLdu)) {
        keepNearerAim(this.surface, best);
      }
      if (exact.size === 0) continue;
      if (this.trackWorld.aimedLayerTop(model, ray, groundX, groundZ, this.surface, holds)) {
        keepNearerAim(this.surface, best);
      }
    }
    const nearest = best[0] ?? Number.POSITIVE_INFINITY;
    const top = best[1] ?? Number.NaN;
    const onTopFace = best[2] === ON_TOP_FACE;
    this.topFaceShift[0] = onTopFace ? (ray[0] ?? 0) + (ray[3] ?? 0) * nearest - groundX : 0;
    this.topFaceShift[1] = onTopFace ? (ray[2] ?? 0) + (ray[5] ?? 0) * nearest - groundZ : 0;
    this.aimedOnLevel = Number.isFinite(top);
    if (!Number.isFinite(top)) return floor;
    return Math.max(floor, Math.floor(top / PLATE_LDU));
  }

  private awayFromRails(): Reason {
    return this.railYard.rails() === null ? NO_RAILS_LAID : OFF_RAILS;
  }

  private aimTrain(train: PlayModel, ray: Float64Array, reversed: boolean): RailAim {
    return this.clearedRailAim(
      this.railYard.aim(train, ray, reversed, this.levelHold()),
      train.label,
    );
  }

  private clearedRailAim(aim: RailAim, label: string): RailAim {
    if (aim.kind !== "seat" && aim.kind !== "couple") return aim;
    const track = this.trackWorld.drawing();
    const meetsTrack =
      track !== null &&
      track.raisedCount() > 0 &&
      this.railYard
        .seatFootprints(aim.seat, label)
        .some(({ outline, railTopLdu, topLdu }) =>
          track.raisedTrackOverlaps(outline, railTopLdu, topLdu, aim.seat.pieces),
        );
    if (meetsTrack) {
      const reason = `${label} would run into raised track there. Put it where it fits under every bridge.`;
      return { kind: "refused", reason, seat: aim.seat };
    }
    const model = this.modelMeetingSeat(aim.seat);
    if (!model) return aim;
    const { kind, part } = this.clash;
    const modelLabel = model.placeable.label;
    const { seat } = aim;
    switch (kind) {
      case "clear":
        return aim;
      case "clash": {
        const reason = `${label} would run into ${modelLabel}`;
        return { kind: "refused", reason, seat };
      }
      case "waiting":
        this.solidsAwaited = true;
        return { kind: "waiting", reason: shapesWaitText(label, modelLabel), seat };
      case "missing": {
        const reason = `${label} can't be checked against ${modelLabel}: ${this.partTitle(part)}'s shape didn't load.`;
        return { kind: "refused", reason, seat };
      }
      default: {
        const unhandled: never = kind;
        throw new Error(`unhandled clash ${String(unhandled)}`);
      }
    }
  }

  private partTitle(partIndex: number): string {
    const part = this.catalog.parts()[partIndex];
    return part
      ? partName(
          part.id,
          catalogPartTitle(part, () => this.catalog.parts()),
        )
      : `palette part ${partIndex}`;
  }

  private partClashes(): PartClash {
    this.partClash ??= new PartClash(this.catalog.partSolids(), this.layoutLink);
    return this.partClash;
  }

  private modelMeetingSeat(
    seat: RailSeat,
    exempt: ReadonlySet<PlacedModel> = NO_MODELS,
  ): PlacedModel | null {
    const { bounds } = seat.solids;
    const reach = this.catalog.partSolids().studReach();
    const area = this.trainReach;
    area.minX = (bounds[0] ?? 0) - reach;
    area.minY = bounds[1] ?? 0;
    area.minZ = (bounds[2] ?? 0) - reach;
    area.maxX = (bounds[3] ?? 0) + reach;
    area.maxY = bounds[4] ?? 0;
    area.maxZ = (bounds[5] ?? 0) + reach;
    const models = this.trainNeighbours;
    const count = this.placed.over(area, models);
    const clash = this.clash;
    const found = this.modelClash;
    clash.kind = "clear";
    clash.part = NO_CLASH_PART;
    let named: PlacedModel | null = null;
    const solids = this.catalog.partSolids();
    for (let m = 0; m < count; m++) {
      const model = models[m];
      if (!model || exempt.has(model)) continue;
      const { x, z, yPlates, rot } = model.handle;
      this.posedModel.place(model.placeable, x, z, yPlates * PLATE_LDU, rot, solids);
      const skip = this.trackWorld.carriedParts(model.placeable);
      this.partClashes().first(seat.solids, NO_SKIP, this.posedModel, skip, found);
      if (CLASH_RANK[found.kind] <= CLASH_RANK[clash.kind]) continue;
      clash.kind = found.kind;
      clash.part = found.part;
      named = model;
      if (found.kind === "clash") break;
    }
    return named;
  }

  private standingTrainCut(
    placeable: Placeable,
    pose: LatticePose,
    riding: ReadonlySet<ConsistHandle> = NO_RIDING_TRAINS,
  ): Reason | null {
    const solids = this.catalog.partSolids();
    this.posedModel.place(placeable, pose.x, pose.z, pose.yPlates * PLATE_LDU, pose.rot, solids);
    const skip = this.trackWorld.carriedParts(placeable);
    const clash = this.clash;
    const train = this.railYard.standingClash(
      this.posedModel,
      skip,
      this.partClashes(),
      clash,
      riding,
    );
    if (train === null) return null;
    switch (clash.kind) {
      case "clear":
        return null;
      case "clash":
        return reasonFor(RAIL_REASON.cutsTrain, [trainSubject(train)]);
      case "waiting":
        this.solidsAwaited = true;
        this.heldShapesWait = true;
        return shapesPending(trainSubject(train));
      case "missing":
        return shapeMissing(trainSubject(train), this.partSubjectAt(clash.part));
      default: {
        const unhandled: never = clash.kind;
        throw new Error(`unhandled clash ${String(unhandled)}`);
      }
    }
  }

  private placeOnRails(placeable: Placeable): boolean {
    const train = this.activeTrain;
    const aim = train ? this.aimTrain(train, this.ray, this.placeRot % 2 === 1) : null;
    this.trainAim = aim;
    if (!aim || aim.kind === "off") {
      if (this.ghostOnRails) {
        this.ghostOnRails = false;
        this.showHeldGhost(placeable);
      }
      return false;
    }
    this.query.leave();
    this.railRefusal = aim.kind === "refused" ? aim.reason : null;
    this.railWaiting = aim.kind === "waiting" ? aim.reason : null;
    if (aim.seat) {
      const ghost = this.railYard.ghost(aim.seat);
      this.backend.setGhost(ghost.instances);
      this.backend.placeGhost(ghost.x, 0, ghost.z, 0);
      this.ghostOnRails = true;
      return true;
    }
    if (this.ghostOnRails) {
      this.ghostOnRails = false;
      this.showHeldGhost(placeable);
    }
    this.backend.placeGhost(this.hoverX, REFUSED_SEAT_LIFT_LDU, this.hoverZ, this.placeRot);
    return true;
  }

  private reshowRailGhost(): void {
    const gesture = this.gesture;
    const seat =
      gesture?.kind === "train"
        ? railSeatOf(gesture.aim)
        : this.ghostOnRails && this.trainAim && this.trainAim.kind !== "off"
          ? this.trainAim.seat
          : null;
    if (!seat) return;
    const ghost = this.railYard.ghost(seat);
    this.backend.setGhost(ghost.instances);
    this.backend.placeGhost(ghost.x, 0, ghost.z, 0);
  }

  private holdChecked(checked: Placeable): void {
    this.active = checked;
    if (!this.ghostOnRails && !this.fillTool?.previewing) this.showHeldGhost(checked);
  }

  private showHeldGhost(placeable: Placeable): void {
    this.settleOr("held ghost", () => this.showHeldGhostNow(placeable));
  }

  private showHeldGhostNow(placeable: Placeable): void {
    this.backend.setGhost(
      { ...placeable.parts, studs: placeable.studs },
      this.placed.planSprite(placeable),
      null,
      withStreetMarks(
        this.roadIndex.streetSides(placeable.road),
        this.connectorTables.loaded(placeable)
          ? this.heldSides.of(placeable, this.connectedOf(placeable).model)
          : null,
      ),
    );
  }

  private restingViewsOf(connected: Connected, pose: LatticePose): ReadonlyArray<PlacedModelView> {
    const owners = this.restingOwners;
    const count = this.search.restingOnInto(connected.volumes, pose, null, owners.list);
    if (count === 0) return NO_PLACED_VIEWS;
    return this.restingViews.of(owners, count, this.viewOfPlaced);
  }

  private placedConnectorsOf(owner: number): ModelConnectors | null {
    const model = this.searchModels.get(owner);
    return model ? this.connectedOf(model.placeable).model : null;
  }

  private seamShortfalls(
    model: ModelConnectors,
    pose: LatticePose,
    except: number | null,
  ): ReadonlyArray<SeamShortfall> {
    const seam = this.heldSeam.read(model, pose, except);
    const shortfalls: SeamShortfall[] = [];
    for (let row = 0; row < seam.count; row++) {
      const pinsMet = seam.met[row] ?? 0;
      const pinPlaces = seam.places[row] ?? 0;
      const endsJoined = seam.endsJoined[row] ?? 0;
      const endsMissed = seam.endsMissed[row] ?? 0;
      if (pinsMet >= pinPlaces && endsMissed === 0 && endsJoined === 0) continue;
      shortfalls.push({
        partner: this.placedViewOf(seam.owner[row] ?? 0),
        pinsMet,
        pinPlaces,
        endsJoined,
        endsMissed,
        missSource: seam.missPinned[row] === 1 ? "pinned" : "near",
        missAlongLdu: seam.missAlongLdu[row] ?? 0,
        missAsideLdu: seam.missAsideLdu[row] ?? 0,
        missPlates: seam.missPlates[row] ?? 0,
      });
    }
    return shortfalls;
  }

  private placedViewOf(owner: number): PlacedModelView | null {
    const model = this.searchModels.get(owner);
    if (!model) return null;
    const { x, z, yPlates, rot } = model.handle;
    const { id: item, label } = model.placeable;
    const kept = this.placedViews.get(owner);
    if (
      kept !== undefined &&
      kept.handle === model.handle &&
      kept.view.item === item &&
      kept.view.label === label
    ) {
      return kept.view;
    }
    const view = { id: modelSubject(model).id, item, label, pose: { x, z, yPlates, rot } };
    this.placedViews.set(owner, new KeptPlacedView(model.handle, view));
    return view;
  }

  private refusalHitAsset(overlap: OverlapHit): PartAsset | null {
    const model = this.searchModels.get(overlap.owner);
    if (!model) return null;
    const partIndex = model.placeable.partTransforms.partIndex[overlap.instance];
    const asset = this.catalog.parts()[partIndex ?? -1];
    if (!asset) {
      throw new Error(
        `${model.placeable.label} has no catalogue part at instance ${overlap.instance}`,
      );
    }
    return asset;
  }

  private pieceInTheWay(
    placed: PlacedModel,
    overlap: OverlapHit,
    held: Placeable | null,
  ): HitPiece | null {
    const { placeable } = placed;
    const assembly = this.catalog.assembly(placeable);
    const boxes = this.partBoxesOfOverlapped(placed);
    const x = (overlap.cellX + 0.5) * STUD_LDU;
    const z = (overlap.cellZ + 0.5) * STUD_LDU;
    if (
      standsApart(assembly, overlap.instance, boxes) ||
      pastBase(assembly, overlap.instance, boxes, x, z)
    ) {
      const label = this.modelPieceLabel(placeable, overlap.instance);
      if (label !== null) return { of: "placed", label, instance: overlap.instance };
    }
    if (held === null) return null;
    const heldInstance = overlap.candidateInstance;
    if (!standsApart(this.catalog.assembly(held), heldInstance, held.partBoxes)) return null;
    const label = this.modelPieceLabel(held, heldInstance);
    return label === null ? null : { of: "held", label, instance: heldInstance };
  }

  private modelPieceLabel(placeable: Placeable, instance: number): string | null {
    const submodel = pieceSubmodel(this.catalog.assembly(placeable), instance, placeable.label);
    if (submodel !== null) return submodel;
    const part = this.catalog.parts()[placeable.partTransforms.partIndex[instance] ?? -1];
    return part ? catalogPartTitle(part, () => this.catalog.parts()) : null;
  }

  private partBoxesOfOverlapped(placed: PlacedModel): Float64Array {
    const known = this.overlappedPartBoxes.get(placed);
    if (known) return known;
    const boxes = placed.worldPartBoxes();
    this.overlappedPartBoxes.set(placed, boxes);
    return boxes;
  }

  private refusalHit(overlap: OverlapHit, held: Placeable | null = null): HoverRefusalHit | null {
    const model = this.searchModels.get(overlap.owner);
    const asset = this.refusalHitAsset(overlap);
    const placed = this.placedViewOf(overlap.owner);
    if (!model || !asset || !placed) return null;
    return {
      placed,
      inTheWay: this.pieceInTheWay(model, overlap, held),
      part: asset.id,
      partLabel: asset.title,
      wholeModel: model.placeable.partTransforms.count === 1,
      hasCopies: this.placed.copiesOf(model.placeable) > 1,
      cellX: overlap.cellX,
      cellZ: overlap.cellZ,
      placedBottomLdu: overlap.bottomLdu,
      placedTopLdu: overlap.topLdu,
      heldBottomLdu: overlap.candidateBottomLdu,
      heldTopLdu: overlap.candidateTopLdu,
    };
  }

  private hoverView(): HoverView | null {
    if (!this.hovering) return null;
    const aim = this.active !== null ? this.trainAim : null;
    const onRails = aim !== null && aim.kind !== "off";
    const grouped = this.queried !== null;
    const cause =
      onRails || this.active === null
        ? null
        : (this.layers.activeLayerReason() ??
          (grouped ? null : this.query.reason) ??
          (this.activeTrain !== null ? this.awayFromRails() : null));
    const shown = this.state.hover;
    const refusal = onRails ? this.railRefusal : this.causeText(cause, shown);
    const waiting = onRails
      ? this.railWaiting
      : this.active !== null && this.query.unanswered && this.checkingShown
        ? HOVER_SEARCHING
        : null;
    const yPlates =
      this.drawingTrack()?.drawingPlates ??
      (grouped ? RESTS_ON_TABLE_Y_PLATES : this.query.yPlates);
    const placement = grouped ? null : this.query.placement;
    const couples =
      aim?.kind === "couple" ? { end: aim.end, train: this.trainLabelOf(aim.holder.pose) } : null;
    const plan = onRails ? NO_HELD_PLAN_HINTS : this.heldPlanHints(yPlates);
    const facing = onRails ? null : this.heldStreetFacing(placement?.pose.rot ?? this.placeRot);
    const turnOnR = this.snapTurnOnR();
    const pastStage = !onRails && this.heldPastStage(placement, yPlates);
    const trackRoom = onRails ? null : this.heldTrackRoom(placement);
    if (
      shown !== null &&
      shown.x === this.hoverX &&
      shown.z === this.hoverZ &&
      shown.yPlates === yPlates &&
      shown.refusal === refusal &&
      shown.cause === cause &&
      shown.waiting === waiting &&
      shown.onRails === onRails &&
      shown.couples?.end === couples?.end &&
      shown.couples?.train === couples?.train &&
      shown.placement === placement &&
      shown.plan === plan &&
      shown.streetFacing === facing &&
      shown.turnOnR === turnOnR &&
      shown.pastStage === pastStage &&
      shown.trackRoom === trackRoom
    ) {
      return shown;
    }
    return {
      x: this.hoverX,
      z: this.hoverZ,
      yPlates,
      refusal,
      cause,
      waiting,
      onRails,
      couples,
      placement,
      plan,
      streetFacing: facing,
      turnOnR,
      pastStage,
      trackRoom,
    };
  }

  private heldTrackRoom(placement: PlacementHover | null): TrackRoom | null {
    const held = this.active;
    const regions = this.plans.tableRegions();
    const next =
      held === null || placement === null || regions.length === 0
        ? null
        : this.trackWorld.carriedRoom(held, placement.pose, regions);
    if (next === null || next.pieces === 0) {
      this.shownTrackRoom = null;
      return null;
    }
    const known = this.shownTrackRoom;
    if (
      known !== null &&
      known.wideLdu === next.wideLdu &&
      known.deepLdu === next.deepLdu &&
      known.fit === next.fit &&
      known.tableWideLdu === next.tableWideLdu &&
      known.tableDeepLdu === next.tableDeepLdu &&
      known.tables === next.tables
    ) {
      return known;
    }
    this.shownTrackRoom = next;
    return next;
  }

  private heldPlanHints(yPlates: number): ReadonlyArray<HeldPlanHint> {
    const placeable = this.active;
    if (placeable === null || this.state.mode !== "place") return NO_HELD_PLAN_HINTS;
    const pose = this.query.placement?.pose ?? this.unlessLayoutWaitsFor(this.cursorPoseNow);
    if (pose === null) {
      this.layoutWaits = true;
      return this.state.hover?.plan ?? NO_HELD_PLAN_HINTS;
    }
    try {
      return this.heldPlan.hintsFor(
        placeable,
        pose.x,
        pose.z,
        yPlates,
        pose.rot,
        this.plans.tableRegions(),
      );
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      this.layoutWaits = true;
      return this.state.hover?.plan ?? NO_HELD_PLAN_HINTS;
    }
  }

  private heldStreetFacing(rot: number): StreetFacing | null {
    const held = this.active;
    if (held === null) return null;
    return this.heldFacing.of(this.roadIndex.streetSides(held.road), rot, this.camera);
  }

  private snapTurnOnR(): boolean {
    return this.hovering && !this.snapTurnTaken && this.query.snapTurn !== null;
  }

  private heldPastStage(placement: PlacementHover | null, yPlates: number): boolean {
    const held = this.active;
    const stage = this.ground.stage();
    if (held === null || stage === null) return false;
    const pose = placement?.pose;
    const box = this.heldStageBox;
    posedBoxInto(
      held.box,
      pose ? pose.x : this.hoverX,
      pose ? pose.z : this.hoverZ,
      (pose ? pose.yPlates : yPlates) * PLATE_LDU,
      pose ? pose.rot : this.placeRot,
      box,
    );
    return (
      (box[BOX_MIN_X] ?? 0) < stage.minX ||
      (box[BOX_MIN_Z] ?? 0) < stage.minZ ||
      (box[BOX_MAX_X] ?? 0) > stage.maxX ||
      (box[BOX_MAX_Z] ?? 0) > stage.maxZ
    );
  }

  private roadReadout(): RoadSnapView | null {
    const surface = this.active?.road;
    if (!surface || !this.hovering || !this.state.snapRoads) return null;
    const pose = this.query.placement?.pose ?? this.cursorPose();
    const probe = this.reusedRoadProbe(surface, pose);
    const fit = this.placedRoads.fit(probe, this.roadFit);
    const overlapping = this.placedRoads.overlapCells(probe);
    const state = overlapping > 0 ? "refused" : fit.mismatchedCells > 0 ? "mismatched" : "free";
    const partners = this.roadPartnersAt(surface, pose);
    const shown = this.shownRoadReadout;
    if (shown !== null && readsAlike(shown, state, fit, overlapping, partners)) return shown;
    const view: ShownRoadReadout = { state, ...fit, overlappingCells: overlapping, partners };
    this.shownRoadReadout = view;
    return view;
  }

  private roadPartnersAt(surface: RoadSurface, pose: LatticePose): ReadonlyArray<RoadPartnerView> {
    const known = this.metRoads;
    if (
      known &&
      known.surface === surface &&
      known.x === pose.x &&
      known.z === pose.z &&
      known.rot === pose.rot &&
      known.yPlates === pose.yPlates &&
      known.placedRoads === this.placedRoads &&
      known.placedVersion === this.placed.version
    ) {
      return known.partners;
    }
    const meeting = this.placedRoads.describe(
      this.reusedRoadProbe(surface, pose),
      this.roadMeeting,
    );
    const partners: RoadPartnerView[] = [];
    for (let row = 0; row < meeting.rows; row++) {
      const id = meeting.partner[row] ?? UNNAMED_PARTNER;
      const model =
        id === UNNAMED_PARTNER ? null : (this.liveRoads.modelOf(id) ?? this.roadIndex.modelOf(id));
      partners.push(roadPartnerView(meeting, row, model?.placeable.id ?? null));
    }
    this.metRoads = {
      surface,
      x: pose.x,
      z: pose.z,
      rot: pose.rot,
      yPlates: pose.yPlates,
      placedRoads: this.placedRoads,
      placedVersion: this.placed.version,
      partners,
    };
    return partners;
  }

  private readonly cursorPoseNow = (): LatticePose => this.cursorPose();

  private cursorPose(): LatticePose {
    const pose = this.tilePose;
    pose.x = this.hoverX;
    pose.z = this.hoverZ;
    pose.rot = this.placeRot;
    pose.yPlates = this.restingYPlatesAt(pose.x, pose.z);
    return pose;
  }

  private restingYPlatesAt(x: number, z: number): number {
    return this.roadIndex.resting(x, z, RESTS_ON_TABLE_Y_PLATES);
  }

  private roadFallback(turns: number): RoadSnapView | null {
    const placeable = this.active;
    const surface = placeable?.road ?? null;
    if (!placeable || !surface || !this.hovering || !this.state.snapRoads) return null;
    if (this.placementMode() !== "assist") return null;
    const shown = this.query.placement;
    const kept = this.keptRoadSnap;
    if (shown && !shown.settled && kept && sameLatticePose(kept.pose, shown.pose)) {
      return kept.view;
    }
    if (!shown || !shown.settled) return null;
    const cursorX = nearestStud(this.hitX);
    const cursorZ = nearestStud(this.hitZ);
    const crossing = this.crossingSnap(placeable, surface, shown, cursorX, cursorZ);
    if (crossing !== null) return crossing;
    const snaps = this.snapsNear(surface, cursorX, cursorZ, turns);
    const s = this.acceptedRoadSnap(placeable, shown, snaps);
    if (s === NO_ROAD_SNAP) return null;
    const { pose } = shown;
    const moved = !atSnap(pose, snaps, s);
    const snapped = moved ? { ...this.tilePose } : { ...pose };
    if (moved) {
      this.hoverX = snaps.x[s] ?? 0;
      this.hoverZ = snaps.z[s] ?? 0;
      this.placeRot = snaps.rot[s] ?? 0;
      this.aimRoadSnap(placeable, snapped);
    }
    if (turns !== HELD_TURN) {
      this.setHeldTurn(snaps.rot[s] ?? 0);
      this.pendingTurns = HELD_TURN;
    }
    const view: RoadSnapView = {
      state: "snapped",
      metCells: snaps.metCells[s] ?? 0,
      joinedCells: snaps.joinedCells[s] ?? 0,
      joinedRoadCells: snaps.joinedRoadCells[s] ?? 0,
      mismatchedCells: 0,
      overlappingCells: 0,
      partners: this.roadPartnersAt(surface, snapped),
    };
    this.keptRoadSnap = {
      item: placeable.id,
      cursorX,
      cursorZ,
      ghostRot: this.ghostRot,
      revision: this.search.revision(),
      placedRoads: this.placedRoads,
      pose: snapped,
      view,
    };
    return view;
  }

  private crossingSnap(
    placeable: Placeable,
    surface: RoadSurface,
    shown: PlacementHover,
    cursorX: number,
    cursorZ: number,
  ): RoadSnapView | null {
    const drawing = this.trackWorld.drawing();
    const carried = this.trackWorld.modelTrack(placeable);
    if (!drawing || !carried || carried.openEnds.length === 0) return null;
    if (shown.replacesTrack !== undefined || this.activeTrain !== null) return null;
    if (this.connectorSnap.synced(drawing, this.carriedConnectorsOf(carried)) === null) return null;
    const candidates = this.placedRoads.crossing(placeable, {
      x: cursorX,
      z: cursorZ,
      yPlates: this.restingYPlatesAt(cursorX, cursorZ),
      rot: this.ghostRot,
    });
    const connected = this.connectedOf(placeable);
    const keptTracks = shown.accepted ? shown.trackJoins : 0;
    const keptPartners =
      candidates.length > 0 ? this.crossingPartners(placeable, shown) : new Set<number>();
    for (const candidate of candidates) {
      const pose: LatticePose = {
        x: candidate.x,
        z: candidate.z,
        yPlates: candidate.yPlates,
        rot: candidate.rot,
      };
      if (candidate.trackJoins < keptTracks) continue;
      if (
        candidate.trackJoins === 0 &&
        candidate.rot !== this.ghostRot &&
        this.pendingTurns === HELD_TURN
      ) {
        continue;
      }
      if (!sameLatticePose(shown.pose, pose) || !shown.accepted) {
        if (
          !this.search.accepts(connected, pose, RESTS_ON_TABLE_Y_PLATES, this.tileChoice.overlap)
        ) {
          continue;
        }
        const shapesWait = this.heldShapesWait;
        const refused = this.heldPoseRefusal(placeable, pose) !== null;
        this.heldShapesWait = shapesWait;
        if (refused) continue;
        if (!this.keepsCrossingPartners(placeable, pose, keptPartners)) continue;
        this.hoverX = pose.x;
        this.hoverZ = pose.z;
        this.placeRot = pose.rot;
        this.aimRoadSnap(placeable, pose);
      }
      const view: RoadSnapView = {
        state: "snapped",
        metCells: candidate.roadCells,
        joinedCells: candidate.roadCells,
        joinedRoadCells: candidate.roadCells,
        mismatchedCells: 0,
        overlappingCells: 0,
        partners: this.roadPartnersAt(surface, pose),
      };
      this.keptRoadSnap = {
        item: placeable.id,
        cursorX,
        cursorZ,
        ghostRot: this.ghostRot,
        revision: this.search.revision(),
        placedRoads: this.placedRoads,
        pose,
        view,
      };
      return view;
    }
    return null;
  }

  private readonly flatSupportTops = new WeakMap<Placeable, number | null>();

  private crossingPartners(placeable: Placeable, shown: PlacementHover): Set<number> {
    const partners = new Set<number>();
    if (!shown.accepted) return partners;
    this.search.evaluate(this.connectedOf(placeable).model, shown.pose, this.snapMates);
    const report = this.snapMates;
    const checked = new Set<number>();
    for (let k = 0; k < report.count; k++) {
      const partner = report.partner[k] ?? -1;
      if (partner < 0 || report.family[k] === TRACK_FAMILY || checked.has(partner)) continue;
      checked.add(partner);
      const model = this.searchModels.get(partner);
      if (model && model.carried === null) {
        let top = this.flatSupportTops.get(model.placeable);
        if (top === undefined) {
          top = null;
          for (const column of model.placeable.cells.columnTop) {
            if (column === EMPTY_COLUMN) continue;
            if (top === null) top = column;
            else if (column !== top) {
              top = null;
              break;
            }
          }
          this.flatSupportTops.set(model.placeable, top);
        }
        if (top !== null && model.handle.yPlates + top <= shown.pose.yPlates) continue;
      }
      partners.add(partner);
    }
    return partners;
  }

  private keepsCrossingPartners(
    placeable: Placeable,
    pose: LatticePose,
    partners: ReadonlySet<number>,
  ): boolean {
    if (partners.size === 0) return true;
    this.search.evaluate(this.connectedOf(placeable).model, pose, this.snapMates);
    const remaining = new Set(partners);
    for (let k = 0; k < this.snapMates.count; k++) {
      if (this.snapMates.family[k] !== TRACK_FAMILY) {
        remaining.delete(this.snapMates.partner[k] ?? -1);
      }
    }
    return remaining.size === 0;
  }

  private acceptedRoadSnap(placeable: Placeable, shown: PlacementHover, snaps: RoadSnaps): number {
    const joints = shown.accepted ? shown.joints : NO_JOINTS_TO_KEEP;
    const carried = this.trackWorld.modelTrack(placeable);
    const partners =
      snaps.count > 0 && carried && carried.openEnds.length > 0
        ? this.crossingPartners(placeable, shown)
        : new Set<number>();
    for (let s = 0; s < snaps.count; s++) {
      if (shown.accepted && atSnap(shown.pose, snaps, s)) return s;
      if (this.roadSnapAccepted(placeable, snaps, s, joints)) {
        if (this.keepsCrossingPartners(placeable, this.tilePose, partners)) return s;
      }
    }
    return NO_ROAD_SNAP;
  }

  private snapsNear(
    surface: RoadSurface,
    cursorX: number,
    cursorZ: number,
    turns: number,
  ): RoadSnaps {
    const query = this.snapQuery;
    const revision = this.search.revision();
    const { ghostRot, turnDirection, placedRoads } = this;
    if (
      query.answers(
        surface,
        ghostRot,
        turnDirection,
        turns,
        cursorX,
        cursorZ,
        revision,
        placedRoads,
      )
    ) {
      return query.snaps;
    }
    placedRoads.snapsNear(
      surface,
      ghostRot,
      turnDirection,
      this.restingRoadHeight,
      cursorX,
      cursorZ,
      turns,
      query.snaps,
    );
    query.remember(
      surface,
      ghostRot,
      turnDirection,
      turns,
      cursorX,
      cursorZ,
      revision,
      placedRoads,
    );
    return query.snaps;
  }

  private keptSnapHolds(): KeptRoadSnap | null {
    const kept = this.keptRoadSnap;
    const placeable = this.active;
    const holds =
      kept !== null &&
      placeable !== null &&
      this.hovering &&
      this.state.snapRoads &&
      this.placementMode() === "assist" &&
      kept.item === placeable.id &&
      kept.cursorX === nearestStud(this.hitX) &&
      kept.cursorZ === nearestStud(this.hitZ) &&
      kept.ghostRot === this.ghostRot &&
      kept.revision === this.search.revision() &&
      kept.placedRoads === this.placedRoads;
    return holds ? kept : null;
  }

  private trackJoinPose(
    placeable: Placeable,
    connected: Connected,
    cursor: LatticePose,
    yPlates: number,
    kept: KeptJoints,
  ): LatticePose | null {
    const drawing = this.trackWorld.drawing();
    const carried = this.trackWorld.modelTrack(placeable);
    if (!drawing || !carried || carried.openEnds.length === 0 || drawing.endCount === 0) {
      return null;
    }
    const aim = this.carriedAim;
    aim.xLdu = cursor.x;
    aim.zLdu = cursor.z;
    aim.yPlates = yPlates;
    aim.heading = latticeFrameHeading(cursor.rot);
    aim.reachLdu = drawing.endReachLdu;
    aim.behindLdu = END_PICK_FLOOR_LDU;
    const count = this.connectorSnap.aim(drawing, this.carriedConnectorsOf(carried), aim);
    const words = this.connectorSnap.candidates();
    const spot = this.carriedSpot;
    const held = this.carriedHeldBox;
    const joined = this.carriedJoinBox;
    posedBoxInto(placeable.box, cursor.x, cursor.z, yPlates * PLATE_LDU, cursor.rot, held);
    for (let i = 0; i < count; i++) {
      if (!writeCandidateLatticePose(words, i, spot)) continue;
      posedBoxInto(placeable.box, spot.x, spot.z, spot.yPlates * PLATE_LDU, spot.rot, joined);
      if (!footprintsOverlap(joined, held)) continue;
      const trackJoins = words[i * CANDIDATE_WORDS + CANDIDATE_JOINS] ?? 0;
      if (this.trackJoinAccepted(placeable, connected, spot, trackJoins, kept)) {
        return this.carriedJoinAt(spot);
      }
    }
    return null;
  }

  private modelInsertion(
    placeable: Placeable,
    connected: Connected,
    cursor: LatticePose,
    yPlates: number,
  ): ModelInsertion | null {
    this.modelInsert = null;
    const drawing = this.trackWorld.drawing();
    const carried = this.trackWorld.modelTrack(placeable);
    if (!drawing || !carried || carried.openEnds.length === 0 || drawing.endCount === 0) {
      return null;
    }
    const insertion = drawing.modelInsertion(carried, cursor.x, cursor.z);
    if (insertion === null || insertion.replaces.size === 0) return null;
    const at = zeta16ToStuds(insertion.placement.position);
    const heading =
      ((insertion.placement.heading % HEADINGS_PER_TURN) + HEADINGS_PER_TURN) % HEADINGS_PER_TURN;
    const x = at.x * STUD_LDU;
    const z = at.z * STUD_LDU;
    const quarter = HEADINGS_PER_TURN / 4;
    if (heading % quarter !== 0 || !onStudLattice(x, z)) return null;
    const pose: LatticePose = {
      x,
      z,
      yPlates: insertion.yPlates - (carried.openEnds[0]?.yPlates ?? 0),
      rot: (4 - heading / quarter) % 4,
    };
    const replaces = [...insertion.replaces];
    const skip = this.trackSkip(this.pieceMembers(replaces), NO_MODELS);
    const block = this.trackPlacementReason(placeable, pose, NO_MODELS, skip);
    const accepted = this.trackWorld.withoutLaid(skip.moving, () =>
      this.search.accepts(connected, pose, yPlates, this.tileChoice.overlap),
    );
    if (block !== null) return { pose, replaces: replaces.length, joins: 0, refusal: block };
    if (!accepted) return null;
    this.modelInsert = { pose, replaces };
    return { pose, replaces: replaces.length, joins: insertion.joins, refusal: null };
  }

  private carriedJoinAt(spot: LatticeSpot): LatticePose {
    const kept = this.carriedJoin;
    if (
      kept &&
      kept.x === spot.x &&
      kept.z === spot.z &&
      kept.yPlates === spot.yPlates &&
      kept.rot === spot.rot
    ) {
      return kept;
    }
    const pose = { x: spot.x, z: spot.z, yPlates: spot.yPlates, rot: spot.rot };
    this.carriedJoin = pose;
    return pose;
  }

  private carriedConnectorsOf(carried: ModelTrackEnds): HeldConnectors {
    const known = this.carriedConnectors.get(carried);
    if (known) return known;
    const held = new HeldConnectors("quarter-turn", carried.openEnds);
    this.carriedConnectors.set(carried, held);
    return held;
  }

  private trackJoinAccepted(
    placeable: Placeable,
    connected: Connected,
    pose: LatticePose,
    trackJoins: number,
    kept: KeptJoints,
  ): boolean {
    if (trackJoins <= kept.trackJoins) return false;
    if (!this.search.accepts(connected, pose, RESTS_ON_TABLE_Y_PLATES, this.tileChoice.overlap)) {
      return false;
    }
    const shapesWait = this.heldShapesWait;
    const refused = this.heldPoseRefusal(placeable, pose) !== null;
    this.heldShapesWait = shapesWait;
    if (refused) return false;
    this.search.evaluate(connected.model, pose, this.snapMates);
    return this.snapMates.jointCount - trackJoins >= kept.connectorJoints;
  }

  private roadSnapAccepted(
    placeable: Placeable,
    snaps: RoadSnaps,
    s: number,
    joints: number,
  ): boolean {
    const connected = this.connectedOf(placeable);
    const pose = this.tilePose;
    pose.x = snaps.x[s] ?? 0;
    pose.z = snaps.z[s] ?? 0;
    pose.rot = snaps.rot[s] ?? 0;
    pose.yPlates = this.restingYPlatesAt(pose.x, pose.z);
    if (!this.search.accepts(connected, pose, RESTS_ON_TABLE_Y_PLATES, this.tileChoice.overlap)) {
      return false;
    }
    if (this.heldPoseRefusal(placeable, pose) !== null) return false;
    this.search.evaluate(connected.model, pose, this.snapMates);
    return this.snapMates.jointCount >= joints;
  }

  private aimRoadSnap(placeable: Placeable, pose: LatticePose): void {
    const connected = this.connectedOf(placeable);
    this.aimPick(pose.rot, HELD_TURN_ONLY, "precise");
    this.pick.x = pose.x;
    this.pick.z = pose.z;
    this.pick.yPlates = pose.yPlates;
    this.query.propose(
      { kind: "item", placeable, connected, mode: "assist" },
      { kind: "pointer", aim: this.pick },
      performance.now(),
    );
  }

  private reusedRoadProbe(surface: RoadSurface, pose: LatticePose): RoadPlacement {
    const probe = this.roadProbeScratch;
    probe.x = pose.x;
    probe.z = pose.z;
    probe.yLdu = pose.yPlates * PLATE_LDU;
    probe.rot = pose.rot;
    probe.surface = surface;
    return probe;
  }

  private roadOverlapWithout(
    placeable: Placeable,
    lifted: ReadonlySet<PlacedModel>,
    pose: LatticePose,
  ): RoadOverlap | null {
    if (!(this.state.snapRoads ? placeable.road : null)) return null;
    return this.roadOverlap(placeable, this.roadsWithout(lifted), pose);
  }

  private roadOverlap(
    placeable: Placeable,
    placedRoads: PlacedRoads,
    pose: LatticePose,
  ): RoadOverlap | null {
    const surface = this.state.snapRoads ? placeable.road : null;
    if (!surface) return null;
    const probe = this.reusedRoadProbe(surface, pose);
    const overlapping = placedRoads.overlapCells(probe);
    if (overlapping === 0) return null;
    const fit = placedRoads.fit(probe, this.roadFit);
    return {
      reason: roadOverlapReason(overlapping),
      counts: { mismatchedCells: fit.mismatchedCells, overlappingCells: overlapping },
    };
  }

  pointerMove(ndcX: number, ndcY: number): void {
    if (
      this.keptAim &&
      this.aimStillKept() &&
      (ndcX !== this.keptAimNdcX || ndcY !== this.keptAimNdcY)
    ) {
      this.keptAim = false;
    }
    const tipped = this.tippedClickHover;
    if (tipped?.deferred && this.queuedClick !== null) {
      this.pointerNdcX = ndcX;
      this.pointerNdcY = ndcY;
      tipped.hovering = true;
      return;
    }
    this.hovering = this.groundHit(ndcX, ndcY);
    this.settleOr("aim", this.aimHere);
  }

  private readonly aimHere = (): void => this.aimed();

  private showHoverWhileAiming(): void {
    const hover = this.hovering ? this.unlessLayoutWaitsFor(this.hoverViewNow) : null;
    if (hover !== this.state.hover && (hover !== null || !this.hovering)) this.update({ hover });
  }

  private readonly hoverViewNow = (): HoverView | null => this.hoverView();

  aimKeyboard(step: KeyboardStep): void {
    this.keptAim = false;
    this.hovering = this.cellHit(step.cell.x, step.cell.z);
    this.update({ keyboardCursor: step.cell });
    this.settleOr("aim", this.aimHere);
    if (this.deferredWork.has("aim")) this.showHoverWhileAiming();
    this.showGuides();
  }

  commitKeyboard(eventTimeMs: number): void {
    this.settleEdit(() => {
      const cell = this.state.keyboardCursor;
      if (cell === null) return;
      this.clickWith(
        () => this.cellHit(cell.x, cell.z),
        () => this.pickBelow(cell.x, cell.z),
        eventTimeMs,
      );
    });
  }

  releaseKeyboard(): void {
    if (this.state.keyboardCursor === null) return;
    this.update({ keyboardCursor: null });
    this.pointerLeave();
    this.showGuides();
  }

  selectNext(step: 1 | -1): void {
    if (this.state.mode !== "select" || this.gesture) return;
    const members = this.selectableInOrder();
    const count = members.length;
    if (count === 0) return;
    const current = this.selection.members.at(-1);
    const at = current ? members.findIndex((member) => sameMember(member, current)) : -1;
    const next = at < 0 ? (step > 0 ? 0 : count - 1) : (at + step + count) % count;
    const chosen = members[next];
    if (chosen) this.select([chosen]);
  }

  private selectableInOrder(): ReadonlyArray<SelectionMember> {
    const layers = this.layers.table();
    const filter = this.state.selectionFilter;
    const members: SelectionMember[] = [];
    const take = (member: SelectionMember): void => {
      const layer = this.memberLayer(member) ?? BASE_LAYER_ID;
      if (layers.isHidden(layer) || layers.isLocked(layer)) return;
      if (filterTakes(filter, member.kind, layer)) members.push(member);
    };
    for (const model of this.placed.models()) take({ kind: "model", model });
    const placements = this.boxedPlacements;
    this.trackWorld.drawing()?.placementsWithin(EVERY_BOX, placements);
    for (const placement of placements) take({ kind: "track", placement });
    const centres = new Map(
      members.map((member) => [member, boxesOf([member], this.views)[0] ?? null] as const),
    );
    return members.toSorted((a, b) => {
      const boxA = centres.get(a);
      const boxB = centres.get(b);
      if (!boxA || !boxB) return 0;
      const dz = boxA.minZ + boxA.maxZ - (boxB.minZ + boxB.maxZ);
      return dz !== 0 ? dz : boxA.minX + boxA.maxX - (boxB.minX + boxB.maxX);
    });
  }

  private cellHit(x: number, z: number): boolean {
    const drawing = this.drawingTrack();
    const planeY = drawing ? drawing.bandBottomLdu(drawing.drawingPlates) : 0;
    this.backend.projectToNdc(x, planeY, z, this.cellNdc, 0);
    this.pointerNdcX = this.cellNdc[0] ?? 0;
    this.pointerNdcY = this.cellNdc[1] ?? 0;
    this.downRay(x, z);
    this.hitX = x;
    this.hitZ = z;
    this.hoverX = nearestStud(x);
    this.hoverZ = nearestStud(z);
    drawing?.setEndReach(this.screenReachLdu(TRACK_END_PICK_PX, planeY));
    if (drawing) this.writeSnapScreen(drawing.snapScreen, x, planeY, z);
    return true;
  }

  private downRay(x: number, z: number): void {
    const ray = this.ray;
    ray[0] = x;
    ray[1] = DOWN_RAY_FROM_LDU;
    ray[2] = z;
    ray[3] = 0;
    ray[4] = -1;
    ray[5] = 0;
  }

  private cursorGuides(): ReadonlyArray<GuideSegment> {
    const cell = this.state.keyboardCursor;
    if (cell === null) return [];
    const { x, z } = cell;
    const half = CURSOR_CELL_HALF_LDU;
    const arm = CURSOR_ARM_LDU;
    const y = CUT_GUIDE_LIFT_LDU;
    return [
      { kind: "draft", ax: x - half, ay: y, az: z - half, bx: x + half, by: y, bz: z - half },
      { kind: "draft", ax: x + half, ay: y, az: z - half, bx: x + half, by: y, bz: z + half },
      { kind: "draft", ax: x + half, ay: y, az: z + half, bx: x - half, by: y, bz: z + half },
      { kind: "draft", ax: x - half, ay: y, az: z + half, bx: x - half, by: y, bz: z - half },
      { kind: "axis", ax: x - arm, ay: y, az: z, bx: x - half, by: y, bz: z },
      { kind: "axis", ax: x + half, ay: y, az: z, bx: x + arm, by: y, bz: z },
      { kind: "axis", ax: x, ay: y, az: z - arm, bx: x, by: y, bz: z - half },
      { kind: "axis", ax: x, ay: y, az: z + half, bx: x, by: y, bz: z + arm },
    ];
  }

  private aimed(): void {
    const ndcX = this.pointerNdcX;
    const ndcY = this.pointerNdcY;
    this.showHoverPick();
    if (noteToolOf(this.state.mode) !== null) {
      this.notes.hover(this.hovering ? this.notePointer(ndcX, ndcY) : null);
    }
    const kept = this.keptSnapHolds();
    if (!kept) this.keptRoadSnap = null;
    this.forgetPendingTurnsAway();
    const tables = this.tables;
    if (this.state.mode === "table" && tables && this.hovering) {
      if (tables.hoverAt(this.hitX, this.hitZ, this.handleToleranceLdu(ndcX, ndcY))) {
        this.showGuides();
      }
    }
    const trackView = this.tracks.holding() ? this.heldPieceView() : this.trackPreviewView();
    const snap = kept ? this.keepRoadSnap(kept) : this.settleGhostHere();
    if (this.gesture?.kind === "paste" && this.hovering) this.aimHeld(this.gesture);
    const state = this.state;
    const trackUnchanged =
      trackView === null ||
      (trackView.track === state.track &&
        trackView.trackNotDrawable === state.trackNotDrawable &&
        trackView.trackTools === state.trackTools &&
        trackView.trackBrushes === state.trackBrushes &&
        trackView.trackCategory === state.trackCategory);
    if (trackUnchanged && this.query.awaitsFirstPublish) {
      this.owedHoverSnap = snap;
      this.owedHoverFrames = 0;
      this.hoverOwed = true;
      this.noteLayoutWaiting();
      return;
    }
    this.hoverOwed = false;
    const hover = this.hoverView();
    const ghostRot = this.placeRot;
    if (
      trackUnchanged &&
      hover === state.hover &&
      snap === state.snap &&
      ghostRot === state.ghostRot
    ) {
      return;
    }
    this.update({ ...trackView, hover, snap, ghostRot });
  }

  private hoverOwed = false;
  private owedHoverFrames = 0;
  private owedHoverSnap: RoadSnapView | null = null;

  private showOwedHover(): void {
    if (!this.hoverOwed) return;
    this.owedHoverFrames++;
    if (this.owedHoverFrames < LATE_AIM_FRAMES) return;
    this.publishOwedHover();
    this.noteLayoutWaiting();
  }

  private publishOwedHover(): void {
    this.hoverOwed = false;
    if (!this.unlessLayoutWaits(this.showOwedHoverNow)) this.hoverOwed = true;
  }

  private settleGhostHere(): RoadSnapView | null {
    this.placeRot = this.ghostRot;
    this.placeGhost();
    if (this.fillTool?.previewing) return null;
    return this.roadFallback(this.pendingTurns) ?? this.roadReadout();
  }

  private keepRoadSnap(kept: KeptRoadSnap): RoadSnapView {
    this.hoverX = kept.pose.x;
    this.hoverZ = kept.pose.z;
    this.placeRot = kept.pose.rot;
    return kept.view;
  }

  private forgetPendingTurnsAway(): void {
    if (this.pendingTurns === HELD_TURN && !this.snapTurnTaken) return;
    const atX = nearestStud(this.hitX);
    const atZ = nearestStud(this.hitZ);
    if (atX === this.pendingTurnsAtX && atZ === this.pendingTurnsAtZ) return;
    this.snapTurnTaken = false;
    this.pendingTurns = HELD_TURN;
  }

  pointerLeave(): void {
    const tipped = this.tippedClickHover;
    if (tipped?.deferred && this.queuedClick !== null) {
      tipped.hovering = false;
      return;
    }
    this.keptAim = false;
    this.hovering = false;
    this.hoverStale = true;
    if (this.hoveredMember !== null) {
      this.hoveredMember = null;
      this.backend.setHoverBoxes([]);
      this.update({ hoverPick: null });
    }
    if (noteToolOf(this.state.mode) !== null) this.notes.hover(null);
    this.keptRoadSnap = null;
    const gesture = this.gesture;
    if (gesture?.kind !== "move" && gesture?.kind !== "paste") this.query.leave();
    this.releaseHeldJoins();
    this.update({ hover: null });
    if (this.state.mode === "table" && this.tables?.unhover()) this.showGuides();
  }

  private queueClick(queued: QueuedClick | null): void {
    if (queued === null && this.queuedClick === null) return;
    this.queuedClick = queued;
    this.update({
      queuedPlacement:
        queued === null ? null : { item: queued.item, x: queued.x, z: queued.z, rot: queued.rot },
    });
    this.noteLayoutWaiting();
  }

  private clickedPick(item: string, eventTimeMs: number, waitsOnLayout = false): QueuedClick {
    return {
      item,
      waitsOnLayout,
      x: this.pick.x,
      z: this.pick.z,
      rot: this.ghostRot,
      mode: this.placementMode(),
      ray: Float64Array.from(this.ray),
      hitX: this.hitX,
      hitZ: this.hitZ,
      reachLdu: this.assistLdu,
      eventTimeMs,
    };
  }

  private replayQueued(queued: QueuedClick): void {
    this.settleEdit(() => {
      this.replayClick(queued);
      this.settleQueuedClick();
    });
  }

  private clickQueued(): boolean {
    return this.queuedClick !== null || this.queuedGroup !== null;
  }

  private dropQueuedGroup(): void {
    if (this.queuedGroup === null) return;
    this.queuedGroup = null;
    this.releaseDeferredGroup();
    queueMicrotask(() => this.settleQueuedClick());
  }

  private settleQueuedClick(): void {
    while (!this.clickQueued()) {
      const next = this.afterQueuedClick.shift();
      if (next === undefined) return;
      next();
    }
  }

  private replayClick(queued: QueuedClick): void {
    const active = this.active;
    this.queueClick(null);
    if (
      !active ||
      active.id !== queued.item ||
      this.state.readOnly ||
      this.state.pendingItem !== null
    ) {
      const abandoned = this.tippedClickHover;
      this.tippedClickHover = null;
      if (abandoned?.deferred) {
        if (abandoned.hovering) this.pointerMove(this.pointerNdcX, this.pointerNdcY);
        else this.pointerLeave();
      }
      return;
    }
    const tracked = this.tippedClickHover;
    const pointer = {
      hovering: tracked?.deferred ? tracked.hovering : this.hovering,
      ndcX: this.pointerNdcX,
      ndcY: this.pointerNdcY,
    };
    const ghostRot = this.ghostRot;
    this.ray.set(queued.ray);
    this.hitX = queued.hitX;
    this.hitZ = queued.hitZ;
    this.hoverX = nearestStud(queued.hitX);
    this.hoverZ = nearestStud(queued.hitZ);
    this.ghostRot = queued.rot;
    this.replayReachLdu = queued.reachLdu;
    this.replayMode = queued.mode;
    this.hovering = true;
    try {
      this.clickHeld(active, queued.eventTimeMs);
    } catch (error) {
      if (isLayoutPending(error)) {
        queued.item = this.active?.id ?? this.state.pendingItem ?? queued.item;
      }
      throw error;
    } finally {
      this.replayReachLdu = null;
      this.replayMode = null;
      this.ghostRot = ghostRot;
    }
    const remaining = this.queuedClick;
    const tipped = this.tippedClickHover;
    if (tipped !== null && remaining !== null && (remaining.waitsOnLayout || tipped.deferred)) {
      tipped.hovering = pointer.hovering;
      tipped.deferred = true;
      return;
    }
    this.tippedClickHover = null;
    if (pointer.hovering) this.pointerMove(pointer.ndcX, pointer.ndcY);
    else this.pointerLeave();
  }

  private clickHeld(active: Placeable, eventTimeMs: number): void {
    const kept = this.keptSnapHolds();
    if (kept) {
      this.keepRoadSnap(kept);
    } else {
      this.keptRoadSnap = null;
      this.placeRot = this.ghostRot;
      this.placeGhost();
      if (this.active !== active) {
        const next = this.active;
        if (next !== null) this.clickHeld(next, eventTimeMs);
        else if (this.state.pendingItem !== null)
          this.queueClick(this.clickedPick(this.state.pendingItem, eventTimeMs));
        return;
      }
      if (this.frameCopyBuilding) {
        this.queueClick(this.clickedPick(active.id, eventTimeMs));
        return;
      }
    }
    this.query.commit();
    if (!kept && this.roadFallback(this.pendingTurns)) this.query.commit();
    if (this.query.awaitsPublish) {
      if (this.tippedFrom.has(this.frameVariants.sourceOf(active.id))) this.trackTippedClick();
      this.queueClick(this.clickedPick(active.id, eventTimeMs, true));
      this.layoutWaits = true;
      return;
    }
    if (
      this.active === active &&
      this.tippedFrom.has(this.frameVariants.sourceOf(active.id)) &&
      this.query.placement?.accepted === false &&
      this.query.searching &&
      !this.query.waitsOnShapes
    ) {
      this.query.commitWithTurns();
      if (this.query.searching) {
        this.trackTippedClick();
        this.queueClick({
          ...this.clickedPick(active.id, eventTimeMs, true),
          waitsOnTurns: true,
        });
        return;
      }
    }
    const at = { x: this.hoverX, z: this.hoverZ, rot: this.placeRot };
    const aim = this.trainAim;
    if (aim && aim.kind !== "off") {
      if (aim.kind === "refused") {
        const cause = explained(aim.reason.replace(HELD_LEAD, HELD_LEAD_AFTER_COLON));
        this.refuse({ ...refusedAt(active.id, at, aim.reason), cause }, null, placeAction(active));
        return;
      }
      if (aim.kind === "waiting") {
        this.queueClick(this.clickedPick(active.id, eventTimeMs));
        return;
      }
      if (aim.kind === "couple") {
        this.couple(aim, { refId: this.activeRefId, colorId: active.worldColor }, eventTimeMs);
        return;
      }
      this.show(
        this.history.placeConsist({
          refId: this.activeRefId,
          colorId: active.worldColor,
          leadReversed: false,
          anchor: aim.seat.anchor,
          coupled: [],
        }),
        eventTimeMs,
      );
      return;
    }
    if (this.activeTrain !== null) {
      const cause =
        this.layers.activeLayerReason() ??
        (this.queried !== null ? null : this.query.reason) ??
        this.awayFromRails();
      this.refuse(this.refusedFor(active.id, at, cause), null, placeAction(active));
      this.update({ hover: this.hoverView() });
      return;
    }
    const placement = this.query.placement;
    if (!placement) return;
    const { pose } = placement;
    if (this.query.waitsOnShapes) {
      this.queueClick(this.clickedPick(active.id, eventTimeMs));
      return;
    }
    const layerReason = this.layers.activeLayerReason();
    if (layerReason !== null) {
      this.refuse(this.refusedFor(active.id, pose, layerReason), null, placeAction(active));
      this.update({ hover: this.hoverView() });
      return;
    }
    const lifted = placement.accepted ? this.liftedFor(active, placement) : null;
    if (!lifted) {
      if (
        !placement.accepted &&
        this.active === active &&
        this.tippedFrom.has(this.frameVariants.sourceOf(active.id))
      ) {
        if (
          this.standsBackUpWhereItsTipMisfits() &&
          this.continueTippedClick(active, eventTimeMs)
        ) {
          return;
        }
      }
      const counts = this.roadOverlap(active, this.placedRoads, pose)?.counts ?? NO_ROAD_CELLS;
      const cause = this.query.reason;
      this.refuse(
        cause
          ? this.refusedFor(active.id, pose, cause, counts)
          : refusedAt(active.id, pose, "", counts),
        null,
        placeAction(active),
      );
      this.update({ hover: this.hoverView() });
      return;
    }
    const pins = this.pinOffers(active, this.connectedOf(active), pose);
    if (pins.waiting) {
      this.queueClick(this.clickedPick(active.id, eventTimeMs));
      return;
    }
    this.dropping = true;
    try {
      this.placeAt(active, pose, lifted, eventTimeMs, pins.seated);
    } finally {
      this.dropping = false;
    }
  }

  private continueTippedClick(previous: Placeable, eventTimeMs: number): boolean {
    const pending = this.state.pendingItem;
    const current = pending ?? this.active?.id;
    if (current === undefined || current === previous.id) return false;
    if (!this.continuesTippedModel(previous.id, current)) return false;
    this.trackTippedClick();
    if (pending !== null) this.queueClick(this.clickedPick(pending, eventTimeMs));
    else if (this.active) this.clickHeld(this.active, eventTimeMs);
    return true;
  }

  private startPins(): void {
    if (this.pinsStarted) return;
    this.pinsStarted = true;
    this.watchPinsStart();
  }

  private watchPinsStart(): void {
    this.holePins.start().then(
      (ready) => {
        this.catalogRecovered("pins");
        if (ready) this.search.bridgesChanged();
        this.replayOrRehover();
      },
      (error: unknown) => {
        this.pinsStarted = false;
        this.catalogFailed("pins", errorText(error));
        this.replayOrRehover();
      },
    );
  }

  private replayOrRehover(): void {
    const queued = this.queuedClick;
    const drop = this.pinDrop;
    if (drop !== null) drop();
    else if (queued && this.active && queued.item === this.active.id) this.replayQueued(queued);
    else {
      this.rehover();
      this.reaimHeld();
    }
  }

  private pinOffers(
    placeable: Placeable | null,
    connected: Connected,
    pose: LatticePose,
  ): PinOffers {
    if (!placeable) return NO_PIN_OFFERS;
    if (this.holePins.startingFor(connected.technic)) return PINS_STARTING;
    const worldRevision = this.search.revision() - this.pinGateBumps;
    const memo = this.pinOfferMemo;
    if (
      memo.placeable === placeable &&
      memo.x === pose.x &&
      memo.z === pose.z &&
      memo.yPlates === pose.yPlates &&
      memo.rot === pose.rot &&
      memo.revision === worldRevision &&
      memo.offers !== null
    ) {
      return memo.offers;
    }
    const key = `${placeable.id} ${pose.x} ${pose.z} ${pose.yPlates} ${pose.rot} ${worldRevision}`;
    const known = this.pinOffersMemo.get(key);
    if (known) {
      memo.placeable = placeable;
      memo.x = pose.x;
      memo.z = pose.z;
      memo.yPlates = pose.yPlates;
      memo.rot = pose.rot;
      memo.revision = worldRevision;
      memo.offers = known;
      return known;
    }
    const pairs = this.holePins.pairs(connected.model, pose);
    const before = this.search.revision();
    const offers =
      pairs.length === 0
        ? NO_PIN_OFFERS
        : this.gatedPins(placeable, [{ placeable, pose }], pairs, null);
    this.pinGateBumps += this.search.revision() - before;
    memo.placeable = placeable;
    memo.x = pose.x;
    memo.z = pose.z;
    memo.yPlates = pose.yPlates;
    memo.rot = pose.rot;
    memo.revision = this.search.revision() - this.pinGateBumps;
    memo.offers = offers;
    if (offers.pending.length > 0) {
      this.awaitPins(offers.pending);
      return offers;
    }
    if (this.pinOffersMemo.size >= PIN_OFFERS_REMEMBERED) {
      const oldest = this.pinOffersMemo.keys().next().value;
      if (oldest !== undefined) this.pinOffersMemo.delete(oldest);
    }
    this.pinOffersMemo.set(key, offers);
    return offers;
  }

  private carryGroup(held: FramedGroup | null): void {
    const frame = held?.frameModel === null ? undefined : held?.models[held.frameModel];
    if (!held || !frame || !this.heldTablesLoaded(held)) {
      this.holePins.uncarry();
      this.search.uncarry();
      return;
    }
    let kept = this.carriedGroup;
    if (kept === null || kept.models !== held.models || kept.frame !== frame) {
      const models = held.models.filter((member) => member !== frame);
      kept = {
        models: held.models,
        frame,
        anchor: { model: this.connectedOf(frame.placeable).model, pose: frame.pose },
        members: models.map((member) => ({
          model: this.connectedOf(member.placeable).model,
          pose: member.pose,
        })),
      };
      this.carriedGroup = kept;
    }
    this.holePins.carry(kept.anchor, kept.members);
    this.search.carry(kept.anchor, kept.members);
  }

  private failedTablesGroup(
    held: HeldGroup,
    cursor: { readonly dx: number; readonly dz: number },
  ): GroupPlacement | null {
    if (this.failedTables !== held.models) return null;
    const targets = this.shiftedTargets(held, cursor);
    const index = held.frameModel ?? 0;
    const member = held.models[index];
    const pose = targets.modelPoses[index];
    if (!member || !pose) return null;
    const refusal = refusedAt(member.placeable.id, pose, this.failedTablesReason);
    return { ...targets, refusal, waits: false };
  }

  private heldTablesLoaded(held: GroupEdit): boolean {
    for (const member of held.models) {
      if (!this.connectorTables.loaded(member.placeable)) return false;
    }
    return true;
  }

  private groupPinsStarting(held: GroupEdit, placement: GroupTargets): PinOffers {
    const reach = STUD_LDU;
    const carried = held.models.map((member, index) => {
      const { x, z, yPlates, rot } = placement.modelPoses[index] ?? member.pose;
      const box = posedBox(member.placeable.box, x, z, yPlates * PLATE_LDU, rot);
      return {
        ...box,
        minX: box.minX - reach,
        maxX: box.maxX + reach,
        minZ: box.minZ - reach,
        maxZ: box.maxZ + reach,
      };
    });
    const partners = this.placed
      .models()
      .filter(
        (model) => !held.exempt.has(model) && carried.some((near) => plansTouch(model.box, near)),
      )
      .map(modelView);
    return {
      ...PINS_STARTING,
      counts: [{ pin: null, holes: 0, partners, waiting: true }],
    };
  }

  private async refusedHeldTables(
    missing: ReadonlyArray<Placeable>,
    loaded: ReadonlyArray<PlaceableConnectorTables>,
  ): Promise<string | null> {
    const refusals = await Promise.all(
      missing.map((placeable, index) =>
        (loaded[index]?.withoutRecords.length ?? 0) === 0
          ? null
          : this.catalog.refusedConnectorRead(placeable),
      ),
    );
    return refusals.find((refusal) => refusal !== null) ?? null;
  }

  private awaitHeldTables(held: GroupEdit): void {
    if (this.awaitedTables === held.models) return;
    this.awaitedTables = held.models;
    this.catalogRecovered("held-parts");
    const missing = held.models
      .map((member) => member.placeable)
      .filter((placeable) => !this.connectorTables.loaded(placeable));
    Promise.all(missing.map((placeable) => this.connectorTables.load(placeable)))
      .then((loaded) => this.refusedHeldTables(missing, loaded))
      .then(
        (refused) => {
          this.awaitedTables = null;
          if (refused !== null) {
            this.failedTables = held.models;
            this.failedTablesReason = refused;
            this.catalogFailed("held-parts", refused);
          } else this.search.bridgesChanged();
          this.replayShapesWaits();
          this.replayOrRehover();
        },
        (error: unknown) => {
          this.awaitedTables = null;
          this.failedTables = held.models;
          this.failedTablesReason = errorText(error);
          this.catalogFailed("held-parts", this.failedTablesReason);
          this.replayShapesWaits();
          this.replayOrRehover();
        },
      );
  }

  private groupPinOffers(
    held: FramedGroup,
    placement: GroupTargets & Pick<GroupPlacement, "lifts">,
  ): PinOffers {
    const frame = held.frameModel === null ? undefined : held.models[held.frameModel];
    const target = held.frameModel === null ? undefined : placement.modelPoses[held.frameModel];
    if (!frame || !target || held.landing !== null) return NO_PIN_OFFERS;
    if (!this.heldTablesLoaded(held)) {
      if (this.failedTables === held.models) return NO_PIN_OFFERS;
      this.awaitHeldTables(held);
      return this.groupPinsStarting(held, placement);
    }
    if (
      held.models.some((member) =>
        this.holePins.startingFor(this.connectedOf(member.placeable).technic),
      )
    ) {
      return this.groupPinsStarting(held, placement);
    }
    const poses = [
      ...placement.modelPoses.map(({ x, z, yPlates, rot }) => `${x},${z},${yPlates},${rot}`),
      ...(placement.lifts ?? []).map((model) => `lift ${model.id}`),
    ].join(" ");
    const worldRevision = this.search.revision() - this.pinGateBumps;
    const known = this.groupPinMemo;
    if (
      known !== null &&
      known.models === held.models &&
      known.poses === poses &&
      known.revision === worldRevision
    ) {
      return known.offers;
    }
    const pose = { x: target.x, z: target.z, yPlates: target.yPlates, rot: target.rot };
    const connected = this.connectedOf(frame.placeable);
    const { lifts } = placement;
    const exempt =
      lifts && lifts.length > 0
        ? this.liftedSearchIds(held.exempt, lifts)
        : this.heldSearchIds(held.exempt);
    const pairs = this.search.withdrawn(exempt, () => {
      this.carryGroup(held);
      try {
        return this.holePins.pairs(connected.model, pose);
      } finally {
        this.carryGroup(null);
      }
    });
    const before = this.search.revision();
    const offers =
      pairs.length === 0
        ? NO_PIN_OFFERS
        : this.search.withdrawn(exempt, () =>
            this.gatedPins(
              frame.placeable,
              held.models.map((member, index) => ({
                placeable: member.placeable,
                pose: placement.modelPoses[index] ?? member.pose,
              })),
              pairs,
              held,
            ),
          );
    this.pinGateBumps += this.search.revision() - before;
    if (offers.pending.length === 0) {
      this.groupPinMemo = { models: held.models, poses, revision: worldRevision, offers };
    } else {
      this.awaitPins(offers.pending);
    }
    return offers;
  }

  private dropPins(held: FramedGroup, placement: GroupPlacement): PinOffers {
    return placement.refusal === null && !placement.waits
      ? this.groupPinOffers(held, placement)
      : NO_PIN_OFFERS;
  }

  private pinProbes(count: number): number {
    if (count > this.pinProbeCount) {
      this.pinProbeFirst = this.nextSearchId;
      this.nextSearchId += count;
      this.pinProbeCount = count;
    }
    return this.pinProbeFirst;
  }

  private gatedPins(
    placeable: Placeable,
    members: ReadonlyArray<PinHolder>,
    pairs: ReadonlyArray<HolePair>,
    edit: GroupEdit | null,
  ): PinOffers {
    const byPin = new Map<string | null, PinPartnerCount>();
    const waitingTally: PinPartnerCount = { holes: 0, partners: new Map() };
    const seated: PlacementPose[] = [];
    const pending: PinPlacement[] = [];
    const held = this.pinProbes(members.length);
    members.forEach((member, index) =>
      this.search.add(held + index, this.connectedOf(member.placeable), member.pose, true),
    );
    try {
      for (const pair of pairs) {
        let chosen: { readonly title: string; readonly seat: PlacementPose } | null = null;
        let waiting = false;
        for (const choice of pair.choices) {
          const placement = this.holePins.placement(choice);
          const ref = this.holePins.ref(placement);
          if (ref.kind === "pending") {
            pending.push(placement);
            waiting = true;
            break;
          }
          if (ref.kind === "refused") continue;
          const seat = this.checkedPin(ref.refId, placement, edit);
          if (seat !== null) {
            chosen = { title: choice.pin.title, seat };
            break;
          }
        }
        const partner = this.placedViewOf(pair.partner);
        if (waiting) {
          waitingTally.holes++;
          if (partner) waitingTally.partners.set(pair.partner, partner);
          continue;
        }
        if (chosen) seated.push(chosen.seat);
        const tally = byPin.get(chosen?.title ?? null) ?? { holes: 0, partners: new Map() };
        tally.holes++;
        if (partner) tally.partners.set(pair.partner, partner);
        byPin.set(chosen?.title ?? null, tally);
      }
    } finally {
      members.forEach((_, index) => this.search.remove(held + index));
    }
    const counts: HoverBridgeCount[] = [...byPin].map(([pin, { holes, partners }]) => ({
      pin,
      holes,
      partners: [...partners.values()],
      waiting: false,
    }));
    if (waitingTally.holes > 0) {
      counts.push({
        pin: null,
        holes: waitingTally.holes,
        partners: [...waitingTally.partners.values()],
        waiting: true,
      });
    }
    return { counts, seated, pending, waiting: pending.length > 0 };
  }

  private checkedPin(
    refId: number,
    placement: PinPlacement,
    edit: GroupEdit | null,
  ): PlacementPose | null {
    const pinPlaceable = this.placeableAt(refId);
    const seat = pinSeat(pinPlaceable, placement.origin);
    if (seat === null) return null;
    const placed = { refId, colorId: pinPlaceable.worldColor, ...seat };
    const layered = this.asNewPlacement(placed);
    const check: ModelCheck = {
      models: [{ model: null, placeable: pinPlaceable, pose: layered, component: 0 }],
      exempt: edit?.exempt ?? NO_MODELS,
      placedRoads: edit?.placedRoads ?? this.placedRoads,
      trackSkip: edit?.trackSkip ?? NO_TRACK_SKIP,
      riding: edit?.riding ?? NO_RIDING_TRAINS,
    };
    return this.modelRefusal(check, [layered]) === null ? placed : null;
  }

  private awaitPins(pins: ReadonlyArray<PinPlacement>): void {
    const unawaited = pins.filter((pin) => !this.awaitedPins.has(pin.key));
    if (unawaited.length === 0) return;
    for (const pin of unawaited) this.awaitedPins.add(pin.key);
    this.holePins
      .prepare(unawaited, (item) => this.studsLanding.get(item) ?? Promise.resolve())
      .then(
        () => {
          this.catalogRecovered("pins");
          this.pinsSettled(unawaited);
        },
        (error: unknown) => {
          this.catalogFailed("pins", errorText(error));
          this.pinsSettled(unawaited);
        },
      );
  }

  private pinsSettled(pins: ReadonlyArray<PinPlacement>): void {
    for (const pin of pins) this.awaitedPins.delete(pin.key);
    this.pinOffersMemo.clear();
    this.pinOfferMemo.offers = null;
    this.groupPinMemo = null;
    this.query.bridgesSettled();
    this.replayOrRehover();
  }

  private reaimHeld(): void {
    const gesture = this.gesture;
    if (gesture?.kind !== "move" && gesture?.kind !== "paste") return;
    this.keptHeldAim.models = null;
    this.query.bridgesSettled();
    this.aimHeld(gesture);
  }

  private pinGroup(label: string): GroupTableChange | null {
    const created = this.groupTable.created([], () => label.slice(0, LABEL_MAX_LENGTH));
    if (!created.ok) return null;
    const { table, id } = created.value;
    return { action: "group", groups: [id], before: this.groupTable, after: table };
  }

  click(ndcX: number, ndcY: number, eventTimeMs: number): void {
    if (
      this.keptAim &&
      this.aimStillKept() &&
      (ndcX !== this.keptAimNdcX || ndcY !== this.keptAimNdcY)
    ) {
      this.keptAim = false;
    }
    const args = this.clickArgs;
    args.ndcX = ndcX;
    args.ndcY = ndcY;
    args.eventTimeMs = eventTimeMs;
    if (this.editing > 0) this.clickNow();
    else if (this.queuedEdits.length > 0 || !this.editSettled(this.clickNow)) {
      this.queuedEdits.push(() => this.clickAt(ndcX, ndcY, eventTimeMs));
      this.noteLayoutWaiting();
    }
  }

  private readonly clickArgs = { ndcX: 0, ndcY: 0, eventTimeMs: 0 };

  private readonly clickNow = (): void => {
    const { ndcX, ndcY, eventTimeMs } = this.clickArgs;
    this.clickAt(ndcX, ndcY, eventTimeMs);
  };

  private clickAt(ndcX: number, ndcY: number, eventTimeMs: number): void {
    const gesture = this.gesture;
    const shown = this.shownEdits;
    try {
      this.clickWith(
        () => this.groundHit(ndcX, ndcY),
        () => this.pickAt(ndcX, ndcY, true),
        eventTimeMs,
      );
    } catch (error) {
      this.keepGestureForRetry(error, gesture, shown);
      throw error;
    }
  }

  private keepGestureForRetry(
    error: unknown,
    gesture: BoxDrag | HeldGroup | HeldTrain | null,
    shown: number,
  ): void {
    if (isLayoutPending(error) && this.gesture === null && this.shownEdits === shown) {
      this.gesture = gesture;
    }
  }

  private clickTrack(eventTimeMs: number): void {
    const place = (): void => {
      this.showHeldPieceNow();
      this.placeHeldPiece(eventTimeMs);
    };
    const shown = this.shownEdits;
    if (this.unlessLayoutWaits(place) || this.shownEdits !== shown) return;
    const next = this.activeEdit !== null && this.queuedEdits[0] === this.activeEdit ? 1 : 0;
    this.queuedEdits.splice(next, 0, place);
    this.noteLayoutWaiting();
  }

  private clickActive(active: Placeable, eventTimeMs: number): void {
    this.tippedClickHover = null;
    const args = this.clickHeldArgs;
    args.active = active;
    args.eventTimeMs = eventTimeMs;
    const settled = this.queuedEdits.length === 0 && this.editSettled(this.clickHeldNow);
    args.active = null;
    if (settled) return;
    const held = this.active?.id ?? this.state.pendingItem ?? active.id;
    const pick = this.clickedPick(held, eventTimeMs);
    this.queuedEdits.push(() => this.replayClick(pick));
    this.noteLayoutWaiting();
  }

  private readonly clickHeldArgs: { active: Placeable | null; eventTimeMs: number } = {
    active: null,
    eventTimeMs: 0,
  };

  private readonly clickHeldNow = (): void => {
    const { active, eventTimeMs } = this.clickHeldArgs;
    if (active) this.clickHeld(active, eventTimeMs);
  };

  private clickWhenPinsLoad(
    hit: () => boolean,
    pick: () => SelectionMember | null,
    eventTimeMs: number,
  ): () => void {
    return () => this.clickWith(hit, pick, eventTimeMs);
  }

  private clickWith(
    hit: () => boolean,
    pick: () => SelectionMember | null,
    eventTimeMs: number,
  ): void {
    this.dismissFailedPick();
    const mode = this.state.mode;
    if (mode === "measure" || mode === "table" || noteToolOf(mode) !== null) {
      return;
    }
    if (this.clickQueued()) {
      if (hit()) this.clickAfterQueued(pick, eventTimeMs);
      return;
    }
    if (this.state.mode === "track") {
      if (!this.tracks.holding() || this.state.readOnly || !hit()) return;
      this.hovering = true;
      this.clickTrack(eventTimeMs);
      return;
    }
    const pendingItem = this.state.pendingItem;
    if (pendingItem !== null) {
      if (this.state.readOnly || !hit()) return;
      this.aimPick(this.ghostRot, HELD_TURN_ONLY, this.placementMode());
      this.queueClick(this.clickedPick(pendingItem, eventTimeMs));
      return;
    }
    const active = this.active;
    if (active && !this.state.readOnly) {
      if (!hit()) return;
      this.hovering = true;
      this.clickActive(active, eventTimeMs);
      return;
    }
    const gesture = this.gesture;
    if (gesture?.kind === "paste") {
      if (this.state.readOnly || !hit()) return;
      this.hovering = true;
      const refused = gesture.kitName === null ? PASTE_REFUSED : KIT_REFUSED;
      const aimed = this.aimHeld(gesture);
      const placement = this.settledGroup(gesture, aimed) ?? aimed;
      if (placement.refusal && !placement.waits) {
        this.refuse(
          placement.refusal,
          `${refused} ${placement.refusal.reason}`,
          groupAction("place", gesture.kitName),
        );
        return;
      }
      const pins = this.dropPins(gesture, placement);
      if (pins.waiting) {
        this.pinDrop = this.clickWhenPinsLoad(hit, pick, eventTimeMs);
        return;
      }
      this.pinDrop = null;
      this.endGesture();
      this.commitGroup(
        "place",
        gesture,
        placement,
        eventTimeMs,
        refused,
        null,
        gesture.kitName,
        droppedLeftOut(gesture, placement),
        gesture.frameModel,
      );
      return;
    }
    const picked = pick();
    const refusal = picked ? this.selectionRefusal(picked) : null;
    if (refusal !== null) {
      this.select([]);
      this.update({ selectionRefusal: refusal });
      return;
    }
    if (!this.selectionClickOwed) this.selectionClickBefore = this.selection.child;
    this.selectionClickOwed = true;
    this.select(picked ? [this.clickedInAssembly(picked)] : []);
    this.selectionClickOwed = false;
  }

  private selectionClickOwed = false;
  private selectionClickBefore: SelectionMember | null = null;

  private clickedInAssembly(picked: SelectionMember): SelectionMember {
    if (picked.kind !== "model" || picked.model.handle.group !== null) return picked;
    const { model } = picked;
    const before = this.selectionClickBefore;
    const current = before?.kind === "child" ? before : null;
    if (current?.model !== model) {
      return this.modelChosenAlone(model) ? this.pieceUnderRay(model) : picked;
    }
    const assembly = this.catalog.assembly(model.placeable);
    const part = model.rayHitPart(this.ray, this.levelHold());
    const parent = assembly.parentOf(current.node);
    if (part !== NO_PART_HIT && assembly.holds(current.node, part)) {
      return parent === ASSEMBLY_ROOT ? picked : { kind: "child", model, node: parent };
    }
    return this.pieceUnderRay(model, parent);
  }

  private modelChosenAlone(model: PlacedModel): boolean {
    const [only, second] = this.selection.members;
    return !second && only?.kind === "model" && only.model === model;
  }

  private pieceUnderRay(model: PlacedModel, within = ASSEMBLY_ROOT): SelectionMember {
    const whole: SelectionMember = { kind: "model", model };
    const part = model.rayHitPart(this.ray, this.levelHold());
    if (part === NO_PART_HIT) return whole;
    const assembly = this.catalog.assembly(model.placeable);
    const near = assembly.childHolding(within, part);
    const node = near === NO_NODE ? assembly.childHolding(ASSEMBLY_ROOT, part) : near;
    return node === NO_NODE ? whole : { kind: "child", model, node };
  }

  selectPiece(ndcX: number, ndcY: number): void {
    if (this.state.mode !== "select" || this.gesture) return;
    const picked = this.pickAt(ndcX, ndcY);
    if (picked?.kind !== "model" || this.selectionRefusal(picked) !== null) return;
    if (picked.model.handle.group === null) this.select([this.pieceUnderRay(picked.model)]);
  }

  selectInAssembly(node: number): void {
    const [only, second] = this.selection.members;
    if (second || (only?.kind !== "model" && only?.kind !== "child")) return;
    const { model } = only;
    const assembly = this.catalog.assembly(model.placeable);
    if (!Number.isInteger(node) || node < 0 || node >= assembly.size) return;
    this.select([
      node === ASSEMBLY_ROOT ? { kind: "model", model } : { kind: "child", model, node },
    ]);
  }

  private modelView(model: PlacedModel): ModelSelectionView {
    const { handle, placeable } = model;
    const assembly = this.catalog.assembly(placeable);
    const label = handle.name ?? placeable.label;
    return {
      kind: "model",
      item: placeable.id,
      label,
      yPlates: handle.yPlates,
      rot: handle.rot,
      box: model.box,
      assembly:
        assembly.children(ASSEMBLY_ROOT).length === 0
          ? null
          : assemblyView(assembly, ASSEMBLY_ROOT, label),
    };
  }

  private childView(model: PlacedModel, node: number): ChildSelectionView {
    const { handle, placeable } = model;
    const assembly = this.catalog.assembly(placeable);
    const of = handle.name ?? placeable.label;
    return {
      kind: "child",
      item: placeable.id,
      label: assemblyLabel(assembly, node, of),
      of,
      yPlates: handle.yPlates,
      box: assemblyBox(assembly, node, model.worldPartBoxes()),
      assembly: assemblyView(assembly, node, of),
    };
  }

  private insideViewRequest = 0;

  async lookInsideSelected(): Promise<void> {
    if (this.state.insideView === "loading") return;
    const chosen: UpperPartsModel[] = [];
    const seen = new Set<PlacedModel>();
    for (const member of this.selection.members) {
      if (member.kind !== "model" && member.kind !== "child") continue;
      const { model } = member;
      if (seen.has(model) || !model.handle.live) continue;
      seen.add(model);
      chosen.push({ model, assembly: this.catalog.assembly(model.placeable) });
    }
    if (chosen.length === 0) return;
    const request = ++this.insideViewRequest;
    const world = this.world;
    this.update({ insideView: "loading", insideViewMessage: null });
    try {
      const output = await this.layoutLink.upperParts(upperPartsInput(chosen));
      if (request !== this.insideViewRequest || world !== this.world) return;
      if (output === null) throw new Error("the layout worker returned no upper pieces");
      let offset = 0;
      let changed = false;
      for (const { model } of chosen) {
        const count = model.placeable.parts.count;
        const current = this.placed.models().find((placed) => placed.placement === model.placement);
        if (
          current &&
          current.placeable.id === model.placeable.id &&
          current.placeable.parts.count === count
        ) {
          const hidden = new Uint8Array(count);
          let any = false;
          for (let i = 0; i < count; i++) {
            if (output[offset + i] === 1) {
              hidden[i] = 1;
              any = true;
            }
          }
          if (any) {
            this.requestMeshes(current.placeable);
            this.placed.hideUpperParts(current, hidden);
            changed = true;
          }
        }
        offset += count;
      }
      this.hoverStale = true;
      this.showHoverPick();
      const selected = this.selection.members;
      if (selected.some((member) => member.kind === "child")) {
        const models = new Set(chosen.map(({ model }) => model.placement));
        this.select(
          selected.map((member) =>
            member.kind === "child" && models.has(member.model.placement)
              ? {
                  kind: "model" as const,
                  model:
                    this.placed
                      .models()
                      .find((placed) => placed.placement === member.model.placement) ??
                    member.model,
                }
              : member,
          ),
        );
      } else {
        this.showSelection();
      }
      this.update({
        insideView: this.placed.upperPartsHidden() > 0 ? "on" : "off",
        insideViewMessage: changed ? null : "This selection has no upper pieces to hide.",
      });
    } catch {
      if (request !== this.insideViewRequest || world !== this.world) return;
      this.update({
        insideView: this.placed.upperPartsHidden() > 0 ? "on" : "off",
        insideViewMessage: "Couldn't hide the upper pieces. Try again.",
      });
    }
  }

  showUpperParts(): void {
    this.insideViewRequest++;
    this.placed.showUpperParts();
    this.hoverStale = true;
    this.showHoverPick();
    this.showSelection();
    this.update({ insideView: "off", insideViewMessage: null });
  }

  takeOutSelected(eventTimeMs: number): Promise<boolean> {
    return this.pieceOut("take-out", eventTimeMs);
  }

  private async pieceOut(action: PieceAction, eventTimeMs: number): Promise<boolean> {
    const child = this.selection.child;
    if (!child || this.state.readOnly || this.gesture || this.state.takingOut !== null)
      return false;
    const { world } = this;
    const { node } = child;
    let { model } = child;
    const { label, of } = this.childView(model, node);
    const doing = action === "delete" ? "Deleting" : "Taking out";
    this.update({ takingOut: `${doing} ${label}…`, selectionRefusal: null });
    try {
      const cut = await this.piecesOut(model, node, action).catch(errorText);
      if (this.world !== world) return false;
      const held = model;
      model = this.placed.models().find((placed) => placed.id === held.id) ?? held;
      if (!model.handle.live || this.dragging(model)) {
        this.update({
          selectionRefusal: `${of} changed while ${label} was coming out. Try again.`,
        });
        return false;
      }
      const out = this.uneditable(model) ?? cut;
      if (typeof out === "string") {
        this.update({ selectionRefusal: `${label} stays in ${of}: ${out.replace(/\.$/u, "")}.` });
        return false;
      }
      const base = poseInFile(poseOf(model), out.offset);
      const { name: _name, ...unnamed } = base;
      const added = [out.rest, out.piece].flatMap((piece) => {
        if (!piece) return [];
        const from = piece === out.piece && out.rest ? unnamed : base;
        return [{ placeable: piece.placeable, pose: { ...from, refId: piece.refId } }];
      });
      for (const { placeable } of added) {
        await this.readyToPlace(placeable);
        this.requestMeshes(placeable);
        this.requestFarModel(placeable);
      }
      let committed = false;
      await this.whenLayoutAnswers(() => {
        if (!model.handle.live) {
          this.update({
            selectionRefusal: `${of} changed while ${label} was coming out. Try again.`,
          });
          return;
        }
        const block = this.groupBlock([model], NO_PIECES, action, {
          placed: added,
          subject: `${label} (${of})`,
        });
        if (block) {
          const refused = action === "delete" ? DELETE_REFUSED : TAKE_OUT_REFUSED;
          this.refuse(block, `${refused} ${block.reason}`, action === "delete" ? DELETE : TAKE_OUT);
          return;
        }
        const requests: PlacementRequest[] = [
          { placement: model.placement, to: null },
          ...added.map(({ pose }) => ({ placement: null, to: pose })),
        ];
        const kind = action === "delete" ? "remove" : "take-out";
        committed = true;
        const view = this.show(
          this.history.commit(kind, requests),
          eventTimeMs,
          undefined,
          undefined,
          { changes: [], reasons: [], object: `${label} from ${of}` },
        );
        const taken = view.added.find((placed) => placed.handle.refId === out.piece?.refId);
        if (model.viewHidden && out.rest) {
          const rest = view.added.find((placed) => placed.handle.refId === out.rest?.refId);
          if (rest) {
            this.placed.carryUpperParts(model, rest);
            if (this.placed.upperPartsHidden() > 0) this.update({ insideView: "on" });
          }
        }
        this.select(taken ? [{ kind: "model", model: taken }] : []);
      });
      return committed;
    } finally {
      this.update({ takingOut: null });
    }
  }

  private dragging(model: PlacedModel): boolean {
    return this.gesture?.kind === "move" && this.gesture.exempt.has(model);
  }

  private uneditable(model: PlacedModel): string | null {
    const readOnly = this.refusedWhy();
    return readOnly === null
      ? this.lockedSelectionRefusal({ kind: "model", model })
      : reasonText(reasonFor(readOnly));
  }

  private async piecesOut(
    model: PlacedModel,
    node: number,
    action: PieceAction,
  ): Promise<PiecesOut | string> {
    if (pieceSpecOf(model.placeable.id).seat === "own") {
      return "it stands on its own seat, so its pieces only come out of a set placed whole";
    }
    const { world } = this;
    const token = this.catalog.assembly(model.placeable).tokenOf(node);
    const placeable = await this.catalog.merged(model.placeable);
    const file = await this.wholeFileOf(placeable, () =>
      this.world === world ? null : "another world was opened",
    );
    if ("reason" in file) return file.reason;
    const { whole, offset } = file;
    const current = pieceSpecOf(placeable.id);
    const assembly = this.catalog.assembly(whole);
    const taken = assembly.nodeWithToken(token);
    const inside = (dropped: string): boolean =>
      assembly.path(assembly.nodeWithToken(dropped)).includes(taken);
    const rest: PieceSpec = {
      keep: current.keep,
      without: [...current.without.filter((dropped) => !inside(dropped)), token],
    };
    const piece: PieceSpec = { keep: token, without: current.without.filter(inside) };
    const [restOut, pieceOut] = await Promise.all([
      this.catalog.piece(whole, rest),
      action === "take-out" ? this.catalog.piece(whole, piece) : null,
    ]);
    if (restOut.kind === "refused") return restOut.reason;
    if (pieceOut?.kind === "refused") return pieceOut.reason;
    const restLeft = restOut.kind === "piece" ? restOut : null;
    const pieceLeft = pieceOut?.kind === "piece" ? pieceOut : null;
    for (const left of [restLeft, pieceLeft]) {
      if (left) await this.connectorTables.load(left.placeable);
    }
    return { rest: restLeft, piece: pieceLeft, offset };
  }

  private async wholeFileOf(
    placeable: Placeable,
    refusal?: () => string | null,
  ): Promise<WholeFile | SourceRefusal> {
    const whole =
      importedSha256(placeable.id) === null
        ? await this.setCopyOf(placeable, refusal)
        : await this.catalog.wholeFile(placeable.id, placeable.worldColor);
    if (typeof whole === "string") return { reason: whole, transient: false };
    if ("reason" in whole) return whole;
    const offset: FileOffset = [
      placeable.frameShift[0] - whole.frameShift[0],
      placeable.frameShift[1] - whole.frameShift[1],
      placeable.frameShift[2] - whole.frameShift[2],
    ];
    const onLattice =
      offset[0] % STUD_LDU === 0 && offset[2] % STUD_LDU === 0 && offset[1] % PLATE_LDU === 0;
    return onLattice
      ? { whole, offset }
      : {
          reason: `its file seats ${offset.map((ldu) => ldu + 0).join(", ")} LDU off the copy placed here`,
          transient: false,
        };
  }

  private async setCopyOf(
    placeable: Placeable,
    refusal?: () => string | null,
  ): Promise<Placeable | SourceRefusal | string> {
    const source = this.catalog.modelSource(await this.catalog.merged(placeable));
    if (source === null) return `${placeable.label} has no file of its own to take pieces from`;
    if (this.catalog.itemRefId(importRef(source.sha256)) === null) {
      const bytes = source.bytes ?? (await pinnedSourceBytes(source));
      if ("reason" in bytes) return bytes;
      const file = { name: source.file, bytes };
      const added = await this.session.addModelFile(file, "quiet", undefined, refusal);
      if (added.kind === "refused") {
        return { reason: added.reason, transient: added.retry !== undefined };
      }
    }
    return this.catalog.wholeFile(setCopyRef(source.sha256, source.model), placeable.worldColor);
  }

  private refusedForChild(verb: string): boolean {
    const child = this.selection.child;
    if (!child) return false;
    const view = this.childView(child.model, child.node);
    this.update({
      selectionRefusal: `${view.label} is part of ${view.of}. Select all of ${view.of} to ${verb} it.`,
    });
    return true;
  }

  private clickAfterQueued(pick: () => SelectionMember | null, eventTimeMs: number): void {
    const ray = Float64Array.from(this.ray);
    const { hitX, hitZ, hoverX, hoverZ } = this;
    const hit = (): boolean => {
      this.ray.set(ray);
      this.hitX = hitX;
      this.hitZ = hitZ;
      this.hoverX = hoverX;
      this.hoverZ = hoverZ;
      return true;
    };
    this.afterQueuedClick.push(() => {
      const pointer = { hovering: this.hovering, ndcX: this.pointerNdcX, ndcY: this.pointerNdcY };
      this.clickWith(hit, pick, eventTimeMs);
      if (pointer.hovering) this.pointerMove(pointer.ndcX, pointer.ndcY);
      else this.pointerLeave();
    });
  }

  private trainChosenAlone(handle: ConsistHandle): boolean {
    const [only, second] = this.selection.members;
    return !second && (only?.kind === "train" || only?.kind === "vehicle") && only.train === handle;
  }

  toggleSelected(ndcX: number, ndcY: number): void {
    if (
      this.keptAim &&
      this.aimStillKept() &&
      (ndcX !== this.keptAimNdcX || ndcY !== this.keptAimNdcY)
    ) {
      this.keptAim = false;
    }
    if (this.state.mode !== "select" || this.gesture) return;
    this.dismissFailedPick();
    const picked = this.pickAt(ndcX, ndcY);
    if (!picked) return;
    const refusal = this.selectionRefusal(picked);
    if (refusal !== null) {
      this.update({ selectionRefusal: refusal });
      return;
    }
    if (this.selection.child) {
      this.select([...this.selection.acting, picked]);
      return;
    }
    this.selection.toggle(picked, this.grouping.withGroups([picked]));
    this.showSelection();
  }

  selectTrackPath(ndcX: number, ndcY: number, scope: TrackPathScope): boolean {
    if (
      this.keptAim &&
      this.aimStillKept() &&
      (ndcX !== this.keptAimNdcX || ndcY !== this.keptAimNdcY)
    ) {
      this.keptAim = false;
    }
    if (this.state.mode !== "select" || this.gesture) return false;
    const picked = this.pickAt(ndcX, ndcY);
    if (picked?.kind !== "track") return false;
    const locked = this.lockedSelectionRefusal(picked);
    if (locked !== null) {
      this.select([]);
      this.update({ selectionRefusal: locked });
      return true;
    }
    const members = this.trackPaths.members(picked.placement, scope);
    const kept =
      scope === "network"
        ? this.selection.members.filter((member) => member.kind !== "train")
        : NO_MEMBERS;
    this.select([...kept, ...members]);
    this.reportLeftOut(
      members.filter((member) => this.onShownLockedLayer(member)),
      members,
    );
    return true;
  }

  selectPlacements(keys: ReadonlyArray<PlacementKey>): void {
    if (this.clickQueued()) {
      this.afterQueuedClick.push(() => this.selectPlacements(keys));
      return;
    }
    this.forgetPick();
    this.holdItem(null);
    const members = this.placementMembers(keys);
    this.select(members);
    this.reportLeftOut(
      members.filter((member) => this.onShownLockedLayer(member)),
      members,
      members.filter((member) => this.onHiddenLayer(member)),
    );
  }

  placementsBox(keys: ReadonlyArray<PlacementKey>): WorldBox | null {
    const boxes = boxesOf(this.placementMembers(keys), this.views);
    return boxes.length === 0 ? null : unionBox(boxes);
  }

  private placementMembers(keys: ReadonlyArray<PlacementKey>): ReadonlyArray<SelectionMember> {
    const wanted = new Set(keys.map(placementKeyText));
    const track = this.trackWorld.drawing();
    return [
      ...this.placed
        .models()
        .filter(({ handle }) => wanted.has(placementKeyText(handle)))
        .map((model): SelectionMember => ({ kind: "model", model })),
      ...keys
        .filter(
          ({ chunkKey, slot }) =>
            track !== null &&
            slot < track.pieceCount &&
            track.laidPieceView(slot).chunkKey === chunkKey,
        )
        .map(({ slot }): SelectionMember => ({ kind: "track", placement: slot })),
    ];
  }

  selectAll(): void {
    if (this.state.mode !== "select" || this.gesture) return;
    const shown: SelectionMember[] = [];
    const locked: SelectionMember[] = [];
    const layers = this.layers.table();
    const filter = this.state.selectionFilter;
    const take = (member: SelectionMember): void => {
      const layer = this.memberLayer(member) ?? BASE_LAYER_ID;
      if (layers.isHidden(layer) || !filterTakes(filter, member.kind, layer)) return;
      if (layers.isLocked(layer)) locked.push(member);
      else shown.push(member);
    };
    for (const model of this.placed.models()) take({ kind: "model", model });
    const placements = this.boxedPlacements;
    this.trackWorld.drawing()?.placementsWithin(EVERY_BOX, placements);
    for (const placement of placements) take({ kind: "track", placement });
    this.select(shown);
    this.reportLeftOut(locked, shown);
  }

  setSelectionFilter(requested: SelectionFilter): void {
    const layer =
      requested.layer !== null && this.isPartsLayer(requested.layer) ? requested.layer : null;
    const current = this.state.selectionFilter;
    if (
      current.kinds === requested.kinds &&
      current.layer === layer &&
      current.shape === requested.shape
    ) {
      return;
    }
    this.hoverStale = true;
    this.update({ selectionFilter: { ...requested, layer } });
  }

  selectedPlacements(): ReadonlyArray<PlacementKey> {
    const track = this.trackWorld.drawing();
    const pieces =
      track === null
        ? []
        : this.selection.pieces.map((slot): PlacementKey => ({
            chunkKey: track.laidPieceView(slot).chunkKey,
            slot,
          }));
    return [
      ...this.selection.models.map(({ handle }): PlacementKey => ({
        chunkKey: handle.chunkKey,
        slot: handle.slot,
      })),
      ...pieces,
    ];
  }

  placedCopies(
    items: ReadonlySet<string>,
    named: (name: string) => boolean = () => false,
  ): ReadonlyArray<PlacedCopy> {
    const copies: PlacedCopy[] = [];
    for (const model of this.placed.models()) {
      const item = model.placeable.id;
      const { chunkKey, slot, x, z, name } = model.handle;
      const matches = items.has(item) || (name !== null && named(name));
      if (!matches || !this.selectableModel(model)) continue;
      copies.push({ item, name, key: { chunkKey, slot }, x, z });
    }
    return copies;
  }

  private onHiddenLayer(member: SelectionMember): boolean {
    const layer = this.memberLayer(member);
    return layer !== null && this.layers.table().isHidden(layer);
  }

  namedGroups(named: (name: string) => boolean): ReadonlyArray<NamedGroup> {
    const matching = this.groupTable.groups.filter(
      ({ name, parent }) =>
        parent === undefined && !/^Group [1-9][0-9]*$/u.test(name) && named(name),
    );
    if (matching.length === 0) return [];
    const members = this.grouping.membersByGroup(new Set(matching.map(({ id }) => id)));
    return matching.flatMap(({ id, name }): NamedGroup[] => {
      const held = members.get(id) ?? [];
      const [first] = held;
      const key = first === undefined ? null : this.placementKeyOf(first);
      if (key === null || !held.every((member) => this.selectable(member))) return [];
      return [{ id, name, pieces: held.length, key }];
    });
  }

  private placementKeyOf(member: SelectionMember): PlacementKey | null {
    if (member.kind === "model") {
      const { chunkKey, slot } = member.model.handle;
      return { chunkKey, slot };
    }
    const track = this.trackWorld.drawing();
    if (member.kind !== "track" || track === null) return null;
    return { chunkKey: track.laidPieceView(member.placement).chunkKey, slot: member.placement };
  }

  private onShownLockedLayer(member: SelectionMember): boolean {
    const layer = this.memberLayer(member);
    if (layer === null) return false;
    const layers = this.layers.table();
    return layers.isLocked(layer) && !layers.isHidden(layer);
  }

  private reportLeftOut(
    locked: ReadonlyArray<SelectionMember>,
    chosen: ReadonlyArray<SelectionMember>,
    hidden: ReadonlyArray<SelectionMember> = [],
  ): void {
    const inBlockedGroups = chosen.filter(
      (member) => this.selectable(member) && !this.selection.has(member),
    );
    const leftOut = [
      ...(hidden.length > 0 ? [`${tallyText(tallyOf(hidden))} on hidden layers left out.`] : []),
      ...(locked.length > 0 ? [`${tallyText(tallyOf(locked))} on locked layers left out.`] : []),
      ...(inBlockedGroups.length > 0
        ? [
            `${tallyText(tallyOf(inBlockedGroups))} in groups with parts on locked or hidden layers left out.`,
          ]
        : []),
    ];
    if (leftOut.length > 0) this.update({ selectionRefusal: leftOut.join(" ") });
  }

  private pickAt(ndcX: number, ndcY: number, drill = false): SelectionMember | null {
    if (
      this.keptAim &&
      this.aimStillKept() &&
      ndcX === this.keptAimNdcX &&
      ndcY === this.keptAimNdcY
    )
      this.ray.set(this.keptAimRay);
    else this.backend.rayThrough(ndcX, ndcY, this.ray);
    return this.pickOnRay(this.ray, this.clickHit, drill) ? this.clickHit.member() : null;
  }

  private pickBelow(x: number, z: number): SelectionMember | null {
    this.downRay(x, z);
    return this.pickOnRay(this.ray, this.clickHit) ? this.clickHit.member() : null;
  }

  private filterTakesTrain(filter: SelectionFilter, handle: ConsistHandle | null): boolean {
    if (filter.layer === null) return true;
    return handle !== null && (this.trainLayer(handle) ?? BASE_LAYER_ID) === filter.layer;
  }

  private pickOnRay(ray: Float64Array, out: MemberHit, drill = false): boolean {
    const layers = this.pickedLayers;
    const filter = this.state.selectionFilter;
    const models = this.placed.models();
    const holds = this.levelHold();
    let best: PlacedModel | null = null;
    let bestT = Number.POSITIVE_INFINITY;
    for (let i = 0; i < models.length; i++) {
      const model = models[i];
      if (!model) continue;
      const layer = model.handle.layer;
      if (layers.isHidden(layer) || !filterTakes(filter, "model", layer)) continue;
      const t = model.rayHit(ray, holds);
      if (t < bestT) {
        bestT = t;
        best = model;
      }
    }
    const trainHit = this.trainHit;
    const train =
      filter.kinds !== "track" &&
      this.railYard.pick(ray, trainHit, holds) &&
      this.filterTakesTrain(filter, trainHit.handle);
    const pieceHit = this.pieceHit;
    const drawing = this.trackWorld.drawing();
    const track =
      filter.kinds !== "models" &&
      drawing !== null &&
      drawing.pieceOnRay(ray, layers, pieceHit, holds) &&
      filterTakes(filter, "track", drawing.pieceLayer(pieceHit.placement));
    const trainT = train ? trainHit.t : Number.POSITIVE_INFINITY;
    const trackT = track ? pieceHit.distance : Number.POSITIVE_INFINITY;
    if (train && trainHit.handle !== null && trainT < bestT && trainT <= trackT) {
      if (drill && this.trainChosenAlone(trainHit.handle)) {
        out.setVehicle(trainHit.handle, trainHit.member);
      } else {
        out.setTrain(trainHit.handle);
      }
      return true;
    }
    if (track && trackT < bestT) {
      out.setTrack(pieceHit.placement);
      return true;
    }
    if (best) {
      out.setModel(best);
      return true;
    }
    out.clear();
    return false;
  }

  private refuse(
    refusal: RefusedClick,
    selectionRefusal: string | null,
    action: OutcomeAction,
  ): void {
    this.refusals++;
    this.lastRefused = refusal;
    const before = this.state;
    this.update({ selectionRefusal });
    const unsettled = this.state.ghostSettled;
    if (unsettled) {
      this.state = { ...this.state, ghostSettled: false };
      this.showGhostVerdict();
    }
    if (unsettled || this.state === before) for (const listener of this.listeners) listener();
    const cause = refusal.cause ?? explained(refusal.reason || DOESNT_FIT);
    reportRefused(this.outcomes, action, this.withClearRemedy(cause));
  }

  private withClearRemedy(cause: Reason): Reason {
    const [blocker, other] = cause.subjects;
    if (cause.remedies !== undefined || blocker === undefined || other !== undefined) return cause;
    if (!CLEARED_BY_MOVING.has(cause.code) || !this.clearable(blocker)) return cause;
    return { ...cause, remedies: [{ code: CORE_REMEDY.clear, subjects: [] }] };
  }

  private clearable({ kind, id }: Subject): boolean {
    if (kind === PLACEMENT_SUBJECT) {
      const model = this.blockerModels.get(id);
      return model !== undefined && this.selectableModel(model);
    }
    if (kind !== SUBJECT.trackPiece || this.state.track?.held?.shortfall) return false;
    const piece = Number(id);
    return this.selectablePiece(piece) && this.railYard.standingOn(piece) === null;
  }

  private dropRefusal(): void {
    const latest = this.outcomes.shown().findLast(({ surface }) => surface === "canvas");
    if (latest?.outcome.status === "refused") this.outcomes.dropShown();
  }

  private carriedTrackJoins(placeable: Placeable, pose: LatticePose, out: TrackJoinCount): void {
    const drawing = this.trackWorld.drawing();
    const carried = this.trackWorld.modelTrack(placeable);
    const xStuds = pose.x / STUD_LDU;
    const zStuds = pose.z / STUD_LDU;
    out.trackEnds = 0;
    out.trackJoins = 0;
    if (!drawing || !carried || carried.openEnds.length === 0) return;
    if (!Number.isInteger(xStuds) || !Number.isInteger(zStuds)) return;
    out.trackEnds = carried.openEnds.length;
    const kernel = this.connectorSnap.synced(drawing, this.carriedConnectorsOf(carried));
    out.trackJoins = kernel
      ? kernel.snapJoins(
          pose.x * SIXTEENTHS_PER_LDU,
          pose.z * SIXTEENTHS_PER_LDU,
          pose.yPlates * PLATE_SIXTEENTHS,
          latticeFrameHeading(pose.rot),
        )
      : 0;
  }

  private carriedTrackMiss(placeable: Placeable, pose: LatticePose): TrackMissed | null {
    const drawing = this.trackWorld.drawing();
    const carried = this.trackWorld.modelTrack(placeable);
    if (!drawing || !carried || carried.openEnds.length === 0) return null;
    const missed = this.heldTrackMiss;
    if (
      missed.track === carried &&
      missed.drawing === drawing &&
      missed.version === drawing.version &&
      missed.x === pose.x &&
      missed.z === pose.z &&
      missed.yPlates === pose.yPlates &&
      missed.rot === pose.rot
    ) {
      return missed.miss;
    }
    const frame = latticeFrame(pose.x, pose.z, pose.rot);
    if (!frame) return null;
    let miss: TrackFitMiss | null = null;
    const model: KernelModelAt = {
      x: pose.x / STUD_LDU,
      z: pose.z / STUD_LDU,
      plates: pose.yPlates,
      rot: pose.rot,
    };
    for (const end of carried.openEnds) {
      const placed = composePose16(frame, end.pose);
      const yPlates = pose.yPlates + end.yPlates;
      if (drawing.meetsOpenEnd(placed, yPlates)) continue;
      const found = drawing.modelNearMiss(model, end.pose, end.yPlates, placed);
      if (found && (miss === null || (miss.fit === null && found.fit !== null))) miss = found;
      if (miss?.fit) break;
    }
    missed.track = carried;
    missed.drawing = drawing;
    missed.version = drawing.version;
    missed.x = pose.x;
    missed.z = pose.z;
    missed.yPlates = pose.yPlates;
    missed.rot = pose.rot;
    missed.miss = miss ? { trackMiss: miss.reasons, trackFit: miss.fit } : null;
    return missed.miss;
  }

  private carriedMixedRails(placeable: Placeable, pose: LatticePose): TrackMixed | null {
    const drawing = this.trackWorld.drawing();
    const carried = this.trackWorld.modelTrack(placeable);
    if (!drawing || !carried) return null;
    const known = this.shownMixedRails;
    if (
      known &&
      known.drawing === drawing &&
      known.version === drawing.version &&
      known.carried === carried.pieces &&
      known.x === pose.x &&
      known.z === pose.z &&
      known.yPlates === pose.yPlates &&
      known.rot === pose.rot
    ) {
      return known.mixed;
    }
    const frame = latticeFrame(pose.x, pose.z, pose.rot);
    if (!frame) return null;
    const mixedRails = drawing.mixedRailsMeeting(
      drawing.mixedRailsOf(carried.pieces),
      frame,
      pose.yPlates,
    );
    const mixed = mixedRails ? { mixedRails } : null;
    this.shownMixedRails = {
      drawing,
      version: drawing.version,
      carried: carried.pieces,
      x: pose.x,
      z: pose.z,
      yPlates: pose.yPlates,
      rot: pose.rot,
      mixed,
    };
    return mixed;
  }

  private groupMixedRails(held: HeldGroup, placement: GroupPlacement): RailMismatch | null {
    const drawing = this.trackWorld.drawing();
    if (!drawing || placement.refusal !== null) return null;
    let known = this.shownGroupRails;
    if (known && known.placement === placement && known.version === drawing.version) {
      return known.mixed;
    }
    if (
      !known ||
      known.held.models !== held.models ||
      known.held.pieces !== held.pieces ||
      known.held.trackSkip !== held.trackSkip ||
      known.drawing !== drawing
    ) {
      known = {
        held,
        drawing,
        rails: this.groupRails(drawing, held),
        placement,
        version: -1,
        mixed: null,
      };
      this.shownGroupRails = known;
    }
    const { rails } = known;
    known.placement = placement;
    known.version = drawing.version;
    if (rails === null) return null;
    const frame = this.groupMotion(held, placement);
    known.mixed = frame
      ? drawing.mixedRailsMeeting(rails, frame, groupRise(held, placement), held.trackSkip.moving)
      : this.regroupedMixedRails(drawing, held, placement);
    return known.mixed;
  }

  private groupRails(drawing: TrackDrawing, held: HeldGroup): CarriedRails | null {
    const rails = this.groupRailPieces(held, null);
    return rails.length === 0 ? null : drawing.carriedRailsOf(rails);
  }

  private groupMotion(held: HeldGroup, placement: GroupPlacement): Pose16 | null {
    const shift = groupShift(held, placement);
    if (!shift) return null;
    const rise = groupRise(held, placement);
    for (let member = 0; member < held.models.length; member++) {
      const from = held.models[member]?.pose;
      const to = placement.modelPoses[member];
      if (!from || !to) return null;
      if (to.rot !== from.rot || to.x - from.x !== shift.dx || to.z - from.z !== shift.dz) {
        return null;
      }
      if (to.yPlates - from.yPlates !== rise) return null;
    }
    const motion = latticeFrame(shift.dx, shift.dz, 0);
    if (!motion) return null;
    for (let member = 0; member < held.pieces.length; member++) {
      const from = held.pieces[member]?.pose;
      const to = placement.piecePoses[member];
      if (!from || !to || to.heading !== from.heading) return null;
    }
    return motion;
  }

  private regroupedMixedRails(
    drawing: TrackDrawing,
    held: HeldGroup,
    placement: GroupPlacement,
  ): RailMismatch | null {
    const rails = drawing.carriedRailsOf(this.groupRailPieces(held, placement));
    const frame = latticeFrame(0, 0, 0);
    return frame ? drawing.mixedRailsMeeting(rails, frame, 0, held.trackSkip.moving) : null;
  }

  private groupRailPieces(held: HeldGroup, targets: GroupTargets | null): MixedRailPiece[] {
    const moved: MixedRailPiece[] = [];
    const rise = targets ? groupRise(held, targets) : 0;
    for (let member = 0; member < held.models.length; member++) {
      const carrier = held.models[member];
      const pose = targets ? targets.modelPoses[member] : carrier?.pose;
      const track = carrier ? this.trackWorld.modelTrack(carrier.placeable) : null;
      const frame = pose ? latticeFrame(pose.x, pose.z, pose.rot) : null;
      if (!pose || !track || !frame) continue;
      for (const piece of track.pieces) {
        moved.push({
          catalogIndex: piece.catalogIndex,
          placement: composePose16(frame, piece.placement),
          plates: pose.yPlates + piece.yPlates,
          rise: 0,
        });
      }
    }
    for (let member = 0; member < held.pieces.length; member++) {
      const piece = held.pieces[member];
      const pose = targets ? targets.piecePoses[member] : piece?.pose;
      if (!piece || !pose) continue;
      moved.push({
        catalogIndex: piece.piece,
        placement: pose,
        plates: piece.yPlates + rise,
        rise: piece.rise,
      });
    }
    return moved;
  }

  private trackPlacementReason(
    placeable: Placeable,
    pose: LatticePose,
    exempt: ReadonlySet<PlacedModel>,
    skip: TrackSkip | null = null,
  ): TrackBlock | null {
    const { x, z, yPlates, rot } = pose;
    return this.modelTrackBlock(placeable, x, z, rot, yPlates, skip, exempt);
  }

  private levelSupportRefusal(
    placeable: Placeable,
    pose: LatticePose,
    exempt: ReadonlySet<PlacedModel> = NO_MODELS,
  ): Reason | null {
    const level = this.raisedChoice();
    if (level === null) return this.tableLevelRefusal(placeable, pose);
    if (pose.yPlates >= level.plates) {
      const volumes = this.connectedOf(placeable).volumes;
      const owners = this.levelOwners;
      const count = this.search.restingOnInto(volumes, pose, null, owners);
      const held = this.heldUnderside(placeable, pose);
      for (let i = 0; i < count; i++) {
        const owner = this.searchModels.get(owners[i] ?? -1);
        if (owner !== undefined && exempt.has(owner)) continue;
        if (owner === undefined || owner.bearsOnLevel(held, this.holdsLevel, this.raisedFloorLdu()))
          return null;
      }
    }
    return level.refusal;
  }

  private tableLevelRefusal(placeable: Placeable, pose: LatticePose): Reason | null {
    const view = this.levels.levels();
    if (view === null || view.chosen === null) return null;
    const volumes = this.connectedOf(placeable).volumes;
    const owners = this.levelOwners;
    const count = this.search.restingOnInto(volumes, pose, null, owners);
    if (count === 0) return null;
    const held = this.heldUnderside(placeable, pose);
    for (let i = 0; i < count; i++) {
      const owner = this.searchModels.get(owners[i] ?? -1);
      if (owner === undefined || owner.bearsOnLevel(held, this.holdsLevel, Number.NaN)) return null;
    }
    const known = this.tableLevel;
    if (known?.view === view) return known.refusal;
    const row = view.rows.find((each) => each.plates === view.chosen);
    const next = { view, plates: 0, refusal: explained(nothingOnLevel(row?.text ?? "")) };
    this.tableLevel = next;
    return next.refusal;
  }

  private heldUnderside(placeable: Placeable, pose: LatticePose): number {
    return pose.yPlates * PLATE_LDU + placeable.box.min[1];
  }

  private raisedChoice(): RaisedChoice | null {
    const view = this.levels.levels();
    const chosen = view?.chosen ?? null;
    if (view === null || chosen === null || chosen <= RESTS_ON_TABLE_Y_PLATES) return null;
    const known = this.raisedLevel;
    if (known?.view === view) return known;
    const row = view.rows.find((each) => each.plates === chosen);
    const next = { view, plates: chosen, refusal: explained(nothingOnLevel(row?.text ?? "")) };
    this.raisedLevel = next;
    return next;
  }

  private heldTrackReason(
    placeable: Placeable,
    pose: LatticePose,
    lifted: ReadonlySet<PlacedModel>,
  ): Reason | null {
    const block = this.trackPlacementReason(placeable, pose, lifted);
    if (block === null) return null;
    const train = this.activeTrain !== null && this.active === placeable;
    return this.unjudgedTrackReason(block) ?? (train ? offRails(block) : block);
  }

  private unjudgedTrackReason(block: TrackBlock): Reason | null {
    const { kind, part } = this.trackShapes;
    const blocker = block.subjects[0];
    if (blocker === undefined) return null;
    switch (kind) {
      case "clear":
      case "clash":
        return null;
      case "waiting":
        return shapesPending(blocker);
      case "missing":
        return shapeMissing(blocker, this.partSubjectAt(part));
      default: {
        const unhandled: never = kind;
        throw new Error(`unhandled clash ${String(unhandled)}`);
      }
    }
  }

  private refusedFor(
    item: string,
    at: { readonly x: number; readonly z: number; readonly rot: number },
    cause: Reason,
    fit: RoadCellCounts = NO_ROAD_CELLS,
    subject: string | null = null,
  ): RefusedClick {
    if (subject === null) {
      return refusedAt(item, at, reasonLine(cause, this.heldContext()), fit, cause);
    }
    const told = this.memberCause(cause, subject);
    return refusedAt(item, at, reasonLine(told), fit, told);
  }

  private memberCause(cause: Reason, member: string): Reason {
    const known = this.ledMemberCause;
    if (known !== null && known.member === member && sameReason(known.cause, cause)) {
      return known.told;
    }
    const told = ledBy(cause, memberSubject(member));
    this.ledMemberCause = { cause, member, told };
    return told;
  }

  private shownCause(): Reason | null {
    const { gesture, hover } = this.state;
    if (gesture?.kind === "move" || gesture?.kind === "paste") return gesture.cause;
    return hover?.cause ?? null;
  }

  private blockerBoxes(cause: Reason | null): ReadonlyArray<WorldBox> {
    if (cause === null) return NO_BLOCKER_BOXES;
    const placed = this.placed.version;
    const track = this.trackWorld.drawing()?.version ?? NO_TRACK_VERSION;
    const known = this.boxedCause;
    if (
      known !== null &&
      this.boxedPlaced === placed &&
      this.boxedTrack === track &&
      sameSubjects(known.subjects, cause.subjects)
    ) {
      return this.boxedBlockers;
    }
    const boxes: WorldBox[] = [];
    for (let i = 0; i < cause.subjects.length; i++) {
      const subject = cause.subjects[i];
      const box = subject === undefined ? null : this.boxOf(subject, cause);
      if (box !== null) boxes.push(box);
    }
    this.boxedCause = cause;
    this.boxedPlaced = placed;
    this.boxedTrack = track;
    this.boxedBlockers = boxes;
    return boxes;
  }

  private trackBlockVerdict(block: Reason | null): GhostVerdict | null {
    if (block === null) return null;
    return { tone: null, hit: null, blockers: this.blockerBoxes(block), precise: false };
  }

  private standingTrainBox(cause: Reason): WorldBox | null {
    for (const subject of cause.subjects) {
      if (subject.kind !== SUBJECT.trackPiece) continue;
      const standing = this.railYard.standingOn(Number(subject.id));
      if (standing) return this.railYard.box(standing);
    }
    return null;
  }

  private causeText(cause: Reason | null, shown: HoverView | null): string | null {
    if (cause === null) return null;
    if (shown !== null && shown.cause === cause) return shown.refusal;
    return reasonLine(cause, this.heldContext());
  }

  private heldContext(): { readonly held?: string } {
    const label = this.active?.label;
    return label === undefined ? {} : { held: builderName(label) };
  }

  private boxOf(subject: Subject, cause: Reason): WorldBox | null {
    switch (subject.kind) {
      case SUBJECT.train:
        return this.standingTrainBox(cause);
      case PLACEMENT_SUBJECT:
        return (
          this.pieceInTheWayBox(cause, subject) ?? this.blockerModels.get(subject.id)?.box ?? null
        );
      case SUBJECT.trackPiece:
        return this.trackWorld.drawing()?.blockerPiece(Number(subject.id))?.box ?? null;
      default:
        return null;
    }
  }

  private pieceInTheWayBox(cause: Reason, placed: Subject): WorldBox | null {
    const piece = cause.subjects[cause.subjects.indexOf(placed) + 1];
    if (cause.code !== CORE_REASON.collides || piece?.kind !== SUBJECT.part) return null;
    const model = this.blockerModels.get(placed.id);
    if (!model) return null;
    const assembly = this.catalog.assembly(model.placeable);
    return pieceBox(assembly, Number(piece.id), this.partBoxesOfOverlapped(model));
  }

  private pieceSubject(index: number): Subject {
    return trackPieceSubject(index, this.trackWorld.drawing()?.blockerPiece(index)?.label ?? null);
  }

  private partSubjectAt(partIndex: number): Subject {
    const part = this.catalog.parts()[partIndex];
    return part
      ? partSubject(
          part.id,
          catalogPartTitle(part, () => this.catalog.parts()),
        )
      : partSubject(`palette part ${partIndex}`, "a part");
  }

  private modelTrackBlock(
    placeable: Placeable,
    x: number,
    z: number,
    rot: number,
    yPlates: number,
    skip: TrackSkip | null,
    exempt: ReadonlySet<PlacedModel> = NO_MODELS,
  ): TrackBlock | null {
    const drawing = this.trackWorld.drawing();
    if (!drawing) return null;
    const held = this.probedTrack(drawing, placeable, x, z, rot, yPlates);
    if (held === null) return null;
    const skipped = skip ?? this.trackSkip(NO_PIECES, exempt, this.checkTrackSkip);
    this.trackWorld.ensureObstacles();
    this.trackShapes.kind = "clear";
    this.trackShapes.part = NO_CLASH_PART;
    return drawing.modelBlocker(
      this.solidRectsIn,
      held,
      skipped.moving,
      skipped.owners,
      this.probeSeatsStud,
      this.probeTakesStud,
      this.probeMeetsTrack,
    );
  }

  private probedTrack(
    drawing: TrackDrawing,
    placeable: Placeable,
    x: number,
    z: number,
    rot: number,
    yPlates: number,
  ): Readonly<HeldTrackPose> | null {
    const held = this.heldTrackPose;
    held.xStuds = x / STUD_LDU;
    held.zStuds = z / STUD_LDU;
    held.yPlates = yPlates;
    held.turn =
      Number.isInteger(held.xStuds) && Number.isInteger(held.zStuds)
        ? this.trackWorld.heldTrackTurn(placeable, rot)
        : null;
    const heldPieceCount = held.turn?.pieces ?? 0;
    if (heldPieceCount === 0 && drawing.pieceCount + this.trackWorld.carriedModels().length === 0) {
      return null;
    }
    const probe = this.solidProbe;
    probe.placeable = placeable;
    probe.x = x;
    probe.z = z;
    probe.rot = rot;
    probe.yPlates = yPlates;
    return held;
  }

  private trackOverlapOf(model: PlacedModel, mated: ReadonlySet<PlacedModel>): TrackOverlap | null {
    const drawing = this.trackWorld.drawing();
    if (!drawing) return null;
    const { x, z, rot, yPlates } = model.handle;
    const held = this.probedTrack(drawing, model.placeable, x, z, rot, yPlates);
    if (held === null) return null;
    this.trackShapes.kind = "clear";
    this.trackShapes.part = NO_CLASH_PART;
    const placement = drawing.modelTrackPlacement(
      this.solidRectsIn,
      held,
      this.carriedBy(drawing, model, mated),
      this.probeSeatsStud,
      this.probeMeetsTrack,
    );
    if (placement === NO_OBSTACLE) return null;
    if (placement < drawing.pieceCount) return { kind: "laid", piece: placement };
    const carrier = this.carrierOf(placement - drawing.pieceCount);
    return carrier === null ? null : { kind: "carried", carrier };
  }

  private tableCoveredUnder(model: PlacedModel): TableCellCovered {
    const drawing = this.trackWorld.drawing();
    if (!drawing || drawing.pieceCount + this.trackWorld.carriedModels().length === 0) {
      return BARE_TABLE;
    }
    this.coveredTrack = drawing;
    this.coveredOwn = this.carriedBy(drawing, model, NO_MATED);
    return this.coveredByTrack;
  }

  private carriedBy(
    drawing: TrackDrawing,
    model: PlacedModel,
    mated: ReadonlySet<PlacedModel>,
  ): ReadonlySet<number> {
    const kept = this.carriedPieces;
    let count = this.carriedCount(model);
    let same = this.keepsCarried(kept, drawing, model);
    if (mated.size > 0) {
      for (const other of mated) {
        count += this.carriedCount(other);
        same = this.keepsCarried(kept, drawing, other) && same;
      }
    }
    if (count === 0) return NO_CARRIED_PIECES;
    if (same && count === kept.size) return kept;
    const pieces = new Set<number>();
    this.addCarried(pieces, drawing, model);
    for (const other of mated) this.addCarried(pieces, drawing, other);
    this.carriedPieces = pieces;
    return pieces;
  }

  private carriedCount(model: PlacedModel): number {
    const range = this.trackWorld.carriedRange(model) ?? NO_CARRIED_RANGE;
    return range[1] - range[0];
  }

  private keepsCarried(
    kept: ReadonlySet<number>,
    drawing: TrackDrawing,
    model: PlacedModel,
  ): boolean {
    const range = this.trackWorld.carriedRange(model) ?? NO_CARRIED_RANGE;
    for (let carried = range[0]; carried < range[1]; carried++) {
      if (!kept.has(drawing.pieceCount + carried)) return false;
    }
    return true;
  }

  private addCarried(pieces: Set<number>, drawing: TrackDrawing, model: PlacedModel): void {
    const range = this.trackWorld.carriedRange(model) ?? NO_CARRIED_RANGE;
    for (let carried = range[0]; carried < range[1]; carried++) {
      pieces.add(drawing.pieceCount + carried);
    }
  }

  private carrierOf(carried: number): PlacedModel | null {
    for (const model of this.trackWorld.carriedModels()) {
      const [first, last] = this.trackWorld.carriedRange(model) ?? [0, 0];
      if (carried >= first && carried < last) return model;
    }
    return null;
  }

  private trackSkip(
    pieces: ReadonlyArray<PieceMember>,
    exempt: ReadonlySet<PlacedModel>,
    into: ScratchTrackSkip = { moving: new Set<number>(), owners: new Set<number>() },
  ): TrackSkip {
    const track = this.trackWorld.drawing();
    if (!track || (pieces.length === 0 && exempt.size === 0)) return NO_TRACK_SKIP;
    const { moving, owners } = into;
    moving.clear();
    owners.clear();
    for (const { index } of pieces) if (index !== null) moving.add(index);
    for (const model of exempt) {
      const [first, last] = this.trackWorld.carriedRange(model) ?? [0, 0];
      for (let carried = first; carried < last; carried++) moving.add(track.pieceCount + carried);
    }
    const models = this.placed.models();
    for (let index = 0; index < models.length; index++) {
      const model = models[index];
      if (model && exempt.has(model)) owners.add(index);
    }
    return into;
  }

  private solidRectsAt(
    placeable: Placeable,
    x: number,
    z: number,
    rot: number,
    yPlates: number,
    span: readonly [number, number],
  ): number {
    const bottom = span[0];
    const top = span[1];
    const localBoxes = placeable.partBoxes;
    if (this.solidBoxes.length < localBoxes.length) {
      this.solidBoxes = new Float64Array(localBoxes.length);
      this.solidRects = new Float64Array((localBoxes.length / BOX_FLOATS) * OBSTACLE_RECT_FLOATS);
    }
    const boxes = writePosedPartBoxes(localBoxes, x, z, yPlates * PLATE_LDU, rot, this.solidBoxes);
    const rects = this.solidRects;
    const track = this.trackWorld.carriedParts(placeable);
    let floats = 0;
    for (let b = 0; b < localBoxes.length; b += BOX_FLOATS) {
      if (track.has(b / BOX_FLOATS)) continue;
      if ((boxes[b + 1] ?? 0) >= top || (boxes[b + 4] ?? 0) <= bottom) continue;
      rects[floats++] = boxes[b] ?? 0;
      rects[floats++] = boxes[b + 2] ?? 0;
      rects[floats++] = boxes[b + 3] ?? 0;
      rects[floats++] = boxes[b + 5] ?? 0;
    }
    return floats;
  }

  private labelOf(id: string): string {
    const listed = this.catalogItems.find((item) => item.id === id)?.label;
    if (listed !== undefined) return listed;
    const refId = this.catalog.itemRefId(id);
    return (refId === null ? undefined : this.catalog.placeables()[refId]?.label) ?? id;
  }

  private async variantSourceOf(source: string): Promise<string> {
    const placeable = this.active?.id === source ? this.active : null;
    const model = placeable ? this.catalog.modelSource(placeable) : null;
    if (model === null) {
      const part = PART_ITEM_REF.exec(source)?.groups;
      if (!part?.["part"] || !part["color"]) return source;
      const file = part["part"].replace(/^ldraw:/u, "");
      const text = `0 ${source}\n1 ${part["color"]} 0 0 0 1 0 0 0 1 0 0 0 1 0 0 0 1 ${file}.dat\n`;
      const added = await this.session.addModelFile(
        { name: `${file}.ldr`, bytes: new TextEncoder().encode(text) },
        "quiet",
      );
      return added.kind === "refused" ? source : added.item;
    }
    const ref = importRef(model.sha256);
    if (this.catalog.itemRefId(ref) !== null) return ref;
    const bytes = await pinnedSourceBytes(model);
    if ("reason" in bytes) return source;
    const added = await this.session.addModelFile({ name: model.file, bytes }, "quiet");
    return added.kind === "refused" ? source : added.item;
  }

  private async turnedFrameVariantOf(
    source: string,
    turned: FrameTurn,
  ): Promise<FrameVariantOutcome> {
    const piece = pieceOfRef(source);
    if (piece === null) return this.session.addTurnedFrameVariant(source, turned, null);
    const label = this.labelOf(source);
    if (piece.seat !== "own") {
      return { kind: "refused", reason: `${label} sits in its set's frame` };
    }
    const variant = await this.session.addTurnedFrameVariant(
      importRef(piece.sha256),
      turned,
      piece.copyOf,
    );
    if (variant.kind === "refused") return { kind: "refused", reason: variant.reason };
    const files = await this.pieceAndVariantWholes(source, piece, variant.item);
    if (typeof files === "string") return { kind: "refused", reason: files };
    const [whole, shifted] = files;
    const spec = pieceInVariant(
      this.catalog.assembly(whole),
      this.catalog.assembly(shifted),
      piece,
    );
    if (spec === null) return { kind: "refused", reason: `${label} isn't in its file's copy` };
    const cut = await this.catalog.piece(shifted, spec);
    switch (cut.kind) {
      case "piece":
        return { kind: "added", item: cut.placeable.id };
      case "refused":
        return { kind: "refused", reason: cut.reason };
      case "empty":
        return { kind: "refused", reason: `${label}'s copy draws nothing` };
      default: {
        const unhandled: never = cut;
        throw new Error(`unhandled piece outcome ${String(unhandled)}`);
      }
    }
  }

  private async frameVariantOf(source: string, offset: Int32Array): Promise<ModelFileOutcome> {
    const piece = pieceOfRef(source);
    if (piece === null) {
      return this.session.addFrameVariant(await this.variantSourceOf(source), offset, null);
    }
    const label = this.labelOf(source);
    if (piece.seat !== "own") {
      return { kind: "refused", reason: `${label} sits in its set's frame` };
    }
    const variant = await this.session.addFrameVariant(
      importRef(piece.sha256),
      offset,
      piece.copyOf,
    );
    if (variant.kind === "refused") return variant;
    const files = await this.pieceAndVariantWholes(source, piece, variant.item);
    if (typeof files === "string") return { kind: "refused", reason: files };
    const [whole, shifted] = files;
    const spec = pieceInVariant(
      this.catalog.assembly(whole),
      this.catalog.assembly(shifted),
      piece,
    );
    if (spec === null) return { kind: "refused", reason: `${label} isn't in its file's copy` };
    const cut = await this.catalog.piece(shifted, spec);
    switch (cut.kind) {
      case "piece":
        return { kind: "added", item: cut.placeable.id };
      case "refused":
        return { kind: "refused", reason: cut.reason };
      case "empty":
        return { kind: "refused", reason: `${label}'s copy draws nothing` };
      default: {
        const unhandled: never = cut;
        throw new Error(`unhandled piece outcome ${String(unhandled)}`);
      }
    }
  }

  private async pieceAndVariantWholes(
    source: string,
    piece: PieceOfFile,
    variantItem: string,
  ): Promise<readonly [Placeable, Placeable] | string> {
    const label = this.labelOf(source);
    const set = piece.copyOf;
    if (set === null) {
      const [whole, shifted] = await Promise.all(
        [importRef(piece.sha256), variantItem].map((item) =>
          this.catalog.load(this.catalog.itemRefId(item) ?? -1),
        ),
      );
      if (!whole || !shifted) return `${label}'s file isn't open`;
      return [whole, shifted];
    }
    const color = this.catalog.placeables()[this.catalog.itemRefId(source) ?? -1]?.worldColor;
    const variantSha256 = importedSha256(variantItem);
    if (color === undefined || variantSha256 === null) return `${label}'s file isn't open`;
    const [whole, shifted] = await Promise.all([
      this.catalog.wholeFile(setCopyRef(piece.sha256, set), color),
      this.catalog.wholeFile(setCopyRef(variantSha256, set), color),
    ]);
    if (typeof whole === "string") return whole;
    return typeof shifted === "string" ? shifted : [whole, shifted];
  }

  private liftedFor(
    placeable: Placeable,
    { pose, lifts, refills }: PlacementHover,
  ): LiftedClick | null {
    if (lifts.length === 0) return { lifted: NO_LIFTED, refill: NO_REFILL_REQUESTS };
    const connected = this.connectedOf(placeable);
    const lift = this.liftUnder(placeable, connected, pose, this.stepLift);
    if (lift.kind !== "lifts") return null;
    const lifted = [...lift.lifted.values()];
    if (refills === undefined) return { lifted, refill: NO_REFILL_REQUESTS };
    return { lifted, refill: this.refillAt(connected, pose, lift.lifted) ?? NO_REFILL_REQUESTS };
  }

  private refillAt(
    connected: Connected,
    pose: LatticePose,
    lifted: LiftedModels,
  ): ReadonlyArray<PlacementRequest> | null {
    this.liftRefill.begin();
    this.liftRefill.step(0, 0);
    this.refillPending = false;
    const found = this.refillUnder(connected, pose, lifted);
    if (found === 0) return this.refillRequests(lifted);
    return found === NO_REFILL && this.refillPending ? null : NO_REFILL_REQUESTS;
  }

  private placeAt(
    placeable: Placeable,
    pose: LatticePose,
    { lifted, refill }: LiftedClick,
    eventTimeMs: number,
    seated: ReadonlyArray<PlacementPose>,
  ): void {
    const grouping = seated.length > 0 ? this.pinGroup(placeable.label) : null;
    const group = grouping?.groups[0] ?? null;
    const layer = this.layers.activeLayer();
    const to = {
      refId: this.activeRefId,
      colorId: placeable.worldColor,
      x: pose.x,
      z: pose.z,
      yPlates: pose.yPlates,
      rot: pose.rot,
      layer,
      group,
    };
    const lifts = lifted.map((model) => ({ placement: model.placement, to: null }));
    const pinned = seated.map((pin) => ({ placement: null, to: { ...pin, layer, group } }));
    const requests = [...lifts, { placement: null, to }, ...refill, ...pinned];
    const inserted = this.modelInsert;
    const change =
      inserted !== null &&
      inserted.pose.x === pose.x &&
      inserted.pose.z === pose.z &&
      inserted.pose.yPlates === pose.yPlates &&
      inserted.pose.rot === pose.rot &&
      this.query.placement?.replacesTrack !== undefined
        ? this.trackChange(this.pieceMembers(inserted.replaces), null)
        : NO_TRACK_CHANGE;
    const applied = this.history.commit("place", requests, change, null, grouping);
    this.noteJoiningPins(applied, pinned.length);
    this.keepPlacedChain(placeable.id);
    this.show(applied, eventTimeMs);
  }

  private noteJoiningPins(edit: AppliedEdit, pins: number): ReadonlySet<PlacementRef> {
    const added = new Set(
      edit.changes.slice(edit.changes.length - pins).map(({ placement }) => placement),
    );
    for (const pin of added) this.joiningPins.add(pin);
    return added;
  }

  private historyView(): HistoryView {
    const undo = this.history.nextUndo();
    const redo = this.history.nextRedo();
    return {
      undo: undo?.kind ?? null,
      redo: redo?.kind ?? null,
      undoLabel: editLabel(undo),
      redoLabel: editLabel(redo),
      undoTitle: this.stepTitle(this.history.nextUndoSerial()),
      redoTitle: this.stepTitle(this.history.nextRedoSerial()),
      undoDepth: this.history.undoDepth,
      redoDepth: this.history.redoDepth,
    };
  }

  private planBoxes(): PlanBox[] {
    return this.placed.models().map((model) => ({
      subject: placementSubject(model.handle, model.placeable.label),
      minX: model.box.minX,
      minZ: model.box.minZ,
      maxX: model.box.maxX,
      maxZ: model.box.maxZ,
    }));
  }

  private stepTitle(serial: number | null): string | null {
    return serial === null ? null : (this.stepTitles.get(serial) ?? null);
  }

  private strandedStations(edit: AppliedEdit): string | null {
    if (this.stationList.length === 0) return null;
    if (edit.track.lift.length === 0 && edit.changes.length === 0) return null;
    const laid = new Set(
      this.trackWorld
        .records()
        .map(({ ref, heading, position, yPlates }) =>
          JSON.stringify([ref, heading, position, yPlates]),
        ),
    );
    const strandedNow = new Set<number>();
    const gone = this.stationList.flatMap((station, index) => {
      const { piece } = station;
      if (piece.on !== "track") {
        const target = this.catalog.resolveRef(piece.ref, piece.color);
        const present =
          target !== null &&
          this.world.has(target.refId, target.colorId, piece.x, piece.z, piece.yPlates, piece.rot);
        if (!present) strandedNow.add(station.id);
        return !present && !this.reportedStranded.has(station.id) ? [index + 1] : [];
      }
      const present = laid.has(
        JSON.stringify([piece.ref, piece.heading, piece.position, piece.yPlates]),
      );
      if (!present) strandedNow.add(station.id);
      return !present && !this.reportedStranded.has(station.id) ? [index + 1] : [];
    });
    this.reportedStranded = strandedNow;
    if (gone.length === 0) return null;
    return gone.length === 1
      ? `Station ${gone[0]}'s track piece is gone, so no train stops there.`
      : `Stations ${gone.join(", ")} lost their track pieces, so no train stops there.`;
  }

  private reportEdit(edit: AppliedEdit, extra: EditExtra | null): void {
    const undone = edit.step === "undo";
    const summary = undone ? this.history.nextRedo() : this.history.nextUndo();
    const serial = undone ? this.history.nextRedoSerial() : this.history.nextUndoSerial();
    if (summary === null || serial === null) return;
    const plan = edit.plan && planEditOutcome(edit.plan, this.planBoxes());
    const changes = [
      ...(plan ? plan.changes : editChanges(edit, this.subjectNames, this.joiningPins)),
      ...(extra?.changes ?? []),
    ];
    if (!changes.some((change) => change.kind !== "skipped")) return;
    const reasons = [...(extra?.reasons ?? []), ...(plan?.reasons ?? [])];
    const stranded = this.strandedStations(edit);
    if (stranded !== null) {
      changes.push({ kind: "skipped", count: 1, reason: reasons.length });
      reasons.push(explained(stranded));
    }
    const outcome = settleOutcome(changes, reasons, "no-change");
    const object = extra?.object;
    const action = plan
      ? plan.action
      : { ...editAction(summary), ...(object !== undefined && { object }) };
    if (edit.step === "do") {
      this.stepTitles.set(serial, actionLabel(action, outcome));
      this.outcomes.report(action, outcome);
      return;
    }
    const title = this.stepTitles.get(serial) ?? actionLabel(action, outcome);
    this.outcomes.report({ ...(undone ? UNDO : REDO), object: title }, outcome);
  }

  private placeableAt(refId: number): Placeable {
    const placeable = this.catalog.placeables()[refId];
    if (!placeable) throw new Error(`no catalog item has ref id ${refId}`);
    return placeable;
  }

  private appendModelView(delta: PlanDelta, view: ViewUpdate): void {
    this.facts.noteChanged(view.removed, view.added);
    const updated = this.facts.flush(this.factUpdates);
    appendViewUpdate(delta, view);
    writeModelUpdates(delta, this.factUpdates, updated);
  }

  private noteTrackLaid(laid: ReadonlyArray<TrackPieceAt>): void {
    const drawing = this.trackWorld.drawing();
    if (drawing === null) return;
    for (const { piece, pose, yPlates, rise } of laid) {
      this.facts.noteTrackLaid(drawing.pieceBox(piece, pose, yPlates, rise));
    }
  }

  private queueFactFlush(): void {
    if (this.factsQueued) return;
    this.factsQueued = true;
    queueMicrotask(() => this.flushQueuedFacts());
  }

  private flushQueuedFacts(): void {
    if (!this.factsQueued) return;
    this.factsQueued = false;
    this.settleOr("facts", this.flushFactsNow);
  }

  private readonly flushFactsNow = (): void => {
    const updated = this.facts.flush(this.factUpdates);
    if (updated > 0) {
      this.planDelta.reset();
      writeModelUpdates(this.planDelta, this.factUpdates, updated);
      this.plans.apply(this.planDelta);
    }
    this.pushUnsupported();
  };

  private planEdited(change: PlanChange): void {
    const layout = this.tableLayout;
    this.tableLayout = null;
    if (this.state.readOnly) {
      this.plans.restore(change.before);
      return;
    }
    const reasons = layout?.reasons ?? [];
    if (!layout?.carried) {
      const alone = this.history.commit(
        "plan",
        [],
        NO_TRACK_CHANGE,
        change,
        null,
        null,
        [],
        this.planLayerFor(change),
      );
      if (reasons.length > 0) {
        this.show(alone, performance.now(), undefined, undefined, { changes: [], reasons });
      } else {
        this.show(alone, performance.now());
      }
      return;
    }
    const { edit, placement } = layout.carried;
    const requests = edit.models.flatMap(({ model }, index) => {
      const to = placement.modelPoses[index];
      return model && to ? [{ placement: model.placement, to }] : [];
    });
    const applied = this.history.commit(
      "move",
      requests,
      this.trackChange(edit.pieces, placement.piecePoses),
      change,
      null,
      null,
      this.ridingRequests(edit, placement),
      this.planLayerFor(change),
    );
    this.show(applied, performance.now(), undefined, undefined, {
      changes: layoutChanges(applied, this.subjectNames, this.joiningPins),
      reasons,
    });
    this.select([]);
  }

  private readonly moveTable: TableMove = (planId, tableId, from, to) => {
    this.settleEdit(() => this.moveTableNow(planId, tableId, from, to));
  };

  private moveTableNow(planId: string, tableId: string, from: LduRect, to: LduRect): void {
    const dx = nearestStud(to.minX - from.minX);
    const dz = nearestStud(to.minZ - from.minZ);
    const taken = this.plans.tablesTakeLayout() && (dx !== 0 || dz !== 0);
    const keys = taken ? this.plans.standingOnlyOn(planId, tableId) : NO_PLACEMENT_KEYS;
    const standing = keys === null ? NO_MEMBERS : this.placementMembers(keys);
    const carried = this.withoutHeldBack(standing);
    const left = standing.length - carried.length;
    const place = (layout: TableLayoutMove, marks = NO_MARK_MOVES): void => {
      this.plans.placeTable(planId, tableId, to, marks, (notify) => {
        this.tableLayout = layout;
        try {
          notify();
        } finally {
          this.tableLayout = null;
        }
      });
    };
    const kept = new Set(carried);
    const heldBack =
      left > 0 ? [explained(leavesHeldBack(standing.filter((member) => !kept.has(member))))] : [];
    if (keys !== null && carried.length === 0) {
      place({ carried: null, reasons: heldBack });
      return;
    }
    const locked = this.lockedStanding(carried);
    const edit = keys === null || locked !== null ? null : this.groupEdit(carried, "carry", true);
    const placement = edit && this.placeGroup(edit, shiftedTargets(edit, dx, dz), false);
    const refusal = placement?.refusal ?? null;
    if (!edit || !placement || refusal) {
      const unplaced = locked ?? STANDING_UNKNOWN;
      const refused = refusal && (refusal.reason.replace(/\.$/u, "") || DOESNT_FIT);
      const why = refusal?.cause ?? explained(refused ?? unplaced);
      this.outcomes.report(
        MOVE_TABLE_AND_LAYOUT,
        settleOutcome([], [why, explained(TABLE_ALONE)], "refused"),
      );
      return;
    }
    const opens = this.opensJoins(edit, placement);
    const leaves = this.leftJoins(edit, placement).length;
    const reasons = [
      ...heldBack,
      ...(opens > 0
        ? [explained(`opens ${counted(opens, "join", "joins")} with track that stays`)]
        : []),
      ...(leaves > 0
        ? [explained(`unjoins from ${counted(leaves, "model that stays", "models that stay")}`)]
        : []),
    ];
    place({ carried: { edit, placement }, reasons }, this.markMoves(planId, edit, dx, dz));
  }

  private markMoves(planId: string, edit: GroupEdit, dx: number, dz: number): MarkMoves {
    const track = this.trackWorld.drawing();
    if (!track) return NO_MARK_MOVES;
    const moved = (pose: Pose16) => pieceTranslated(pose, dx, dz);
    const marks = this.plans.markedEnds(planId);
    const landedMarks = track.endPointsMoved(marks, edit.trackSkip.moving, dx, dz);
    const ends = marks.flatMap(({ x, z, kind }, i) => {
      const to = landedMarks[i];
      return to ? [{ from: { x, z }, to, kind }] : [];
    });
    const isolated = this.plans.isolatedLoops(planId);
    if (isolated.length === 0) return { ends, loops: [] };
    const landed = new Map<string, PieceBox>();
    for (const { piece, pose, yPlates, rise } of edit.pieces) {
      const to = track.pieceBox(piece, moved(pose), yPlates, rise);
      const from = track.pieceBox(piece, pose, yPlates, rise);
      landed.set(loopKey([pieceBoxOf(from)]), pieceBoxOf(to));
    }
    for (const { model, placeable, pose } of edit.models) {
      if (!model) continue;
      const { x, z, yPlates, rot } = translated(pose, dx, dz);
      const to = posedBox(placeable.box, x, z, yPlates * PLATE_LDU, rot);
      landed.set(loopKey([pieceBoxOf(model.box)]), pieceBoxOf(to));
    }
    const loops = isolated.flatMap(({ pieces }) => {
      const to = pieces.flatMap((box) => {
        const at = landed.get(loopKey([box]));
        return at ? [at] : [];
      });
      return to.length === pieces.length ? [{ from: pieces, to }] : [];
    });
    return { ends, loops };
  }

  private withoutHeldBack(
    standing: ReadonlyArray<SelectionMember>,
  ): ReadonlyArray<SelectionMember> {
    if (standing.length === 0) return standing;
    this.syncLaidTrack();
    const words: number[] = [];
    const track = this.trackWorld.drawing();
    if (track) {
      track.writeCarryLayers(words, (key) => {
        const fixed = this.laidSets.get(key);
        return fixed?.supports ? fixed.owner : undefined;
      });
    } else {
      words.push(0);
    }
    words.push(standing.length);
    for (const member of standing) {
      const id = member.kind === "model" ? this.searchIds.get(member.model.id) : undefined;
      if (id !== undefined) words.push(0, id);
      else if (member.kind === "track" && track) words.push(1, member.placement);
      else words.push(2, 0);
    }
    const answer = this.search.carried(Int32Array.from(words));
    return standing.filter((_, index) => answer[index] === 1);
  }

  private lockedStanding(standing: ReadonlyArray<SelectionMember>): string | null {
    for (const member of standing) {
      const locked = this.lockedSelectionRefusal(member);
      if (locked !== null) return locked;
    }
    return null;
  }

  private planLayerFor(change: PlanChange): DocumentChange | null {
    if (change.after.regions.length === 0) return null;
    const before = this.layers.table();
    const added = planLayerAdded(before);
    if (!added) return null;
    return {
      notes: null,
      event: null,
      layers: { action: "create", layer: added.id, before, after: added.table },
    };
  }

  private notesEdited(change: NoteChange): void {
    this.show(this.history.annotate(change), performance.now());
  }

  stations(): ReadonlyArray<StationRecordV1> {
    return this.stationList;
  }

  stationRoutes(): ReadonlyArray<StationRouteV1> {
    return this.stationRouteList;
  }

  nextStationId(): number {
    return this.stationNextId;
  }

  setStations(
    stations: ReadonlyArray<StationRecordV1>,
    routes: ReadonlyArray<StationRouteV1> = this.stationRouteList,
  ): boolean {
    if (this.state.readOnly) return false;
    const after = stations.length === 0 ? NO_STATIONS : [...stations];
    const ids = new Set(after.map((station) => station.id));
    const reused = after.some(
      (station) =>
        station.id < this.stationNextId && !this.stationList.some((kept) => kept.id === station.id),
    );
    if (reused) return false;
    this.stationNextId = after.reduce(
      (next, station) => Math.max(next, station.id + 1),
      this.stationNextId,
    );
    const kept = routes.flatMap((route) => {
      const stops = route.stops.filter((stop) => ids.has(stop));
      return stops.length === 0
        ? []
        : [stops.length === route.stops.length ? route : { ...route, stops }];
    });
    const routesAfter = kept.length === 0 ? NO_STATION_ROUTES : kept;
    this.show(
      this.history.editStations({
        before: this.stationList,
        after,
        routesBefore: this.stationRouteList,
        routesAfter,
      }),
      performance.now(),
    );
    return true;
  }

  private eventEdited(change: EventChange): void {
    if (this.state.readOnly) return;
    this.show(this.history.editEvent(change), performance.now());
  }

  private layerEdited(change: LayerChange): void {
    this.show(this.history.layerEdit(change), performance.now());
  }

  private layersChanged(): void {
    const gesture = this.gesture;
    const held = gesture?.kind === "move" ? gesture : null;
    const heldOnUnselectable =
      held !== null &&
      (held.models.some(({ model }) => model !== null && !this.selectableModel(model)) ||
        held.pieces.some(({ index }) => index !== null && !this.selectablePiece(index)));
    if (heldOnUnselectable) this.cancelGestureNow();
    this.select(this.selection.members, this.selection.rememberedPivot);
    if (this.active && this.hovering) {
      this.query.leave();
      this.rehover();
    }
    this.session.documentEdited();
  }

  private childOnLevel(model: PlacedModel, node: number): boolean {
    const holds = this.levelHold();
    if (holds === null) return true;
    const boxes = model.worldPartBoxes();
    for (const instance of this.catalog.assembly(model.placeable).instances(node)) {
      if (holds(boxes[instance * BOX_FLOATS + 1] ?? 0)) return true;
    }
    return false;
  }

  private selectableModel(model: PlacedModel): boolean {
    const table = this.layers.table();
    const layer = model.handle.layer;
    if (table.isHidden(layer) || table.isLocked(layer)) return false;
    const holds = this.levelHold();
    return holds === null || model.onLevel(holds);
  }

  private selectablePiece(placement: number): boolean {
    const track = this.trackWorld.drawing();
    if (!track) return false;
    const table = this.layers.table();
    const layer = track.pieceLayer(placement);
    if (table.isHidden(layer) || table.isLocked(layer)) return false;
    const holds = this.levelHold();
    return holds === null || holds(track.pieceBottom(placement));
  }

  private selectable(member: SelectionMember): boolean {
    switch (member.kind) {
      case "model":
        return this.selectableModel(member.model);
      case "child":
        return this.selectableModel(member.model) && this.childOnLevel(member.model, member.node);
      case "track":
        return this.selectablePiece(member.placement);
      case "train":
        return !this.railYard.trainHidden(member.train) && this.trainOnLevel(member.train);
      case "vehicle":
        return (
          !this.railYard.vehicleHidden(member.train, member.member) &&
          this.trainOnLevel(member.train)
        );
      default: {
        const unhandled: never = member;
        throw new Error(`unhandled selection member ${String(unhandled)}`);
      }
    }
  }

  private memberLayer(member: SelectionMember): number | null {
    switch (member.kind) {
      case "model":
      case "child":
        return member.model.handle.layer;
      case "track":
        return this.trackWorld.drawing()?.pieceLayer(member.placement) ?? null;
      case "train":
      case "vehicle":
        return this.trainLayer(member.train);
      default: {
        const unhandled: never = member;
        throw new Error(`unhandled selection member ${String(unhandled)}`);
      }
    }
  }

  private trainLayer(handle: ConsistHandle): number | null {
    const seat = this.railYard.seatOf(handle);
    const rails = this.railYard.rails();
    if (!seat || !rails) return null;
    const head = seat.head.edge;
    const shown = this.railYard.shownEdgeOf(handle);
    const placement = rails.placementOf(
      rails.placementHidden(rails.placementOf(head)) && shown >= 0 ? shown : head,
    );
    const laid = this.trackWorld.pieceCount;
    if (placement < laid) return this.trackWorld.drawing()?.pieceLayer(placement) ?? null;
    for (const model of this.placed.models()) {
      const range = this.trackWorld.carriedRange(model);
      if (range && placement >= laid + range[0] && placement < laid + range[1]) {
        return model.handle.layer;
      }
    }
    return null;
  }

  private lockedSelectionRefusal(member: SelectionMember): string | null {
    const layer = this.memberLayer(member);
    if (layer === null) return null;
    const record = this.layers.table().layer(layer);
    return record?.locked
      ? reasonText({
          code: REASON.layerLocked,
          subjects: [],
          detail: `Layer "${record.name}" is locked`,
          remedies: [{ code: REMEDY.unlockLayer, subjects: [] }],
        })
      : null;
  }

  private selectionRefusal(member: SelectionMember): string | null {
    const locked = this.lockedSelectionRefusal(member);
    const group = this.grouping.outermostOf(member);
    if (locked !== null || group === null) return locked;
    const blocker = this.grouping.withGroups([member]).find((mate) => !this.selectable(mate));
    if (!blocker) return null;
    const layer = this.layers.table().layer(this.memberLayer(blocker) ?? BASE_LAYER_ID);
    if (layer !== undefined && !layer.locked && layer.visible)
      return `Group "${this.groupTable.group(group)?.name ?? ""}" has parts on another level`;
    const state = layer?.locked ? "locked" : "hidden";
    return `Group "${this.groupTable.group(group)?.name ?? ""}" has parts on ${state} layer "${layer?.name ?? ""}"`;
  }

  private selectableWhole(chosen: ReadonlyArray<SelectionMember>): ReadonlyArray<SelectionMember> {
    const whole = this.grouping.withGroups(chosen);
    const blocked = new Set<number>();
    for (const member of whole) {
      const group = this.grouping.outermostOf(member);
      if (group !== null && member.kind !== "train" && !this.selectable(member)) blocked.add(group);
    }
    return whole.filter((member) => {
      if (member.kind === "train") {
        return this.trainView(member.train) !== null && this.selectable(member);
      }
      const group = this.grouping.outermostOf(member);
      return this.selectable(member) && (group === null || !blocked.has(group));
    });
  }

  private noteUse(edit: AppliedEdit, item: string | null): void {
    if (item === null || edit.step !== "do" || !ITEM_USES.has(edit.kind)) return;
    this.update({ lastUse: { item, serial: (this.state.lastUse?.serial ?? 0) + 1 } });
  }

  private show(
    edit: AppliedEdit,
    eventTimeMs: number,
    sample: EditSample | null = this.sampleOf(edit),
    used: string | null = this.state.activeItem,
    extra: EditExtra | null = null,
  ): ViewUpdate {
    this.shownEdits++;
    this.dropQueuedGroup();
    this.handSwapAwaitingShapes = null;
    const joins = edit.step === "do" ? this.joinsBefore(edit) : null;
    if (edit.step !== "do") this.trackJoinSoundBefore = null;
    this.tracks.edited(edit);
    this.hoverStale = true;
    if (edit.notes) this.annotations.restore(edit.notes.after);
    if (edit.event) this.events.restore(edit.event.after);
    if (edit.groups) this.regroupShown(edit.groups);
    if (edit.leftOut) this.setLeftOut(edit.leftOut.after);
    if (edit.unloaded) {
      const beforeTrack = this.trackRecords();
      if (edit.step === "undo") {
        this.unresolved = withoutRecords(this.unresolved, edit.unloaded.placements, canonicalJson);
        this.unresolvedTrack = withoutRecords(this.unresolvedTrack, edit.unloaded.track, (record) =>
          canonicalJson({ ...record, index: 0 }),
        );
      } else {
        this.unresolved = [...this.unresolved, ...edit.unloaded.placements];
        this.unresolvedTrack = [...this.unresolvedTrack, ...edit.unloaded.track];
      }
      this.annotations.unloadedArrived(this.unresolved);
      this.partsRevision++;
      this.plans.setUnloaded(this.unloadedPoints());
      this.session.unloadedRemoved(edit.unloaded.placements, [...beforeTrack]);
    }
    if (edit.stations) {
      this.stationList = edit.stations.after;
      this.stationRouteList = edit.stations.routesAfter;
    }
    const trackChanged = edit.track.lift.length + edit.track.lay.length > 0;
    const documentOnly =
      (edit.plan !== null ||
        edit.notes !== null ||
        edit.event !== null ||
        edit.stations !== undefined ||
        edit.layers !== null ||
        edit.groups !== null) &&
      edit.changes.length === 0 &&
      !trackChanged;
    this.applyConsists(edit);
    const view = this.placed.apply(edit, (refId) => this.placeableAt(refId));
    if (this.state.insideView === "on" && this.placed.upperPartsHidden() === 0) {
      this.update({ insideView: "off" });
    }
    for (const model of view.removed) this.unsearchable(model);
    for (const model of view.added) this.searchable(model);
    this.relistPlacedAgain();
    if (edit.plan) this.plans.restore(edit.plan.after);
    const { added } = view;
    let studCheckAdded = false;
    for (let i = 0; i < added.length; i++) {
      const placeable = added[i]?.placeable;
      if (!placeable || this.seenEarlier(added, i, placeable)) continue;
      this.requestMeshes(placeable);
      this.requestFarModel(placeable);
      this.prepareRefill(placeable);
      if (this.studsLanding.has(placeable.id) && !this.studChecks.has(placeable)) {
        this.studChecks.add(placeable);
        studCheckAdded = true;
      }
    }
    if (studCheckAdded) this.update({ studChecks: this.studChecks.size });
    const circuitsBefore = trackChanged ? this.trackWorld.closedCircuits() : 0;
    const track = this.applyTrackChange(edit.track);
    const closedLoop = trackChanged && this.trackWorld.closedCircuits() > circuitsBefore;
    if (edit.layers) this.layers.restore(edit.layers.after);
    this.noteUse(edit, used);
    const worldChanged = edit.changes.length > 0 || (!trackChanged && !documentOnly);
    if (worldChanged) this.session.placementsEdited(edit);
    if (trackChanged) this.allowLaidThirdParty();
    if (trackChanged) this.session.trackEdited(edit.track.lift);
    if (edit.notes) this.session.notesEdited();
    if (edit.event || edit.leftOut || edit.stations) this.session.documentEdited();
    if (sample) {
      this.timeEdit({
        ...sample,
        step: edit.step,
        action: edit.kind,
        startMs: eventTimeMs,
        rebuiltMs: performance.now(),
        report: {
          chunks: view.report.chunks + track.chunks,
          instances: view.report.instances + track.instances,
          studs: view.report.studs + track.studs,
        },
      });
    }
    let carriedTrackChanged = false;
    if (!documentOnly) {
      this.settleOr("roads", () => this.refreshRoads());
      carriedTrackChanged = this.syncModelTrackSoon();
      if (trackChanged) this.settleOr("rails", () => this.railsChanged());
      this.settleOr("trains", () => this.refreshTrains());
      this.settleOr("ghost", () => this.placeGhost());
      if (!GROUP_EDITS.has(edit.kind)) {
        this.settleOr("selection", () => this.followSelection(edit.track));
      }
    }
    const hasTrack = this.trackWorld.drawing() !== null;
    const trackRows = trackChanged && hasTrack;
    if (trackChanged || carriedTrackChanged) this.facts.noteTrackChanged();
    if (trackRows) this.noteTrackLaid(edit.track.lay);
    if (worldChanged || trackRows) {
      const delta = this.planDelta;
      delta.reset();
      if (worldChanged) this.appendModelView(delta, view);
      if (trackRows) appendTrackChange(delta, this.trackWorld, edit.track);
      else if (carriedTrackChanged) this.trackWorld.writeIssues(delta);
      if (!worldChanged)
        writeModelUpdates(delta, this.factUpdates, this.facts.flush(this.factUpdates));
      this.plans.apply(delta);
    }
    if (view.removed.length > 0) this.trackWorld.invalidateObstacles();
    else if (view.added.length > 0) this.trackWorld.modelsAdded(view.added);
    if (edit.groups !== null && documentOnly) this.partsRevision++;
    if (!documentOnly) {
      if (hasTrack && this.state.mode === "track") {
        this.settleOr("obstacles", () => this.trackWorld.ensureObstacles());
      }
      this.layoutChanged();
    }
    this.reportEdit(edit, closedLoop ? withLoopClosed(extra) : extra);
    const joined = joins !== null && this.joinedSince(joins);
    this.markVersionStale();
    let hovered: EditorSnapshot["hover"];
    try {
      hovered = this.hoverView();
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      hovered = this.state.hover;
      this.settleOr("hover view", () => this.update({ hover: this.hoverView() }));
    }
    this.update({
      joinSerial: joined ? this.state.joinSerial + 1 : this.state.joinSerial,
      ...NO_SELECTION_NOTES,
      placements: this.world.size,
      hover: hovered,
      studs: this.placed.studTotals(),
      history: this.historyView(),
      ...this.trackViewSoon(),
      ...(edit.unloaded ? this.unloadedState() : {}),
      lastFill: null,
    });
    this.settleOr("track preview", this.repaintTrackPreviewNow);
    if (edit.layers && !documentOnly) this.followSelection(edit.track);
    if (edit.layers) this.layersChanged();
    if (edit.groups && documentOnly)
      this.select(this.selection.members, this.selection.rememberedPivot);
    return view;
  }

  private trackJoinSoundBefore: number | null = null;

  private joinsBefore(edit: AppliedEdit): JoinsBefore | null {
    const groupJoins = this.groupJoins;
    this.groupJoins = false;
    if (!JOINING_EDITS.has(edit.kind)) return null;
    const track = this.trackWorld.drawing();
    return {
      model: groupJoins || this.heldJoins(edit) || consistSeats(edit),
      track:
        track?.graphSettling && this.trackJoinSoundBefore !== null
          ? this.trackJoinSoundBefore
          : (track?.joinedPairs() ?? 0),
      road: this.liveRoads.report.joinedCells,
    };
  }

  private joinedSince(before: JoinsBefore): boolean {
    const track = this.trackWorld.drawing();
    const joined =
      before.model ||
      (track?.joinedPairs() ?? 0) > before.track ||
      this.liveRoads.report.joinedCells > before.road;
    this.trackJoinSoundBefore = !joined && track?.graphSettling ? before.track : null;
    return joined;
  }

  private finishTrackJoinSound(): void {
    const before = this.trackJoinSoundBefore;
    const track = this.trackWorld.drawing();
    if (before === null || track?.graphSettling) return;
    this.trackJoinSoundBefore = null;
    if ((track?.joinedPairs() ?? 0) > before) {
      this.update({ joinSerial: this.state.joinSerial + 1 });
    }
  }

  private fillJoins(changes: ReadonlyArray<{ readonly to: PlacementRequest["to"] }>): boolean {
    return changes.some((change) => {
      const to = change.to;
      if (!to) return false;
      const placeable = this.placeableAt(to.refId);
      if (!this.connectorTables.loaded(placeable)) return false;
      this.search.evaluate(this.connectedOf(placeable).model, to, this.snapMates);
      return this.snapMates.jointCount > 0;
    });
  }

  private heldJoins(edit: AppliedEdit): boolean {
    const shown = this.query.placement;
    if (!shown?.accepted || edit.kind === "fill") return false;
    if (shown.joints + shown.trackJoins + fittedBridges(shown.bridges) === 0) return false;
    if (this.query.group !== null) return false;
    return edit.changes.some(
      (change) => change.to !== null && sameLatticePose(change.to, shown.pose),
    );
  }

  private regroupShown(change: AppliedGroupChange): void {
    this.groupTable = change.after;
    this.paint.follow(this.groupTable.groups);
    if (change.pieces.length > 0) {
      const track = this.trackWorld.drawing();
      if (!track) throw new Error("a group edit retags track pieces with no track drawing");
      track.regroupPieces(change.pieces);
    }
    if (this.paint.enabled) this.repaintBuilders();
    this.session.groupsEdited(change);
  }

  private seenEarlier(
    models: ReadonlyArray<PlacedModel>,
    before: number,
    placeable: Placeable,
  ): boolean {
    for (let i = 0; i < before; i++) {
      if (models[i]?.placeable === placeable) return true;
    }
    return false;
  }

  private applyConsists(edit: AppliedEdit): void {
    if (edit.consists.length > 0) this.query.trainsChanged();
    let renamed = false;
    for (const change of edit.consists) {
      if (change.removed === null && change.added === null && change.from && change.to) {
        renamed = true;
      }
      if (change.removed) {
        this.railYard.remove(change.removed);
        this.consistRefs.delete(change.removed);
      }
      if (change.added) {
        this.consistRefs.set(change.added, change.consist);
        this.parkConsist(change.added);
      }
    }
    if (edit.consists.length > 0) this.railYard.arrange(this.consists.consists());
    if (renamed) {
      this.railYard.renamed();
      if (
        this.selection.members.some(
          (member) => member.kind === "train" || member.kind === "vehicle",
        )
      ) {
        this.showSelection();
      }
    }
  }

  private couple(
    aim: Extract<RailAim, { readonly kind: "couple" }>,
    held: { readonly refId: number; readonly colorId: number },
    eventTimeMs: number,
  ): void {
    const ref = this.consistRefs.get(aim.holder);
    if (!ref) throw new Error("the train being coupled to is not in the edit history");
    const standing = aim.holder.pose;
    const pose: ConsistPose =
      aim.end === "rear"
        ? {
            ...standing,
            anchor: aim.seat.anchor,
            coupled: [...standing.coupled, { ...held, reversed: aim.reversed }],
          }
        : {
            ...held,
            ...(standing.name === undefined ? {} : { name: standing.name }),
            leadReversed: aim.reversed,
            anchor: aim.seat.anchor,
            coupled: [
              {
                refId: standing.refId,
                colorId: standing.colorId,
                reversed: standing.leadReversed,
              },
              ...standing.coupled,
            ],
          };
    this.show(this.history.replaceConsist(ref, pose), eventTimeMs);
  }

  private trainLabelOf(pose: ConsistPose): string {
    return trainLabel(pose, (refId) => this.placeableAt(refId).label);
  }

  private trainMembers(pose: ConsistPose): ReadonlyArray<TrainMember> | null {
    const members: TrainMember[] = [];
    const train = { pose };
    for (const { refId, reversed } of consistMembers(pose)) {
      const placeable = this.placeableAt(refId);
      const model = this.catalog.playModel(placeable) ?? this.catalog.standingModel(placeable);
      if (!model) return null;
      this.requestMeshes(placeable);
      members.push({ model, reversed, train });
    }
    return members;
  }

  private parkConsist(handle: ConsistHandle): void {
    const members = this.trainMembers(handle.pose);
    if (members) this.railYard.add(handle, members);
  }

  private sampleOf(edit: AppliedEdit): EditSample | null {
    const primary = edit.changes[0];
    const pose = primary?.to ?? primary?.from ?? null;
    if (pose) return { item: this.placeableAt(pose.refId).id, rot: pose.rot, x: pose.x, z: pose.z };
    const piece = edit.track.lay[0] ?? edit.track.lift[0];
    const track = this.trackWorld.drawing();
    if (!piece || !track) return null;
    const studs = zeta16ToStuds(piece.pose.position);
    return {
      item: `${TRACK_PIECE_PREFIX}${track.pieceByIndex(piece.piece).piece.id}`,
      rot: piece.pose.heading,
      x: Math.round(studs.x * STUD_LDU),
      z: Math.round(studs.z * STUD_LDU),
    };
  }

  private refreshRoads(): void {
    const started = performance.now();
    const models = this.placed.models();
    const roadModels = models.filter((model) => model.placeable.road !== null);
    const roadsChanged = !sameModels(roadModels, this.liveRoads.models);
    const besideChanged = this.liveRoads.noteSurroundings(models);
    if (!roadsChanged && !besideChanged && !this.roadReportOwed) return;
    this.roadReportOwed = true;
    if (roadsChanged) {
      this.roadFollowUpsOwed = true;
      this.liveRoads.refresh(roadModels);
    } else {
      this.liveRoads.retally();
    }
    if (this.roadFollowUpsOwed) {
      this.trackWorld.setRoads(this.liveRoads.placements);
      this.placedRoads = this.liveRoads.placedRoads;
      this.facts.noteRoads(this.liveRoads.report, roadModels);
      this.roadFollowUpsOwed = false;
    }
    this.roadReportOwed = false;
    const checkMs = performance.now() - started;
    this.showMarkers();
    const report = this.liveRoads.report;
    this.update({
      roads: {
        checkMs,
        placements: report.placements,
        joinedCells: report.joinedCells,
        openCells: report.openCells,
        flushCells: report.flushCells,
        mismatchedCells: report.mismatchedCells,
        overlaps: report.overlaps.length,
        issues: this.roadIssues(report),
        toLookAt: [
          ...this.roadEdgesToLookAt(report, "mismatch"),
          ...this.roadEdgesToLookAt(report, "open"),
        ].slice(0, LISTED_ROAD_ISSUES),
      },
    });
  }

  private roadIssues(report: RoadJoinReport): ReadonlyArray<RoadIssueView> {
    const issues: RoadIssueView[] = [];
    for (const segment of report.segments) {
      const { status } = segment;
      if (status === "joined" || status === "flush" || issues.length >= LISTED_ROAD_ISSUES)
        continue;
      const model = this.liveRoads.modelOf(segment.placement);
      if (!model) continue;
      issues.push(roadIssueOf(segment, status, model));
    }
    return issues;
  }

  private roadEdgesToLookAt(
    report: RoadJoinReport,
    status: RoadIssueView["status"],
  ): ReadonlyArray<RoadIssueView> {
    const issues: RoadIssueView[] = [];
    const placements: number[] = [];
    for (let s = 0; s < report.segments.length; s++) {
      const segment = report.segments[s];
      if (!segment || segment.status !== status) continue;
      if (status === "open" && report.endedSegments[s] !== 1) continue;
      const model = this.liveRoads.modelOf(segment.placement);
      if (!model) continue;
      const at = issues.findIndex(
        (issue, i) =>
          placements[i] === segment.placement &&
          issue.side === segment.side &&
          issue.line === segment.line &&
          issue.topLdu === segment.topLdu,
      );
      const known = issues[at];
      if (known) {
        issues[at] = {
          ...known,
          from: Math.min(known.from, segment.from),
          to: Math.max(known.to, segment.to),
          cells: known.cells + (segment.to - segment.from) / STUD_LDU,
        };
      } else if (issues.length < LISTED_ROAD_ISSUES) {
        issues.push(roadIssueOf(segment, status, model));
        placements.push(segment.placement);
      }
    }
    return issues;
  }

  private carriedKey: string | null = null;
  private offRails: ReadonlyArray<Placeable> = [];
  private unidentifiedRails: ReadonlyArray<Placeable> = [];
  private switchConflicts: ReadonlyArray<Placeable> = [];
  private readonly untabled = new Set<string>();
  private railsRevision = 0;

  private carryModelTrains(): void {
    const rails = this.railYard.rails();
    const carrying: CarryingModel[] = [];
    if (rails && this.layoutModule.status.state === "loaded") {
      for (const placed of this.placed.models()) {
        if (this.trackWorld.carriedParts(placed.placeable).size === 0) continue;
        const model = this.catalog.playModel(placed.placeable);
        const tables = this.connectorTables.loaded(placed.placeable);
        if (model && !tables && !this.untabled.has(placed.placeable.id)) {
          void this.connectorTables.load(placed.placeable).then(
            () => this.refreshTrains(),
            () => {
              this.untabled.add(placed.placeable.id);
              this.refreshTrains();
            },
          );
        }
        if (model && (tables || this.untabled.has(placed.placeable.id))) {
          carrying.push({
            placed,
            model,
            gear: this.railYard.gearFor(model),
            tables: tables?.tables ?? [],
            parts: this.catalog.parts(),
          });
        }
      }
    }
    const loaded = this.layoutModule.status.state === "loaded";
    const key = `${this.placed.version}|${rails && loaded ? this.railsRevision : -1}|${carrying.length}`;
    if (key === this.carriedKey) return;
    if (!rails || !loaded) {
      this.carriedKey = key;
      this.offRails = [];
      this.unidentifiedRails = [];
      this.railYard.carry([], null);
      return;
    }
    let carried: ReturnType<typeof carriedTrains>;
    try {
      carried = carriedTrains(this.layoutLink, rails, carrying);
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      this.deferredWork.set("carried trains", () => this.refreshTrains());
      this.layoutWaits = true;
      this.noteLayoutWaiting();
      return;
    }
    this.carriedKey = key;
    this.offRails = [...new Set(carried.offRails.map((owner) => owner.placed.placeable))];
    this.unidentifiedRails = [
      ...new Set(carried.unidentified.map((owner) => owner.placed.placeable)),
    ];
    this.notRunningAt = -1;
    this.railYard.carry(carried.trains, rails);
    this.switchConflicts = [
      ...new Set(this.railYard.conflictedSwitches().map((placed) => placed.placeable)),
    ];
  }

  private refreshTrains(): void {
    this.carryModelTrains();
    this.partsRevision++;
    this.placedRevision++;
    const members = this.selection.members;
    if (members.every((member) => member.kind === "train")) {
      const standing = members.filter(
        (member) => member.kind === "train" && this.trainView(member.train) !== null,
      );
      if (standing.length !== members.length) this.select(standing);
    }
    const onRails = new Set(this.railYard.trains().map((train) => train.handle));
    this.update({
      trains: this.consists.consists().map((handle) => ({
        slot: this.trainSlot(handle),
        renamable: this.trainRenamable(handle),
        item: this.placeableAt(handle.pose.refId).id,
        label: this.trainLabelOf(handle.pose),
        named: handle.pose.name !== undefined,
        onRails: onRails.has(handle),
        models: vehicleRefs(handle.pose).length,
      })),
      notRunning: this.notRunningModels(),
    });
  }

  private notRunningAtConsists = -1;

  private notRunningModels(): ReadonlyArray<NotRunningModelView> {
    if (
      this.notRunningAt === this.placed.version &&
      this.notRunningAtConsists === this.consists.size
    )
      return this.state.notRunning;
    this.notRunningAt = this.placed.version;
    this.notRunningAtConsists = this.consists.size;
    const byItem = new Map<string, NotRunningModelView>();
    const note = (placeable: Placeable): void => {
      const reason =
        this.catalog.vehicleIssue(placeable) ??
        (this.offRails.includes(placeable)
          ? "its train stands on the rails of this model without its wheels resting exactly on them"
          : this.unidentifiedRails.includes(placeable)
            ? "its train stands on track whose rail head matches no known rail profile"
            : this.switchConflicts.includes(placeable)
              ? "its train stands across a switch that another train needs set the other way"
              : this.untabled.has(placeable.id)
                ? "the connectors of this model could not be read, so its trains cannot couple"
                : null);
      if (reason === null) return;
      const known = byItem.get(placeable.id);
      byItem.set(placeable.id, {
        item: placeable.id,
        label: placeable.label,
        reason,
        placed: (known?.placed ?? 0) + 1,
        ...(this.catalog.playModel(placeable) ? { runs: true } : {}),
      });
    };
    for (const { placeable } of this.placed.models()) note(placeable);
    for (const handle of this.consists.consists()) {
      for (const refId of vehicleRefs(handle.pose)) {
        const placeable = this.placeableAt(refId);
        if (this.catalog.standingModel(placeable)) note(placeable);
      }
    }
    return [...byItem.values()];
  }

  private showMarkers(): void {
    const layers = this.layers.table();
    const segments =
      this.state.showJoins &&
      !this.playView &&
      roadsMeet(this.liveRoads.report, this.trackWorld.crossings())
        ? this.liveRoads.report.segments
        : NO_ROAD_SEGMENTS;
    this.showRampPreview(layers);
    const ramps = this.rampTicks;
    const shown = this.shownMarkers;
    if (
      shown &&
      shown.ramps === ramps &&
      shown.layers === layers &&
      sameRoadSegments(shown.segments, segments)
    )
      return;
    this.shownMarkers = { segments, ramps, layers };
    const joins = segments.length === 0 ? NO_JOIN_MARKERS : this.shownJoinMarkers(segments, layers);
    this.backend.setMarkers(ramps.length === 0 ? joins : [...joins, ...ramps]);
  }

  private shownJoinMarkers(
    segments: ReadonlyArray<RoadEdgeSegment>,
    layers: LayerTable,
  ): ReadonlyArray<EdgeMarker> {
    const markers = this.roadJoinMarkers();
    let shown: EdgeMarker[] | null = null;
    for (let at = 0; at < segments.length; at++) {
      const segment = segments[at];
      const marker = markers[at];
      if (segment === undefined || marker === undefined) continue;
      if (this.roadHidden(segment.placement, layers)) {
        shown ??= markers.slice(0, at);
      } else if (shown !== null) {
        shown.push(marker);
      }
    }
    return shown ?? markers;
  }

  private roadHidden(placement: number, layers: LayerTable): boolean {
    const model = this.liveRoads.modelOf(placement) ?? this.roadIndex.modelOf(placement);
    return model !== undefined && layers.isHidden(model.handle.layer);
  }

  private crossingHidden(crossing: SuggestedCrossing, layers: LayerTable): boolean {
    const track = this.trackWorld.drawing();
    return (
      (track !== null &&
        crossing.trackPlacements.some((p) => layers.isHidden(track.placementLayer(p)))) ||
      crossing.crossing.roads.some((road) => this.roadHidden(road, layers))
    );
  }

  private showRampPreview(layers: LayerTable): void {
    const crossings = this.playView ? NO_CROSSINGS : this.trackWorld.crossings();
    if (this.rampPreview === crossings && this.rampPreviewLayers === layers) return;
    this.rampPreview = crossings;
    this.rampPreviewLayers = layers;
    const suggested = crossings
      .filter((crossing) => !this.crossingHidden(crossing, layers))
      .flatMap((crossing) => crossing.ramps);
    this.rampTicks =
      suggested.length === 0
        ? NO_RAMP_TICKS
        : rampPreviewTicks(suggested, (ramp) => {
            const part = this.catalog.parts().find((asset) => asset.id === ramp.part);
            return ramp.y + (part?.boundsMax[1] ?? 0);
          });
    const ramps = suggested;
    const preview =
      ramps.length === 0
        ? NO_RAMP_PREVIEW
        : crossingRampPreview(ramps, {
            parts: this.catalog.parts(),
            colors: this.catalog.colors(),
            rampPart: (part) => this.trackWorld.crossingRampPart(part),
          });
    for (const key of this.rampPreviewChunks) {
      if (!preview.has(key)) this.backend.deleteChunk(key);
    }
    this.rampPreviewChunks = [...preview.keys()];
    this.rampPreviewParts = 0;
    for (const [key, chunk] of preview) {
      this.backend.setChunk(key, chunk);
      this.rampPreviewParts += chunk.count;
    }
  }

  private roadJoinMarkers(): ReadonlyArray<EdgeMarker> {
    const { segments } = this.liveRoads.report;
    if (segments !== this.joinMarkersOf) {
      this.joinMarkersOf = segments;
      this.joinMarkers = segments.map((segment) => ({
        box: markerBox(segment),
        kind: segment.status,
      }));
    }
    return this.joinMarkers;
  }

  setShowGrid(show: boolean): void {
    this.ground.setShowGrid(show);
  }

  setDisplay(display: DisplayStyle): void {
    this.ground.setDisplay(display);
    this.viewPreferences.save({
      ...this.viewPreferences.load(),
      display: this.ground.view().display,
    });
  }

  setMeasuring(on: boolean): void {
    if (on === (this.state.mode === "measure")) return;
    if (!on) {
      this.measure?.cancel();
      this.showGuides();
      this.update({ mode: "select" });
      return;
    }
    if (this.state.status !== "ready") return;
    if (this.clickQueued()) {
      this.afterQueuedClick.push(() => this.setMeasuring(true));
      return;
    }
    this.forgetPick();
    this.holdItem(null);
    this.select([]);
    this.update({ mode: "measure", activeItem: null, heldVehicleIssue: null });
  }

  setTableTool(on: boolean): void {
    if (on === (this.state.mode === "table")) return;
    if (!on) {
      this.tables?.arm(null);
      this.tables?.armAisles(false);
      this.update({ mode: "select" });
      this.showGuides();
      return;
    }
    if (this.state.status !== "ready" || this.state.readOnly) return;
    if (this.clickQueued()) {
      this.afterQueuedClick.push(() => this.setTableTool(true));
      return;
    }
    this.forgetPick();
    this.holdItem(null);
    this.select([]);
    this.tables?.planChanged();
    this.update({ mode: "table", activeItem: null, heldVehicleIssue: null });
    this.showGuides();
  }

  armTableType(typeId: number | null): void {
    const tables = this.tables;
    if (!tables) return;
    if (typeId !== null && this.clickQueued()) {
      this.afterQueuedClick.push(() => this.armTableType(typeId));
      return;
    }
    if (typeId !== null) {
      this.setTableTool(true);
      if (this.state.mode !== "table") return;
    }
    tables.arm(typeId);
    this.showGuides();
  }

  armAisles(on: boolean): void {
    const tables = this.tables;
    if (!tables) return;
    if (!on) {
      if (tables.drawingAisles) this.setTableTool(false);
      return;
    }
    if (this.clickQueued()) {
      this.afterQueuedClick.push(() => this.armAisles(true));
      return;
    }
    this.setTableTool(true);
    if (this.state.mode !== "table") return;
    tables.armAisles(true);
    this.showGuides();
  }

  checkLayout(): void {
    const laid = placementsBox(this.plans.placements());
    if (this.state.status !== "ready" || this.state.readOnly || laid === null) return;
    this.plans.drawTable(guideGridAround(laid));
  }

  private armedTableView(): ArmedTableView | null {
    const armed = this.state.mode === "table" ? (this.tables?.armedTable ?? null) : null;
    if (!armed) return null;
    const type = this.plans.tableTypes().find((t) => t.id === armed.typeId);
    if (!type) return null;
    const { widthMm, depthMm } = tableTypeSize(type, armed.turn);
    const shown = this.state.armedTable;
    if (
      shown !== null &&
      shown.typeId === armed.typeId &&
      shown.turn === armed.turn &&
      shown.name === type.name &&
      shown.widthMm === widthMm &&
      shown.depthMm === depthMm
    ) {
      return shown;
    }
    return { typeId: armed.typeId, turn: armed.turn, name: type.name, widthMm, depthMm };
  }

  clearRulers(): void {
    this.measure?.clear();
    this.showGuides();
  }

  setNoteTool(tool: NoteToolKind | null): void {
    const current = noteToolOf(this.state.mode);
    if (tool === current) return;
    if (tool === null) {
      this.notes.setTool(null);
      this.update({ mode: "select" });
      return;
    }
    if (this.state.status !== "ready") return;
    if (this.clickQueued()) {
      this.afterQueuedClick.push(() => this.setNoteTool(tool));
      return;
    }
    this.forgetPick();
    if (current === null) {
      this.holdItem(null);
      this.select([]);
    }
    this.notes.setTool(tool);
    this.update({ mode: tool, activeItem: null, heldVehicleIssue: null });
    if (this.hovering) this.notes.hover(this.notePointer(this.pointerNdcX, this.pointerNdcY));
  }

  finishNote(): void {
    if (noteToolOf(this.state.mode) !== null) this.notes.finish();
  }

  private noteDragStart(ndcX: number, ndcY: number): boolean {
    const pointer = this.notePointer(ndcX, ndcY);
    if (!pointer) return false;
    this.notes.press(pointer);
    return true;
  }

  private notePointer(ndcX: number, ndcY: number): NotePointer | null {
    if (!this.groundHit(ndcX, ndcY)) return null;
    const reachLdu = this.handleToleranceLdu(ndcX, ndcY);
    if (this.state.mode !== "ruler") {
      return { x: this.hitX, z: this.hitZ, reachLdu, models: NO_NOTE_MODELS };
    }
    return this.rulerPointer(reachLdu);
  }

  private rulerPointer(reachLdu: number): NotePointer {
    const { ray } = this;
    const layers = this.layers.table();
    let front: PlacedModel | null = null;
    let frontT = Number.POSITIVE_INFINITY;
    for (const model of this.placed.models()) {
      if (layers.isHidden(model.handle.layer)) continue;
      const t = model.rayHit(ray);
      if (t < frontT) {
        frontT = t;
        front = model;
      }
    }
    const x = front ? (ray[0] ?? 0) + (ray[3] ?? 0) * frontT : this.hitX;
    const z = front ? (ray[2] ?? 0) + (ray[5] ?? 0) * frontT : this.hitZ;
    const near = this.noteNeighbours;
    const count = this.placed.over(
      {
        minX: x - reachLdu,
        minY: Number.NEGATIVE_INFINITY,
        minZ: z - reachLdu,
        maxX: x + reachLdu,
        maxY: Number.POSITIVE_INFINITY,
        maxZ: z + reachLdu,
      },
      near,
    );
    const models: NoteModelView[] = front ? [this.noteModel(front, true)] : [];
    for (let m = 0; m < count; m++) {
      const model = near[m];
      if (model && model !== front && !layers.isHidden(model.handle.layer)) {
        models.push(this.noteModel(model, false));
      }
    }
    return { x, z, reachLdu, models };
  }

  private noteModel(model: PlacedModel, under: boolean): NoteModelView {
    const { handle } = model;
    const ref = this.catalog.refs()[handle.refId];
    if (ref === undefined) throw new Error(`placement refId ${handle.refId} has no catalog id`);
    return {
      placement: {
        ref,
        color: handle.colorId,
        x: handle.x,
        z: handle.z,
        yPlates: handle.yPlates,
        rot: handle.rot,
      },
      label: model.placeable.label,
      box: model.box,
      under,
    };
  }

  cycleFillGrid(): void {
    this.update({ fillGridStuds: nextFillGrid(this.state.fillGridStuds) });
    this.reframeFill();
  }

  fillTables(eventTimeMs: number): void {
    if (this.nothingHeld()) {
      this.fillTablesUnheld(eventTimeMs);
      return;
    }
    const fill = this.fillTool;
    const placeable = this.active;
    const planId = this.plans.activePlanId();
    if (!fill || !placeable || this.state.readOnly) return;
    if (this.state.mode !== "place" && !this.borrowingFillPlate) return;
    if (planId === null || fill.drafting) return;
    this.settleOr("fill tables", () => {
      const planTables = this.plans.regionView(planId).tables;
      const tables = planTables.map((top) => top.surface);
      const plates = this.tablePlates(placeable);
      if (plates === null) return;
      const plan = this.plans.plans().find((candidate) => candidate.id === planId);
      const groups = Array.from(
        topOfEachTable(
          planTables,
          this.plans
            .tableJoints(planId)
            .filter((joint) => joint.oneTop)
            .map((joint) => [joint.low, joint.high] as const),
        ),
      );
      const overhang = lduFromMm(plan?.maxOverhangMm ?? 0);
      const extended = overhang > 0 || groups.some((group, i) => group !== i);
      if (plates.length > 0) {
        this.commitTableFill(
          tables,
          plates,
          placeable,
          eventTimeMs,
          extended ? { groups, overhang, grid: null, existing: [] } : null,
        );
        return;
      }
      const gridLdu = this.state.fillGridStuds * STUD_LDU;
      if (extended) {
        if (this.layoutModule.status.state !== "loaded") {
          const why = explained(layoutModuleError(this.layoutModule.status));
          this.update({
            fillDraft: null,
            lastFill: {
              item: placeable.id,
              placed: 0,
              refused: 0,
              alreadyThere: 0,
              reason: reasonLine(why),
            },
          });
          reportRefused(this.outcomes, FILL, why);
          return;
        }
        const grid = fill.tablePitch(placeable.cells, this.ghostRot, gridLdu);
        this.layoutLink.tilingFill(
          {
            held: grid,
            regions: tables.flatMap((t) => [t.minX, t.minZ, t.maxX, t.maxZ]),
            blocked: [],
            plates: [],
            excluded: [],
            limit: MAX_FILL_TILES,
            tops: { groups, overhang, grid, existing: [] },
          },
          this.tableCover,
        );
        fill.layTableTiles(
          placeable.cells,
          this.ghostRot,
          gridLdu,
          this.tableCover.tiles,
          this.tableCover.bare,
        );
      } else {
        fill.layTables(placeable.cells, this.ghostRot, gridLdu, tables);
      }
      this.fillReplaces = false;
      this.commitFill(fill, placeable, eventTimeMs);
    });
  }

  private tablePlates(held: Placeable): ReadonlyArray<TilingPlate> | null {
    if (this.state.fillGridStuds !== OWN_SIZE_FILL_STUDS || !isGroundPlate(held)) return [];
    const gathered = this.refillPlatesOf(held);
    if (gathered === null) {
      this.fillAwaited = { planId: this.plans.activePlanId() ?? "" };
      return null;
    }
    const plates: TilingPlate[] = [];
    const add = (refId: number, placeable: Placeable, rank: number) => {
      for (const turn of [0, 1]) {
        const rot = (this.ghostRot + turn) % QUARTER_TURN_COUNT;
        plates.push(tilingPlate(refId, placeable, rot, rank + turn));
      }
    };
    add(this.activeRefId, held, 0);
    for (const placeable of gathered.placeables) {
      const refId = this.catalog.itemRefId(placeable.id);
      if (refId === null || refId === this.activeRefId || !isGroundPlate(placeable)) continue;
      add(refId, placeable, importedSha256(placeable.id) === null ? 4 : 2);
    }
    return plates;
  }

  private nothingHeld(): boolean {
    return (
      this.active === null &&
      (this.state.activeItem === null || this.state.mode === "track") &&
      this.gesture === null &&
      !this.playView
    );
  }

  tableFillPlate(): TableFillPlate | null {
    if (!this.nothingHeld()) return null;
    const choice = this.tableFillChoice();
    if (choice === null) return null;
    const id = this.catalog.itemIds()[choice.refId];
    if (id === undefined) return null;
    const placeable = this.catalog.placeables()[choice.refId] ?? null;
    const view = this.catalog.itemView(id);
    return {
      item: id,
      label: placeable?.label ?? view?.label ?? id,
      onTable: choice.onTable,
    };
  }

  private fillTablesUnheld(eventTimeMs: number): void {
    const fill = this.fillTool;
    const planId = this.plans.activePlanId();
    const choice = this.tableFillChoice();
    if (!fill || choice === null || planId === null || this.state.readOnly || fill.drafting) return;
    const placeable = this.catalog.placeables()[choice.refId] ?? null;
    if (placeable === null || !this.connectorTables.loaded(placeable)) {
      this.loadTableFillPlate(choice.refId, eventTimeMs);
      return;
    }
    const heldRot = this.ghostRot;
    this.active = placeable;
    this.activeRefId = choice.refId;
    this.ghostRot = choice.rot;
    this.borrowingFillPlate = true;
    try {
      this.fillTables(eventTimeMs);
    } finally {
      this.borrowingFillPlate = false;
      this.active = null;
      this.activeRefId = -1;
      this.ghostRot = heldRot;
    }
    const deferred = this.deferredWork.get("fill tables");
    if (deferred) {
      this.deferredWork.set("fill tables", () => {
        const rot = this.ghostRot;
        this.active = placeable;
        this.activeRefId = choice.refId;
        this.ghostRot = choice.rot;
        this.borrowingFillPlate = true;
        try {
          deferred();
        } finally {
          this.borrowingFillPlate = false;
          this.active = null;
          this.activeRefId = -1;
          this.ghostRot = rot;
        }
      });
    }
  }

  private loadTableFillPlate(refId: number, eventTimeMs: number): void {
    if (this.tableFillLoading) return;
    this.tableFillLoading = true;
    const history = this.history;
    const planId = this.plans.activePlanId();
    this.update({ fillPlateLoads: this.state.fillPlateLoads + 1 });
    void this.catalog
      .load(refId)
      .then((placeable) => this.connectorTables.load(placeable))
      .then(
        () => {
          this.tableFillLoading = false;
          this.update({ fillPlateLoads: this.state.fillPlateLoads + 1 });
          if (
            this.history === history &&
            this.plans.activePlanId() === planId &&
            this.nothingHeld()
          ) {
            this.fillTablesUnheld(eventTimeMs);
          }
        },
        (error: unknown) => {
          this.tableFillLoading = false;
          const id = this.catalog.itemIds()[refId] ?? "";
          this.update({
            fillPlateLoads: this.state.fillPlateLoads + 1,
            catalogError: `${this.labelOf(id)} can't be loaded: ${errorText(error)}`,
          });
        },
      );
  }

  private tableFillChoice(): TableFillChoice | null {
    const planId = this.plans.activePlanId();
    const tables = planId === null ? [] : this.plans.regionView(planId).tables;
    const library = this.libraryBaseplates();
    const onTables = this.commonGroundPlate(
      library,
      tables.map((top) => top.surface),
    );
    if (onTables) return onTables;
    const inWorld = this.commonGroundPlate(library, null);
    if (inWorld) return inWorld;
    return bestLibraryBaseplate(
      library.plates,
      tables.map((top) => top.surface),
    );
  }

  private libraryBaseplates(): {
    readonly plates: ReadonlyArray<LibraryBaseplate>;
    readonly smallest: number;
    readonly roads: ReadonlySet<string>;
  } {
    const plates: LibraryBaseplate[] = [];
    const roads = new Set<string>();
    let smallest = Number.POSITIVE_INFINITY;
    const ids = this.catalog.itemIds();
    const refs = this.catalog.refs();
    for (let refId = 0; refId < ids.length; refId++) {
      const view = this.catalog.itemView(ids[refId] ?? "");
      if (view?.kind === "road-plate") roads.add(refs[refId] ?? "");
      if (view?.kind !== "baseplate") continue;
      smallest = Math.min(smallest, view.studsWide, view.studsDeep);
      plates.push({
        refId,
        ref: refs[refId] ?? "",
        wide: view.studsWide,
        deep: view.studsDeep,
        color: view.color?.code ?? null,
      });
    }
    return { plates, smallest, roads };
  }

  private isRoadPlate(placeable: Placeable, roads: ReadonlySet<string>): boolean {
    if (placeable.kind === "road-plate") return true;
    const part = this.catalog.parts()[placeable.partTransforms.partIndex[0] ?? -1];
    return part !== undefined && roads.has(part.id);
  }

  private commonGroundPlate(
    library: { readonly smallest: number; readonly roads: ReadonlySet<string> },
    tables: ReadonlyArray<TableRect> | null,
  ): TableFillChoice | null {
    const counts = new Map<number, { count: number; area: number; rot: number }>();
    for (const model of this.placed.models()) {
      const { placeable, handle, box } = model;
      const { cells } = placeable;
      if (
        handle.yPlates !== RESTS_ON_TABLE_Y_PLATES ||
        placeable.parts.count !== 1 ||
        this.isRoadPlate(placeable, library.roads) ||
        cells.heightPlates > THINNEST_PLATES ||
        cells.footprintCells === 0 ||
        cells.flatCells !== cells.footprintCells ||
        Math.min(cells.width, cells.depth) < library.smallest
      ) {
        continue;
      }
      if (tables !== null) {
        const x = (box.minX + box.maxX) / 2;
        const z = (box.minZ + box.maxZ) / 2;
        if (!tables.some((t) => x >= t.minX && x < t.maxX && z >= t.minZ && z < t.maxZ)) continue;
      }
      const seen = counts.get(handle.refId);
      if (seen) seen.count++;
      else counts.set(handle.refId, { count: 1, area: cells.footprintCells, rot: handle.rot });
    }
    let best: TableFillChoice | null = null;
    let bestCount = 0;
    let bestArea = 0;
    for (const [refId, seen] of counts) {
      if (seen.count > bestCount || (seen.count === bestCount && seen.area > bestArea)) {
        best = { refId, rot: seen.rot, onTable: tables !== null };
        bestCount = seen.count;
        bestArea = seen.area;
      }
    }
    return best;
  }

  private fillPress: {
    readonly fill: FillTool;
    readonly placeable: Placeable;
    readonly cursor: ReturnType<Editor["fillCursor"]>;
    readonly rot: number;
    reaim: boolean;
  } | null = null;
  private resolvingFillPress = false;
  private ghostAimX = Number.NaN;
  private ghostAimZ = Number.NaN;

  private fillCursor() {
    return {
      ndcX: this.pointerNdcX,
      ndcY: this.pointerNdcY,
      ray: this.ray.slice(),
      hitX: this.hitX,
      hitZ: this.hitZ,
      hoverX: this.hoverX,
      hoverZ: this.hoverZ,
      hovering: this.hovering,
    };
  }

  private setFillCursor(cursor: ReturnType<Editor["fillCursor"]>): void {
    this.pointerNdcX = cursor.ndcX;
    this.pointerNdcY = cursor.ndcY;
    this.ray.set(cursor.ray);
    this.hitX = cursor.hitX;
    this.hitZ = cursor.hitZ;
    this.hoverX = cursor.hoverX;
    this.hoverZ = cursor.hoverZ;
    this.hovering = cursor.hovering;
  }

  private fillDragStart(ndcX: number, ndcY: number): boolean {
    const fill = this.fillTool;
    const placeable = this.active;
    if (!fill || !placeable || this.state.readOnly || !this.groundHit(ndcX, ndcY)) return false;
    const gridLdu = this.state.fillGridStuds * STUD_LDU;
    this.fillPress = null;
    const reaim =
      this.deferredWork.has("aim") ||
      this.deferredWork.get("held ghost") === this.placeHeldGhostNow ||
      (this.query.placement !== null &&
        (this.ghostAimX !== this.hitX || this.ghostAimZ !== this.hitZ));
    let anchor: FillAnchor;
    let pending = false;
    try {
      anchor = this.fillAnchor(placeable);
      pending = anchor.copyYPlates === null && (reaim || this.query.awaitsPublish);
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      anchor = { x: this.hoverX, z: this.hoverZ, copyYPlates: null };
      pending = true;
    }
    if (pending) {
      this.fillPress = {
        fill,
        placeable,
        cursor: { ...this.fillCursor(), hovering: true },
        rot: this.ghostRot,
        reaim,
      };
      anchor = { x: this.hoverX, z: this.hoverZ, copyYPlates: null };
    }
    fill.begin(placeable.cells, this.ghostRot, gridLdu, anchor, this.hitX, this.hitZ);
    this.fillBaseYPlates = anchor.copyYPlates ?? this.query.placement?.pose.yPlates ?? 0;
    this.settleOr("fill align", () => {
      if (this.alignFill(fill)) this.previewFill(fill);
    });
    return true;
  }

  private resolveFillPress(fill: FillTool): boolean {
    const press = this.fillPress;
    if (press === null || press.fill !== fill || !fill.previewing) return false;
    const current = this.fillCursor();
    const ghostRot = this.ghostRot;
    const placeRot = this.placeRot;
    this.setFillCursor(press.cursor);
    this.ghostRot = press.rot;
    this.resolvingFillPress = true;
    try {
      if (press.reaim || (this.query.unpublished && !this.query.searching)) {
        this.placeRot = press.rot;
        this.placeHeldGhost();
        press.reaim = false;
      }
      const anchor = this.fillAnchor(press.placeable);
      if (anchor.copyYPlates === null && (this.query.awaitsPublish || this.query.unpublished)) {
        throw LAYOUT_PENDING;
      }
      fill.reanchor(anchor);
      this.fillBaseYPlates = anchor.copyYPlates ?? this.query.placement?.pose.yPlates ?? 0;
      this.fillPress = null;
      return true;
    } finally {
      this.resolvingFillPress = false;
      this.setFillCursor(current);
      this.ghostRot = ghostRot;
      this.placeRot = placeRot;
    }
  }

  private alignFill(fill: FillTool): boolean {
    const reanchored = this.resolveFillPress(fill);
    if (fill.copyYPlates !== null || !fill.start(this.fillAlignHead)) return reanchored;
    if (this.layoutModule.status.state !== "loaded")
      throw new Error("the layout engine isn't loaded");
    const head = this.fillAlignHead;
    head[8] = this.fillBaseYPlates;
    const area = this.copyBox;
    area.minX = (head[4] ?? 0) - (head[2] ?? 0);
    area.maxX = (head[6] ?? 0) + (head[2] ?? 0);
    area.minZ = (head[5] ?? 0) - (head[3] ?? 0);
    area.maxZ = (head[7] ?? 0) + (head[3] ?? 0);
    area.minY = Number.NEGATIVE_INFINITY;
    area.maxY = Number.POSITIVE_INFINITY;
    const models = this.tileModels;
    const count = this.placed.over(area, models);
    if (this.fillAlignNeighbours.length < count * 6) {
      this.fillAlignNeighbours = new Int32Array(count * 12);
    }
    const beside = this.fillAlignNeighbours;
    const layers = this.layers.table();
    let kept = 0;
    for (let m = 0; m < count; m++) {
      const model = models[m];
      if (!model || layers.isHidden(model.handle.layer)) continue;
      const { x, z, yPlates, rot } = model.handle;
      const cells = model.placeable.cells;
      const lo = this.fillCellMin;
      const hi = this.fillCellMax;
      lo[0] = cells.cellX0 * STUD_LDU;
      lo[2] = cells.cellZ0 * STUD_LDU;
      hi[0] = (cells.cellX0 + cells.width) * STUD_LDU;
      hi[2] = (cells.cellZ0 + cells.depth) * STUD_LDU;
      const box = writePosedWorldBox(this.fillCellBox, x, z, 0, rot, this.fillBeside);
      beside[kept * 6] = box.minX;
      beside[kept * 6 + 1] = box.minZ;
      beside[kept * 6 + 2] = box.maxX;
      beside[kept * 6 + 3] = box.maxZ;
      beside[kept * 6 + 4] = yPlates;
      beside[kept * 6 + 5] = yPlates + cells.heightPlates;
      kept++;
    }
    const input = this.fillAlignInput;
    input.neighbours = beside;
    input.count = kept;
    this.layoutLink.tileAlign(input, this.fillAligned);
    const aligned = fill.align(this.fillAligned[0] ?? 0, this.fillAligned[1] ?? 0);
    return aligned || reanchored;
  }

  private fillAnchor(placeable: Placeable): FillAnchor {
    const copy = this.laidCopyUnderPress(placeable);
    if (copy) return { x: copy.handle.x, z: copy.handle.z, copyYPlates: copy.handle.yPlates };
    this.query.commit();
    const shown = this.query.placement?.pose;
    return shown && shown.rot === this.ghostRot
      ? { x: shown.x, z: shown.z, copyYPlates: null }
      : { x: this.hoverX, z: this.hoverZ, copyYPlates: null };
  }

  private laidCopyUnderPress(placeable: Placeable): PlacedModel | null {
    const press = this.aimedAt(NO_MODELS);
    const box = this.copyBox;
    box.minX = press.x;
    box.maxX = press.x;
    box.minZ = press.z;
    box.maxZ = press.z;
    box.minY = Number.NEGATIVE_INFINITY;
    box.maxY = Number.POSITIVE_INFINITY;
    const models = this.tileModels;
    const count = this.placed.over(box, models);
    const layers = this.layers.table();
    let front: PlacedModel | null = null;
    let frontT = Number.POSITIVE_INFINITY;
    for (let m = 0; m < count; m++) {
      const model = models[m];
      if (!model || layers.isHidden(model.handle.layer)) continue;
      const t = model.rayHit(this.ray);
      if (t < frontT) {
        frontT = t;
        front = model;
      }
    }
    return front && this.sameTile(front.handle, placeable, this.ghostRot) ? front : null;
  }

  private sameTile(handle: PlacementHandle, placeable: Placeable, rot: number): boolean {
    return (
      handle.refId === this.activeRefId &&
      handle.colorId === placeable.worldColor &&
      handle.rot === rot
    );
  }

  private previewFill(fill: FillTool): void {
    const placeable = this.active;
    if (!placeable) return;
    this.backend.setGhost(null);
    this.fillReplaces = true;
    this.settleFill(fill, placeable);
    this.showGuides();
    this.update({ fillDraft: fill.view() });
  }

  private fillDragEnd(fill: FillTool, ndcX: number, ndcY: number, eventTimeMs: number): void {
    this.settleOr("drag end", () => this.endFillDrag(fill, ndcX, ndcY, eventTimeMs));
  }

  private endFillDrag(fill: FillTool, ndcX: number, ndcY: number, eventTimeMs: number): void {
    if (this.groundHit(ndcX, ndcY)) {
      const moved = fill.drag(this.hitX, this.hitZ);
      const aligned = fill.previewing && this.alignFill(fill);
      if (moved || aligned) this.previewFill(fill);
    } else if (this.resolveFillPress(fill)) {
      this.previewFill(fill);
    }
    const settling = this.active;
    if (fill.previewing && settling) {
      this.settleFill(fill, settling);
      if (!fill.overLimit && this.layers.activeLayerReason() === null) {
        fill.requests(
          this.activeRefId,
          settling.worldColor,
          this.ghostRot,
          this.layers.activeLayer(),
        );
      }
    }
    const started = fill.previewing;
    if (fill.cancelled) {
      fill.end();
      return;
    }
    const placeable = this.active;
    if (!started || !placeable) {
      fill.end();
      fill.cancel();
      this.click(ndcX, ndcY, eventTimeMs);
      return;
    }
    this.showHeldGhost(placeable);
    this.fillReplaces = true;
    try {
      this.commitFill(fill, placeable, eventTimeMs);
    } finally {
      this.fillReplaces = false;
    }
    fill.end();
    this.showGuides();
    if (this.hovering) this.rehover();
    else this.settleOr("ghost", () => this.placeGhost());
  }

  private commitTableFill(
    tables: ReadonlyArray<LduRect>,
    plates: ReadonlyArray<TilingPlate>,
    held: Placeable,
    eventTimeMs: number,
    tops: TilingTops | null,
  ): void {
    const layerReason = this.layers.activeLayerReason();
    if (this.layoutModule.status.state !== "loaded" || layerReason !== null) {
      const why = layerReason ?? explained(layoutModuleError(this.layoutModule.status));
      this.update({
        fillDraft: null,
        lastFill: {
          item: held.id,
          placed: 0,
          refused: 0,
          alreadyThere: 0,
          reason: reasonLine(why),
        },
      });
      reportRefused(this.outcomes, FILL, why);
      return;
    }
    const regions = tables.flatMap((t) => [t.minX, t.minZ, t.maxX, t.maxZ]);
    const blocked: number[] = [];
    const models = this.placed.models();
    let footingLength = 1;
    for (const model of models) footingLength += 5 + model.placeable.partBoxes.length;
    const footing = new Float64Array(footingLength);
    footing[0] = held.box.max[1];
    let at = 1;
    for (const model of models) {
      const { x, yPlates, z, rot } = model.handle;
      const parts = model.placeable.partBoxes;
      footing[at++] = x;
      footing[at++] = yPlates;
      footing[at++] = z;
      footing[at++] = rot;
      footing[at++] = parts.length / BOX_FLOATS;
      footing.set(parts, at);
      at += parts.length;
    }
    const sizes = plates.flatMap((p) => [p.wide, p.deep, p.preference]);
    const excluded: number[] = [];
    const topsInput: TilingTops | null = tops
      ? {
          ...tops,
          existing: Array.from(this.placed.models()).flatMap((model) =>
            isGroundPlate(model.placeable) && model.handle.yPlates === RESTS_ON_TABLE_Y_PLATES
              ? [model.box.minX, model.box.minZ, model.box.maxX, model.box.maxZ]
              : [],
          ),
        }
      : null;
    const layer = this.layers.activeLayer();
    const cover = this.tableCover;
    let requests: PlacementRequest[] = [];
    let heldCount = 0;
    let other = 0;
    let refused = 0;
    let dropped = 0;
    let cause: Reason | null = null;
    let refusal: string | null = null;
    let blockedBare = 0;
    for (let retrying = false; ; retrying = true) {
      this.layoutLink.tilingFill(
        {
          held: [held.cells.width, held.cells.depth],
          regions,
          blocked,
          plates: sizes,
          excluded,
          limit: MAX_FILL_TILES,
          footing,
          ...(topsInput ? { tops: topsInput } : {}),
        },
        cover,
      );
      requests = [];
      heldCount = 0;
      other = 0;
      refused = 0;
      dropped = 0;
      const rejects: number[] = [];
      const blocks: number[] = [];
      for (let t = 0; t < cover.tiles.length; t += TILING_TILE_WORDS) {
        const plate = plates[cover.tiles[t] ?? -1];
        if (!plate) continue;
        const x = (cover.tiles[t + 1] ?? 0) + plate.offsetX;
        const z = (cover.tiles[t + 2] ?? 0) + plate.offsetZ;
        const check = this.checkPlacement(
          plate.placeable,
          x,
          z,
          plate.rot,
          this.downRayAt(x, z),
          this.placedRoads,
        );
        if (placementRefused(check, "refused") || check.yPlates !== RESTS_ON_TABLE_Y_PLATES) {
          refused++;
          if (refusal === null) {
            const why = placementRefusal(check, "refused");
            cause =
              why !== null && typeof why !== "string"
                ? ledBy(why, memberSubject(plate.placeable.label))
                : null;
            refusal = cause
              ? reasonText(cause)
              : typeof why === "string"
                ? why
                : "it doesn't fit there";
          }
          const left = x - plate.offsetX;
          const top = z - plate.offsetZ;
          dropped += plate.wide * plate.deep;
          if (!retrying && !this.banRefusedAt(plates, plate, left, top, rejects)) {
            blocks.push(left, top, left + STUD_LDU, top + STUD_LDU);
          }
          continue;
        }
        if (plate.refId === this.activeRefId) heldCount++;
        else other++;
        requests.push({
          placement: null,
          to: {
            refId: plate.refId,
            colorId: plate.placeable.worldColor,
            x,
            z,
            yPlates: check.yPlates,
            rot: plate.rot,
            layer,
            group: null,
          },
        });
      }
      if (retrying || (rejects.length === 0 && blocks.length === 0)) break;
      for (const word of rejects) excluded.push(word);
      for (const word of blocks) blocked.push(word);
      blockedBare += blockedStudsInTables(blocks, tables);
    }
    const there = topsInput ? (cover.existing ?? 0) : this.platesAlreadyOn(tables);
    const result: FillResult = {
      item: held.id,
      placed: requests.length,
      refused,
      alreadyThere: there,
      reason:
        requests.length === 0 && there === 0
          ? (refusal ?? `No whole ${held.label} fits there.`)
          : refusal,
      leftovers: { held: heldCount, other, bareStuds: cover.bare + dropped + blockedBare },
    };
    const extra = fillSkips(result, cause, held);
    if (requests.length > 0) this.dropFill(requests, eventTimeMs, extra, this.fillJoins(requests));
    else this.outcomes.report(FILL, emptyFillOutcome(result, extra));
    this.update({ fillDraft: null, lastFill: result });
  }

  private banRefusedAt(
    plates: ReadonlyArray<TilingPlate>,
    refusedPlate: TilingPlate,
    left: number,
    top: number,
    bans: number[],
  ): boolean {
    let open = false;
    for (let k = 0; k < plates.length; k++) {
      const plate = plates[k];
      if (!plate || plate.wide > refusedPlate.wide || plate.deep > refusedPlate.deep) continue;
      const x = left + plate.offsetX;
      const z = top + plate.offsetZ;
      const check = this.checkPlacement(
        plate.placeable,
        x,
        z,
        plate.rot,
        this.downRayAt(x, z),
        this.placedRoads,
      );
      if (placementRefused(check, "refused") || check.yPlates !== RESTS_ON_TABLE_Y_PLATES) {
        bans.push(left, top, k);
      } else {
        open = true;
      }
    }
    return open;
  }

  private platesAlreadyOn(tables: ReadonlyArray<LduRect>): number {
    let there = 0;
    for (const model of this.placed.models()) {
      if (!isGroundPlate(model.placeable) || model.handle.yPlates !== RESTS_ON_TABLE_Y_PLATES)
        continue;
      const { minX, minZ, maxX, maxZ } = model.box;
      if (tables.some((t) => minX >= t.minX && maxX <= t.maxX && minZ >= t.minZ && maxZ <= t.maxZ))
        there++;
    }
    return there;
  }

  private commitFill(fill: FillTool, placeable: Placeable, eventTimeMs: number): void {
    if (fill.overLimit) {
      const reason = `${fill.wanted.toLocaleString("en")} tiles is too many for one fill (at most ${MAX_FILL_TILES.toLocaleString("en")})`;
      fill.cancel();
      this.update({
        fillDraft: null,
        lastFill: { item: placeable.id, placed: 0, refused: 0, alreadyThere: 0, reason },
      });
      reportRefused(this.outcomes, FILL, explained(reason));
      return;
    }
    const { text: refusal, cause } = this.settleFill(fill, placeable);
    const layerReason = this.layers.activeLayerReason();
    const replacements = this.fillReplacements();
    if (layerReason !== null) {
      fill.cancel();
      this.update({
        fillDraft: null,
        lastFill: {
          item: placeable.id,
          placed: 0,
          refused: 0,
          alreadyThere: 0,
          reason: reasonLine(layerReason),
        },
      });
      reportRefused(this.outcomes, FILL, layerReason);
      return;
    }
    const layer = this.layers.activeLayer();
    const placed = fill.requests(this.activeRefId, placeable.worldColor, this.ghostRot, layer);
    const requests = placed.length > 0 ? [...replacements, ...placed] : placed;
    const result: FillResult = {
      item: placeable.id,
      placed: placed.length,
      refused: fill.refused,
      alreadyThere: fill.alreadyThere,
      reason: fill.laid === 0 ? `No whole ${placeable.label} fits there.` : refusal,
    };
    const joins = requests.length > 0 && this.fillJoins(requests);
    fill.cancel();
    const extra = fillSkips(result, cause, placeable);
    if (requests.length > 0) {
      this.keepPlacedChain(placeable.id);
      this.dropFill(requests, eventTimeMs, extra, joins);
    } else this.outcomes.report(FILL, emptyFillOutcome(result, extra));
    fill.cancel();
    this.update({ fillDraft: null, lastFill: result });
  }

  private dropFill(
    requests: Parameters<EditHistory["commit"]>[1],
    eventTimeMs: number,
    extra: EditExtra,
    joins: boolean,
  ): void {
    this.dropping = true;
    try {
      const edit = this.history.commit("fill", requests);
      const used = this.borrowingFillPlate ? (this.active?.id ?? null) : this.state.activeItem;
      this.groupJoins = joins;
      this.show(edit, eventTimeMs, undefined, used, extra);
    } finally {
      this.dropping = false;
    }
  }

  private cancelFill(): void {
    if (!this.fillTool?.drafting || this.fillTool.cancelled) return;
    this.fillTool.cancel();
    const active = this.active;
    if (active) this.showHeldGhost(active);
    this.showGuides();
    this.update({ fillDraft: null });
    if (active && this.hovering) this.rehover();
    else this.settleOr("ghost", () => this.placeGhost());
  }

  private reframeFill(): void {
    const fill = this.fillTool;
    const placeable = this.active;
    if (!fill?.drafting || fill.cancelled || !placeable) return;
    const gridLdu = this.state.fillGridStuds * STUD_LDU;
    const reframed = fill.reframe(placeable.cells, this.ghostRot, gridLdu);
    this.settleOr("fill align", () => {
      if (this.alignFill(fill) || reframed) this.previewFill(fill);
    });
  }

  private settleFill(fill: FillTool, placeable: Placeable): SettledFill {
    const rot = this.ghostRot;
    let reason: string | null = null;
    let cause: Reason | null = null;
    const { placedRoads } = this;
    const copyYPlates = fill.copyYPlates;
    this.fillLifted.clear();
    this.fillRefills.length = 0;
    this.fillSpans.length = 0;
    this.fillSpanTiles.clear();
    this.fillEarlierKey = 0;
    this.fillEarlierTiles = 0;
    this.clearFillSpanChunks();
    fill.replacing(0);
    let waits = false;
    for (let tile = 0; tile < fill.laid; tile++) {
      const x = fill.xAt(tile);
      const z = fill.zAt(tile);
      if (copyYPlates !== null && this.laidCopyAt(placeable, x, z, rot, copyYPlates)) {
        fill.settle(tile, copyYPlates, "already-there");
        this.noteFillEarlier(fill, tile);
        continue;
      }
      this.fillEarlierKeyBefore = this.fillEarlierKey;
      const memo = this.fillReplaces ? this.memoizedFillTile(tile, placeable, x, z, rot) : null;
      if (memo) {
        this.replayFillTile(fill, memo);
        if (memo.reason !== null && reason === null) {
          cause = memo.cause;
          reason = memo.reason;
        }
        this.noteFillEarlier(fill, tile);
        continue;
      }
      const liftedBefore = this.fillLifted.size;
      const refillBefore = this.fillRefills.length;
      const spansBefore = this.fillSpans.length;
      const check = this.unlessLayoutWaitsFor(() =>
        this.checkPlacement(placeable, x, z, rot, this.downRayAt(x, z), placedRoads),
      );
      if (check === null) {
        waits = true;
        continue;
      }
      const there =
        placementRefused(check, "refused") && this.alreadyPlacedAt(placeable, x, z, rot);
      this.fillLiftReason = null;
      const refused =
        placementRefused(check, "refused") &&
        !there &&
        !(this.fillReplaces && this.fillReplacesUnder(placeable, tile, x, z, rot, check.yPlates));
      if (refused && !there && (reason === null || this.fillLiftReason !== null)) {
        const refusal = this.fillLiftReason ?? placementRefusal(check, "refused");
        if (refusal !== null && typeof refusal !== "string") {
          cause = ledBy(refusal, memberSubject(placeable.label));
          reason = reasonText(cause);
        } else {
          reason = refusal;
        }
      }
      const state = there ? "already-there" : refused ? "refused" : "free";
      fill.settle(tile, check.yPlates, state);
      this.fillEarlierKey = (Math.imul(this.fillEarlierKey, 31) + x * 7 + z + 1) | 0;
      if (this.fillReplaces) {
        this.rememberFillTile(
          tile,
          placeable,
          x,
          z,
          rot,
          check.yPlates,
          state,
          liftedBefore,
          refillBefore,
          spansBefore,
          refused && !there ? reason : null,
          refused && !there ? cause : null,
        );
      }
      this.noteFillEarlier(fill, tile);
    }
    if (waits) throw LAYOUT_PENDING;
    if (this.fillReplaces) this.dropOverlappingFillRefills(fill, placeable);
    fill.replacing(this.fillLifted.size);
    return { text: reason, cause };
  }

  private dropOverlappingFillRefills(fill: FillTool, placeable: Placeable): void {
    if (this.fillRefills.length === 0) return;
    let kept = 0;
    for (let s = 0; s < this.fillSpans.length; s++) {
      const span = this.fillSpans[s];
      if (!span) continue;
      if (this.fillRefillsFit(fill, span, placeable)) {
        this.fillSpans[kept++] = span;
        continue;
      }
      this.fillSpanTiles.delete(span.tile);
      fill.settle(span.tile, fill.yAt(span.tile), "refused");
      const memo = this.fillTileMemo.get(fill.xAt(span.tile), fill.zAt(span.tile));
      if (memo) {
        memo.state = "refused";
        memo.span = null;
        memo.lifted.clear();
        memo.refills.length = 0;
      }
    }
    if (kept === this.fillSpans.length) return;
    this.fillSpans.length = kept;
    this.rebuildFillLifts();
    this.fillEarlierTiles = 0;
    for (let tile = 0; tile < fill.laid; tile++) this.noteFillEarlier(fill, tile);
  }

  private rebuildFillLifts(): void {
    const lifted = this.fillRebuiltLifts;
    lifted.clear();
    const refills = this.fillRebuiltRefills;
    refills.length = 0;
    for (let s = 0; s < this.fillSpans.length; s++) {
      const span = this.fillSpans[s];
      if (!span) continue;
      const liftedFrom = lifted.size;
      const refillFrom = refills.length;
      for (let i = span.liftedFrom; i < span.liftedTo; i++) {
        const model = this.fillLifted.modelAt(i);
        if (model) lifted.add(this.fillLifted.ownerAt(i), model);
      }
      for (let r = span.refillFrom; r < span.refillTo; r++) {
        const refill = this.fillRefills[r];
        if (refill) refills.push(refill);
      }
      this.fillSpans[s] = {
        tile: span.tile,
        liftedFrom,
        liftedTo: lifted.size,
        refillFrom,
        refillTo: refills.length,
        held: span.held,
        heldRot: span.heldRot,
      };
    }
    this.fillLifted.copyFrom(lifted);
    this.clearFillSpanChunks();
    for (let s = 0; s < this.fillSpans.length; s++) {
      const span = this.fillSpans[s];
      if (!span) continue;
      if (s >= this.fillEarlierSpanX.length) {
        const grown = this.fillEarlierSpanX.length * 2;
        this.fillEarlierSpanX = grownInt32(this.fillEarlierSpanX, grown);
        this.fillEarlierSpanZ = grownInt32(this.fillEarlierSpanZ, grown);
      }
      this.fillEarlierSpanX[s] = span.held.pose.x;
      this.fillEarlierSpanZ[s] = span.held.pose.z;
      this.indexFillSpan(span);
    }
    this.fillRefills.length = 0;
    for (let r = 0; r < refills.length; r++) {
      const refill = refills[r];
      if (refill) this.fillRefills.push(refill);
    }
  }

  private memoizedFillTile(
    tile: number,
    placeable: Placeable,
    x: number,
    z: number,
    rot: number,
  ): FillTileMemo | null {
    const memo = this.fillTileMemo.get(x, z);
    if (
      !memo ||
      memo.placeable !== placeable ||
      memo.x !== x ||
      memo.z !== z ||
      memo.rot !== rot ||
      memo.revision !== this.search.revision() ||
      memo.trackRevision !==
        (this.trackWorld.drawing()?.laidSetsRevision ?? NO_LAID_DRAWING_REVISION) ||
      memo.earlier !== this.fillLifted.size ||
      memo.earlierSpan !== this.fillSpans.length ||
      memo.earlierKey !== this.fillEarlierKey ||
      !memo.sameEarlier(
        this.fillEarlierTiles,
        this.fillEarlierX,
        this.fillEarlierZ,
        this.fillEarlierY,
        this.fillEarlierState,
        this.fillSpans.length,
        this.fillEarlierSpanX,
        this.fillEarlierSpanZ,
        this.fillLifted,
      )
    ) {
      return null;
    }
    memo.tile = tile;
    return memo;
  }

  private noteFillEarlier(fill: FillTool, tile: number): void {
    const at = this.fillEarlierTiles;
    if (at === this.fillEarlierX.length) {
      const grown = at * 2;
      this.fillEarlierX = grownInt32(this.fillEarlierX, grown);
      this.fillEarlierZ = grownInt32(this.fillEarlierZ, grown);
      this.fillEarlierY = grownInt32(this.fillEarlierY, grown);
      const state = new Uint8Array(grown);
      state.set(this.fillEarlierState);
      this.fillEarlierState = state;
    }
    this.fillEarlierX[at] = fill.xAt(tile);
    this.fillEarlierZ[at] = fill.zAt(tile);
    this.fillEarlierY[at] = fill.yAt(tile);
    this.fillEarlierState[at] = fill.stateCodeAt(tile);
    this.fillEarlierTiles = at + 1;
  }

  private noteFillEarlierSpan(span: FillLiftSpan): void {
    const at = this.fillSpans.length - 1;
    if (at >= this.fillEarlierSpanX.length) {
      const grown = this.fillEarlierSpanX.length * 2;
      this.fillEarlierSpanX = grownInt32(this.fillEarlierSpanX, grown);
      this.fillEarlierSpanZ = grownInt32(this.fillEarlierSpanZ, grown);
    }
    this.fillEarlierSpanX[at] = span.held.pose.x;
    this.fillEarlierSpanZ[at] = span.held.pose.z;
  }

  private rememberFillTile(
    tile: number,
    placeable: Placeable,
    x: number,
    z: number,
    rot: number,
    yPlates: number,
    state: FillTileState,
    liftedFrom: number,
    refillFrom: number,
    spansFrom: number,
    reason: string | null,
    cause: Reason | null,
  ): void {
    let memo = this.fillTileMemo.get(x, z);
    if (!memo) {
      if (this.fillTileMemo.size >= MAX_FILL_TILES * 2) this.fillTileMemo.clear();
      memo = new FillTileMemo();
      this.fillTileMemo.set(x, z, memo);
    }
    memo.placeable = placeable;
    memo.tile = tile;
    memo.x = x;
    memo.z = z;
    memo.rot = rot;
    memo.yPlates = yPlates;
    memo.state = state;
    memo.revision = this.search.revision();
    memo.trackRevision = this.trackWorld.drawing()?.laidSetsRevision ?? NO_LAID_DRAWING_REVISION;
    memo.earlier = liftedFrom;
    memo.earlierSpan = spansFrom;
    memo.earlierKey = this.fillEarlierKeyBefore;
    memo.rememberEarlier(
      this.fillEarlierTiles,
      this.fillEarlierX,
      this.fillEarlierZ,
      this.fillEarlierY,
      this.fillEarlierState,
      spansFrom,
      this.fillEarlierSpanX,
      this.fillEarlierSpanZ,
      this.fillLifted,
    );
    memo.reason = reason;
    memo.cause = cause;
    memo.lifted.clear();
    for (let i = liftedFrom; i < this.fillLifted.size; i++) {
      const model = this.fillLifted.modelAt(i);
      if (model) memo.lifted.add(this.fillLifted.ownerAt(i), model);
    }
    memo.refills.length = 0;
    for (let r = refillFrom; r < this.fillRefills.length; r++) {
      const refill = this.fillRefills[r];
      if (refill) memo.refills.push(refill);
    }
    memo.span = this.fillSpans.length > spansFrom ? (this.fillSpans[spansFrom] ?? null) : null;
  }

  private replayFillTile(fill: FillTool, memo: FillTileMemo): void {
    const liftedFrom = this.fillLifted.size;
    const refillFrom = this.fillRefills.length;
    for (let i = 0; i < memo.lifted.size; i++) {
      const model = memo.lifted.modelAt(i);
      if (model) this.fillLifted.add(memo.lifted.ownerAt(i), model);
    }
    for (let r = 0; r < memo.refills.length; r++) {
      const refill = memo.refills[r];
      if (refill) this.fillRefills.push(refill);
    }
    const span = memo.span;
    if (span) {
      const held = (this.fillHeld[this.fillSpans.length] ??= new HeldSupport(
        span.held.placeable,
      )).at(span.held.placeable, memo.x, memo.z, memo.yPlates * PLATE_LDU, memo.rot);
      const replayed = (memo.replayed ??= {
        tile: memo.tile,
        liftedFrom,
        liftedTo: this.fillLifted.size,
        refillFrom,
        refillTo: this.fillRefills.length,
        held,
        heldRot: memo.rot,
      });
      replayed.tile = memo.tile;
      replayed.liftedFrom = liftedFrom;
      replayed.liftedTo = this.fillLifted.size;
      replayed.refillFrom = refillFrom;
      replayed.refillTo = this.fillRefills.length;
      replayed.held = held;
      replayed.heldRot = memo.rot;
      this.fillSpans.push(replayed);
      this.fillSpanTiles.add(memo.tile);
      this.fillEarlierKey = (Math.imul(this.fillEarlierKey, 31) + memo.x + memo.z + 1) | 0;
      this.noteFillEarlierSpan(replayed);
      this.indexFillSpan(replayed);
    }
    fill.settle(memo.tile, memo.yPlates, memo.state);
    this.fillEarlierKey = (Math.imul(this.fillEarlierKey, 31) + memo.x * 7 + memo.z + 1) | 0;
  }

  private fillReplacesUnder(
    placeable: Placeable,
    tile: number,
    x: number,
    z: number,
    rot: number,
    yPlates: number,
  ): boolean {
    const connected = this.connectedOf(placeable);
    const pose = this.fillPose;
    pose.x = x;
    pose.z = z;
    pose.rot = rot;
    pose.yPlates = yPlates;
    this.nearbyFillHeld(placeable, pose);
    const lift = this.liftUnder(
      placeable,
      connected,
      pose,
      this.stepLift,
      NO_SEARCH_IDS,
      this.fillLifted,
    );
    if (lift.kind === "withheld") {
      this.fillLiftReason = lift.reason;
      return false;
    }
    if (lift.kind !== "lifts") return false;
    const lifted = lift.lifted;
    for (let i = 0; i < lifted.size; i++) {
      const model = lifted.modelAt(i);
      if (!model || this.fillLifted.has(model)) return false;
    }
    const liftedFrom = this.fillLifted.size;
    const refillFrom = this.fillRefills.length;
    const tops = partTopsLdu(placeable);
    const baseTopLdu = tops[BASE_TOP] ?? 0;
    if ((tops[HIGHEST_TOP] ?? 0) > baseTopLdu) {
      const refill = this.liftRefill;
      refill.begin();
      refill.step(0, 0);
      this.refillPending = false;
      const found = this.refillUnder(connected, pose, lifted);
      if (found === NO_REFILL && this.refillPending) return false;
      if (found === 0) {
        const refills = this.refillRequests(lifted);
        for (let r = 0; r < refills.length; r++) {
          const request = refills[r];
          if (request) this.fillRefills.push(request);
        }
      }
    }
    for (let i = 0; i < lifted.size; i++) {
      const model = lifted.modelAt(i);
      if (model) this.fillLifted.add(lifted.ownerAt(i), model);
    }
    const held = (this.fillHeld[this.fillSpans.length] ??= new HeldSupport(placeable)).at(
      placeable,
      x,
      z,
      yPlates * PLATE_LDU,
      rot,
    );
    const span: FillLiftSpan = {
      tile,
      liftedFrom,
      liftedTo: this.fillLifted.size,
      refillFrom,
      refillTo: this.fillRefills.length,
      held,
      heldRot: rot,
    };
    this.fillSpans.push(span);
    this.fillSpanTiles.add(tile);
    this.fillEarlierKey = (Math.imul(this.fillEarlierKey, 31) + x + z + 1) | 0;
    this.noteFillEarlierSpan(span);
    this.indexFillSpan(span);
    this.fillTool?.replacing(this.fillLifted.size);
    return true;
  }

  private nearbyFillHeld(placeable: Placeable, pose: LatticePose): void {
    const also = this.fillAlsoHeld;
    also.length = 0;
    const box = writePosedWorldBox(
      placeable.box,
      pose.x,
      pose.z,
      pose.yPlates * PLATE_LDU,
      pose.rot,
      this.fillHeldBox,
    );
    const seen = this.fillSeenSpans;
    seen.clear();
    const x0 = Math.floor((box.minX - LIFT_TRACK_REACH_LDU) / CHUNK_LDU);
    const x1 = Math.floor((box.maxX + LIFT_TRACK_REACH_LDU) / CHUNK_LDU);
    const z0 = Math.floor((box.minZ - LIFT_TRACK_REACH_LDU) / CHUNK_LDU);
    const z1 = Math.floor((box.maxZ + LIFT_TRACK_REACH_LDU) / CHUNK_LDU);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        const spans = this.fillSpanChunks.get(cx, cz);
        if (!spans) continue;
        for (let s = 0; s < spans.length; s++) {
          const span = spans[s];
          if (!span || seen.has(span.tile)) continue;
          seen.add(span.tile);
          if (this.nearFill(box, span.held.box)) also.push(span.held);
        }
      }
    }
  }

  private indexFillSpan(span: FillLiftSpan): void {
    const box = span.held.box;
    const x0 = Math.floor(box.minX / CHUNK_LDU);
    const x1 = Math.floor(box.maxX / CHUNK_LDU);
    const z0 = Math.floor(box.minZ / CHUNK_LDU);
    const z1 = Math.floor(box.maxZ / CHUNK_LDU);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cz = z0; cz <= z1; cz++) {
        this.fillSpanChunks.add(cx, cz, span);
      }
    }
  }

  private clearFillSpanChunks(): void {
    this.fillSpanChunks.clear();
  }

  private fillRefillsFit(fill: FillTool, span: FillLiftSpan, placeable: Placeable): boolean {
    if (span.refillFrom === span.refillTo) return true;
    const staged = this.fillStaged;
    staged.length = 0;
    try {
      this.stageFillTile(staged, placeable, span.held);
      const seen = this.fillSeenSpans;
      seen.clear();
      const box = span.held.box;
      const x0 = Math.floor((box.minX - LIFT_TRACK_REACH_LDU) / CHUNK_LDU);
      const x1 = Math.floor((box.maxX + LIFT_TRACK_REACH_LDU) / CHUNK_LDU);
      const z0 = Math.floor((box.minZ - LIFT_TRACK_REACH_LDU) / CHUNK_LDU);
      const z1 = Math.floor((box.maxZ + LIFT_TRACK_REACH_LDU) / CHUNK_LDU);
      for (let cx = x0; cx <= x1; cx++) {
        for (let cz = z0; cz <= z1; cz++) {
          const spans = this.fillSpanChunks.get(cx, cz);
          if (!spans) continue;
          for (let s = 0; s < spans.length; s++) {
            const other = spans[s];
            if (!other || other === span || seen.has(other.tile)) continue;
            seen.add(other.tile);
            if (!this.nearFill(box, other.held.box)) continue;
            this.stageFillTile(staged, placeable, other.held);
            for (let r = other.refillFrom; r < other.refillTo; r++) {
              const refill = this.fillRefills[r]?.to;
              if (refill) this.stageFillRefill(staged, refill);
            }
          }
        }
      }
      for (let tile = 0; tile < fill.laid; tile++) {
        if (tile === span.tile || !fill.places(tile) || this.fillSpanAt(tile)) continue;
        const x = fill.xAt(tile);
        const z = fill.zAt(tile);
        const yPlates = fill.yAt(tile);
        const held = (this.fillFreeHeld ??= new HeldSupport(placeable)).at(
          placeable,
          x,
          z,
          yPlates * PLATE_LDU,
          span.heldRot,
        );
        if (!this.nearFill(span.held.box, held.box)) continue;
        this.stageFillTile(staged, placeable, held);
      }
      for (let r = span.refillFrom; r < span.refillTo; r++) {
        const refill = this.fillRefills[r]?.to;
        if (!refill) continue;
        const plate = this.catalog.placeables()[refill.refId];
        if (!plate) return false;
        const connected = this.connectedOf(plate);
        const pose = this.fillRefillPose;
        pose.x = refill.x;
        pose.z = refill.z;
        pose.yPlates = refill.yPlates;
        pose.rot = refill.rot;
        this.fillRefillBody = connected;
        this.fillRefillAt = pose;
        this.search.withdrawn(this.fillLifted.owners, this.checkFillRefill);
        if (!this.fillRefillAccepted) return false;
      }
      return true;
    } finally {
      for (let i = 0; i < staged.length; i++) {
        const id = staged[i];
        if (id !== undefined) this.search.remove(id);
      }
    }
  }

  private nearFill(a: WorldBox, b: WorldBox): boolean {
    return (
      a.minX - LIFT_TRACK_REACH_LDU <= b.maxX &&
      b.minX <= a.maxX + LIFT_TRACK_REACH_LDU &&
      a.minZ - LIFT_TRACK_REACH_LDU <= b.maxZ &&
      b.minZ <= a.maxZ + LIFT_TRACK_REACH_LDU
    );
  }

  private fillSpanAt(tile: number): boolean {
    return this.fillSpanTiles.has(tile);
  }

  private stageFillTile(staged: number[], placeable: Placeable, held: HeldSupport): void {
    const id = FILL_STAGED_PLACEMENT - staged.length;
    this.search.add(id, this.connectedOf(placeable), held.pose, placeable.id);
    staged.push(id);
  }

  private stageFillRefill(staged: number[], refill: NonNullable<PlacementRequest["to"]>): void {
    const plate = this.catalog.placeables()[refill.refId];
    if (!plate) return;
    const id = FILL_STAGED_PLACEMENT - staged.length;
    this.search.add(id, this.connectedOf(plate), refill, plate.id);
    staged.push(id);
  }

  private fillReplacements(): PlacementRequest[] {
    const requests: PlacementRequest[] = [];
    if (!this.fillReplaces) return requests;
    for (let i = 0; i < this.fillLifted.size; i++) {
      const model = this.fillLifted.modelAt(i);
      if (model) requests.push({ placement: model.placement, to: null });
    }
    for (let r = 0; r < this.fillRefills.length; r++) {
      const request = this.fillRefills[r];
      if (request) requests.push(request);
    }
    return requests;
  }

  private laidCopyAt(
    placeable: Placeable,
    x: number,
    z: number,
    rot: number,
    yPlates: number,
  ): boolean {
    const floats = this.copyBoxFloats;
    posedBoxInto(placeable.box, x, z, yPlates * PLATE_LDU, rot, floats);
    const box = this.copyBox;
    box.minX = floats[BOX_MIN_X] ?? 0;
    box.minY = floats[BOX_MIN_Y] ?? 0;
    box.minZ = floats[BOX_MIN_Z] ?? 0;
    box.maxX = floats[BOX_MAX_X] ?? 0;
    box.maxY = floats[BOX_MAX_Y] ?? 0;
    box.maxZ = floats[BOX_MAX_Z] ?? 0;
    const models = this.tileModels;
    const count = this.placed.over(box, models);
    for (let m = 0; m < count; m++) {
      const handle = models[m]?.handle;
      if (
        handle &&
        handle.x === x &&
        handle.z === z &&
        handle.yPlates === yPlates &&
        this.sameTile(handle, placeable, rot)
      ) {
        return true;
      }
    }
    return false;
  }

  private alreadyPlacedAt(placeable: Placeable, x: number, z: number, rot: number): boolean {
    const models = this.tileModels;
    const count = this.placed.over(posedBox(placeable.box, x, z, 0, rot), models);
    for (let m = 0; m < count; m++) {
      const handle = models[m]?.handle;
      if (handle && this.sameTile(handle, placeable, rot) && handle.x === x && handle.z === z) {
        return true;
      }
    }
    return false;
  }

  private downRayAt(x: number, z: number): Float64Array {
    const ray = this.tileRay;
    ray[0] = x;
    ray[1] = DOWN_RAY_FROM_LDU;
    ray[2] = z;
    ray[3] = 0;
    ray[4] = -1;
    ray[5] = 0;
    return ray;
  }

  projectLabels(out: Float64Array): void {
    const { labels } = this.state;
    const count = Math.min(labels.length, Math.floor(out.length / PROJECTION_FLOATS));
    for (let i = 0; i < count; i++) {
      const label = labels[i];
      if (!label) continue;
      this.backend.projectToNdc(label.x, label.y, label.z, out, i * PROJECTION_FLOATS);
    }
  }

  private rulerDragStart(ndcX: number, ndcY: number): boolean {
    const measure = this.measure;
    if (!measure || !this.groundHit(ndcX, ndcY)) return false;
    measure.begin(this.hoverX, this.hoverZ);
    this.showGuides();
    return true;
  }

  private tableDragStart(ndcX: number, ndcY: number): boolean {
    const tables = this.tables;
    if (!tables || !this.groundHit(ndcX, ndcY)) return false;
    tables.begin(this.hitX, this.hitZ, this.handleToleranceLdu(ndcX, ndcY));
    this.showGuides();
    return true;
  }

  private handleToleranceLdu(ndcX: number, ndcY: number): number {
    const x = this.hitX;
    const z = this.hitZ;
    const widthPx = this.canvas?.clientWidth ?? 0;
    if (
      widthPx > 0 &&
      this.keptAim &&
      this.aimStillKept() &&
      ndcX === this.keptAimNdcX &&
      ndcY === this.keptAimNdcY
    ) {
      const reach = this.screenReachLdu(TRACK_END_PICK_PX, this.keptAimPlaneY);
      return Math.max(STUD_LDU, (reach * HANDLE_TOLERANCE_PX) / TRACK_END_PICK_PX);
    }
    const reached = widthPx > 0 && this.groundHit(ndcX + (2 * HANDLE_TOLERANCE_PX) / widthPx, ndcY);
    const tolerance = reached ? planeHypot(this.hitX - x, this.hitZ - z) : 0;
    this.groundHit(ndcX, ndcY);
    return Math.max(STUD_LDU, tolerance);
  }

  private plansChanged(): void {
    this.update({ activePlan: this.plans.activePlanId() });
    if (!this.mappingRequested && this.plans.plans().length > 0) void this.mapParts();
    this.reportPlans();
    this.settleOr("plan guides", () => {
      if (this.state.mode === "table" && this.tables?.planChanged()) this.showGuides();
    });
  }

  private reportPlans(): void {
    const regions = this.plans.plans();
    const activePlanId = this.plans.activePlanId();
    const tableTypes = this.plans.tableTypes();
    const reported = this.reportedPlans;
    if (
      regions === reported.regions &&
      activePlanId === reported.activePlanId &&
      tableTypes === reported.tableTypes
    ) {
      return;
    }
    this.reportedPlans = { regions, activePlanId, tableTypes };
    this.session.plansEdited(this.reportedPlans);
  }

  private async mapParts(): Promise<void> {
    this.mappingRequested = true;
    try {
      this.facts.mapWith(await this.loader.loadCrosswalk(EDITOR_LOD));
      this.queueFactFlush();
      const elementsLoaded = await this.realElements.load();
      this.catalogRecovered("parts-list");
      if (!elementsLoaded) return;
      this.facts.checkElementsWith((placeable) => this.elementCountsOf(placeable));
      this.plans.describeElementsWith((ref) => this.describeElements(ref));
      this.plans.realSetsWith((ref) => this.catalog.realSetOf(ref));
      this.queueFactFlush();
    } catch (error) {
      this.mappingRequested = false;
      this.catalogFailed(
        "parts-list",
        `shop part numbers for the parts list didn't load: ${errorText(error)}`,
      );
    }
  }

  private elementCountsOf(placeable: Placeable): ElementCounts | null {
    const known = this.elementCounts.known(placeable);
    if (known) return known;
    const result = this.realElements.checked(placeable);
    return (
      result &&
      this.elementCounts.remember(
        placeable,
        result,
        this.realElements.standIns(),
        this.officialSetOf(placeable.id),
      )
    );
  }

  private officialSetOf(ref: string): string | null {
    return this.catalog.pinnedSetOf(ref);
  }

  private describeElements(ref: string): RealElementsDescription | null {
    const placeable = this.catalog.placeables()[this.catalog.refs().indexOf(ref)];
    const result = placeable ? this.realElements.checked(placeable) : null;
    if (!result) return null;
    return describeRealElements(
      result,
      (code) => this.realElements.colorName(code),
      this.realElements.standIns(),
      this.officialSetOf(ref),
    );
  }

  private readonly showVersionGuidesLater = (): void => {
    this.showGuides();
  };

  private showGuides(): void {
    const tables = this.state.mode === "table" ? this.tables : null;
    if (this.versionGuidesHidden) {
      this.versionGuidesHidden = false;
      this.sendVersionGuides();
    }
    if (this.versionStale) {
      try {
        this.refreshVersionMarks();
      } catch (error) {
        if (!isLayoutPending(error)) throw error;
        this.versionStale = true;
        this.deferredWork.set("version marks", this.showVersionGuidesLater);
        this.noteLayoutWaiting();
      }
    }
    const guides = [
      ...(this.measure?.guides() ?? []),
      ...(tables?.guides() ?? []),
      ...this.cursorGuides(),
    ];
    this.fillTool?.guides(guides);
    this.backend.setGuides(guides);
    this.update({
      rulers: this.measure?.count ?? 0,
      rulerDraft: this.measure?.drafting ?? false,
      hoveredTable: tables?.hoveredTable ?? null,
      tableDrag: tables?.dragging ?? false,
      tablePress: tables?.press ?? null,
      drawingAisles: tables?.drawingAisles ?? false,
      pressedTable: tables?.pressedTable ?? null,
      tableStoppedAt: tables?.stoppedAt ?? null,
      armedTable: this.armedTableView(),
      labels: this.labelsOf(this.state),
    });
  }

  setShowJoins(show: boolean): void {
    this.update({ showJoins: show });
    this.showMarkers();
  }

  private readonly paint = new BuilderPaint();

  private readonly buildersChanged = (): void => {
    if (this.paint.enabled) this.repaintBuilders();
  };

  private readonly builderColoursChanged = (): void => {
    const on = this.builderColours.wanted();
    if (on === this.state.colourByBuilder) return;
    this.repaintBuilders(on);
    this.update({ colourByBuilder: on });
  };

  setColourByBuilder(on: boolean): void {
    this.builderColours.show(on);
  }

  private repaintBuilders(on: boolean = this.paint.enabled): void {
    this.paint.follow(this.groupTable.groups);
    this.paint.set(on, this.roster.contributors(), (builders) =>
      this.catalog.drawColors(builders.map((builder) => swatchSrgb(builder.color))),
    );
    this.trackWorld.usePaint(this.paint);
    this.placed.usePaint(this.paint);
  }

  builderHoldings(): ReadonlyMap<number, BuilderHoldings> {
    const cached = this.holdingsCache;
    if (cached !== null && cached.revision === this.partsRevision) return cached.holdings;
    this.paint.follow(this.groupTable.groups);
    const holdings = new Map<number, { models: number; track: number }>();
    const entry = (builder: number) => {
      const known = holdings.get(builder);
      if (known) return known;
      const fresh = { models: 0, track: 0 };
      holdings.set(builder, fresh);
      return fresh;
    };
    for (const model of this.placed.models()) {
      const holder = this.paint.holder(model.handle.owner, model.handle.group);
      if (holder !== null) entry(holder).models++;
    }
    const drawing = this.trackWorld.drawing();
    if (drawing) {
      for (let piece = 0; piece < drawing.pieceCount; piece++) {
        const holder = this.paint.holder(drawing.pieceOwner(piece), drawing.pieceGroup(piece));
        if (holder !== null) entry(holder).track++;
      }
    }
    this.holdingsCache = { revision: this.partsRevision, holdings };
    return holdings;
  }

  selectBuilder(builder: number): void {
    if (this.state.mode !== "select" || this.gesture) return;
    const { models, pieces } = this.holdingsOf(builder);
    const chosen: ReadonlyArray<SelectionMember> = [
      ...models.map((model): SelectionMember => ({ kind: "model", model })),
      ...pieces.map((placement): SelectionMember => ({ kind: "track", placement })),
    ];
    this.selection.replace(
      chosen.filter((member) => this.selectable(member)),
      null,
    );
    this.showSelection();
  }

  moveBuilderToOwnLayer(builder: number, eventTimeMs: number): void {
    if (this.state.readOnly || this.gesture) return;
    const held = this.roster.contributor(builder);
    if (!held) return;
    const { models, pieces } = this.holdingsOf(builder);
    if (models.length + pieces.length === 0) return;
    const before = this.layers.table();
    const existing = before.layers.find(
      (layer) => layer.kind === "parts" && layer.name === held.name,
    );
    const created = existing ? null : before.created(held.name, "parts");
    if (created && !created.ok) {
      this.update({ selectionRefusal: issueText(created.issues) });
      return;
    }
    const layer = existing?.id ?? created?.value.id ?? BASE_LAYER_ID;
    const after = created?.ok ? created.value.table : before;
    const requests = models
      .filter((model) => model.handle.layer !== layer)
      .map((model) => ({ placement: model.placement, to: { ...poseOf(model), layer } }));
    const drawing = this.trackWorld.drawing();
    const lift = drawing
      ? pieces
          .filter((piece) => drawing.pieceLayer(piece) !== layer)
          .map((piece) => drawing.laidPiece(piece))
      : [];
    const track = { lift, lay: lift.map((at) => ({ ...at, layer })) };
    if (requests.length === 0 && lift.length === 0 && before === after) return;
    if (after.layer(layer)?.locked) {
      this.update({
        selectionRefusal: `Layer "${held.name}" is locked, so nothing can be moved onto it.`,
      });
      return;
    }
    const lockedFrom =
      models.find((model) => this.layerLocks.isLocked(model.handle.layer))?.handle.layer ??
      (drawing ? pieces.map((piece) => drawing.pieceLayer(piece)) : []).find((from) =>
        this.layerLocks.isLocked(from),
      );
    if (lockedFrom !== undefined) {
      const lockedName = before.layer(lockedFrom)?.name ?? "";
      this.update({
        selectionRefusal: `Some of ${held.name}'s parts are on locked layer "${lockedName}". Unlock it first.`,
      });
      return;
    }
    const edit = this.history.commit("layer", requests, track, null, null, null, [], {
      notes: null,
      layers: before === after ? null : { action: "create", layer, before, after },
      event: null,
    });
    this.show(edit, eventTimeMs);
    this.selectBuilder(builder);
  }

  private holdingsOf(builder: number): {
    readonly models: ReadonlyArray<PlacedModel>;
    readonly pieces: ReadonlyArray<number>;
  } {
    this.paint.follow(this.groupTable.groups);
    const models = this.placed
      .models()
      .filter((model) => this.paint.holder(model.handle.owner, model.handle.group) === builder);
    const drawing = this.trackWorld.drawing();
    return {
      models,
      pieces: drawing
        ? Array.from({ length: drawing.pieceCount }, (_, piece) => piece).filter(
            (piece) =>
              this.paint.holder(drawing.pieceOwner(piece), drawing.pieceGroup(piece)) === builder,
          )
        : [],
    };
  }

  setShadows(on: boolean): void {
    if (on === this.state.shadows) return;
    this.backend.setShadows(on);
    this.viewPreferences.save({ ...this.viewPreferences.load(), shadows: on });
    this.update({ shadows: on });
  }

  setSmartTrack(on: boolean): void {
    this.tracks.setSmart(on);
    this.update(this.tracks.view());
  }

  setPlayView(on: boolean): void {
    if (on === this.playView) return;
    this.forgetPick();
    this.playView = on;
    this.showMarkers();
  }

  setAllowThirdParty(allow: boolean): void {
    if (this.state.readOnly || allow === this.state.allowThirdParty) return;
    const laid = allow ? 0 : (this.trackWorld.drawing()?.laidThirdParty() ?? 0);
    if (laid > 0) {
      this.update({
        thirdPartyRefusal: `${laid} laid track ${laid === 1 ? "piece is" : "pieces are"} third-party. Lift ${laid === 1 ? "it" : "them"} before turning third-party parts off.`,
      });
      return;
    }
    if (!allow && this.heldThirdParty()) this.chooseItemNow(null);
    this.update({
      allowThirdParty: allow,
      thirdPartyRefusal: null,
      catalog: this.catalogWithThirdParty(allow),
    });
    this.session.documentEdited();
  }

  private allowLaidThirdParty(): void {
    if (this.state.allowThirdParty || (this.trackWorld.drawing()?.laidThirdParty() ?? 0) === 0) {
      return;
    }
    this.update({
      allowThirdParty: true,
      thirdPartyRefusal: null,
      catalog: this.catalogWithThirdParty(true),
    });
  }

  private catalogWithThirdParty(allow: boolean): ReadonlyArray<CatalogItemView> {
    const official = this.state.catalog.filter((item) => item.thirdPartyVendor === undefined);
    return allow ? [...official, ...this.thirdPartyItems] : official;
  }

  private thirdPartyPiece(id: string): TrackPiece | null {
    const piece = this.trackWorld
      .drawing()
      ?.pieceParts()
      .find((part) => `${TRACK_PIECE_PREFIX}${part.piece.id}` === id)?.piece;
    return piece?.thirdParty ? piece : null;
  }

  private heldThirdParty(): boolean {
    const held = this.state.activeItem;
    return held !== null && this.thirdPartyPiece(held) !== null;
  }

  setSnapRoads(snap: boolean): void {
    this.update({ snapRoads: snap, snap: null });
    this.rehover();
  }

  setPlacementMode(mode: PlacementMode): void {
    this.update({ placementMode: mode });
    this.rehover();
  }

  setPlacementModeOverride(held: boolean): void {
    this.update({ placementModeOverride: held });
    this.rehover();
  }

  private placementMode(): PlacementMode {
    return (
      this.replayMode ??
      effectivePlacementMode(this.state.placementMode, this.state.placementModeOverride)
    );
  }

  private rehover(): void {
    if (!this.active || !this.hovering) return;
    this.settleOr("aim", this.resettleAtCursor);
  }

  private readonly resettleAtCursor = (): void => {
    this.keptRoadSnap = null;
    this.hoverX = nearestStud(this.hitX);
    this.hoverZ = nearestStud(this.hitZ);
    const snap = this.settleGhostHere();
    this.update({ hover: this.hoverView(), snap, ghostRot: this.placeRot });
  };

  worldName(): string {
    return this.state.world?.name ?? "";
  }

  exportName(): string {
    return exportOwnerName(this.worldName(), this.events.event()?.title);
  }

  planSheetNotes(): ReadonlyArray<SheetNote> {
    const layers = this.layers.table();
    const notes = bottomLayerFirst(this.annotations.records(), (note) => note.layer, layers);
    return notes.flatMap((note): SheetNote[] => {
      if (layers.isHidden(note.layer)) return [];
      switch (note.kind) {
        case "zone":
          return [
            {
              kind: "zone",
              name: note.name,
              owner:
                note.owner === undefined
                  ? null
                  : (this.roster.contributor(note.owner)?.name ?? null),
              color: note.color,
              outline: note.outline,
            },
          ];
        case "text":
          return [
            {
              kind: "text",
              text: note.text,
              color: note.color,
              x: note.x,
              z: note.z,
              rot: note.rot,
              heightLdu: note.heightStuds * STUD_LDU,
            },
          ];
        case "ruler": {
          const span = rulerSpan(note);
          return [
            {
              kind: "ruler",
              color: note.color,
              from: [span.ax, span.az],
              to: [span.bx, span.bz],
              length: rulerText(span),
            },
          ];
        }
        case "legend":
          return [
            { kind: "legend", title: note.title, x: note.x, z: note.z, entries: note.entries },
          ];
        default: {
          const unhandled: never = note;
          throw new Error(`unhandled note ${String(unhandled)}`);
        }
      }
    });
  }

  planSheetShapes(): PlanSheetShapes {
    const models = new Map(this.placed.models().map((model) => [model.id, model]));
    const track = this.trackWorld.drawing();
    const ramps = this.trackWorld.crossingOutlines();
    const modelOf = (id: number): PlacedModel => {
      const model = models.get(id);
      if (!model) throw new Error(`no placed model has id ${id}`);
      return model;
    };
    const trackOf = (): TrackDrawing => {
      if (!track) throw new Error("no track has been laid");
      return track;
    };
    let sessionColours: ReadonlyMap<number, LdrawColor> | null = null;
    const glyphCells = new Map<string, ReadonlyArray<GlyphColourCells>>();
    const cellsOf = (placeable: Placeable): ReadonlyArray<GlyphColourCells> => {
      const known = glyphCells.get(placeable.id);
      if (known) return known;
      const cells = placeable.glyph ? sheetGlyphCells(placeable, placeable.glyph) : [];
      glyphCells.set(placeable.id, cells);
      return cells;
    };
    return {
      partsOf: (segment, source) => {
        const tally = new PartTally();
        switch (segment) {
          case "model":
            this.addPlaceableParts(tally, modelOf(source).placeable);
            break;
          case "track":
            trackOf().countPiece(tally, source);
            break;
          default: {
            const unhandled: never = segment;
            throw new Error(`unhandled plan segment ${String(unhandled)}`);
          }
        }
        return tally.total;
      },
      roadwayOf: (id) => {
        const model = modelOf(id);
        const surface = model.placeable.road;
        return surface ? roadwayCells(roadPlacementOf(id, model, surface)) : [];
      },
      coloursOf: (id) => {
        const { placeable, handle, box } = modelOf(id);
        const colours = (sessionColours ??= this.catalog.colors().ldrawColors());
        return posedColourPatches(cellsOf(placeable), handle, box, (code) =>
          ldrawColorOf(colours, code === INHERIT_COLOR ? inheritedColorOf(placeable) : code),
        );
      },
      trackOutlineOf: (piece) => trackOf().laidOutline(piece).lduRings(),
      trackNameOf: (piece) => {
        const laid = trackOf();
        const { element, title } = laid.pieceSet.element(laid.laidPiece(piece).piece);
        return catalogPartTitle({ id: element, title }, () => this.catalog.parts());
      },
      trackRuns: (pieces) =>
        track ? trackRuns(track.trackGraph, pieces) : Int32Array.from(pieces, (_, i) => i),
      crossingRamps: ramps.map((outline) => outline.lduRings()),
    };
  }

  private addPlaceableParts(target: PartSink, placeable: Placeable, times = 1): void {
    const colors = this.catalog.colors();
    const { parts } = placeable;
    for (let i = 0; i < parts.count; i++) {
      target.add(parts.partIndex[i] ?? 0, colors.codeAt(parts.colorIndex[i] ?? 0), times);
    }
  }

  private addCountedParts(
    target: PartSink,
    placeables: ReadonlyArray<Placeable | null | undefined>,
    counts: ReadonlyMap<number, number>,
    holder: string,
  ): void {
    for (const [refId, count] of counts) {
      const placeable = placeables[refId];
      if (!placeable) throw new Error(`${holder} unknown placeable ${refId}`);
      this.addPlaceableParts(target, placeable, count);
    }
  }

  private repeatedModels(
    placeables: ReadonlyArray<Placeable | null | undefined>,
    counts: ReadonlyMap<number, number>,
  ): ReadonlyArray<RepeatedModel> {
    const known = this.catalog.parts();
    return [...counts].flatMap(([refId, copies]) => {
      const parts = placeables[refId]?.parts;
      if (copies === 1 || parts === undefined || parts.count === 1) return [];
      const indices = new Set(parts.partIndex.slice(0, parts.count));
      return [{ copies, parts: [...indices].flatMap((index) => known[index]?.id ?? []) }];
    });
  }

  bomRevision(kind: BomScope["kind"]): string {
    if (kind === "world") {
      return `${this.worldList.after(this.partsRevision, () => this.worldListFacts())}`;
    }
    return kind === "selection"
      ? `${this.partsRevision} ${this.selectionRevision}`
      : `${this.partsRevision}`;
  }

  private worldListFacts(): ReadonlyArray<unknown> {
    const placeables = this.catalog.placeables();
    const factsOf = (counts: ReadonlyMap<number, number>): ReadonlyArray<unknown> =>
      [...inKeyOrder(counts)].flatMap(([refId, count]) => {
        const placeable = placeables[refId];
        if (!placeable) return [refId, count];
        return [
          refId,
          count,
          placeable,
          this.catalog.shortName(placeable),
          this.catalog.notDrawn(placeable),
          this.catalog.importGaps(placeable),
          this.catalog.lsynth(placeable),
        ];
      });
    const vehicles = new Map<number, number>();
    for (const { pose } of this.consists.consists()) {
      for (const refId of vehicleRefs(pose)) vehicles.set(refId, (vehicles.get(refId) ?? 0) + 1);
    }
    const pieces = this.trackWorld.drawing()?.pieceCounts() ?? NO_PIECE_COUNTS;
    return [
      this.worldName(),
      this.catalogItems,
      this.leftOut,
      ...this.unloadedLines({ kind: "world" }).flatMap((line) => Object.values(line)),
      ...factsOf(this.placedCounts.of(this.world)),
      "vehicles",
      ...factsOf(vehicles),
      ...[...inKeyOrder(pieces)].flat(),
    ];
  }

  placedPartsRevision(): number {
    return this.placedRevision;
  }

  private placeableParts(placeable: Placeable): ItemParts {
    const known = this.placeableItemParts.get(placeable);
    if (known) return known;
    const colors = this.bundleColors;
    if (!colors) throw new Error("the editor has not loaded");
    const counter = new ItemPartLines(this.catalog.parts());
    this.addPlaceableParts(counter, placeable);
    const model = { ...placeable, shortName: this.catalog.shortName(placeable) };
    const notDrawn = this.catalog
      .notDrawn(placeable)
      .reduce(
        (sum, section) =>
          section.kind === "customPart" && section.colors === undefined
            ? sum + (section.instances ?? 0)
            : sum,
        0,
      );
    const made: ItemParts = {
      lines: counter.lines(),
      lsynth: lsynthInputs(model, this.catalog.lsynth(placeable), 1, colorNamer(colors)),
      unresolved: this.catalog.unresolved(placeable) + notDrawn,
      singlePart: false,
    };
    this.placeableItemParts.set(placeable, made);
    return made;
  }

  placedParts(): PlacedParts {
    const counts = new Map<string, number>();
    const placeables = this.catalog.placeables();
    const addRef = (refId: number, count: number): void => {
      const key = `${MODEL_HOLDER}${refId}`;
      counts.set(key, (counts.get(key) ?? 0) + count);
    };
    for (const [refId, count] of this.placedCounts.of(this.world)) addRef(refId, count);
    for (const handle of this.consists.consists()) {
      for (const refId of vehicleRefs(handle.pose)) addRef(refId, 1);
    }
    const track = this.trackWorld.drawing()?.laidPartCounts();
    const trackParts = new Map<string, ItemParts>();
    const catalogParts = this.catalog.parts();
    for (const [key, { partIndex, ldrawColor, count }] of track ?? []) {
      const holder = `${TRACK_HOLDER}${key}`;
      counts.set(holder, count);
      const part = catalogParts[partIndex]?.id;
      if (part === undefined) throw new Error(`laid track names unknown part ${partIndex}`);
      let parts = this.trackItemParts.get(holder);
      if (!parts) {
        parts = {
          lines: [{ part, ldrawColor, quantity: 1 }],
          lsynth: [],
          unresolved: 0,
          singlePart: true,
        };
        this.trackItemParts.set(holder, parts);
      }
      trackParts.set(holder, parts);
    }
    return {
      lod: "standard",
      counts,
      partsOf: (holder) => {
        const laid = trackParts.get(holder) ?? this.trackItemParts.get(holder);
        if (laid) return laid;
        const placeable = placeables[Number(holder.slice(MODEL_HOLDER.length))];
        if (!placeable) throw new Error(`the world holds unknown placeable ${holder}`);
        return this.placeableParts(placeable);
      },
    };
  }

  async itemParts(itemId: string): Promise<ItemParts | null> {
    const colors = this.bundleColors;
    if (!colors) return null;
    const newCounter = () => new ItemPartLines(this.catalog.parts());
    const refId = this.catalog.itemRefId(itemId);
    if (refId !== null) {
      const parts = this.placeableParts(await this.catalog.load(refId));
      const [only] = parts.lines;
      return parts.lines.length === 1 && only?.quantity === 1 && parts.unresolved === 0
        ? { ...parts, singlePart: true }
        : parts;
    }
    const library = LIBRARY_PART_ITEM.exec(itemId)?.groups;
    if (library?.["part"] !== undefined && library["color"] !== undefined) {
      return {
        lines: [{ part: library["part"], ldrawColor: Number(library["color"]), quantity: 1 }],
        lsynth: [],
        unresolved: 0,
        singlePart: true,
      };
    }
    if (!itemId.startsWith(TRACK_PIECE_PREFIX) && !itemId.startsWith(TRACK_BLUEPRINT_PREFIX)) {
      return null;
    }
    const instances = this.tracks.itemLaidInstances(itemId);
    if (!instances) return null;
    const counter = newCounter();
    const codes = this.catalog.colors();
    for (let i = 0; i < instances.count; i++) {
      counter.add(instances.partIndex[i] ?? 0, codes.codeAt(instances.colorIndex[i] ?? 0), 1);
    }
    return {
      lines: counter.lines(),
      lsynth: [],
      unresolved: 0,
      singlePart: itemId.startsWith(TRACK_PIECE_PREFIX),
    };
  }

  bomWorld(): number {
    return this.worldsForgotten;
  }

  bomInput(scope: BomScope): BomInput {
    const colors = this.bundleColors;
    if (!colors) throw new Error("the editor has not loaded");
    const placeables = this.catalog.placeables();
    const track = this.trackWorld.drawing();
    const counter = new BomCounter(
      this.catalog.parts().map((part) => part.id),
      colors.map((color) => color.code),
    );
    const placedCounts = new Map<number, number>();
    const stockCounts = new Map<number, number>();
    const pieceCounts = new Map<string, LaidPieceCount>();
    const contents: BomContents = {
      addTo: (_target, refId) => {
        placedCounts.set(refId, (placedCounts.get(refId) ?? 0) + 1);
      },
      addPlaced: (refId, count) => {
        placedCounts.set(refId, (placedCounts.get(refId) ?? 0) + count);
      },
      addVehicle: (_target, refId) => {
        stockCounts.set(refId, (stockCounts.get(refId) ?? 0) + 1);
      },
      addPiece: (placement) => {
        if (!track) throw new Error(`track piece ${placement} is counted with no track laid`);
        const { piece, color } = track.laidPiece(placement);
        const key = `${piece}:${color ?? ""}`;
        const sofar = pieceCounts.get(key)?.count ?? 0;
        pieceCounts.set(key, { piece, color, count: sofar + 1 });
        track.countPiece(counter, placement);
      },
    };
    const { name, placements, tables, brought, broughtTables } = this.scopedBom(
      scope,
      counter,
      contents,
    );
    this.addCountedParts(counter, placeables, placedCounts, "the world holds");
    this.addCountedParts(counter, placeables, stockCounts, "a train holds");
    let vehicles = 0;
    for (const count of stockCounts.values()) vehicles += count;
    return {
      name,
      layout: this.worldName(),
      ...(brought === undefined ? {} : { brought }),
      ...(broughtTables === undefined ? {} : { broughtTables }),
      lod: "standard",
      placements,
      vehicles,
      tables,
      counter,
      repeated: this.repeatedModels(placeables, summedCounts(placedCounts, stockCounts)),
      uncounted: [...summedCounts(placedCounts, stockCounts)].flatMap(([refId, count]) => {
        const placeable = placeables[refId];
        if (!placeable) return [];
        return [
          ...notDrawnItems(placeable.id, this.catalog.notDrawn(placeable), count),
          ...importGapItems(
            this.catalog.shortName(placeable),
            this.catalog.importGaps(placeable),
            count,
          ),
        ];
      }),
      lsynth: [...summedCounts(placedCounts, stockCounts)].flatMap(([refId, count]) => {
        const placeable = placeables[refId];
        if (!placeable) return [];
        const model = { ...placeable, shortName: this.catalog.shortName(placeable) };
        return lsynthInputs(model, this.catalog.lsynth(placeable), count, colorNamer(colors));
      }),
      unloaded: this.unloadedLines(scope),
      leftOut: this.leftOutLines(scope),
      shopping: this.shoppingList(colors, placedCounts, stockCounts, pieceCounts),
      names: this.partNames(colors),
    };
  }

  private partNames(colors: ReadonlyArray<BundleColor>): PartNames {
    const parts = this.catalog.parts();
    const holders = this.catalog.placeables();
    let titles: ReadonlyMap<string, string> | null = null;
    let colorNames: ReadonlyMap<number, string> | null = null;
    return {
      part: (partId) => {
        titles ??= partTitles(parts, holders);
        return titles.get(partId) ?? null;
      },
      color: (ldrawColor) => {
        colorNames ??= new Map(colors.map((color) => [color.code, colorDisplayName(color.name)]));
        return colorNames.get(ldrawColor) ?? this.catalog.colors().fileColorName(ldrawColor);
      },
      fileColor: (ldrawColor) => this.catalog.colors().fileColor(ldrawColor),
    };
  }

  private unloadedLines(scope: BomScope): ReadonlyArray<UnloadedLine> {
    const lines = new Map<string, UnloadedLine>();
    for (const record of this.unresolved) {
      if (!this.scopeHolds(scope, record.x, record.z)) continue;
      if (
        scope.kind === "builder" &&
        builderOf(record.owner, record.group, this.groupTable) !== scope.builder
      )
        continue;
      const key = `${record.ref} ${record.color}`;
      const known = lines.get(key);
      lines.set(key, {
        ref: record.ref,
        ldrawColor: record.color,
        label: this.unloadedWhat(record),
        quantity: (known?.quantity ?? 0) + 1,
      });
    }
    for (const record of this.unresolvedTrack) {
      const { x, z } = trackRecordSpot(record);
      if (!this.scopeHolds(scope, x, z)) continue;
      if (
        scope.kind === "builder" &&
        builderOf(record.owner, record.group, this.groupTable) !== scope.builder
      )
        continue;
      const key = `${record.ref} ${record.color ?? ""}`;
      const known = lines.get(key);
      lines.set(key, {
        ref: record.ref,
        ...(record.color === undefined ? {} : { ldrawColor: record.color }),
        label:
          record.color === undefined
            ? this.unloadedPartName(record.ref)
            : this.unloadedWhat({ ref: record.ref, color: record.color }),
        quantity: (known?.quantity ?? 0) + 1,
      });
    }
    return [...lines.values()].toSorted((a, b) =>
      a.label < b.label ? -1 : a.label > b.label ? 1 : 0,
    );
  }

  private scopeHolds(scope: BomScope, x: number, z: number): boolean {
    switch (scope.kind) {
      case "world":
        return true;
      case "region":
        return regionHolds(scope.region, x, z);
      case "selection":
        return false;
      case "plan":
        return pointInRoom(this.plans.regionView(scope.planId).room, x, z);
      case "builder":
        return true;
      default: {
        const unhandled: never = scope;
        throw new Error(`unhandled scope ${String(unhandled)}`);
      }
    }
  }

  private unloadedPartName(ref: string): string {
    const sha256 = importedSha256(ref);
    return sha256 === null
      ? partNumber(ref)
      : (this.session.modelFileName(sha256) ??
          `imported model ${sha256.slice(0, IMPORT_LABEL_DIGITS)}`);
  }

  private unloadedWhat({ ref, color }: { readonly ref: string; readonly color: number }): string {
    return `${this.unloadedPartName(ref)} in ${this.colorName(color)}`;
  }

  private unloadedPieceName({ ref, color }: TrackRecordV2): string {
    const piece = partNumber(ref);
    return color === undefined ? piece : `${piece} in ${this.colorName(color)}`;
  }

  private setLeftOut(leftOut: ReadonlyArray<LeftOutPieceV2>): void {
    this.leftOut = leftOut;
    this.plans.setLeftOut(
      leftOut.map(({ layout, name, reason, x, z }) => ({
        x,
        z,
        label: `${name} from ${layout}: ${reason}`,
      })),
    );
  }

  private leftOutLines(scope: BomScope): ReadonlyArray<LeftOutLine> {
    if (scope.kind === "builder" && scope.builder !== null) return [];
    return groupedLeftOut(this.leftOut.filter(({ x, z }) => this.scopeHolds(scope, x, z)));
  }

  private unloadedPoints(): ReadonlyArray<UnloadedPoint> {
    return [
      ...this.unresolved.map((record) => ({
        x: record.x,
        z: record.z,
        label: `${this.unloadedWhat(record)} at stud ${record.x / STUD_LDU}, ${record.z / STUD_LDU}`,
      })),
      ...this.unresolvedTrack.map((record) => {
        const { x, z } = trackRecordSpot(record);
        return {
          x,
          z,
          label: `Track piece ${this.unloadedPieceName(record)} at stud ${studText(x)}, ${studText(z)}`,
        };
      }),
    ];
  }

  private countTrain(handle: ConsistHandle, counter: BomCounter, contents: BomContents): number {
    const vehicles = vehicleRefs(handle.pose);
    for (const refId of vehicles) contents.addVehicle(counter, refId);
    return vehicles.length;
  }

  private scopedBom(scope: BomScope, counter: BomCounter, contents: BomContents): ScopedBom {
    switch (scope.kind) {
      case "world":
        return this.sceneBom(null, counter, contents);
      case "region":
        return this.sceneBom(scope.region, counter, contents);
      case "selection":
        return this.selectionBom(counter, contents);
      case "plan":
        return this.planBom(scope.planId, counter, contents);
      case "builder":
        return this.builderBom(scope.builder, counter, contents);
      default: {
        const unhandled: never = scope;
        throw new Error(`unhandled scope ${String(unhandled)}`);
      }
    }
  }

  private shoppingList(
    colors: ReadonlyArray<BundleColor>,
    placed: ReadonlyMap<number, number>,
    stock: ReadonlyMap<number, number>,
    pieces: ReadonlyMap<string, LaidPieceCount>,
  ): ShoppingList {
    const shopping = new ShoppingListBuilder(
      this.catalog.parts(),
      this.catalog.colors(),
      colors,
      this.catalogItems,
    );
    for (const [refId, count] of inKeyOrder(placed))
      shopping.addPlaced(this.placeableAt(refId), count);
    for (const [refId, count] of inKeyOrder(stock))
      shopping.addRollingStock(this.placeableAt(refId), count);
    for (const counts of [inKeyOrder(placed), inKeyOrder(stock)]) {
      for (const [refId, count] of counts) {
        for (const [kind, each] of this.trackWorld.modelTrackKinds(this.placeableAt(refId))) {
          shopping.addModelTrackKind(kind, each * count);
        }
      }
    }
    const track = this.trackWorld.drawing();
    for (const { piece, color, count } of inKeyOrder(pieces).values()) {
      if (!track) throw new Error(`track piece ${piece} is listed with no track laid`);
      const part = track.pieceByIndex(piece);
      shopping.addLaidTrackKind(part.piece.kind, count);
      const colorIndex = color === null ? part.color : this.catalog.colors().indexOfCode(color);
      shopping.addTrack(part.partIndex, colorIndex, track.pieceSet.element(piece), count);
    }
    return shopping.list();
  }

  private sceneBom(
    region: PlacementRegion | null,
    counter: BomCounter,
    contents: BomContents,
  ): ScopedBom {
    let placements = 0;
    if (region === null) {
      for (const [refId, count] of this.placedCounts.of(this.world)) {
        contents.addPlaced(refId, count);
        placements += count;
      }
    } else {
      placements = countPlacements(this.world, contents, counter, region);
    }
    for (const piece of this.trackWorld.drawing()?.piecesIn(region) ?? []) {
      contents.addPiece(piece);
      placements++;
    }
    for (const handle of this.consists.consists()) {
      const box = this.railYard.box(handle);
      if (region && !box) continue;
      if (box && region) {
        const x = (box.minX + box.maxX) / 2;
        const z = (box.minZ + box.maxZ) / 2;
        if (x < region.minX || x >= region.maxX || z < region.minZ || z >= region.maxZ) continue;
      }
      placements += this.countTrain(handle, counter, contents);
    }
    const scope = region
      ? [`region_${region.minX}_${region.minZ}_${region.maxX}_${region.maxZ}`]
      : [];
    return { name: exportFileStem(this.exportName(), ...scope), placements, tables: null };
  }

  private builderBom(
    builder: number | null,
    counter: BomCounter,
    contents: BomContents,
  ): ScopedBom {
    const brought = new Map<string, BroughtModel>();
    let placements = 0;
    for (const chunk of this.world.chunks()) {
      const nameAt = this.world.nameIn(chunk);
      for (let slot = 0; slot < chunk.count; slot++) {
        if (((chunk.flags[slot] ?? 0) & SLOT_LIVE) === 0) continue;
        if (builderOf(ownerAt(chunk, slot), groupAt(chunk, slot), this.groupTable) !== builder)
          continue;
        const refId = chunk.refId[slot] ?? 0;
        contents.addTo(counter, refId, chunk.colorId[slot] ?? 0);
        placements++;
        const name = nameAt(slot);
        if (name === null) continue;
        const model = this.placeableAt(refId).label;
        const key = `${name}\u0000${model}`;
        const sofar = brought.get(key)?.quantity ?? 0;
        brought.set(key, { name, model, quantity: sofar + 1 });
      }
    }
    const drawing = this.trackWorld.drawing();
    for (const piece of drawing?.piecesIn(null) ?? []) {
      if (
        !drawing ||
        builderOf(drawing.pieceOwner(piece), drawing.pieceGroup(piece), this.groupTable) !== builder
      )
        continue;
      contents.addPiece(piece);
      placements++;
    }
    if (builder === null) {
      for (const handle of this.consists.consists()) {
        placements += this.countTrain(handle, counter, contents);
      }
    }
    const stem =
      builder === null ? UNOWNED_STEM : (this.roster.contributor(builder)?.name ?? String(builder));
    return {
      name: exportFileStem(this.exportName(), stem),
      placements,
      tables: null,
      broughtTables: tablesBroughtBy(this.plans.plans(), this.plans.tableTypes(), builder),
      brought: [...brought.values()].toSorted((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
      ),
    };
  }

  private planBom(planId: string, counter: BomCounter, contents: BomContents): ScopedBom {
    const plan = this.plans.plans().find((region) => region.id === planId);
    if (!plan) throw new Error(`no plan ${planId}`);
    const unchecked = this.plans.issues(planId).find((issue) => issue.rule === "unchecked");
    if (unchecked) throw new Error(unchecked.message);
    const byId = new Map(this.placed.models().map((model) => [model.id, model]));
    const rows = this.plans.placements();
    let placements = 0;
    for (let row = rows.first(); row !== NO_ROW; row = rows.next(row)) {
      if (!this.plans.contains(planId, row)) continue;
      const source = rows.sourceOf(row);
      const segment = rows.segmentOf(row);
      switch (segment) {
        case "model": {
          const model = byId.get(source);
          if (!model) throw new Error(`plan row ${row} names model ${source}, which isn't placed`);
          contents.addTo(counter, model.handle.refId, model.handle.colorId);
          break;
        }
        case "track":
          contents.addPiece(source);
          break;
        default: {
          const unhandled: never = segment;
          throw new Error(`unhandled plan row segment ${String(unhandled)}`);
        }
      }
      placements++;
    }
    for (const handle of this.trainsInPlan(planId)) {
      placements += this.countTrain(handle, counter, contents);
    }
    return {
      name: exportFileStem(this.exportName(), plan.name),
      placements,
      tables: tableNeeds(plan, this.plans.tableTypes()),
    };
  }

  private selectionBom(counter: BomCounter, contents: BomContents): ScopedBom {
    const track = this.trackWorld.drawing();
    const models = this.selection.acting.flatMap((member) =>
      member.kind === "model" && member.model.handle.live ? [member.model] : [],
    );
    const trains = this.selection.trains.filter((train) => train.live);
    const vehicles = this.selection.vehicles.flatMap(({ train, member }) => {
      const refId = train.live ? vehicleRefs(train.pose)[member] : undefined;
      return refId === undefined ? [] : [refId];
    });
    const placements = track ? this.selection.pieces : [];
    let placementCount = models.length + vehicles.length + placements.length;
    for (const model of models) contents.addTo(counter, model.handle.refId, model.handle.colorId);
    for (const train of trains) placementCount += this.countTrain(train, counter, contents);
    for (const refId of vehicles) contents.addVehicle(counter, refId);
    for (const placement of placements) contents.addPiece(placement);
    const items = [
      ...models.map((model) => model.placeable.id),
      ...trains.map((train) => this.placeableAt(train.pose.refId).id),
      ...vehicles.map((refId) => this.placeableAt(refId).id),
      ...placements.map((placement) => track?.laidPieceView(placement).piece ?? ""),
    ];
    const [only, second] = items;
    if (only === undefined) throw new Error("nothing is selected");
    const scope = second === undefined ? `selection-${only}` : `selection-${items.length}-items`;
    return {
      name: exportFileStem(this.exportName(), scope),
      placements: placementCount,
      tables: null,
    };
  }

  private select(chosen: ReadonlyArray<SelectionMember>, pivot: LatticePoint | null = null): void {
    this.selection.replace(this.selectableWhole(chosen), pivot);
    this.showSelection();
  }

  private reselectShown(): void {
    const members = this.selection.members;
    if (members.length === 0 || this.selectionMidEdit()) return;
    const kept = this.selectableWhole(members);
    if (kept.length !== members.length) this.selection.replace(kept, null);
    this.showSelection();
  }

  private showSelection(): void {
    this.selectionRevision++;
    const selection = this.selection.view(this.views);
    const members = this.selection.members;
    this.backend.setSelectionBoxes(
      selection?.members.map((member, i) => {
        const picked = members[i];
        return members.length === selection.members.length && picked?.kind === "model"
          ? this.placed.visibleBox(picked.model, member.box)
          : member.box;
      }) ?? [],
    );
    this.judgeSelectionAsOneBody();
    this.update({ selection, ...NO_SELECTION_NOTES });
  }

  private selectionMidEdit(): boolean {
    const laid = this.trackWorld.drawing()?.pieceCount ?? 0;
    const members = this.selection.members;
    for (let i = 0; i < members.length; i++) {
      const member = members[i];
      if (member?.kind === "track") {
        if (member.placement >= laid) return true;
      } else if (
        (member?.kind === "model" || member?.kind === "child") &&
        !member.model.handle.live
      ) {
        return true;
      }
    }
    return false;
  }

  private selectedModels(): ReadonlyArray<PlacedModel> {
    const members = this.selection.members;
    const first = members[0];
    this.selectionLaid.length = 0;
    if (!first) return NO_SELECTED_MODELS;
    let whole: ReadonlyArray<SelectionMember> = members;
    if (first.kind === "child") {
      for (const member of members)
        if (member.kind !== "child" || member.model !== first.model) return NO_SELECTED_MODELS;
      whole = this.grouping.withGroups([{ kind: "model", model: first.model }]);
    } else {
      const group = this.grouping.outermostOf(first);
      if (members.length > 1) {
        if (group === null) return NO_SELECTED_MODELS;
        for (const member of members)
          if (this.grouping.outermostOf(member) !== group) return NO_SELECTED_MODELS;
      }
    }
    const models: PlacedModel[] = [];
    for (const member of whole) {
      if (member.kind === "track") {
        this.selectionLaid.push(member.placement);
      } else if (member.kind === "model" && member.model.handle.live) {
        models.push(member.model);
      } else {
        return NO_SELECTED_MODELS;
      }
    }
    return models.length === 0 ? NO_SELECTED_MODELS : models;
  }

  private selectionJoinsOf(shown: SelectionJoinsView | null): SelectionJoinsView | null {
    const members = this.selection.members;
    const known = this.selectionJoinsKey;
    if (members.length === 0) {
      this.selectionJoinsKey = null;
      return null;
    }
    if (known !== null && known.members === members) {
      if (this.gesture !== null) return shown;
      if (
        known.search === this.search.revision() &&
        known.track === (this.trackWorld.drawing()?.version ?? 0) &&
        known.parts === this.partsRevision &&
        known.groups === this.groupTable
      ) {
        return shown;
      }
    }
    if (this.selectionMidEdit()) {
      this.selectionJoinsKey = null;
      return known?.members === members ? shown : null;
    }
    const models = this.selectedModels();
    const search = this.search.revision();
    const track = this.trackWorld.drawing()?.version ?? 0;
    const key = { members, search, track, parts: this.partsRevision, groups: this.groupTable };
    if (models.length === 0) {
      this.selectionJoinsKey = key;
      return null;
    }
    if (this.gesture !== null) return null;
    this.selectionWithdrawn.clear();
    for (const model of models) {
      if (!model.handle.live) return shown;
      const owner = this.searchIds.get(model.id);
      if (owner === undefined || !this.search.has(owner)) return null;
      if (!this.connectorTables.loaded(model.placeable)) return null;
      this.selectionWithdrawn.add(owner);
    }
    const drawing = this.trackWorld.drawing();
    if (drawing) {
      for (const placement of this.selectionLaid) {
        if (placement >= drawing.pieceCount) continue;
        const fixed = this.laidSets.get(drawing.laidStudSetKey(placement));
        if (fixed) this.selectionWithdrawn.add(fixed.owner);
      }
    }
    this.selectionJoinsKey = key;
    this.selectionModelList = models;
    this.selectionMateList = [];
    this.search.withdrawn(this.selectionWithdrawn, this.evaluateSelectionMates);
    const mates = this.selectionMateList;
    const carried = this.trackWorld.carriedJoins(models, this.selectionLaid);
    const named = new Set<string>();
    for (const carrier of carried.carriers) {
      if (!carrier.handle.live) {
        this.selectionJoinsKey = null;
        continue;
      }
      const group = this.grouping.outermostOf({ kind: "model", model: carrier });
      const grouped = group === null ? "" : (this.groupTable.group(group)?.name ?? "");
      named.add(grouped || carrier.placeable.label);
    }
    const partners = [...named];
    if (carried.laidTrack) partners.push(LAID_TRACK_NAME);
    const view = selectionJoins(mates, { ends: carried.ends, joins: carried.joins, partners });
    return shown !== null &&
      shown.joined === view.joined &&
      shown.lines.length === view.lines.length &&
      shown.lines.every((text, index) => text === view.lines[index])
      ? shown
      : view;
  }

  private judgeSelectionAsOneBody(): void {
    const track = this.trackWorld.drawing();
    if (!track?.selectBody(this.selection.pieces)) return;
    const delta = this.selectionBodyDelta;
    delta.reset();
    track.writeRunBodies(delta);
    this.plans.apply(delta);
  }

  private pieceView(placement: number): TrackSelectionView {
    const track = this.trackWorld.drawing();
    if (!track) throw new Error(`track piece ${placement} is selected with no track drawing`);
    const piece = track.laidPieceView(placement);
    return {
      kind: "track",
      item: `${TRACK_PIECE_PREFIX}${piece.piece}`,
      label: piece.label,
      centreX: piece.xLdu,
      centreZ: piece.zLdu,
      yPlates: piece.yPlates,
      heading: piece.heading,
      box: piece.box,
      lever: piece.lever,
      otherHand: piece.otherHand,
      size: piece.size,
    };
  }

  private trainView(handle: ConsistHandle): TrainSelectionView | null {
    const box = this.railYard.shownBox(handle);
    const train = this.railYard.trains().find((candidate) => candidate.handle === handle);
    if (!box || !train) return null;
    const lead = this.placeableAt(handle.pose.refId);
    return {
      kind: "train",
      slot: this.trainSlot(handle),
      renamable: this.trainRenamable(handle),
      item: lead.id,
      label: this.trainLabelOf(handle.pose),
      named: handle.pose.name !== undefined,
      vehicles: train.consist.vehicles.length,
      lengthLdu: train.consist.vehicles.reduce((sum, vehicle) => sum + vehicle.spec.lengthLdu, 0),
      box,
    };
  }

  private vehicleView(handle: ConsistHandle, member: number): VehicleSelectionView | null {
    const box = this.railYard.memberBox(handle, member);
    const couplers = this.railYard.memberCouplers(handle)?.[member];
    const members = consistMembers(handle.pose);
    const vehicle = members[member];
    if (!box || !couplers || !vehicle) return null;
    const placeable = this.placeableAt(vehicle.refId);
    return {
      kind: "vehicle",
      item: placeable.id,
      label: placeable.label,
      train: this.trainLabelOf(handle.pose),
      position: member + 1,
      count: members.length,
      reversed: vehicle.reversed,
      couplers,
      box,
    };
  }

  rotate(eventTimeMs: number, direction: TurnDirection = 1): void {
    this.settleEdit(() => {
      if (this.state.mode === "table") {
        if (!this.state.readOnly && this.tables?.turn()) this.showGuides();
        return;
      }
      if (this.state.mode === "text") {
        this.notes.turnSelected(direction);
        return;
      }
      if (this.tracks.holding()) {
        this.tracks.turnHeld(direction);
        this.showHeldPiece();
        return;
      }
      if (this.active) {
        this.turnDirection = direction;
        const fill = this.fillTool;
        const drafting = fill?.drafting === true && !fill.cancelled;
        const turnedFrom = drafting ? this.ghostRot : this.placeRot;
        const snapTurn =
          drafting || direction !== 1 || !this.snapTurnOnR() ? null : this.query.snapTurn;
        if (snapTurn !== null) this.snapTurnTaken = true;
        this.setHeldTurn(snapTurn ?? quarterTurned(turnedFrom, direction));
        if (this.hovering) {
          this.hoverX = nearestStud(this.hitX);
          this.hoverZ = nearestStud(this.hitZ);
        }
        this.keptRoadSnap = null;
        this.pendingTurns = this.snapTurnTaken ? HELD_TURN : ANY_TURN;
        this.pendingTurnsAtX = nearestStud(this.hitX);
        this.pendingTurnsAtZ = nearestStud(this.hitZ);
        this.settleOr("turn", () => {
          const snap = this.settleGhostHere();
          this.update({ ghostRot: this.placeRot, snap, hover: this.hoverView() });
          this.reframeFill();
        });
        return;
      }
      const gesture = this.gesture;
      if (gesture?.kind === "train") {
        this.aimHeldTrain({ ...gesture, reversed: !gesture.reversed });
        return;
      }
      if (gesture && gesture.kind !== "box") {
        this.turnHeld(gesture, direction);
        return;
      }
      const vehicle = this.selection.vehicle;
      if (vehicle) {
        if (!this.state.readOnly) this.turnVehicle(vehicle.train, vehicle.member, eventTimeMs);
        return;
      }
      const [only, second] = this.selection.members;
      if (only?.kind === "train" && !second) {
        if (!this.state.readOnly) this.turnTrain(only.train, eventTimeMs);
        return;
      }
      const pivot = this.selection.turnPivot(this.views);
      if (!pivot || this.state.readOnly) return;
      this.turnSelection(pivot, direction, eventTimeMs);
    });
  }

  private turnTrain(handle: ConsistHandle, eventTimeMs: number): void {
    const ref = this.consistRefs.get(handle);
    const seat = this.railYard.seatOf(handle);
    if (!ref || !seat) return;
    const label = this.trainLabelOf(handle.pose);
    const anchor = this.railYard.anchorBehind(handle, seat.lengthLdu, "turned");
    if (!anchor) {
      this.update({ selectionRefusal: `Can't turn ${label} round: its rear end isn't on track.` });
      return;
    }
    const pose = consistOf(turnedRound(consistMembers(handle.pose)), anchor, handle.pose.name);
    const edit = this.rearrange(
      "rotate",
      [{ consist: ref, to: pose }],
      handle,
      TURN_ROUND_REFUSED,
      eventTimeMs,
    );
    const turned = edit?.consists[0]?.added;
    if (turned) this.select([{ kind: "train", train: turned }]);
  }

  private turnVehicle(handle: ConsistHandle, member: number, eventTimeMs: number): void {
    const ref = this.consistRefs.get(handle);
    if (!ref) return;
    const members = memberTurned(consistMembers(handle.pose), member);
    const pose = consistOf(members, handle.pose.anchor, handle.pose.name);
    const edit = this.rearrange(
      "rotate",
      [{ consist: ref, to: pose }],
      handle,
      TURN_ROUND_REFUSED,
      eventTimeMs,
    );
    const turned = edit?.consists[0]?.added;
    if (turned) this.select([{ kind: "vehicle", train: turned, member }]);
  }

  moveSelectedVehicle(toward: VehicleEnd, eventTimeMs: number): void {
    this.settleEdit(() => {
      const vehicle = this.selection.vehicle;
      if (!vehicle || this.state.readOnly || this.gesture) return;
      const { train: handle, member } = vehicle;
      const ref = this.consistRefs.get(handle);
      const members = consistMembers(handle.pose);
      const other = toward === "front" ? member - 1 : member + 1;
      if (!ref || other < 0 || other >= members.length) return;
      const pose = consistOf(
        membersSwapped(members, member, other),
        handle.pose.anchor,
        handle.pose.name,
      );
      const edit = this.rearrange(
        "move",
        [{ consist: ref, to: pose }],
        handle,
        REORDER_REFUSED,
        eventTimeMs,
      );
      const moved = edit?.consists[0]?.added;
      if (moved) this.select([{ kind: "vehicle", train: moved, member: other }]);
    });
  }

  private takeOutVehicle(handle: ConsistHandle, member: number, eventTimeMs: number): void {
    const count = consistMembers(handle.pose).length;
    const parts: MemberRange[] = [
      { from: 0, to: member },
      { from: member + 1, to: count },
    ].filter(({ from, to }) => to > from);
    const edit = this.splitTrain(
      handle,
      parts,
      member === 0 ? 1 : 0,
      "remove",
      "vacated",
      TAKE_OUT_REFUSED,
      eventTimeMs,
    );
    const kept = edit?.consists.flatMap(({ added }) => (added ? [added] : []));
    if (kept) this.select(kept.slice(0, 1).map((train) => ({ kind: "train", train })));
  }

  uncoupleSelectedVehicle(side: VehicleEnd, eventTimeMs: number): void {
    this.settleEdit(() => {
      const vehicle = this.selection.vehicle;
      if (!vehicle || this.state.readOnly || this.gesture) return;
      const { train: handle, member } = vehicle;
      const count = consistMembers(handle.pose).length;
      const joint = side === "front" ? member : member + 1;
      if (joint <= 0 || joint >= count) return;
      const parts = [
        { from: 0, to: joint },
        { from: joint, to: count },
      ];
      const edit = this.splitTrain(
        handle,
        parts,
        member,
        "move",
        "joint",
        UNCOUPLE_REFUSED,
        eventTimeMs,
      );
      const own = edit?.consists[side === "front" ? 1 : 0]?.added;
      if (own) this.select([{ kind: "train", train: own }]);
    });
  }

  private splitTrain(
    handle: ConsistHandle,
    parts: ReadonlyArray<MemberRange>,
    keeper: number,
    kind: EditKind,
    joints: BehindHead,
    refused: string,
    eventTimeMs: number,
  ): AppliedEdit | null {
    const ref = this.consistRefs.get(handle);
    if (!ref) return null;
    const members = consistMembers(handle.pose);
    const requests: ConsistRequest[] = [];
    for (const { from, to } of parts) {
      const anchor =
        from === 0 ? handle.pose.anchor : this.jointAnchor(handle, members, from, joints);
      if (typeof anchor === "string") {
        this.update({ selectionRefusal: `${refused} ${anchor}` });
        return null;
      }
      const consist = from <= keeper && keeper < to ? ref : null;
      requests.push({
        consist,
        to: consistOf(
          members.slice(from, to),
          anchor,
          consist === ref ? handle.pose.name : undefined,
        ),
      });
    }
    if (requests.length === 0) requests.push({ consist: ref, to: null });
    return this.rearrange(kind, requests, handle, refused, eventTimeMs);
  }

  private jointAnchor(
    handle: ConsistHandle,
    members: ReadonlyArray<CoupledVehicle>,
    joint: number,
    head: BehindHead,
  ): ConsistAnchor | string {
    const label = this.trainLabelOf(
      consistOf(members.slice(0, joint), handle.pose.anchor, handle.pose.name),
    );
    const arc = this.railYard.memberOffsets(handle)?.[joint];
    if (arc === undefined) return `${label} isn't standing on the rails.`;
    return this.railYard.anchorBehind(handle, arc, head) ?? `${label}'s rear isn't on track.`;
  }

  private rearrange(
    kind: EditKind,
    consists: ReadonlyArray<ConsistRequest>,
    replaced: ConsistHandle,
    refused: string,
    eventTimeMs: number,
  ): AppliedEdit | null {
    for (const { to } of consists) {
      if (!to) continue;
      const reason = this.rearrangedRefusal(to, replaced);
      if (reason !== null) {
        this.update({ selectionRefusal: `${refused} ${reason}` });
        return null;
      }
    }
    const edit = this.history.commit(kind, [], NO_TRACK_CHANGE, null, null, null, consists);
    this.show(edit, eventTimeMs);
    return edit;
  }

  private rearrangedRefusal(pose: ConsistPose, replaced: ConsistHandle): string | null {
    const members = this.trainMembers(pose);
    const label = this.trainLabelOf(pose);
    if (!members) return `${label}'s models aren't loaded yet.`;
    const seat = this.railYard.trial(members, pose.anchor, new Set([replaced]));
    if (typeof seat === "string") return seat;
    const bare = this.bareJoint(seat, pose);
    if (bare !== null) return bare;
    const aim = this.clearedRailAim({ kind: "seat", seat }, label);
    return aim.kind === "refused" || aim.kind === "waiting" ? aim.reason : null;
  }

  private bareJoint(seat: RailSeat, pose: ConsistPose): string | null {
    const members = consistMembers(pose);
    const { vehicles } = seat.consist;
    for (let v = 1; v < vehicles.length; v++) {
      const ahead = seat.vehicleMembers[v - 1] ?? 0;
      const behind = seat.vehicleMembers[v] ?? 0;
      if (ahead === behind) continue;
      const front = vehicles[v - 1];
      const rear = vehicles[v];
      if (!front || !rear || (front.couplers.rear && rear.couplers.front)) continue;
      const aheadLabel = this.placeableAt(members[ahead]?.refId ?? pose.refId).label;
      const behindLabel = this.placeableAt(members[behind]?.refId ?? pose.refId).label;
      return front.couplers.rear
        ? `${behindLabel} would have no coupler facing ${aheadLabel}.`
        : `${aheadLabel} would have no coupler facing ${behindLabel}.`;
    }
    return null;
  }

  private turnSelection(pivot: LatticePoint, turns: number, eventTimeMs: number): void {
    this.withSelectionPinned(() => this.turnPinnedSelection(pivot, turns, eventTimeMs));
  }

  private turnPinnedSelection(pivot: LatticePoint, turns: number, eventTimeMs: number): void {
    const edit = this.groupEdit(this.selection.acting, "turn");
    const placement = this.placeGroup(
      edit,
      {
        modelPoses: edit.models.map((member) => turnedAbout(member.pose, pivot, turns)),
        piecePoses: edit.pieces.map((piece) => pieceTurnedAbout(piece.pose, pivot, turns)),
      },
      false,
    );
    this.commitSelectionEdit(
      "rotate",
      edit,
      placement,
      eventTimeMs,
      this.turnRefused(edit, turns),
      pivot,
    );
  }

  private commitSelectionEdit(
    kind: "move" | "rotate",
    edit: GroupEdit,
    placement: GroupPlacement,
    eventTimeMs: number,
    refused: string,
    pivot: LatticePoint | null,
  ): void {
    const opens = this.opensJoins(edit, placement);
    const leaves = this.leftJoins(edit, placement);
    this.commitGroup(kind, edit, placement, eventTimeMs, refused, pivot);
    if (this.queuedGroup !== null) {
      this.queuedGroup = { ...this.queuedGroup, warnsOfJoins: true };
      return;
    }
    if (placement.refusal === null && (opens > 0 || leaves.length > 0)) {
      this.update({ selectionOpensJoins: opens, selectionLeaves: leaves });
    }
  }

  private turnRefused(edit: GroupEdit, turns: number): string {
    const [only] = edit.models;
    const { models, pieces } = chosenIn(edit);
    if (only && models === 1 && pieces === 0) {
      return `Can't turn to ${quarterTurned(only.pose.rot, turns) * DEGREES_PER_QUARTER_TURN}°.`;
    }
    return !only && pieces === 1 ? PIECE_TURN_REFUSED : GROUP_TURN_REFUSED;
  }

  turnSelectedModelTo(rot: number, eventTimeMs: number): void {
    this.settleEdit(() => {
      const [only, second] = this.selection.members;
      const pivot = this.selection.turnPivot(this.views);
      if (only?.kind !== "model" || second || !pivot || this.state.readOnly || this.gesture) return;
      const turns = quarterTurned(rot, -only.model.handle.rot);
      if (turns !== 0) this.turnSelection(pivot, turns, eventTimeMs);
    });
  }

  renameTrain(index: number, name: string, eventTimeMs: number): void {
    const handle = this.consists.consists()[index];
    if (handle) this.renameConsist(handle, name, eventTimeMs);
  }

  renameSelectedTrain(name: string, eventTimeMs: number): void {
    const handle = this.selection.vehicle?.train ?? this.selection.trains[0];
    if (handle) this.renameConsist(handle, name, eventTimeMs);
  }

  renameRailTrain(handle: ConsistHandle, name: string, eventTimeMs: number): void {
    this.renameConsist(handle, name, eventTimeMs);
  }

  trainRenamable(handle: ConsistHandle): boolean {
    return this.consistRefs.has(handle);
  }

  trainSlot(handle: ConsistHandle): number {
    const ref = this.consistRefs.get(handle);
    const known = ref ? this.trainSlots.get(ref) : this.looseTrainSlots.get(handle);
    if (known !== undefined) return known;
    this.trainSlotSerial += 1;
    if (ref) this.trainSlots.set(ref, this.trainSlotSerial);
    else this.looseTrainSlots.set(handle, this.trainSlotSerial);
    return this.trainSlotSerial;
  }

  private renameConsist(handle: ConsistHandle, name: string, eventTimeMs: number): void {
    if (this.state.readOnly || !handle) return;
    const ref = this.consistRefs.get(handle);
    if (!ref) {
      this.refuse(
        refusedAt(
          this.placeableAt(handle.pose.refId).id,
          { x: 0, z: 0, rot: 0 },
          CARRIED_TRAIN_KEEPS_NAME,
        ),
        CARRIED_TRAIN_KEEPS_NAME,
        RENAME,
      );
      return;
    }
    const to = namedConsist(handle.pose, name);
    if (to.name === handle.pose.name) return;
    this.show(
      this.history.commit("label", [], NO_TRACK_CHANGE, null, null, null, [{ consist: ref, to }]),
      eventTimeMs,
    );
  }

  removeTrain(index: number, eventTimeMs: number): void {
    this.settleEdit(() => {
      if (this.state.readOnly) return;
      const handle = this.consists.consists()[index];
      const ref = handle ? this.consistRefs.get(handle) : undefined;
      if (!handle || !ref) return;
      if (this.selection.trains.includes(handle)) this.select([]);
      this.show(this.history.removeConsist(ref), eventTimeMs);
    });
  }

  deleteSelection(eventTimeMs: number): void {
    this.settleEdit(() => {
      if (noteToolOf(this.state.mode) !== null) {
        this.notes.deleteSelected();
        return;
      }
      const measure = this.measure;
      if (this.state.mode === "measure" && measure) {
        if (measure.drafting) measure.cancel();
        else measure.removeLast();
        this.showGuides();
        return;
      }
      if (this.state.mode === "table") {
        this.tables?.removeHovered();
        this.showGuides();
        return;
      }
      if (this.state.readOnly || this.gesture) return;
      if (this.selection.child) {
        void this.pieceOut("delete", eventTimeMs);
        return;
      }
      const vehicle = this.selection.vehicle;
      if (vehicle) {
        this.takeOutVehicle(vehicle.train, vehicle.member, eventTimeMs);
        return;
      }
      const chosen = this.selection.members;
      if (chosen.length === 0) return;
      const edit = this.groupEdit(chosen, "delete");
      if (edit.block) {
        this.refuse(edit.block, `${DELETE_REFUSED} ${edit.block.reason}`, DELETE);
        return;
      }
      const leaving = this.leavesStanding(edit);
      const requests = edit.models.map(({ model }) => {
        if (!model) throw new Error("a deleted selection holds a model that isn't placed");
        return { placement: model.placement, to: null };
      });
      const consists = edit.trains.map((train) => ({ consist: train.ref, to: null }));
      const change = this.trackChange(edit.pieces, null);
      this.show(
        this.history.commit("remove", requests, change, null, null, null, consists),
        eventTimeMs,
        undefined,
        undefined,
        leaving,
      );
      this.select([]);
    });
  }

  private leavesStanding({ exempt, pieces }: GroupEdit): EditExtra | null {
    this.flushQueuedFacts();
    const indices = pieces.flatMap(({ index }) => index ?? []);
    const left = this.carriedAlong.with([...exempt], indices, () => false);
    const subjects = [
      ...left.models.map(modelSubject),
      ...left.pieces.map((index): Subject => ({ kind: SUBJECT.trackPiece, id: String(index) })),
    ];
    if (subjects.length === 0) return null;
    return { changes: [], reasons: [reasonFor(REASON.leftStanding, subjects)] };
  }

  moveSelectionBy(dx: number, dz: number, eventTimeMs: number): void {
    this.settleEdit(() => {
      const pivot = this.selection.turnPivot(this.views);
      if (!pivot || this.state.readOnly || this.gesture) return;
      this.withSelectionPinned(() => this.movePinnedSelection(pivot, dx, dz, eventTimeMs));
    });
  }

  private movePinnedSelection(
    pivot: LatticePoint,
    dx: number,
    dz: number,
    eventTimeMs: number,
  ): void {
    const edit = this.groupEdit(this.selection.acting, "move");
    const placement = this.placeGroup(
      edit,
      {
        modelPoses: edit.models.map((member) => translated(member.pose, dx, dz)),
        piecePoses: edit.pieces.map((piece) => pieceTranslated(piece.pose, dx, dz)),
      },
      false,
    );
    const moved = { x: pivot.x + dx, z: pivot.z + dz };
    this.commitSelectionEdit("move", edit, placement, eventTimeMs, moveRefused(edit), moved);
  }

  moveSelectionTo(xStuds: number, zStuds: number, eventTimeMs: number): void {
    const pivot = this.selection.turnPivot(this.views);
    if (!pivot) return;
    if (!isWholeOrHeldStuds(xStuds, pivot.x) || !isWholeOrHeldStuds(zStuds, pivot.z)) return;
    const dx = typedMove(xStuds, pivot.x, this.selection.pieces.length > 0);
    const dz = typedMove(zStuds, pivot.z, this.selection.pieces.length > 0);
    const box = unionBox(this.selection.boxes(this.views));
    const inWorld =
      isLatticePose(Math.floor(box.minX + dx), Math.floor(box.minZ + dz), 0) &&
      isLatticePose(Math.ceil(box.maxX + dx), Math.ceil(box.maxZ + dz), 0);
    if (!inWorld) {
      reportRefused(this.outcomes, MOVE_TO, reasonFor(REASON.outsideWorld));
      return;
    }
    if (dx === 0 && dz === 0) {
      reportUnchanged(this.outcomes, MOVE_TO, reasonFor(REASON.alreadyThereMove));
      return;
    }
    this.moveSelectionBy(dx, dz, eventTimeMs);
  }

  moveSelectionToLayer(layer: number, eventTimeMs: number): void {
    if (this.state.readOnly || this.gesture || this.state.mode !== "select") return;
    if (this.refusedForChild("move")) return;
    const target = this.layers.table().layer(layer);
    if (!target) {
      this.refuseLayerMove(`Layer ${layer} isn't in this world.`);
      return;
    }
    const members = this.grouping.withGroups(this.selection.members);
    const refusal = this.moveToLayerRefusal(target, members);
    if (refusal !== null) {
      this.refuseLayerMove(refusal);
      return;
    }
    const track = this.trackWorld.drawing();
    const placements = members.flatMap((member) =>
      member.kind === "model" ? [member.model.placement] : [],
    );
    const pieces = track
      ? members
          .flatMap((member) => (member.kind === "track" ? [member.placement] : []))
          .toSorted((a, b) => a - b)
          .map((placement) => track.laidPiece(placement))
      : [];
    const edit = this.history.moveToLayer(
      [...placements, ...this.seatedPinsJoining(placements)],
      pieces,
      layer,
    );
    if (!edit) {
      reportUnchanged(
        this.outcomes,
        MOVE_TO_LAYER,
        explained(`They're already on "${target.name}".`),
      );
      return;
    }
    const pivot = this.selection.rememberedPivot;
    const update = this.show(edit, eventTimeMs, this.sampleOf(edit), this.state.activeItem, {
      changes: [],
      reasons: target.visible
        ? []
        : [explained(`"${target.name}" is hidden, so its parts can't be picked until it's shown`)],
    });
    this.select(keptSelection(members, update), pivot);
  }

  private isBridge(model: PlacedModel): boolean {
    const { count, partIndex } = model.placeable.partTransforms;
    if (count !== 1) return false;
    const technic = this.catalog.parts()[partIndex[0] ?? -1]?.technic;
    return technic?.shaft != null && technic.holes.length === 0;
  }

  private seatedPinsJoining(moved: ReadonlyArray<PlacementRef>): ReadonlyArray<PlacementRef> {
    const movedSet = new Set(moved);
    const table = this.layers.table();
    const partners = new Set<number>();
    return this.placed.models().flatMap((pin) => {
      if (movedSet.has(pin.placement) || pin.handle.group !== null || !this.isBridge(pin))
        return [];
      if (table.isHidden(pin.handle.layer) || table.isLocked(pin.handle.layer)) return [];
      const id = this.searchIds.get(pin.id);
      if (id === undefined) return [];
      partners.clear();
      this.search.matedPartners(id, partners);
      for (const partner of partners) {
        const mate = this.searchModels.get(partner);
        if (mate && movedSet.has(mate.placement)) return [pin.placement];
      }
      return [];
    });
  }

  private moveToLayerRefusal(
    target: LayerRecordV2,
    members: ReadonlyArray<SelectionMember>,
  ): string | null {
    if (target.kind !== "parts")
      return `"${target.name}" isn't a parts layer, and parts go on a parts layer.`;
    if (target.locked) return `Layer "${target.name}" is locked, so nothing can be moved onto it.`;
    if (!members.some((member) => member.kind === "model" || member.kind === "track")) {
      return members.some((member) => member.kind === "train" || member.kind === "vehicle")
        ? "Trains run on the track and move to another layer with it."
        : "Select models or track pieces to move to a layer.";
    }
    const groups = new Set(
      members.flatMap((member) => {
        const group = this.grouping.outermostOf(member);
        return group === null ? [] : [group];
      }),
    );
    const unloadedMate = [...this.unresolved, ...this.unresolvedTrack].some((record) => {
      const group = record.group ?? null;
      return (
        group !== null &&
        (record.layer ?? BASE_LAYER_ID) !== target.id &&
        groups.has(this.groupTable.outermost(group) ?? group)
      );
    });
    if (unloadedMate)
      return "Part of this group didn't load, so the group can't move to another layer until all of it does.";
    const blocked = members.find((member) => !this.selectable(member));
    const blockedLayer = blocked ? this.memberLayer(blocked) : null;
    if (blockedLayer !== null) {
      const name = this.layers.table().layer(blockedLayer)?.name ?? String(blockedLayer);
      return `Part of this group is on locked or hidden layer "${name}". Show and unlock it first.`;
    }
    return null;
  }

  private refuseLayerMove(refusal: string): void {
    this.update({ selectionRefusal: refusal });
    reportRefused(this.outcomes, MOVE_TO_LAYER, explained(refusal));
  }

  removeLayer(layer: number): ReadonlyArray<Issue> {
    const name = this.layers.table().layer(layer)?.name ?? `layer ${layer}`;
    if (this.state.readOnly)
      return [{ path: `"${name}"`, message: "can't change while this world can't be edited here" }];
    if (this.gesture) return [{ path: `"${name}"`, message: "can't be removed during a drag" }];
    return this.layers.remove(layer);
  }

  private layerContentsText(layer: number): string | null {
    let models = 0;
    for (const chunk of this.world.chunks()) {
      for (let slot = 0; slot < chunk.count; slot++) {
        if (((chunk.flags[slot] ?? 0) & SLOT_LIVE) !== 0 && chunk.layer[slot] === layer) models++;
      }
    }
    for (const record of this.unresolved) if ((record.layer ?? BASE_LAYER_ID) === layer) models++;
    let pieces = 0;
    for (const record of this.trackRecords())
      if ((record.layer ?? BASE_LAYER_ID) === layer) pieces++;
    let notes = 0;
    for (const note of this.annotations.records()) if (note.layer === layer) notes++;
    const plans = this.layers.table().layer(layer)?.kind === "plan" ? this.plans.plans().length : 0;
    const held = [
      models > 0 ? counted(models, "model", "models") : null,
      pieces > 0 ? counted(pieces, "track piece", "track pieces") : null,
      notes > 0 ? counted(notes, "note", "notes") : null,
      plans > 0 ? counted(plans, "table plan", "table plans") : null,
    ].filter((part) => part !== null);
    if (held.length === 0) return null;
    const clearFirst =
      notes + plans > 0 ? "remove them first" : "move them to another layer or delete them first";
    const last = held.pop();
    return `holds ${held.length === 0 ? last : `${held.join(", ")} and ${last}`}; ${clearFirst}`;
  }

  private selectionLayer(members: ReadonlyArray<SelectionMember>): SelectionLayer | null {
    let shared: number | null = null;
    for (const member of members) {
      if (member.kind !== "model" && member.kind !== "track") continue;
      const layer = this.memberLayer(member);
      if (layer === null) continue;
      if (shared === null) shared = layer;
      else if (shared !== layer) return { kind: "mixed" };
    }
    return shared === null ? null : { kind: "one", layer: shared };
  }

  copySelection(): void {
    this.settleEdit(() => {
      if (this.refusedForChild("copy")) return;
      if (!this.selection.movable) return;
      const models = this.selection.models;
      const pieces = this.pieceMembers(this.selection.pieces);
      const trains = this.trainsAboard(models, pieces);
      this.copied = {
        models: this.modelMembers(models).map((member) => ({
          ...member,
          pose: this.poseWithBuilder(member.pose),
          model: null,
        })),
        pieces: pieces.map((piece) => ({ ...piece, index: null })),
        pivot: latticeCentre(unionBox(this.selection.boxes(this.views))),
        trains,
        groups: this.groupTable,
      };
      const copied = this.copied.models.length + this.copied.pieces.length + trains.length;
      const trainsLeft = this.trainsLeftOutOfCopy(models, pieces) - trains.length;
      this.update({
        clipboard: copied,
        selectionRefusal: null,
        selectionNote:
          trainsLeft === 0 ? `Copied ${copied}` : `Copied ${copied}: ${TRAINS_NOT_COPIED}`,
      });
      this.reportCopied(trainsLeft);
    });
  }

  private trainsLeftOutOfCopy(
    models: ReadonlyArray<PlacedModel>,
    pieces: ReadonlyArray<PieceMember>,
  ): number {
    const chosen = this.selection.trains;
    const laid = this.trackWorld.pieceCount;
    const carries = (placement: number): boolean =>
      movingPieceMember(pieces, placement) !== null ||
      this.carrierMember(models, laid, placement) !== null;
    return this.railYard.trains().filter(({ handle }) => {
      if (chosen.includes(handle)) return true;
      const seat = this.railYard.seatOf(handle);
      return seat !== null && [...seat.pieces].some(carries);
    }).length;
  }

  private reportCopied(trainsLeft: number): void {
    const picked = this.selection.members.filter((member) => member.kind !== "train");
    const trains = this.copied?.trains ?? NO_COPIED_TRAINS;
    const subjects = [
      ...picked.map((member, index) => ({
        kind: copiedKind(member),
        id: String(index),
        ...(member.kind === "model" ? { name: member.model.placeable.label } : {}),
      })),
      ...trains.map((train, index) => ({
        kind: SUBJECT.train,
        id: String(picked.length + index),
        name: train.label,
      })),
    ];
    this.outcomes.report(
      { name: "Copy", done: "Copied" },
      settleOutcome(
        [{ kind: "extension", code: CHANGE.copied, subjects }],
        trainsLeft === 0 ? [] : [explained(TRAINS_NOT_COPIED)],
        "no-change",
      ),
    );
  }

  dismissSelectionNotes(): void {
    const { selectionRefusal, selectionNote, selectionOpensJoins, selectionLeaves } = this.state;
    if (
      selectionRefusal === null &&
      selectionNote === null &&
      selectionOpensJoins === 0 &&
      selectionLeaves.length === 0
    )
      return;
    this.update(NO_SELECTION_NOTES);
  }

  placeMoreLikeSelection(eventTimeMs: number): void {
    this.settleEdit(() => {
      const { selection, readOnly } = this.state;
      if (!selection || readOnly) return;
      const { primary, members } = selection;
      if (members.some((member) => member.item !== primary.item)) {
        this.update({ selectionRefusal: MIXED_PLACE_MORE_REFUSED });
        reportRefused(this.outcomes, PLACE_MORE, {
          code: REASON.mixedSelection,
          subjects: members.map((member, index) => ({
            kind: SUBJECT.selection,
            id: String(index),
            name: member.label,
          })),
        });
        return;
      }
      this.chooseItemNow(primary.item);
      if (primary.kind === "track") return;
      const turns = shortestTurns(this.state.ghostRot, primary.kind === "model" ? primary.rot : 0);
      const direction: TurnDirection = turns < 0 ? -1 : 1;
      for (let press = 0; press < Math.abs(turns); press++) this.rotate(eventTimeMs, direction);
    });
  }

  pasteClipboard(): void {
    if (this.copied) this.forgetPick();
    this.settleEdit(() => {
      const copied = this.copied;
      if (!copied) return;
      if (this.clickQueued()) {
        this.afterQueuedClick.push(() => this.holdCopied(copied, null));
        return;
      }
      this.holdCopied(copied, null);
    });
  }

  async holdKit(name: string, { shards, builders }: CarriedShards): Promise<ReadonlyArray<Issue>> {
    await this.carriedStudsChecked(shards, []);
    const stored = await this.storedMembers(shards, true);
    return stored.ok ? this.heldWhenAnswered(name, stored.value, builders) : stored.issues;
  }

  async holdMemberFile(
    name: string,
    { shards, builders, innerGroups, trains }: CarriedMemberFile,
  ): Promise<HeldMemberFile> {
    await this.carriedStudsChecked(shards, trains);
    await this.ensureStoredPlaceables({ shards, consists: [] });
    const { shards: resolvable, unresolved } = withoutUnresolved(shards, (ref, color) =>
      this.catalog.resolveRef(ref, color),
    );
    const { shards: laid, unlaid } = this.withoutUnlaidTrack(resolvable);
    const stored = await this.storedMembers(laid, true);
    const unloaded = unloadedItems(unresolved.map((record) => this.unloadedWhat(record)));
    const unloadedTrack = unloadedItems(
      unlaid.map(({ ref }) => partNumber(this.currentPieceRef(ref))),
    );
    const issues = stored.ok
      ? await this.heldWhenAnswered(
          name,
          innerGroups === undefined ? stored.value : { ...stored.value, innerGroups },
          builders,
          holdsNothingText([unloaded, unloadedTrack]),
        )
      : stored.issues;
    return { issues, unloaded, unloadedTrack };
  }

  private withoutUnlaidTrack(shards: ReadonlyArray<WorldShardV2>): {
    readonly shards: ReadonlyArray<WorldShardV2>;
    readonly unlaid: ReadonlyArray<TrackRecordV2>;
  } {
    const drawing = this.trackWorld.drawing();
    const lays = (record: TrackRecordV2): boolean => drawing?.laysPiece(record.ref) ?? false;
    const records = worldTrack(shards);
    const unlaid = records.filter((record) => !lays(record));
    if (unlaid.length === 0) return { shards, unlaid };
    const laid = records.filter(lays);
    const ordered = laidOrder(laid);
    const renumbered = new Map(laid.map((record, position) => [record, ordered[position]]));
    return {
      shards: shards.map((shard) => ({
        ...shard,
        track: shard.track.flatMap((record) => renumbered.get(record) ?? []),
      })),
      unlaid,
    };
  }

  private async carriedStudsChecked(
    shards: ReadonlyArray<WorldShardV2>,
    trains: ReadonlyArray<ConsistRecordV1>,
  ): Promise<void> {
    if (!shards.some((shard) => shard.track.length > 0)) return;
    const refs = new Set([
      ...shards.flatMap((shard) => shard.placements.map(({ ref }) => ref)),
      ...[...referencedImports(shards, trains)].map(importRef),
    ]);
    await Promise.all([...refs].map((ref) => this.studsLanding.get(ref)));
  }

  private async heldWhenAnswered(
    name: string,
    stored: Omit<Copied, "pivot" | "trains" | "groups">,
    builders: ReadonlyArray<ContributorRecordV2>,
    holdsNothing = HOLDS_NOTHING,
  ): Promise<ReadonlyArray<Issue>> {
    let issues: ReadonlyArray<Issue> = [];
    await this.whenLayoutAnswers(() => {
      issues = this.holdStored(name, stored, builders, holdsNothing);
    });
    return issues;
  }

  private holdStored(
    name: string,
    stored: Omit<Copied, "pivot" | "trains" | "groups">,
    builders: ReadonlyArray<ContributorRecordV2>,
    holdsNothing = HOLDS_NOTHING,
  ): ReadonlyArray<Issue> {
    const { models, pieces } = stored;
    if (models.length + pieces.length === 0) {
      return [{ path: name, message: holdsNothing }];
    }
    if (this.clickQueued()) {
      this.afterQueuedClick.push(() => this.holdStored(name, stored, builders, holdsNothing));
      return [];
    }
    const targets = {
      modelPoses: models.map(({ pose }) => pose),
      piecePoses: pieces.map(({ pose }) => pose),
    };
    const pivot = latticeCentre(unionBox(this.placedBoxes(pieces, targets)));
    this.holdItem(null);
    this.holdCopied({ ...stored, pivot, trains: NO_COPIED_TRAINS, groups: null, builders }, name);
    return [];
  }

  private holdCopied(copied: Copied, kitName: string | null): void {
    if (this.state.readOnly || this.state.mode !== "select" || this.gesture) return;
    const [only, second] = copied.models;
    const grab = only && !second && copied.pieces.length === 0 ? only.pose : copied.pivot;
    this.holdGroup({
      kind: "paste",
      ...this.pasteEdit(copied.models, copied.pieces),
      copiedTrains: copied.trains,
      copiedGroups: kitName === null ? copied.groups : null,
      ...(copied.innerGroups ? { innerGroups: copied.innerGroups } : {}),
      ...(copied.builders ? { builders: copied.builders } : {}),
      frameModel: copied.models.length > 0 ? 0 : null,
      frame: copied.models[0]?.pose ?? WORLD_FRAME,
      grabX: grab.x,
      grabZ: grab.z,
      grabYPlates: lowestYPlates(copied.models),
      placement: null,
      kitName,
    });
  }

  groupSelection(eventTimeMs: number): void {
    this.settleEdit(() => {
      this.regroupSelection("group", eventTimeMs);
    });
  }

  ungroupSelection(eventTimeMs: number): void {
    this.settleEdit(() => {
      this.regroupSelection("ungroup", eventTimeMs);
    });
  }

  private regroupSelection(action: RegroupAction, eventTimeMs: number): void {
    if (this.state.readOnly || this.gesture || this.state.mode !== "select") return;
    if (this.selection.members.length === 0 || this.selection.trains.length > 0) return;
    if (this.refusedForChild(action)) return;
    const members = this.grouping.tagged(this.grouping.withGroups(this.selection.members));
    const change =
      action === "group"
        ? groupingChange(this.groupTable, members, () => groupName(this.groupTable))
        : ungroupingChange(this.groupTable, members);
    if (!change.ok) {
      this.update({ selectionRefusal: GROUPING_REFUSED[action] });
      return;
    }
    if (this.unloadedIn(change.value)) {
      this.update({ selectionRefusal: UNGROUP_UNLOADED_REFUSED });
      return;
    }
    const unowned = change.value.groups.flatMap((id) => {
      const group = this.groupTable.group(id);
      const builder = group?.owner === undefined ? undefined : this.roster.contributor(group.owner);
      return group && builder ? [`${group.name} was ${builder.name}'s`] : [];
    });
    this.show(this.history.regroup(change.value), eventTimeMs);
    if (action === "ungroup" && unowned.length > 0) {
      this.update({
        selectionNote: `${unowned.join(", ")}. Set the owner again if the models still are.`,
      });
    }
  }

  private unloadedIn({ before, after }: GroupTableChange): boolean {
    const left = new Set(after.groups.map(({ id }) => id));
    const dissolved = new Set(before.groups.filter(({ id }) => !left.has(id)).map(({ id }) => id));
    return [...this.unresolved, ...this.unresolvedTrack].some(
      ({ group }) => group !== undefined && dissolved.has(group),
    );
  }

  labelSelection(patch: SelectionLabelPatch, eventTimeMs: number): void {
    this.settleEdit(() => {
      if (this.state.readOnly || this.gesture || this.state.mode !== "select") return;
      const labels = this.state.selection?.labels;
      if (!labels) return;
      const [groupId] = this.grouping.summary(this.selection.members).groupIds;
      if (labels.target === "group" && groupId !== undefined) {
        this.relabelGroup(groupId, patch, eventTimeMs);
        return;
      }
      const owner = patch.owner;
      const whole =
        owner === undefined
          ? new Set<number>()
          : this.grouping.whollySelected(this.selection.members);
      const groups = owner === undefined ? null : owningGroups(this.groupTable, whole, owner);
      if (groups !== null && !groups.ok) {
        this.update({ selectionRefusal: issueText(groups.issues) });
        return;
      }
      const groupChange = groups?.value ?? null;
      const table = this.groupTable;
      const inWholeGroup = (group: number | null): boolean => {
        const root = group === null ? undefined : table.outermost(group);
        return root !== undefined && whole.has(root);
      };
      const ownPatch: SelectionLabelPatch = patch.name === undefined ? {} : { name: patch.name };
      const { models } = this.selection;
      const requests = models.flatMap((model) => {
        const before = labelsOf(model.handle);
        const after = patchedLabels(before, inWholeGroup(model.handle.group) ? ownPatch : patch);
        return before.name === after.name && before.owner === after.owner
          ? []
          : [{ placement: model.placement, labels: after }];
      });
      const drawing = this.trackWorld.drawing();
      const track =
        owner === undefined || !drawing
          ? NO_TRACK_CHANGE
          : this.ownedTrack(
              this.selection.pieces.filter((piece) => !inWholeGroup(drawing.pieceGroup(piece))),
              owner,
            );
      if (requests.length === 0 && track.lay.length === 0 && groupChange === null) return;
      const pivot = this.selection.rememberedPivot;
      const keptTrack = this.selection.pieces
        .filter((piece) => !track.lay.some((at) => at.index === piece))
        .map((placement): SelectionMember => ({ kind: "track", placement }));
      const { added } = this.show(this.history.relabel(requests, track, groupChange), eventTimeMs);
      const relabelled = new Map(added.map((model) => [model.placement, model]));
      const kept = models.map((model) => relabelled.get(model.placement) ?? model);
      this.select([...restoredMembers(kept, track), ...keptTrack], pivot);
    });
  }

  private ownedTrack(pieces: ReadonlyArray<number>, owner: number | null): TrackChange {
    const drawing = this.trackWorld.drawing();
    if (!drawing) return NO_TRACK_CHANGE;
    const lift = [...pieces]
      .toSorted((a, b) => a - b)
      .filter((piece) => drawing.pieceOwner(piece) !== owner)
      .map((piece) => drawing.laidPiece(piece));
    return {
      lift,
      lay: lift.map(({ owner: _owner, ...at }) => (owner === null ? at : { ...at, owner })),
    };
  }

  private relabelGroup(id: number, patch: SelectionLabelPatch, eventTimeMs: number): void {
    const group = this.groupTable.group(id);
    if (!group) return;
    const name = patch.name?.trim() || group.name;
    const owner = patch.owner === undefined ? (group.owner ?? null) : patch.owner;
    if (name === group.name && owner === (group.owner ?? null)) return;
    const change = relabellingChange<PlacementRef>(this.groupTable, id, { name, owner });
    if (!change.ok) {
      this.update({ selectionRefusal: issueText(change.issues) });
      return;
    }
    this.show(this.history.regroup(change.value), eventTimeMs);
  }

  private selectionLabels(
    members: ReadonlyArray<SelectionMember>,
    grouping: SelectionGrouping,
  ): SelectionLabels | null {
    if (members.some((member) => member.kind === "train")) return null;
    const [groupId, otherGroup] = grouping.groupIds;
    if (
      groupId !== undefined &&
      otherGroup === undefined &&
      grouping.loose === 0 &&
      this.grouping.whollySelected(members).has(groupId)
    ) {
      const group = this.groupTable.group(groupId);
      if (!group) return null;
      return {
        target: "group",
        name: group.name,
        unnamed: group.name,
        owner: group.owner ?? null,
        mixedOwners: false,
        groupMembers: groupOwnership(groupId, members, this.groupTable, this.trackWorld.drawing(), {
          models: this.unresolved,
          track: this.unresolvedTrack,
        }),
      };
    }
    const models = members.flatMap((member) => (member.kind === "model" ? [member.model] : []));
    const drawing = this.trackWorld.drawing();
    const pieces = members.flatMap((member) =>
      member.kind === "track" && drawing ? [member.placement] : [],
    );
    const [only] = models;
    if (members.length === 0 || models.length + pieces.length !== members.length) return null;
    this.paint.follow(this.groupTable.groups);
    const owners = new Set([
      ...models.map((model) => this.paint.holder(model.handle.owner, model.handle.group)),
      ...pieces.map((piece) =>
        drawing ? this.paint.holder(drawing.pieceOwner(piece), drawing.pieceGroup(piece)) : null,
      ),
    ]);
    const [owner = null] = owners;
    const inherited: { readonly fromGroup?: true } =
      owner !== null &&
      models.every((model) => model.handle.owner === null) &&
      pieces.every((piece) => drawing?.pieceOwner(piece) === null)
        ? { fromGroup: true }
        : {};
    if (!only) {
      return {
        target: "models",
        name: null,
        unnamed: "",
        owner: owners.size === 1 ? owner : null,
        mixedOwners: owners.size > 1,
        ...inherited,
      };
    }
    if (members.length === 1) {
      return {
        target: "model",
        name: only.handle.name,
        unnamed: only.placeable.label,
        owner,
        mixedOwners: false,
        ...inherited,
      };
    }
    return {
      target: "models",
      name: null,
      unnamed: "",
      owner: owners.size === 1 ? owner : null,
      mixedOwners: owners.size > 1,
      ...inherited,
    };
  }

  private grabsMovable(grabbed: ReturnType<Editor["pickAt"]>): boolean {
    if (!grabbed || !this.selection.movable) return false;
    const grabbedSet = grabbed.kind === "model" && this.selection.child?.model === grabbed.model;
    return this.selection.has(grabbed) || grabbedSet;
  }

  layoutEditIntent(ndcX: number, ndcY: number): LayoutEditIntent {
    const { mode } = this.state;
    if (mode === "track" || mode === "table" || noteToolOf(mode) !== null) return "now";
    if (mode !== "select" || this.state.pendingItem !== null) return "none";
    const grabbed = this.pickAt(ndcX, ndcY);
    if (grabbed?.kind === "train" && this.trainChosenAlone(grabbed.train)) return "drag";
    return this.grabsMovable(grabbed) && this.groundHit(ndcX, ndcY) ? "drag" : "none";
  }

  selectDragStart(ndcX: number, ndcY: number, additive: boolean): SelectDragKind | null {
    if (
      this.keptAim &&
      this.aimStillKept() &&
      (ndcX !== this.keptAimNdcX || ndcY !== this.keptAimNdcY)
    ) {
      this.keptAim = false;
    }
    if (this.state.mode !== "select" || this.state.pendingItem !== null || this.gesture) {
      return null;
    }
    this.forgetPick();
    this.dropQueuedGroup();
    const grabbed = this.pickAt(ndcX, ndcY);
    if (
      grabbed &&
      this.grabsMovable(grabbed) &&
      !this.state.readOnly &&
      this.groundHit(ndcX, ndcY)
    ) {
      this.settleEdit(() => this.grabSelection(grabbed, ndcX, ndcY, additive));
      return "move";
    }
    if (grabbed?.kind === "train" && this.trainChosenAlone(grabbed.train) && !this.state.readOnly) {
      this.holdTrain(grabbed.train, ndcX, ndcY);
      return "move";
    }
    const cut = this.state.selectionFilter.shape === "side";
    this.gesture = { kind: "box", cut, startNdcX: ndcX, startNdcY: ndcY, additive };
    this.boxRule = cut ? "side" : "inside";
    this.update({
      gesture: { kind: "box", rule: this.boxRule, ...tallyOf([]) },
      ...NO_SELECTION_NOTES,
    });
    return "box";
  }

  private grabSelection(
    grabbed: SelectionMember,
    ndcX: number,
    ndcY: number,
    alone: boolean,
  ): void {
    if (this.gesture || !this.groundHit(ndcX, ndcY)) return;
    this.pinSelectedModels();
    const edit = this.groupEdit(this.selection.acting, "move", alone);
    const grabbedModel = grabbed.kind === "model" ? grabbed.model : null;
    const grabbedIndex = edit.models.findIndex((member) => member.model === grabbedModel);
    const frameModel = grabbedIndex >= 0 ? grabbedIndex : edit.models.length > 0 ? 0 : null;
    const grab = this.aimedAt(edit.exempt);
    this.holdGroup({
      ...edit,
      kind: "move",
      frameModel,
      frame: frameModel === null ? WORLD_FRAME : (edit.models[frameModel]?.pose ?? WORLD_FRAME),
      grabX: grab.x,
      grabZ: grab.z,
      grabYPlates: grab.yPlates,
      placement: null,
      kitName: null,
    });
  }

  private holdTrain(train: ConsistHandle, ndcX: number, ndcY: number): void {
    if (
      this.keptAim &&
      this.aimStillKept() &&
      ndcX === this.keptAimNdcX &&
      ndcY === this.keptAimNdcY
    )
      this.ray.set(this.keptAimRay);
    else this.backend.rayThrough(ndcX, ndcY, this.ray);
    const grabbed = railSeatOf(this.railYard.aimStanding(train, this.ray, false, this.levelHold()));
    const standing = this.railYard.seatOf(train);
    const sameWay = grabbed && standing ? this.railYard.runsSameWay(grabbed, standing) : null;
    const turned =
      sameWay === null ? standing !== null && this.railYard.runsAgainstLine(standing) : !sameWay;
    this.update({ selectionRefusal: null });
    this.aimHeldTrain({ kind: "train", train, reversed: turned, ndcX, ndcY, aim: OFF_THE_RAILS });
  }

  private aimHeldTrain(held: HeldTrain): RailAim {
    if (
      this.keptAim &&
      this.aimStillKept() &&
      held.ndcX === this.keptAimNdcX &&
      held.ndcY === this.keptAimNdcY
    )
      this.ray.set(this.keptAimRay);
    else this.backend.rayThrough(held.ndcX, held.ndcY, this.ray);
    const label = this.trainLabelOf(held.train.pose);
    const aim = this.clearedRailAim(
      this.railYard.aimStanding(held.train, this.ray, held.reversed, this.levelHold()),
      label,
    );
    this.gesture = { ...held, aim };
    const seat = railSeatOf(aim);
    if (seat) {
      const ghost = this.railYard.ghost(seat);
      this.backend.setGhost(ghost.instances);
      this.backend.placeGhost(ghost.x, 0, ghost.z, 0);
    } else {
      this.backend.setGhost(null);
    }
    this.update({
      gesture: {
        kind: "train",
        onRails: seat !== null,
        refusal: aim.kind === "refused" || aim.kind === "waiting" ? aim.reason : null,
        couples:
          aim.kind === "couple"
            ? { end: aim.end, train: this.trainLabelOf(aim.holder.pose) }
            : null,
        ...tallyOf([{ kind: "train", train: held.train }]),
      },
    });
    return aim;
  }

  private dropTrain(held: HeldTrain, eventTimeMs: number): void {
    const aim = this.aimHeldTrain(held);
    this.endGesture();
    if (this.state.readOnly || aim.kind === "off") return;
    if (aim.kind === "refused" || aim.kind === "waiting") {
      this.update({ selectionRefusal: `${moveRefusedText(1)} ${aim.reason}` });
      return;
    }
    if (aim.kind === "couple") {
      this.coupleDragged(held.train, aim, eventTimeMs);
      return;
    }
    const standing = this.railYard.seatOf(held.train);
    const { head } = aim.seat;
    if (standing?.head.edge === head.edge && standing.head.offsetLdu === head.offsetLdu) return;
    const ref = this.consistRefs.get(held.train);
    if (!ref) throw new Error("the train being moved is not in the edit history");
    const edit = this.history.replaceConsist(
      ref,
      { ...held.train.pose, anchor: aim.seat.anchor },
      "move",
    );
    this.show(edit, eventTimeMs);
    const moved = edit.consists.at(-1)?.added;
    if (moved) this.select([{ kind: "train", train: moved }]);
  }

  private coupleDragged(
    dragged: ConsistHandle,
    aim: Extract<RailAim, { readonly kind: "couple" }>,
    eventTimeMs: number,
  ): void {
    const draggedRef = this.consistRefs.get(dragged);
    const holderRef = this.consistRefs.get(aim.holder);
    if (!draggedRef || !holderRef)
      throw new Error("a train being coupled is not in the edit history");
    const own = consistMembers(dragged.pose);
    const oriented = aim.reversed ? turnedRound(own) : own;
    const standing = consistMembers(aim.holder.pose);
    const members = aim.end === "rear" ? [...standing, ...oriented] : [...oriented, ...standing];
    const edit = this.history.commit("move", [], NO_TRACK_CHANGE, null, null, null, [
      { consist: draggedRef, to: null },
      {
        consist: holderRef,
        to: consistOf(members, aim.seat.anchor, aim.holder.pose.name ?? dragged.pose.name),
      },
    ]);
    this.show(edit, eventTimeMs);
    const coupled = edit.consists.find(({ added }) => added)?.added;
    if (coupled) this.select([{ kind: "train", train: coupled }]);
  }

  selectDragMove(ndcX: number, ndcY: number): void {
    if (
      this.keptAim &&
      this.aimStillKept() &&
      (ndcX !== this.keptAimNdcX || ndcY !== this.keptAimNdcY)
    ) {
      this.keptAim = false;
    }
    const gesture = this.gesture;
    if (!gesture) return;
    if (gesture.kind === "box") {
      const inside = this.membersInBox(gesture, ndcX, ndcY);
      const chosen = this.selectableWhole(this.boxSelection(gesture, inside));
      this.backend.setSelectionBoxes(boxesOf(chosen, this.views));
      this.update({ gesture: { kind: "box", rule: this.boxRule, ...tallyOf(inside) } });
      return;
    }
    if (gesture.kind === "train") this.aimHeldTrain({ ...gesture, ndcX, ndcY });
    if (gesture.kind !== "move") return;
    this.deferredWork.delete(SELECT_DRAG_MOVE);
    const shown = this.shownEdits;
    if (this.aimedHeldAt(gesture, ndcX, ndcY) || this.shownEdits !== shown) return;
    const args = this.dragMoveArgs;
    args.gesture = gesture;
    args.ndcX = ndcX;
    args.ndcY = ndcY;
    this.deferredWork.set(SELECT_DRAG_MOVE, this.selectDragMoveNow);
    this.noteLayoutWaiting();
  }

  private aimedHeldAt(gesture: HeldGroup, ndcX: number, ndcY: number): boolean {
    try {
      if (this.gesture === gesture && this.groundHit(ndcX, ndcY)) this.aimHeld(gesture);
      return true;
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      this.layoutWaits = true;
      return false;
    }
  }

  private readonly dragMoveArgs: { gesture: HeldGroup | null; ndcX: number; ndcY: number } = {
    gesture: null,
    ndcX: 0,
    ndcY: 0,
  };

  private readonly selectDragMoveNow = (): void => {
    const { gesture, ndcX, ndcY } = this.dragMoveArgs;
    if (gesture !== null && this.gesture === gesture && this.groundHit(ndcX, ndcY)) {
      this.aimHeld(gesture);
    }
  };

  selectDragEnd(ndcX: number, ndcY: number, eventTimeMs: number): void {
    if (
      this.keptAim &&
      this.aimStillKept() &&
      (ndcX !== this.keptAimNdcX || ndcY !== this.keptAimNdcY)
    ) {
      this.keptAim = false;
    }
    this.settleEdit(() => {
      const gesture = this.gesture;
      const shown = this.shownEdits;
      try {
        this.dropGesture(ndcX, ndcY, eventTimeMs);
      } catch (error) {
        this.keepGestureForRetry(error, gesture, shown);
        throw error;
      }
    });
  }

  private dropGesture(ndcX: number, ndcY: number, eventTimeMs: number): void {
    const gesture = this.gesture;
    if (!gesture || gesture.kind === "paste") return;
    if (gesture.kind === "box") {
      const inside = this.membersInBox(gesture, ndcX, ndcY);
      this.endGesture();
      this.select(this.boxSelection(gesture, inside));
      this.reportLeftOut(this.lockedInBox, inside);
      return;
    }
    if (gesture.kind === "train") {
      this.dropTrain({ ...gesture, ndcX, ndcY }, eventTimeMs);
      return;
    }
    this.deferredWork.delete(SELECT_DRAG_MOVE);
    this.keptHeldAim.models = null;
    const aimed = this.groundHit(ndcX, ndcY) ? this.aimHeld(gesture) : gesture.placement;
    const placement = this.settledGroup(gesture, aimed);
    const pins =
      placement && !this.state.readOnly ? this.dropPins(gesture, placement) : NO_PIN_OFFERS;
    if (pins.waiting) {
      this.pinDrop = this.dragEndWhenPinsLoad(ndcX, ndcY, eventTimeMs);
      return;
    }
    this.pinDrop = null;
    this.endGesture();
    if (!placement || this.state.readOnly || !this.moves(gesture, placement)) return;
    const pivot = this.selection.turnPivot(this.views);
    const { dx, dz } = this.heldShift(gesture, placement, this.cursorShift(gesture));
    const moved = pivot && { x: pivot.x + dx, z: pivot.z + dz };
    this.commitGroup(
      "move",
      gesture,
      placement,
      eventTimeMs,
      moveRefused(gesture),
      moved,
      null,
      NO_LEFT_OUT,
      gesture.frameModel,
    );
  }

  private dragEndWhenPinsLoad(ndcX: number, ndcY: number, eventTimeMs: number): () => void {
    return () => this.selectDragEnd(ndcX, ndcY, eventTimeMs);
  }

  cancelGesture(): void {
    this.settleEdit(() => this.cancelGestureNow());
  }

  inOrder(run: () => void): void {
    this.settleEdit(run);
  }

  private cancelGestureNow(): void {
    if (this.queuedClick?.waitsOnLayout) {
      this.afterQueuedClick.push(() => this.cancelGestureNow());
      return;
    }
    this.fillAwaited = null;
    this.railDragging = false;
    if (this.state.mode === "table" && this.tables?.armedTable) this.armTableType(null);
    if (this.tables?.drawingAisles) this.armAisles(false);
    if (noteToolOf(this.state.mode) !== null) this.notes.cancel();
    if (this.gesture) this.endGesture();
    this.cancelFill();
    if (this.clickQueued()) this.afterQueuedClick.length = 0;
    this.queueClick(null);
    if (this.queuedGroup !== null) {
      this.queuedGroup = null;
      this.releaseDeferredGroup();
      this.update({ selectionRefusal: null });
    }
    this.releaseKeyboard();
  }

  private settledGroup(held: HeldGroup, aimed: GroupPlacement | null): GroupPlacement | null {
    if (this.queried === null) return aimed;
    if (!this.query.searching && !this.query.groupSettled) {
      this.keptHeldAim.models = null;
      this.aimHeld(held);
      if (this.queried === null)
        return this.gesture?.kind === "move" ? this.gesture.placement : aimed;
    }
    this.query.commit();
    if (this.query.awaitsPublish || !this.query.groupSettled) throw LAYOUT_PENDING;
    const settled = this.query.group;
    if (!settled) return settled;
    const cursor = this.cursorShift(held);
    return this.heldOnLevel(
      held,
      this.failedTablesGroup(held, cursor) ?? this.matedFallback(held, settled, cursor),
    );
  }

  private endGesture(): void {
    this.pinDrop = null;
    const held = this.gesture?.kind !== "box";
    const cut = this.gesture?.kind === "box" && this.gesture.cut;
    this.gesture = null;
    this.keptHeldAim.models = null;
    if (cut) this.showGuides();
    if (this.queried !== null) {
      this.queried = null;
      this.heldWithheld = null;
      this.shownLeftJoins = null;
      this.query.leave();
    }
    this.search.pinModels(NO_PINNED_MODELS);
    this.pinnedHeld = null;
    this.partlyPinnedHeld = null;
    this.releaseHeldJoins();
    if (held) this.backend.setGhost(null);
    this.update({ gesture: null });
    this.showSelection();
    if (this.deferredSwaps.length > 0) queueMicrotask(() => this.flushDeferredSwaps());
  }

  private holdGroup(held: HeldGroup): void {
    this.retryUnreachedPins();
    this.dropQueuedGroup();
    this.keptHeldAim.models = null;
    this.gesture = held;
    const ghost = this.heldGhost(held);
    this.backend.setGhost(ghost, null, this.heldGhostGlyphs(held, ghost));
    this.update({ gesture: this.heldGroupView(held, null, NO_OFFSET, 0), ...NO_SELECTION_NOTES });
    if (this.hovering) this.aimHeld(held);
  }

  private recheckHeldGroup(pending: Placeable, checked: Placeable, placedChanged: boolean): void {
    const held = this.gesture;
    if (held?.kind !== "move" && held?.kind !== "paste") return;
    if (!placedChanged && !held.models.some(({ placeable }) => placeable === pending)) return;
    let edit: GroupEdit;
    if (held.kind === "move") {
      edit = {
        ...this.groupEdit(this.selection.acting, "move"),
        models: held.models,
        pieces: held.pieces,
        trains: held.trains,
        riding: held.riding,
      };
    } else {
      const models = held.models.map((member) =>
        member.placeable === pending ? { ...member, placeable: checked } : member,
      );
      edit = {
        ...this.pasteEdit(models, held.pieces),
        landing: held.landing,
        copiedTrains: held.copiedTrains,
        copiedGroups: held.copiedGroups,
      };
    }
    const again: HeldGroup = { ...held, ...edit, placement: null };
    this.leaveGroupQuery();
    this.holdGroup(again);
    if (!this.hovering && held.placement !== null) this.aimHeld(again);
  }

  private heldGhost(held: HeldGroup): ChunkInstances {
    const ghosts: GhostMember[] = held.models.map(({ model, placeable, pose }) => ({
      placeable:
        (held.kind === "move" ? this.placed.visibleParts(model, placeable) : null) ?? placeable,
      pose,
    }));
    const track = this.trackWorld.drawing();
    if (track && held.pieces.length > 0) {
      const pieces = track.piecesGhost(held.pieces, held.frame);
      ghosts.push({ placeable: { parts: pieces, studs: pieces.studs }, pose: held.frame });
    }
    for (const { seat, handle } of held.trains) {
      ghosts.push(this.trainGhost(seat, handle.pose));
    }
    for (const { seat, pose } of held.copiedTrains) {
      ghosts.push(this.trainGhost(seat, pose));
    }
    return groupGhost(ghosts, held.frame);
  }

  private trainGhost(seat: RailSeat, { refId, colorId }: ConsistPose): GhostMember {
    const { instances, x, z } = this.railYard.ghost(seat);
    return {
      placeable: { parts: instances, studs: instances.studs },
      pose: { refId, colorId, x, z, yPlates: 0, rot: 0 },
    };
  }

  private heldGhostGlyphs(held: HeldGroup, ghost: ChunkInstances): GhostGlyphs | null {
    const sprites: GhostSprite[] = [];
    let modelParts = 0;
    let parts: Uint8Array | null = null;
    for (const { model, placeable, pose } of held.models) {
      const hidden = held.kind === "move" ? model?.viewHidden : null;
      if (hidden && hidden.length === placeable.parts.count) {
        parts ??= new Uint8Array(ghost.count);
        for (let i = 0; i < hidden.length; i++) {
          if (hidden[i] !== 1) parts[modelParts++] = GHOST_PART_PLAIN;
        }
        continue;
      }
      const sprite = this.placed.planSprite(placeable);
      if (sprite === null) return null;
      const { x, z, rot } = relativePose(pose, held.frame);
      sprites.push({ sprite, x, z, rot });
      modelParts += placeable.parts.count;
    }
    if (ghost.count === modelParts && parts === null) return { sprites, parts: null, studs: null };
    parts ??= new Uint8Array(ghost.count);
    parts.fill(GHOST_PART_PLAIN, modelParts);
    return { sprites, parts, studs: null };
  }

  private turnHeld(held: HeldGroup, direction: TurnDirection): void {
    const pivot = { x: nearestStud(held.grabX), z: nearestStud(held.grabZ) };
    const models = held.models.map((member) => ({
      ...member,
      pose: turnedAbout(member.pose, pivot, direction),
    }));
    const pieces = held.pieces.map((piece) => ({
      ...piece,
      pose: pieceTurnedAbout(piece.pose, pivot, direction),
    }));
    const frameModel = held.frameModel === null ? undefined : models[held.frameModel];
    const { leftOut } = held;
    this.holdGroup({
      ...held,
      ...(leftOut && {
        leftOut: {
          ...leftOut,
          pieces: leftOut.pieces.map((piece) => pointTurnedAbout(piece, pivot, direction)),
        },
      }),
      models,
      pieces,
      copiedTrains: this.turnedTrains(held, held.copiedTrains, models, pieces),
      trains: this.turnedTrains(held, held.trains, models, pieces),
      frame: frameModel?.pose ?? turnedAbout(held.frame, pivot, direction),
      grabX: pivot.x,
      grabZ: pivot.z,
      placement: null,
    });
  }

  private turnedTrains<T extends TrainCarrier>(
    held: HeldGroup,
    trains: ReadonlyArray<T>,
    models: ReadonlyArray<ModelMember>,
    pieces: ReadonlyArray<PieceMember>,
  ): ReadonlyArray<T> {
    if (trains.length === 0) return trains;
    const targets: GroupTargets = {
      modelPoses: models.map(({ pose }) => pose),
      piecePoses: pieces.map(({ pose }) => pose),
    };
    const move = this.ridingSeatMove;
    return trains.map((train) =>
      this.ridingMove(held, train, targets, move)
        ? { ...train, seat: this.railYard.keptSeat(train.seat, move) }
        : train,
    );
  }

  private cursorShift(held: HeldGroup): { readonly dx: number; readonly dz: number } {
    const aim = held.kind === "move" ? this.aimedAt(held.exempt) : this.aimedCell(held.exempt);
    return { dx: nearestStud(aim.x - held.grabX), dz: nearestStud(aim.z - held.grabZ) };
  }

  private aimedAt(skip: ReadonlySet<PlacedModel>): {
    readonly x: number;
    readonly z: number;
    readonly yPlates: number;
  } {
    this.aimCursor(skip, false);
    return { x: this.cursorAimX, z: this.cursorAimZ, yPlates: this.cursorAimYPlates };
  }

  private aimedCell(skip: ReadonlySet<PlacedModel>): {
    readonly x: number;
    readonly z: number;
    readonly yPlates: number;
  } {
    this.aimCursor(skip, true);
    return { x: this.cursorAimX, z: this.cursorAimZ, yPlates: this.cursorAimYPlates };
  }

  private aimCursor(skip: ReadonlySet<PlacedModel>, onCell: boolean): void {
    const ground = this.aimedGround();
    this.cursorAimYPlates = this.aimedYPlates(this.ray, ground, skip);
    this.cursorAimX = onCell
      ? this.onTopFaceX(nearestStudAt(ground, 0))
      : this.hitX + (this.topFaceShift[0] ?? 0);
    this.cursorAimZ = onCell
      ? this.onTopFaceZ(nearestStudAt(ground, 1))
      : this.hitZ + (this.topFaceShift[1] ?? 0);
  }

  private heldAimKept(held: HeldGroup, loaded: number): boolean {
    this.aimCursor(held.exempt, held.kind !== "move");
    const shift = this.heldAimShift;
    shift[0] = this.cursorAimX - held.grabX;
    shift[1] = this.cursorAimZ - held.grabZ;
    const dx = nearestStudAt(shift, 0);
    const dz = nearestStudAt(shift, 1);
    const dyPlates = held.pieces.length > 0 ? 0 : this.cursorAimYPlates - held.grabYPlates;
    const mode = this.placementMode();
    if (mode === "assist") this.assistReachInto(shift, HELD_REACH);
    else shift[HELD_REACH] = PRECISE_RADIUS;
    const reachLdu = shift[HELD_REACH] ?? 0;
    const snap = this.snapsGroupToRoads();
    const revision = this.search.revision();
    const kept = this.keptHeldAim;
    const at = this.keptHeldAt;
    const same =
      kept.models === held.models &&
      kept.mode === mode &&
      kept.snap === snap &&
      at[KEPT_DX] === dx &&
      at[KEPT_DZ] === dz &&
      at[KEPT_DY_PLATES] === dyPlates &&
      at[KEPT_REACH] === reachLdu &&
      at[KEPT_REVISION] === revision &&
      at[KEPT_LOADED] === loaded;
    kept.models = held.models;
    kept.mode = mode;
    kept.snap = snap;
    at[KEPT_DX] = dx;
    at[KEPT_DZ] = dz;
    at[KEPT_DY_PLATES] = dyPlates;
    at[KEPT_REACH] = reachLdu;
    at[KEPT_REVISION] = revision;
    at[KEPT_LOADED] = loaded;
    return same;
  }

  private aimHeld(held: HeldGroup): GroupPlacement {
    const loaded = this.pinHeldModels(held);
    if (this.heldAimKept(held, loaded) && held.placement !== null) return held.placement;
    try {
      return this.proposeHeld(held);
    } catch (error) {
      this.keptHeldAim.models = null;
      throw error;
    }
  }

  private proposeHeld(held: HeldGroup): GroupPlacement {
    this.forgetMatedGroup();
    const cursor = { dx: this.keptHeldAt[KEPT_DX] ?? 0, dz: this.keptHeldAt[KEPT_DZ] ?? 0 };
    const failed = this.failedTablesGroup(held, cursor);
    if (failed) {
      this.leaveGroupQuery();
      this.showHeld(held, failed, cursor);
      return failed;
    }
    const joined = this.placementMode() === "assist" ? this.trackJoined(held, cursor) : null;
    if (joined) this.leaveGroupQuery();
    const subject = joined ? null : this.queriedGroupOf(held);
    const found = this.matedFallback(
      held,
      joined ??
        (subject
          ? this.proposeGroup(held, subject, cursor)
          : this.heldGroupAt(held, this.shiftedTargets(held, cursor))),
      cursor,
    );
    const placement = this.heldOnLevel(held, found);
    this.showHeld(held, placement, cursor);
    return placement;
  }

  private heldOnLevel(held: HeldGroup, placement: GroupPlacement): GroupPlacement {
    const level = this.raisedChoice();
    if (level === null) return this.groupOnTableLevel(held, placement);
    if (placement.waits || placement.refusal !== null) return placement;
    if (this.aimedOnLevel) return this.liftedOnLevel(held, placement, level.plates);
    if (this.groupRestsOnLevel(held, placement, level.plates)) return placement;
    const at = placement.modelPoses[0] ?? held.frame;
    const track = this.trackWorld.drawing();
    const item = held.models[0]?.placeable.id ?? (track ? trackToolId(track.activeTool) : null);
    if (item === null) return placement;
    return { ...placement, refusal: this.refusedFor(item, at, level.refusal) };
  }

  private liftedOnLevel(
    held: HeldGroup,
    placement: GroupPlacement,
    plates: number,
  ): GroupPlacement {
    for (let i = 0; i < held.models.length; i++) {
      const member = held.models[i];
      const pose = placement.modelPoses[i];
      if (member === undefined || pose === undefined || pose.yPlates <= plates) continue;
      const refusal = this.levelSupportRefusal(member.placeable, pose, held.exempt);
      if (refusal !== null)
        return { ...placement, refusal: this.refusedFor(member.placeable.id, pose, refusal) };
    }
    return placement;
  }

  private groupOnTableLevel(held: HeldGroup, placement: GroupPlacement): GroupPlacement {
    if (this.levelHold() === null || placement.waits || placement.refusal !== null)
      return placement;
    for (let i = 0; i < held.models.length; i++) {
      const member = held.models[i];
      const pose = placement.modelPoses[i];
      if (member === undefined || pose === undefined) continue;
      const refusal = this.tableLevelRefusal(member.placeable, pose);
      if (refusal !== null)
        return { ...placement, refusal: this.refusedFor(member.placeable.id, pose, refusal) };
    }
    return placement;
  }

  private groupRestsOnLevel(held: HeldGroup, placement: GroupPlacement, plates: number): boolean {
    const owners = this.levelOwners;
    return held.models.some((member, i) => {
      const pose = placement.modelPoses[i];
      if (pose === undefined || pose.yPlates < plates) return false;
      const count = this.search.restingOnInto(
        this.connectedOf(member.placeable).volumes,
        pose,
        null,
        owners,
      );
      for (let k = 0; k < count; k++) {
        const owner = this.searchModels.get(owners[k] ?? -1);
        if (owner !== undefined && !held.exempt.has(owner)) return true;
      }
      return false;
    });
  }

  private matedFallback(
    held: HeldGroup,
    placement: GroupPlacement,
    cursor: { readonly dx: number; readonly dz: number },
  ): GroupPlacement {
    if (
      placement.refusal === null ||
      placement.waits ||
      held.kind !== "paste" ||
      this.placementMode() !== "assist"
    ) {
      return placement;
    }
    if (this.query.searching && placement === this.query.group) return placement;
    return this.nearestMatedGroup(held, cursor.dx, cursor.dz) ?? placement;
  }

  private leaveGroupQuery(): void {
    if (this.queried === null) return;
    this.queried = null;
    this.query.leave();
  }

  private showHeld(
    held: HeldGroup,
    placement: GroupPlacement,
    cursor: { readonly dx: number; readonly dz: number },
  ): void {
    this.gesture = { ...held, placement };
    const shift = groupShift(held, placement) ?? cursor;
    const target =
      held.frameModel === null
        ? translated(held.frame, shift.dx, shift.dz)
        : placement.modelPoses[held.frameModel];
    if (target) {
      const y = target.yPlates * PLATE_LDU;
      this.backend.placeGhost(target.x, y, target.z, target.rot);
    }
    this.backend.setSelectionBoxes(this.placedBoxes(held.pieces, placement));
    const trackJoins = this.groupTrackJoins(held, shift, groupRise(held, placement));
    let carriesRuns = false;
    for (let k = 0; k < held.models.length && !carriesRuns; k++) {
      const model = held.models[k];
      carriesRuns =
        model !== undefined && (this.trackWorld.modelTrack(model.placeable)?.runs.length ?? 0) > 0;
    }
    if (carriesRuns) {
      const shown = this.shownHeld;
      if (shown === null) {
        this.shownHeld = { held, placement, cursor, trackJoins, gesture: this.gesture };
      } else {
        shown.held = held;
        shown.placement = placement;
        shown.cursor = cursor;
        shown.trackJoins = trackJoins;
        shown.gesture = this.gesture;
      }
    } else this.shownHeld = null;
    this.update({ gesture: this.heldGroupView(held, placement, cursor, trackJoins) });
  }

  private nearestMatedGroup(held: HeldGroup, dx: number, dz: number): GroupPlacement | null {
    if (this.matedFor !== held.models) {
      const reach = this.replayReachLdu ?? this.assistReachLdu();
      this.matedGroup = this.searchMatedGroup(held, dx, dz, reach);
      this.matedFor = held.models;
    }
    return this.matedGroup;
  }

  private forgetMatedGroup(): void {
    this.matedFor = null;
    this.matedGroup = null;
  }

  private searchMatedGroup(
    held: HeldGroup,
    dx: number,
    dz: number,
    reach: number,
  ): GroupPlacement | null {
    const joiners = this.joiningMembers(held, dx, dz, reach);
    if (joiners.length === 0) return null;
    const offsets = this.offsetsWithin(reach);
    const targets = this.matedTargets(held);
    let bestOx = 0;
    let bestOz = 0;
    let bestJoints = -1;
    let ringSquared = Number.POSITIVE_INFINITY;
    for (let i = 0; i < offsets.length; i += OFFSET_INTS) {
      const ox = offsets[i] ?? 0;
      const oz = offsets[i + 1] ?? 0;
      const squared = ox * ox + oz * oz;
      if (squared > ringSquared) break;
      this.shiftModelsInto(held, targets, dx + ox, dz + oz);
      const joints = this.matedJoints(held, joiners, targets.modelPoses);
      if (joints < 0) continue;
      this.shiftPiecesInto(held, targets, dx + ox, dz + oz);
      if (this.groupRefusal(held, targets) !== null) continue;
      ringSquared = squared;
      if (joints > bestJoints) {
        bestOx = ox;
        bestOz = oz;
        bestJoints = joints;
      }
    }
    return bestJoints < 0
      ? null
      : { ...shiftedTargets(held, dx + bestOx, dz + bestOz), refusal: null, waits: false };
  }

  private offsetsWithin(reach: number): Int32Array {
    if (this.matedOffsetsReach !== reach) {
      this.matedOffsets = latticeOffsetsWithin(reach);
      this.matedOffsetsReach = reach;
    }
    return this.matedOffsets;
  }

  private matedTargets(held: HeldGroup): MatedTargets {
    if (this.matedPosesOf !== held.models) {
      const poses = this.matedPoses;
      poses.length = 0;
      for (const { pose } of held.models) poses.push({ ...pose });
      this.matedPosesOf = held.models;
    }
    this.matedPiecePoses.length = held.pieces.length;
    return this.matedScratch;
  }

  private shiftModelsInto(held: HeldGroup, targets: MatedTargets, dx: number, dz: number): void {
    for (let index = 0; index < held.models.length; index++) {
      const from = held.models[index]?.pose;
      const to = targets.modelPoses[index];
      if (!from || !to) continue;
      to.x = from.x + dx + 0;
      to.z = from.z + dz + 0;
    }
  }

  private shiftPiecesInto(held: HeldGroup, targets: MatedTargets, dx: number, dz: number): void {
    for (let index = 0; index < held.pieces.length; index++) {
      const from = held.pieces[index]?.pose;
      if (from) targets.piecePoses[index] = pieceTranslated(from, dx, dz);
    }
  }

  private joiningMembers(
    held: HeldGroup,
    dx: number,
    dz: number,
    reach: number,
  ): ReadonlyArray<number> {
    const joiners = this.matedJoiners;
    joiners.length = 0;
    const posed = this.matedBox;
    const near = this.matedNear;
    const grown = this.matedReachBox;
    for (let index = 0; index < held.models.length; index++) {
      const member = held.models[index];
      if (!member) continue;
      const { placeable, pose } = member;
      posedBoxInto(
        placeable.box,
        pose.x + dx,
        pose.z + dz,
        pose.yPlates * PLATE_LDU,
        pose.rot,
        posed,
      );
      grown.minX = (posed[0] ?? 0) - reach;
      grown.minY = (posed[1] ?? 0) - reach;
      grown.minZ = (posed[2] ?? 0) - reach;
      grown.maxX = (posed[3] ?? 0) + reach;
      grown.maxY = (posed[4] ?? 0) + reach;
      grown.maxZ = (posed[5] ?? 0) + reach;
      this.placed.touching(grown, near);
      for (const model of near) {
        if (held.exempt.has(model) || !boxesTouch(grown, model.box)) continue;
        joiners.push(index);
        break;
      }
    }
    near.length = 0;
    return joiners;
  }

  private matedJoints(
    edit: GroupEdit,
    members: ReadonlyArray<number>,
    poses: ReadonlyArray<TaggedPose>,
  ): number {
    let mates = 0;
    let joints = 0;
    const withheld = this.heldSearchIds(edit.exempt);
    this.search.withdrawn(withheld, () => {
      for (const index of members) {
        const member = edit.models[index];
        const pose = poses[index];
        if (!member || !pose) continue;
        this.search.evaluate(this.connectedOf(member.placeable).model, pose, this.snapMates);
        mates += this.snapMates.count;
        joints += this.snapMates.jointCount;
      }
    });
    return mates === 0 ? -1 : joints;
  }

  private snapsGroupToRoads(): boolean {
    return this.state.snapRoads && this.placementMode() === "assist";
  }

  private withGroupLift(
    held: GroupEdit,
    targets: GroupTargets,
    placed: GroupPlacement,
  ): GroupPlacement {
    const { refusal } = placed;
    if (refusal === null) return placed;
    this.groupLiftStopped = null;
    const lift = this.liftedGroup(held, targets);
    const stopped = this.groupLiftStopped;
    if (lift.kind === "none" && stopped !== null) {
      return {
        ...placed,
        refusal: { ...refusal, reason: `${refusal.reason} · ${reasonText(stopped)}` },
      };
    }
    switch (lift.kind) {
      case "lifted":
        return lift.placement;
      case "withheld":
        return {
          ...placed,
          refusal: { ...refusal, reason: `${refusal.reason} · ${reasonText(lift.reason)}` },
        };
      case "none":
        return placed;
      default: {
        const unhandled: never = lift;
        throw new Error(`unhandled group lift ${String(unhandled)}`);
      }
    }
  }

  private liftedGroup(held: GroupEdit, targets: GroupTargets): GroupLift {
    const withheld = this.heldSearchIds(held.exempt);
    const lifted = this.groupLifted;
    lifted.clear();
    let refill = NO_REFILL_REQUESTS;
    let waits = false;
    for (let index = 0; index < held.models.length; index++) {
      const member = held.models[index];
      const target = targets.modelPoses[index];
      if (!member || !target || !this.connectorTables.loaded(member.placeable))
        return NO_GROUP_LIFT;
      const connected = this.connectedOf(member.placeable);
      const lift = this.liftUnder(
        member.placeable,
        connected,
        target,
        this.groupLiftUnder,
        withheld,
      );
      if (lift.kind === "withheld" && lift.endsGroup) return lift;
      if (lift.kind === "withheld") this.groupLiftStopped ??= lift.reason;
      if (lift.kind !== "lifts") continue;
      if (held.models.length === 1 && held.pieces.length === 0) {
        const laid = this.refillAt(connected, target, lift.lifted);
        waits = laid === null;
        refill = laid ?? NO_REFILL_REQUESTS;
      }
      for (let i = 0; i < lift.lifted.size; i++) {
        const model = lift.lifted.modelAt(i);
        if (model) lifted.add(model);
      }
    }
    if (lifted.size === 0) return NO_GROUP_LIFT;
    const exempt = this.groupLiftExempt;
    exempt.clear();
    for (const model of held.exempt) exempt.add(model);
    for (const model of lifted) {
      if (exempt.has(model)) return NO_GROUP_LIFT;
      exempt.add(model);
    }
    const edit = { ...held, exempt, placedRoads: this.roadsWithout(exempt) };
    const refusal = this.groupRefusal(edit, targets);
    return refusal === null
      ? {
          kind: "lifted",
          placement: { ...targets, refusal, waits, lifts: [...lifted], refill },
        }
      : NO_GROUP_LIFT;
  }

  private shiftedTargets(
    held: HeldGroup,
    {
      dx,
      dz,
      dyPlates = 0,
    }: { readonly dx: number; readonly dz: number; readonly dyPlates?: number },
  ): GroupTargets {
    return {
      modelPoses: held.models.map((member) => liftedBy(translated(member.pose, dx, dz), dyPlates)),
      piecePoses: held.pieces.map((piece) => pieceTranslated(piece.pose, dx, dz)),
    };
  }

  private queriedGroupOf(held: HeldGroup): MovedGroup | null {
    if (held.frameModel === null) return null;
    const frame = held.models[held.frameModel];
    if (!frame || !this.connectorTables.loaded(frame.placeable)) return null;
    return {
      kind: "group",
      placeable: frame.placeable,
      connected: this.connectedOf(frame.placeable),
      mode: this.placementMode(),
      withheld: this.heldSearchIds(held.exempt),
      movingPieces: held.trackSkip.moving,
    };
  }

  private refusalSearchIds(exempt: ReadonlySet<PlacedModel>): ReadonlySet<number> {
    const kept = this.heldWithheld;
    if (kept !== null && kept.exempt === exempt) return kept.ids;
    return this.searchIdsInto(exempt, this.refusalIds);
  }

  private liftedSearchIds(
    exempt: ReadonlySet<PlacedModel>,
    lifts: ReadonlyArray<PlacedModel>,
  ): ReadonlySet<number> {
    const ids = this.liftedWithheldIds;
    this.searchIdsInto(exempt, ids);
    for (const model of lifts) {
      const id = this.searchIds.get(model.id);
      if (id !== undefined) ids.add(id);
    }
    return ids;
  }

  private heldSearchIds(exempt: ReadonlySet<PlacedModel>): ReadonlySet<number> {
    const kept = this.heldWithheld;
    if (kept !== null && kept.exempt === exempt) return kept.ids;
    const ids = this.searchIdsOf(exempt);
    this.heldWithheld = { exempt, ids };
    return ids;
  }

  private proposeGroup(
    held: HeldGroup,
    subject: MovedGroup,
    cursor: { readonly dx: number; readonly dz: number },
  ): GroupPlacement {
    const frame = held.frameModel === null ? undefined : held.models[held.frameModel];
    if (!frame) throw new Error("a moved group lost the model it is held by");
    this.queried = held;
    this.betweenFrames.cancel();
    this.assistLdu = this.assistReachLdu();
    const reachLdu = subject.mode === "assist" ? this.assistLdu : PRECISE_RADIUS;
    const heightFixed = held.pieces.length > 0;
    const dyPlates = heightFixed ? 0 : this.aimedAt(held.exempt).yPlates - held.grabYPlates;
    this.query.propose(
      subject,
      {
        kind: "drag",
        from: frame.pose,
        dx: cursor.dx,
        dz: cursor.dz,
        dyPlates,
        reachLdu,
        heightFixed,
      },
      performance.now(),
    );
    if (this.query.searching) this.betweenFrames.continueIfSlow();
    return this.query.group ?? this.heldGroupAt(held, this.shiftedTargets(held, cursor));
  }

  private queriedGroupAt(pose: LatticePose): GroupVerdict<GroupPlacement> {
    const held = this.queried;
    const frame = held?.frameModel === null ? undefined : held?.models[held.frameModel];
    if (!held || !frame || held.frameModel === null) {
      throw new Error("the placement query asked for a moved group while none is held");
    }
    const shift = {
      dx: pose.x - frame.pose.x,
      dz: pose.z - frame.pose.z,
      dyPlates: held.pieces.length > 0 ? 0 : pose.yPlates - frame.pose.yPlates,
    };
    const targets = this.shiftedTargets(held, shift);
    const placed = this.heldGroupAt(held, targets);
    const placement = this.withGroupLift(held, targets, placed);
    const target = placement.modelPoses[held.frameModel] ?? frame.pose;
    return {
      pose: { x: target.x, z: target.z, yPlates: target.yPlates, rot: target.rot },
      refusal: placement.refusal?.reason ?? null,
      lifts: (placement.lifts ?? []).map(modelView),
      refills: placement.refill?.length ?? 0,
      waits: placement.waits,
      group: placement,
    };
  }

  private trackJoined(held: HeldGroup, cursor: GroupShift): GroupPlacement | null {
    const connectors = this.groupTrackConnectors(held);
    if (!connectors) return null;
    this.joinConnectors = connectors;
    this.joinWindow.x = cursor.dx;
    this.joinWindow.z = cursor.dz;
    this.rememberJoinMoving(held.pieces);
    this.search.withdrawn(this.joinExemptIds(held.exempt), this.fillJoinShiftsWithoutLaid);
    for (let k = 0; k < this.joinShiftCount; k++) {
      const dx = this.joinShiftDx[k] ?? 0;
      const dz = this.joinShiftDz[k] ?? 0;
      const placement = this.heldGroupAt(held, shiftedTargets(held, dx, dz), false);
      if (placement.refusal === null || placement.waits) {
        this.joinedDx = dx;
        this.joinedDz = dz;
        return placement;
      }
    }
    return null;
  }

  private rememberJoinMoving(pieces: ReadonlyArray<PieceMember>): void {
    if (this.joinMovingFor === pieces) return;
    this.joinMoving.clear();
    for (const piece of pieces) if (piece.index !== null) this.joinMoving.add(piece.index);
    this.joinMovingFor = pieces;
  }

  private joinExemptIds(models: ReadonlySet<PlacedModel>): ReadonlySet<number> {
    if (this.joinExemptFor === models) return this.joinExempt;
    this.joinExempt.clear();
    for (const model of models) {
      const id = this.searchIds.get(model.id);
      if (id !== undefined) this.joinExempt.add(id);
    }
    this.joinExemptFor = models;
    return this.joinExempt;
  }

  private groupTrackConnectors(held: HeldGroup): ModelConnectors | null {
    const drawing = this.trackWorld.drawing();
    const known = this.groupTrack;
    if (
      known &&
      known.drawing === drawing &&
      known.models === held.models &&
      known.pieces === held.pieces
    ) {
      return known.connectors;
    }
    const ends = this.trackWorld.groupTrackEnds(
      held.models.map((member) => ({ placeable: member.placeable, pose: member.pose })),
      held.pieces,
    );
    const connectors = ends.length === 0 ? null : this.search.model([], NO_PART_INSTANCES, ends);
    this.groupTrack = { drawing, models: held.models, pieces: held.pieces, ends, connectors };
    return connectors;
  }

  private trackJoinShifts(): void {
    const connectors = this.joinConnectors;
    this.joinShiftCount = 0;
    if (!connectors) return;
    const reach = this.assistReachLdu();
    const cursorDx = this.joinWindow.x;
    const cursorDz = this.joinWindow.z;
    const poses = this.groupJoinPoses;
    poses.clear();
    this.joinWindow.cells = Math.ceil(reach / STUD_LDU);
    this.trackEnds.propose(connectors, this.joinWindow, poses);
    this.joinAt.yPlates = 0;
    for (let k = 0; k < poses.count; k++) {
      if (poses.yPlates[k] !== 0 || poses.rot[k] !== 0) continue;
      const dx = poses.x[k] ?? 0;
      const dz = poses.z[k] ?? 0;
      const distance = planeHypot(dx - cursorDx, dz - cursorDz);
      if (distance > reach) continue;
      this.joinAt.x = dx;
      this.joinAt.z = dz;
      const joins = this.trackEnds.count(connectors, this.joinAt);
      if (joins > 0) this.keepJoinShift(dx, dz, joins, distance);
    }
  }

  private keepJoinShift(dx: number, dz: number, joins: number, distance: number): void {
    let at = this.joinShiftCount;
    while (at > 0) {
      const above = at - 1;
      const theirJoins = this.joinShiftJoins[above] ?? 0;
      const theirDistance = this.joinShiftDistance[above] ?? 0;
      const better = joins > theirJoins || (joins === theirJoins && distance < theirDistance);
      if (!better) break;
      if (at < TRIED_TRACK_JOIN_SHIFTS) {
        this.joinShiftDx[at] = this.joinShiftDx[above] ?? 0;
        this.joinShiftDz[at] = this.joinShiftDz[above] ?? 0;
        this.joinShiftJoins[at] = theirJoins;
        this.joinShiftDistance[at] = theirDistance;
      }
      at = above;
    }
    if (at >= TRIED_TRACK_JOIN_SHIFTS) return;
    this.joinShiftDx[at] = dx;
    this.joinShiftDz[at] = dz;
    this.joinShiftJoins[at] = joins;
    this.joinShiftDistance[at] = distance;
    this.joinShiftCount = Math.min(this.joinShiftCount + 1, TRIED_TRACK_JOIN_SHIFTS);
  }

  private groupTrackJoins(held: HeldGroup, shift: GroupShift, rise: number): number {
    const connectors = this.groupTrackConnectors(held);
    if (!connectors) return 0;
    const drawing = this.trackWorld.drawing();
    const frame = latticeFrame(shift.dx, shift.dz, 0);
    if (drawing && frame) {
      const ends = (this.groupTrack?.ends ?? NO_LAID_ENDS).map((end) => ({
        ...end,
        pose: composePose16(frame, end.pose),
        yPlates: end.yPlates + rise,
      }));
      this.showJoinTargets(drawing.openEndsJoining(ends, held.trackSkip.moving));
    }
    this.joinConnectors = connectors;
    this.joinAt.x = shift.dx;
    this.joinAt.z = shift.dz;
    this.joinAt.yPlates = rise;
    this.rememberJoinMoving(held.pieces);
    this.search.withdrawn(this.joinExemptIds(held.exempt), this.countJoinsWithoutLaid);
    return this.joinedCount;
  }

  private withSelectionPinned(during: () => void): void {
    this.pinSelectedModels();
    try {
      during();
    } finally {
      this.search.pinModels(NO_PINNED_MODELS);
    }
  }

  private pinSelectedModels(): void {
    const pinned = new Set<ModelConnectors>();
    for (const member of this.selection.acting) {
      if (member.kind === "model" && this.connectorTables.loaded(member.model.placeable)) {
        pinned.add(this.connectedOf(member.model.placeable).model);
      }
    }
    this.search.pinModels(pinned);
  }

  private pinHeldModels(held: HeldGroup): number {
    if (this.pinnedHeld === held.models) return held.models.length;
    let loadedCount = 0;
    for (let index = 0; index < held.models.length; index++) {
      const member = held.models[index];
      if (member && this.connectorTables.loaded(member.placeable)) loadedCount++;
    }
    if (this.partlyPinnedHeld === held.models && this.partlyPinnedCount === loadedCount) {
      return loadedCount;
    }
    return this.pinLoadedHeld(held, loadedCount);
  }

  private pinLoadedHeld(held: HeldGroup, loadedCount: number): number {
    const loaded = held.models.filter(({ placeable }) => this.connectorTables.loaded(placeable));
    this.search.pinModels(
      new Set(loaded.map(({ placeable }) => this.connectedOf(placeable).model)),
    );
    const whole = loaded.length === held.models.length;
    this.pinnedHeld = whole ? held.models : null;
    this.partlyPinnedHeld = whole ? null : held.models;
    this.partlyPinnedCount = loadedCount;
    return loadedCount;
  }

  private placedBoxes(
    pieces: ReadonlyArray<PieceMember>,
    placement: GroupTargets,
  ): ReadonlyArray<WorldBox> {
    const track = this.trackWorld.drawing();
    const boxes = this.heldBoxes;
    boxes.begin();
    for (let index = 0; index < placement.modelPoses.length; index++) {
      const pose = placement.modelPoses[index];
      if (!pose) continue;
      boxes.addPosed(
        this.placeableAt(pose.refId).box,
        pose.x,
        pose.z,
        pose.yPlates * PLATE_LDU,
        pose.rot,
      );
    }
    if (track) {
      for (let index = 0; index < pieces.length; index++) {
        const member = pieces[index];
        const pose = placement.piecePoses[index];
        if (member && pose) boxes.add(track.pieceBox(member.piece, pose));
      }
    }
    return boxes.end();
  }

  private heldShift(
    held: HeldGroup,
    placement: GroupPlacement | null,
    cursor: { readonly dx: number; readonly dz: number },
  ): { readonly dx: number; readonly dz: number } {
    const source = held.frameModel === null ? null : held.models[held.frameModel]?.model;
    const target = held.frameModel === null ? null : placement?.modelPoses[held.frameModel];
    if (source && target) return { dx: target.x - source.handle.x, dz: target.z - source.handle.z };
    if (held.kind !== "move") return NO_OFFSET;
    return (placement && groupShift(held, placement)) ?? cursor;
  }

  private heldGroupView(
    held: HeldGroup,
    placement: GroupPlacement | null,
    cursor: { readonly dx: number; readonly dz: number },
    trackJoins: number,
  ): GestureView {
    const queried = placement !== null && placement === this.query.group;
    const shown = queried ? this.query.placement : null;
    const trackEnds = this.groupTrack?.ends.length ?? 0;
    const frame = held.frameModel === null ? undefined : held.models[held.frameModel];
    const heldByOwnTrack =
      shown !== null &&
      frame !== undefined &&
      held.pieces.length > 0 &&
      this.heldByOwnTrack(held).has(frame.component);
    const { riders = NOTHING_CARRIED } = held;
    const carried = riders.models.length + riders.pieces.length;
    return {
      kind: held.kind,
      ...chosenIn(held),
      ...(carried > 0 && { riders: carried }),
      trains: held.trains.length + held.copiedTrains.length,
      ...this.heldShift(held, placement, cursor),
      refusal: placement?.refusal?.reason ?? null,
      cause: placement?.refusal?.cause ?? null,
      opensJoins: placement === null ? 0 : this.opensJoins(held, placement),
      trackJoins,
      mixedRails: placement === null ? null : this.groupMixedRails(held, placement),
      placement: shown && this.groupPlacementView(shown, trackEnds, trackJoins),
      ...(heldByOwnTrack && { heldByOwnTrack }),
      leaves: placement === null ? NO_LEFT_JOINS : this.leftJoins(held, placement),
      plan: placement === null ? NO_HELD_PLAN_HINTS : this.groupPlanHints(held, placement),
    };
  }

  private groupPlacementView(
    shown: PlacementHover,
    trackEnds: number,
    trackJoins: number,
  ): PlacementHover {
    const kept = this.keptGroupPlacement;
    if (
      kept !== null &&
      kept.source === shown &&
      kept.view.trackEnds === trackEnds &&
      kept.view.trackJoins === trackJoins
    ) {
      return kept.view;
    }
    const view =
      shown.trackEnds === trackEnds && shown.trackJoins === trackJoins
        ? shown
        : { ...shown, trackEnds, trackJoins };
    this.keptGroupPlacement = { source: shown, view };
    return view;
  }

  private groupPlanHints(held: HeldGroup, placement: GroupPlacement): ReadonlyArray<HeldPlanHint> {
    if (placement.refusal !== null) return NO_HELD_PLAN_HINTS;
    const regions = this.plans.tableRegions();
    const track = this.trackWorld.drawing();
    const moved = this.movedPlanPieces;
    moved.pieces = held.pieces;
    moved.poses = placement.piecePoses;
    const count = Math.min(held.pieces.length, placement.piecePoses.length);
    const laid = track === null ? 0 : track.movedPlanFindings(count, moved, regions);
    return this.heldGroupPlan.hintsForGroup(held.models, placement.modelPoses, regions, laid);
  }

  private leftJoins(held: GroupEdit, placement: GroupPlacement): ReadonlyArray<LeftJoinView> {
    if (placement.refusal !== null) return NO_LEFT_JOINS;
    const known = this.shownLeftJoins;
    if (known !== null && known.placement === placement) return known.leaves;
    this.countLeftJoints(held, placement.modelPoses);
    const left = this.leftJoints;
    const leaves: LeftJoinView[] = [];
    for (let k = 0; k < left.size; k++) {
      const placed = this.placedViewOf(left.partnerAt(k));
      if (placed) leaves.push({ placed, joints: left.countAt(k) });
    }
    this.shownLeftJoins = { placement, leaves };
    return leaves;
  }

  private countLeftJoints(held: GroupEdit, targets: ReadonlyArray<PlacementPose>): void {
    this.leftJoints.clear();
    this.leftHeld = held;
    this.leftTargets = targets;
    try {
      this.search.withdrawn(this.heldSearchIds(held.exempt), this.countLeftOfWithdrawn);
    } finally {
      this.leftHeld = null;
      this.leftTargets = null;
    }
  }

  private readonly countLeftOfWithdrawn = (): void => {
    const held = this.leftHeld;
    const targets = this.leftTargets;
    if (held === null || targets === null) return;
    for (let index = 0; index < held.models.length; index++) {
      const member = held.models[index];
      const target = targets[index];
      if (!member?.model || !target) continue;
      const standing = member.model.handle;
      if (samePose(target, standing)) continue;
      const { model } = this.connectedOf(member.placeable);
      this.search.evaluate(model, standing, this.memberMates);
      const before = this.jointsBefore.count(this.memberMates);
      this.search.evaluate(model, target, this.memberMates);
      addLeftJoints(before, this.jointsAfter.count(this.memberMates), this.leftJoints);
    }
  };

  private opensJoins(held: GroupEdit, placement: GroupPlacement): number {
    const track = this.trackWorld.drawing();
    if (!track || placement.refusal !== null) return 0;
    const moved = this.movedEnds;
    moved.clear();
    for (let member = 0; member < held.pieces.length; member++) {
      const piece = held.pieces[member];
      const pose = placement.piecePoses[member];
      if (!piece || piece.index === null || !pose) continue;
      const spec = track.pieceSpec(piece.piece);
      if (!spec) continue;
      const moving = held.trackSkip.moving;
      const outer = track.outerConnectors(moving, piece.index, spec.connectors.length);
      moved.addPiece(spec, pose, piece.yPlates, piece.rise, outer);
    }
    for (let member = 0; member < held.models.length; member++) {
      const carrier = held.models[member];
      const target = placement.modelPoses[member];
      if (!carrier || carrier.model === null || !target) continue;
      const carried = this.trackWorld.modelTrack(carrier.placeable);
      const xStuds = target.x / STUD_LDU;
      const zStuds = target.z / STUD_LDU;
      if (!carried || !Number.isInteger(xStuds) || !Number.isInteger(zStuds)) continue;
      const heading = latticeFrameHeading(target.rot);
      for (let index = 0; index < carried.pieces.length; index++) {
        const piece = carried.pieces[index];
        const spec = piece ? track.pieceSpec(piece.catalogIndex) : undefined;
        if (!piece || !spec) continue;
        const yPlates = target.yPlates + piece.yPlates;
        moved.addLatticeFramedPiece(spec, xStuds, zStuds, heading, piece.placement, yPlates);
      }
    }
    return track.opensJoins(held.trackSkip.moving, moved);
  }

  private moves(held: HeldGroup, placement: GroupPlacement): boolean {
    const track = this.trackWorld.drawing();
    const modelMoves = placement.modelPoses.some((pose, index) => {
      const model = held.models[index]?.model;
      return model !== null && model !== undefined && !samePose(pose, poseOf(model));
    });
    const pieceMoves = placement.piecePoses.some((pose, index) => {
      const at = held.pieces[index]?.index;
      return (
        at !== null &&
        at !== undefined &&
        track !== null &&
        !pose16Equals(pose, track.laidPiece(at).pose)
      );
    });
    return modelMoves || pieceMoves;
  }

  private membersInBox(drag: BoxDrag, ndcX: number, ndcY: number): ReadonlyArray<SelectionMember> {
    this.lockedInBox = NO_MEMBERS;
    const contains = drag.cut
      ? this.beyondCutAt(drag, ndcX, ndcY)
      : this.withinBox(drag, ndcX, ndcY);
    if (contains === null) return [];
    const inside: SelectionMember[] = [];
    const layers = this.layers.table();
    const filter = this.state.selectionFilter;
    const locked: SelectionMember[] = [];
    const take = (member: SelectionMember): void => {
      const layer = this.memberLayer(member) ?? BASE_LAYER_ID;
      if (layers.isHidden(layer) || !filterTakes(filter, member.kind, layer)) return;
      if (layers.isLocked(layer)) locked.push(member);
      else inside.push(member);
    };
    for (const { handle } of this.railYard.trains()) {
      if (this.railYard.trainHidden(handle)) continue;
      const box = this.railYard.shownBox(handle);
      if (box && contains(box)) take({ kind: "train", train: handle });
    }
    for (const model of this.placed.models()) {
      if (contains(model.box)) take({ kind: "model", model });
    }
    const placements = this.boxedPlacements;
    this.trackWorld.drawing()?.placementsWithin(contains, placements);
    for (const placement of placements) take({ kind: "track", placement });
    this.lockedInBox = locked;
    return inside;
  }

  private withinBox(
    drag: BoxDrag,
    ndcX: number,
    ndcY: number,
  ): ((box: WorldBox) => boolean) | null {
    const quad = this.boxQuad;
    const corners = [
      drag.startNdcX,
      drag.startNdcY,
      ndcX,
      drag.startNdcY,
      ndcX,
      ndcY,
      drag.startNdcX,
      ndcY,
    ];
    for (let corner = 0; corner < corners.length; corner += 2) {
      if (!this.groundPoint(corners[corner] ?? 0, corners[corner + 1] ?? 0, quad, corner)) {
        return null;
      }
    }
    this.boxRule = ndcX < drag.startNdcX ? "touching" : "inside";
    return this.boxRule === "touching"
      ? (box) => footprintTouches(quad, box)
      : (box) => footprintInside(quad, box);
  }

  private beyondCutAt(
    drag: BoxDrag,
    ndcX: number,
    ndcY: number,
  ): ((box: WorldBox) => boolean) | null {
    const ends = this.boxQuad;
    this.boxRule = "side";
    const cut =
      this.groundPoint(drag.startNdcX, drag.startNdcY, ends, 0) &&
      this.groundPoint(ndcX, ndcY, ends, 2)
        ? cutSideOf(ends[0] ?? 0, ends[1] ?? 0, ends[2] ?? 0, ends[3] ?? 0, STUD_LDU)
        : null;
    this.showCut(cut);
    return cut === null ? null : (box) => beyondCut(cut, box);
  }

  private showCut(cut: CutSide | null): void {
    this.versionGuidesHidden = true;
    this.sendVersionGuides();
    if (cut === null) {
      this.backend.setGuides([]);
      return;
    }
    const along = cut.axis === "x";
    this.backend.setGuides([
      {
        kind: "axis",
        ax: along ? cut.at : -CUT_GUIDE_REACH_LDU,
        ay: CUT_GUIDE_LIFT_LDU,
        az: along ? -CUT_GUIDE_REACH_LDU : cut.at,
        bx: along ? cut.at : CUT_GUIDE_REACH_LDU,
        by: CUT_GUIDE_LIFT_LDU,
        bz: along ? CUT_GUIDE_REACH_LDU : cut.at,
      },
    ]);
  }

  private boxSelection(
    drag: BoxDrag,
    inside: ReadonlyArray<SelectionMember>,
  ): ReadonlyArray<SelectionMember> {
    if (!drag.additive) return inside;
    return inside.length === 0 ? this.selection.members : [...this.selection.acting, ...inside];
  }

  private carriedWith(
    models: ReadonlyArray<PlacedModel>,
    pieces: ReadonlyArray<number>,
  ): GroupRiders {
    if (models.length + pieces.length === 0) return NO_RIDERS;
    this.flushQueuedFacts();
    const hanging: PlacedModel[] = [];
    for (;;) {
      const carried = this.carriedAlong.with([...models, ...hanging], pieces);
      const riders = { ...carried, models: [...hanging, ...carried.models] };
      const laid = this.laidSupportsOf([...pieces, ...carried.pieces]);
      const stranding = this.strandedBy([...models, ...riders.models], NO_SWAPPING, laid);
      if (stranding.kind === "none") return { ...riders, strandsNone: true };
      const next = this.searchModels.get(stranding.rider.searchId);
      if (!next || this.layers.isLocked(next.handle.layer)) {
        return { ...riders, strandsNone: false };
      }
      hanging.push(next);
    }
  }

  private groupEdit(
    chosen: ReadonlyArray<SelectionMember>,
    action: GroupAction,
    alone = false,
  ): GroupEdit {
    const picked = chosen.flatMap((member) => (member.kind === "model" ? [member.model] : []));
    const laid = chosen.flatMap((member) => (member.kind === "track" ? [member.placement] : []));
    const riders = alone || action === "delete" ? NO_RIDERS : this.carriedWith(picked, laid);
    const models = [...picked, ...riders.models];
    const indices = [...laid, ...riders.pieces];
    const trains = chosen.flatMap((member) => (member.kind === "train" ? [member.train] : []));
    const exempt = new Set(models);
    const pieces = this.pieceMembers(indices);
    const riding = this.ridingTrains(trains, models, pieces, action);
    return {
      action,
      models: this.modelMembers(models, action === "carry"),
      pieces,
      exempt,
      placedRoads: this.roadsWithout(exempt),
      block:
        (riders.strandsNone ? null : this.supportBlock(models, pieces, action)) ??
        riding.block ??
        (action === "delete" ? null : this.seatsBlock(pieces, exempt)),
      trackSkip: this.trackSkip(pieces, exempt),
      riders,
      landing: null,
      copiedTrains: NO_COPIED_TRAINS,
      copiedGroups: null,
      trains: riding.trains,
      riding: new Set(riding.trains.map((train) => train.handle)),
    };
  }

  private carrierMember(
    models: ReadonlyArray<PlacedModel>,
    laid: number,
    placement: number,
  ): number | null {
    for (let member = 0; member < models.length; member++) {
      const model = models[member];
      const range = model ? this.trackWorld.carriedRange(model) : null;
      if (range && placement >= laid + range[0] && placement < laid + range[1]) return member;
    }
    return null;
  }

  private ridingTrains(
    chosen: ReadonlyArray<ConsistHandle>,
    models: ReadonlyArray<PlacedModel>,
    pieces: ReadonlyArray<PieceMember>,
    action: GroupAction,
  ): RidingTrains {
    const trains = this.railYard.trains();
    if (trains.length === 0) return NOTHING_RIDES;
    const rails = this.railYard.rails();
    const laid = this.trackWorld.pieceCount;
    const verb = ACTION_VERBS[action];
    const riding: RidingTrain[] = [];
    for (const { handle } of trains) {
      const seat = this.railYard.seatOf(handle);
      const ref = this.consistRefs.get(handle);
      if (!seat || !ref) continue;
      const selected = chosen.includes(handle);
      let moving = 0;
      let firstMoving: number | null = null;
      for (const placement of seat.pieces) {
        if (
          movingPieceMember(pieces, placement) === null &&
          this.carrierMember(models, laid, placement) === null
        ) {
          continue;
        }
        moving++;
        firstMoving ??= placement;
      }
      if (!selected && moving === 0) continue;
      const label = this.trainLabelOf(handle.pose);
      const head = rails?.placementOf(seat.head.edge) ?? -1;
      const train = {
        handle,
        ref,
        seat,
        label,
        selected,
        piece: movingPieceMember(pieces, head),
        carrier: this.carrierMember(models, laid, head),
      };
      if (action === "delete" && selected) {
        riding.push(train);
        continue;
      }
      if (moving === seat.pieces.size && action !== "delete") {
        riding.push(train);
        continue;
      }
      if (selected) {
        const reason = `${label} stands on track that isn't selected, so ${verb} it with the selection would leave it off the rails. Select the track it stands on too, or move the train along the rails.`;
        return { trains: riding, block: this.seatRefusal(handle.pose.refId, seat, reason) };
      }
      const takeAlong =
        action === "carry"
          ? `Move ${label} along the rails first.`
          : `Select ${label} too to ${ACTION_NAMES[action]} them together, or move it along the rails first.`;
      const carrierIndex =
        firstMoving === null ? null : this.carrierMember(models, laid, firstMoving);
      const carrier = carrierIndex === null ? undefined : models[carrierIndex];
      if (carrier) {
        const reason = `${carrier.placeable.label}: ${label} stands on its track, so ${verb} it would leave the train off the rails. ${takeAlong}`;
        return { trains: riding, block: refusedAt(carrier.placeable.id, carrier.handle, reason) };
      }
      const reason = `${label} stands on this track piece, so ${verb} it would leave the train off the rails. ${takeAlong}`;
      const block =
        firstMoving !== null && firstMoving < laid
          ? this.laidPieceRefusal(firstMoving, reason)
          : this.seatRefusal(handle.pose.refId, seat, reason);
      return { trains: riding, block };
    }
    return { trains: riding, block: null };
  }

  private trainsAboard(
    models: ReadonlyArray<PlacedModel>,
    pieces: ReadonlyArray<PieceMember>,
  ): ReadonlyArray<CopiedTrain> {
    const rails = this.railYard.rails();
    if (!rails) return [];
    const laid = this.trackWorld.pieceCount;
    const aboard: CopiedTrain[] = [];
    for (const { handle } of this.railYard.trains()) {
      const seat = this.railYard.seatOf(handle);
      if (!seat || seat.pieces.size === 0) continue;
      let carried = 0;
      for (const placement of seat.pieces) {
        if (
          movingPieceMember(pieces, placement) !== null ||
          this.carrierMember(models, laid, placement) !== null
        ) {
          carried++;
        }
      }
      if (carried < seat.pieces.size) continue;
      const head = rails.placementOf(seat.head.edge);
      const piece = movingPieceMember(pieces, head);
      const carrier = piece === null ? this.carrierMember(models, laid, head) : null;
      if (piece === null && carrier === null) continue;
      aboard.push({
        pose: handle.pose,
        seat: this.railYard.keptSeat(seat, null),
        label: this.trainLabelOf(handle.pose),
        piece,
        carrier,
      });
    }
    return aboard;
  }

  private replacedTrackBlock(copy: PlacedModel): RefusedClick | null {
    const range = this.trackWorld.carriedRange(copy);
    if (!range) return null;
    const laid = this.trackWorld.pieceCount;
    for (let p = laid + range[0]; p < laid + range[1]; p++) {
      const standing = this.railYard.standingOn(p);
      if (!standing) continue;
      const train = this.trainLabelOf(standing.pose);
      const reason = `${copy.placeable.label}: ${train} stands on its track, so ${ACTION_VERBS.replace} it would leave the train off the rails. Delete ${train} first.`;
      return refusedAt(copy.placeable.id, copy.handle, reason);
    }
    return null;
  }

  private seatRefusal(refId: number, seat: RailSeat, reason: string): RefusedClick {
    const { bounds } = seat.solids;
    const at = {
      x: nearestStud(((bounds[0] ?? 0) + (bounds[3] ?? 0)) / 2),
      z: nearestStud(((bounds[2] ?? 0) + (bounds[5] ?? 0)) / 2),
      rot: 0,
    };
    return refusedAt(this.placeableAt(refId).id, at, reason);
  }

  private ridingMove(
    edit: GroupEdit,
    train: TrainCarrier,
    targets: GroupTargets,
    out: Writable<SeatMove>,
  ): boolean {
    if (train.piece !== null) {
      const from = edit.pieces[train.piece]?.pose;
      const to = targets.piecePoses[train.piece];
      if (!from || !to) return false;
      if (!this.writePieceMove(from, to, out)) writePieceSeatMove(from, to, out);
      return true;
    }
    if (train.carrier !== null) {
      const from = edit.models[train.carrier]?.pose;
      const to = targets.modelPoses[train.carrier];
      if (!from || !to || !onStudLattice(from.x, from.z) || !onStudLattice(to.x, to.z)) {
        return false;
      }
      out.turn =
        ((latticeFrameHeading(to.rot) - latticeFrameHeading(from.rot)) * 2 * HALF_TURN_RADIANS) /
        HEADINGS_PER_TURN;
      out.fromX = from.x;
      out.fromZ = from.z;
      out.toX = to.x;
      out.toZ = to.z;
      out.liftLdu = (to.yPlates - from.yPlates) * PLATE_LDU;
      return true;
    }
    return false;
  }

  private writePieceMove(from: Pose16, to: Pose16, out: Writable<SeatMove>): boolean {
    const coefficients = this.ridingCoefficients;
    const studs = this.ridingStuds;
    if (
      !writeZeta16Numbers(from.position, coefficients, 0) ||
      !writeZeta16Numbers(to.position, coefficients, ZETA16_COEFFICIENT_COUNT)
    ) {
      return false;
    }
    out.turn = ((to.heading - from.heading) * 2 * HALF_TURN_RADIANS) / HEADINGS_PER_TURN;
    writeZeta16NumberStuds(coefficients, 0, 0, 0, studs);
    out.fromX = (studs[0] ?? 0) * STUD_LDU;
    out.fromZ = (studs[1] ?? 0) * STUD_LDU;
    writeZeta16NumberStuds(coefficients, ZETA16_COEFFICIENT_COUNT, 0, 0, studs);
    out.toX = (studs[0] ?? 0) * STUD_LDU;
    out.toZ = (studs[1] ?? 0) * STUD_LDU;
    out.liftLdu = 0;
    return true;
  }

  private movedAnchor(
    edit: GroupEdit,
    train: RidingTrain,
    targets: GroupTargets,
  ): ConsistPose | null {
    const { pose } = train.handle;
    const { anchor } = pose;
    const { track } = anchor;
    if (train.piece !== null && track.kind === "laid") {
      const placement = targets.piecePoses[train.piece];
      return placement ? { ...pose, anchor: { ...anchor, track: { ...track, placement } } } : null;
    }
    if (train.carrier !== null && track.kind === "carried") {
      const to = targets.modelPoses[train.carrier];
      if (!to) return null;
      const carrier = { ...track.carrier, x: to.x, z: to.z, yPlates: to.yPlates, rot: to.rot };
      return { ...pose, anchor: { ...anchor, track: { ...track, carrier } } };
    }
    return edit.action === "delete" ? null : pose;
  }

  private meetsRaisedTrack(
    seat: RailSeat,
    track: TrackDrawing,
    moving: ReadonlySet<number>,
  ): boolean {
    const footprint = this.ridingFootprint;
    for (let v = 0; v < seat.consist.vehicles.length; v++) {
      this.railYard.footprintInto(seat, v, footprint);
      const { outline, railTopLdu, topLdu } = footprint;
      if (track.raisedTrackOverlaps(outline, railTopLdu, topLdu, moving)) return true;
    }
    return false;
  }

  private copiedAnchor(train: CopiedTrain, targets: GroupTargets): ConsistPose | null {
    const { pose } = train;
    const { anchor } = pose;
    const { track } = anchor;
    if (train.piece !== null && track.kind === "laid") {
      const placement = targets.piecePoses[train.piece];
      return placement ? { ...pose, anchor: { ...anchor, track: { ...track, placement } } } : null;
    }
    if (train.carrier !== null && track.kind === "carried") {
      const to = targets.modelPoses[train.carrier];
      if (!to) return null;
      const carrier = { ...track.carrier, x: to.x, z: to.z, yPlates: to.yPlates, rot: to.rot };
      return { ...pose, anchor: { ...anchor, track: { ...track, carrier } } };
    }
    return null;
  }

  private ridingRequests(edit: GroupEdit, targets: GroupTargets): ConsistRequest[] {
    const requests: ConsistRequest[] = edit.trains.map((train) => ({
      consist: train.ref,
      to: edit.action === "delete" ? null : this.movedAnchor(edit, train, targets),
      ridesAlong: !train.selected,
    }));
    for (const train of edit.copiedTrains) {
      const to = this.copiedAnchor(train, targets);
      if (to) requests.push({ consist: null, to, ridesAlong: true });
    }
    return requests;
  }

  private ridingRefusal(edit: GroupEdit, targets: GroupTargets): RefusedClick | null {
    if (edit.action === "delete") return null;
    for (let t = 0; t < edit.trains.length; t++) {
      const train = edit.trains[t];
      if (!train) continue;
      const refused = this.carrierRefusal(edit, targets, train, train.handle.pose.refId, false);
      if (refused) return refused;
    }
    const copies = edit.copiedTrains;
    for (let t = 0; t < copies.length; t++) {
      const train = copies[t];
      if (!train) continue;
      const refused = this.carrierRefusal(edit, targets, train, train.pose.refId, true);
      if (refused) return refused;
    }
    return null;
  }

  private carrierRefusal(
    edit: GroupEdit,
    targets: GroupTargets,
    train: TrainCarrier & { readonly label: string },
    refId: number,
    newTrain: boolean,
  ): RefusedClick | null {
    const move = this.ridingSeatMove;
    if (!this.ridingMove(edit, train, targets, move)) return null;
    const track = this.trackWorld.drawing();
    const seat = this.railYard.movedSeat(train.seat, move);
    const meetsTrack =
      track !== null &&
      track.raisedCount() > 0 &&
      this.meetsRaisedTrack(seat, track, edit.trackSkip.moving);
    if (meetsTrack) {
      return this.seatRefusal(refId, seat, `${train.label} would run into raised track there.`);
    }
    if (newTrain) {
      const standing = this.railYard.standingClash(
        seat.solids,
        NO_SKIP,
        this.partClashes(),
        this.copiedTrainClash,
      );
      if (standing !== null) {
        const { kind, part } = this.copiedTrainClash;
        switch (kind) {
          case "clear":
            break;
          case "clash":
            return this.seatRefusal(refId, seat, `${train.label} would run into ${standing}.`);
          case "waiting":
            this.solidsAwaited = true;
            return this.seatRefusal(refId, seat, shapesWaitText(train.label, standing));
          case "missing":
            return this.seatRefusal(
              refId,
              seat,
              `${train.label} can't be checked against ${standing}: ${this.partTitle(part)}'s shape didn't load.`,
            );
          default: {
            const unhandled: never = kind;
            throw new Error(`unhandled ${String(unhandled)}`);
          }
        }
      }
    }
    const model = this.modelMeetingSeat(seat, edit.exempt);
    if (!model) return null;
    const { kind, part } = this.clash;
    const modelLabel = model.placeable.label;
    switch (kind) {
      case "clear":
        return null;
      case "clash":
        return this.seatRefusal(refId, seat, `${train.label} would run into ${modelLabel}.`);
      case "waiting":
        this.solidsAwaited = true;
        return this.seatRefusal(refId, seat, shapesWaitText(train.label, modelLabel));
      case "missing":
        return this.seatRefusal(
          refId,
          seat,
          `${train.label} can't be checked against ${modelLabel}: ${this.partTitle(part)}'s shape didn't load.`,
        );
      default: {
        const unhandled: never = kind;
        throw new Error(`unhandled clash ${String(unhandled)}`);
      }
    }
  }

  private poseWithBuilder(pose: TaggedPose): TaggedPose {
    const owner = builderOf(pose.owner, pose.group, this.groupTable);
    return owner === null ? pose : { ...pose, owner };
  }

  private modelMembers(
    chosen: ReadonlyArray<PlacedModel>,
    withResting = false,
  ): ReadonlyArray<ModelMember> {
    const components = this.joinedComponents(chosen, withResting);
    return chosen.map((model, index) => ({
      model,
      placeable: model.placeable,
      pose: poseOf(model),
      component: components[index] ?? index,
    }));
  }

  private joinedComponents(
    chosen: ReadonlyArray<PlacedModel>,
    withResting = false,
  ): ReadonlyArray<number> {
    const parent = chosen.map((_, index) => index);
    const root = (index: number): number => {
      let at = index;
      while (parent[at] !== at) at = parent[at] ?? at;
      return at;
    };
    const carries = chosen.map((carrier) => this.searchIds.has(carrier.id));
    const mates = chosen.map((model, i) =>
      carries[i] &&
      chosen.some((carrier, j) => j !== i && carries[j] && boxesTouch(model.box, carrier.box))
        ? this.mateCountOf(model)
        : 0,
    );
    chosen.forEach((carrier, j) => {
      const id = this.searchIds.get(carrier.id);
      if (id === undefined) return;
      const touching = chosen.flatMap((model, i) =>
        i !== j && (mates[i] ?? 0) > 0 && root(i) !== root(j) && boxesTouch(model.box, carrier.box)
          ? [i]
          : [],
      );
      if (touching.length === 0) return;
      this.search.withdrawn(new Set([id]), () => {
        for (const i of touching) {
          const model = chosen[i];
          if (model && this.mateCountOf(model) < (mates[i] ?? 0)) parent[root(i)] = root(j);
        }
      });
    });
    if (withResting) {
      const indexOf = new Map(chosen.map((model, index) => [this.searchIds.get(model.id), index]));
      chosen.forEach((model, i) => {
        for (const under of this.restsOn(model)) {
          const j = indexOf.get(under);
          if (j !== undefined) parent[root(i)] = root(j);
        }
      });
    }
    return parent.map((_, index) => root(index));
  }

  private mateCountOf(model: PlacedModel): number {
    this.search.evaluate(this.connectedOf(model.placeable).model, poseOf(model), this.memberMates);
    return this.memberMates.count;
  }

  private pieceMembers(indices: ReadonlyArray<number>): ReadonlyArray<PieceMember> {
    const track = this.trackWorld.drawing();
    if (!track) return NO_PIECES;
    return indices.map((index) => {
      const { piece, pose, yPlates, rise, layer, group, color, owner } = track.laidPiece(index);
      return {
        index,
        piece,
        pose,
        yPlates,
        rise,
        layer,
        group,
        color,
        ...(owner === undefined ? {} : { owner }),
      };
    });
  }

  private trackChange(
    pieces: ReadonlyArray<PieceMember>,
    targets: ReadonlyArray<Pose16> | null,
    newGroup: NewGroupOf = NO_GROUP,
    newLayers: ReadonlyArray<number> | null = null,
  ): TrackChange {
    const track = this.trackWorld.drawing();
    if (!track || pieces.length === 0) return NO_TRACK_CHANGE;
    const lift: TrackPieceAt[] = [];
    const lay: TrackPieceAt[] = [];
    let appended = track.pieceCount;
    const active = this.layers.activeLayer();
    pieces.forEach(({ index, piece, yPlates, rise, layer, group, color, owner }, member) => {
      if (index !== null) lift.push(track.laidPiece(index));
      const pose = targets?.[member];
      if (!pose) return;
      const newLayer = newLayers?.[member] ?? active;
      const tags = index === null ? { layer: newLayer, group: newGroup(group) } : { layer, group };
      lay.push({
        index: index ?? appended++,
        piece,
        pose,
        yPlates,
        rise,
        color,
        ...tags,
        ...(owner === undefined ? {} : { owner }),
      });
    });
    return { lift: lift.toSorted(byIndex), lay: lay.toSorted(byIndex) };
  }

  private roadsWithout(exempt: ReadonlySet<PlacedModel>): PlacedRoads {
    if (exempt.size === 0) return this.placedRoads;
    return this.liveRoads.excluding(exempt);
  }

  private pasteEdit(
    models: ReadonlyArray<ModelMember>,
    pieces: ReadonlyArray<PieceMember>,
  ): GroupEdit {
    return {
      action: "move",
      models,
      pieces,
      exempt: NO_MODELS,
      placedRoads: this.roadsWithout(NO_MODELS),
      block: this.seatsBlock(pieces, NO_MODELS),
      trackSkip: this.trackSkip(pieces, NO_MODELS),
      landing: null,
      copiedTrains: NO_COPIED_TRAINS,
      copiedGroups: null,
      trains: [],
      riding: NO_RIDING_TRAINS,
    };
  }

  private heldGroupAt(
    held: HeldGroup,
    targets: GroupTargets,
    snap = this.snapsGroupToRoads(),
  ): GroupPlacement {
    if (this.heldTablesLoaded(held) || this.failedTables === held.models) {
      return this.placeGroup(held, targets, snap);
    }
    this.awaitHeldTables(held);
    return { ...targets, refusal: null, waits: true };
  }

  private placeGroup(edit: GroupEdit, targets: GroupTargets, snap: boolean): GroupPlacement {
    const refusal = this.groupRefusal(edit, targets);
    const waits = refusal !== null && this.heldShapesWait;
    if (!snap) return { ...targets, refusal, waits };
    const offset = this.roadSnapOffset(edit.models, targets.modelPoses, edit.placedRoads);
    if (offset === NO_OFFSET) return { ...targets, refusal, waits };
    const snapped: GroupTargets = {
      modelPoses: targets.modelPoses.map((pose) => translated(pose, offset.dx, offset.dz)),
      piecePoses: targets.piecePoses.map((pose) => pieceTranslated(pose, offset.dx, offset.dz)),
    };
    if (this.groupRefusal(edit, snapped) !== null) return { ...targets, refusal, waits };
    if (refusal === null && !this.keepsJoints(edit, targets, snapped)) {
      return { ...targets, refusal, waits };
    }
    return { ...snapped, refusal: null, waits: false };
  }

  private replayQueuedGroup(): void {
    const queued = this.queuedGroup;
    if (!queued) return;
    const { kind, edit, targets, eventTimeMs, refused, pivot, kitName, leftOut, pinFrame } = queued;
    if (this.state.readOnly || this.gesture) {
      this.queuedGroup = null;
      this.releaseDeferredGroup();
    } else {
      const placement = this.withGroupLift(edit, targets, this.placeGroup(edit, targets, false));
      const pins =
        pinFrame === null
          ? NO_PIN_OFFERS
          : this.dropPins({ ...edit, frameModel: pinFrame }, placement);
      if (pins.waiting) {
        this.pinDrop = this.replayDeferredGroup;
        return;
      }
      this.releaseDeferredGroup();
      this.queuedGroup = null;
      if (queued.warnsOfJoins && (kind === "move" || kind === "rotate")) {
        this.withSelectionPinned(() =>
          this.commitSelectionEdit(kind, edit, placement, eventTimeMs, refused, pivot),
        );
      } else {
        this.commitGroup(
          kind,
          edit,
          placement,
          eventTimeMs,
          refused,
          pivot,
          kitName,
          leftOut,
          pinFrame,
        );
      }
    }
    this.settleQueuedClick();
  }

  private keepsJoints(edit: GroupEdit, targets: GroupTargets, snapped: GroupTargets): boolean {
    return this.search.withdrawn(this.searchIdsOf(edit.exempt), () => {
      for (let index = 0; index < edit.models.length; index++) {
        const member = edit.models[index];
        const target = targets.modelPoses[index];
        const moved = snapped.modelPoses[index];
        if (!member || !target || !moved) continue;
        const { model } = this.connectedOf(member.placeable);
        this.search.evaluate(model, target, this.snapMates);
        const held = this.snapMates.jointCount;
        this.search.evaluate(model, moved, this.snapMates);
        if (this.snapMates.jointCount < held) return false;
      }
      return true;
    });
  }

  private asNewPlacement(pose: PlacementPose, group: number | null = null): TaggedPose {
    return { ...pose, layer: this.layers.activeLayer(), group };
  }

  private buildersHere({
    builders,
    models,
    pieces,
    copiedGroups,
  }: GroupEdit): ReadonlyMap<number, number> | null {
    if (!builders) return null;
    const used = new Set<number | null | undefined>([
      ...models.map(({ pose }) => pose.owner),
      ...pieces.map(({ owner }) => owner),
    ]);
    if (copiedGroups) {
      const seen = new Set<number>();
      for (const tag of [
        ...models.map(({ pose }) => pose.group),
        ...pieces.map(({ group }) => group),
      ]) {
        for (let id = tag ?? undefined; id !== undefined && !seen.has(id);) {
          seen.add(id);
          const group = copiedGroups.group(id);
          if (!group) break;
          used.add(group.owner);
          id = group.parent;
        }
      }
    }
    return this.roster.adopt(builders.filter(({ id }) => used.has(id)));
  }

  private newMembersRefusal(edit: GroupEdit): RefusedClick | null {
    if (edit.landing !== null) return null;
    const added = edit.models.find(isNewMember);
    const addsPiece = edit.pieces.some(isNewPiece);
    if (!added && !addsPiece) return null;
    const reason = this.layers.activeLayerReason();
    if (reason === null) return null;
    const at = added?.pose ?? { x: this.hoverX, z: this.hoverZ, rot: 0 };
    const track = this.trackWorld.drawing();
    const item = added?.placeable.id ?? (track ? trackToolId(track.activeTool) : null);
    return item === null ? null : this.refusedFor(item, at, reason);
  }

  private groupRefusal(edit: GroupEdit, placed: GroupTargets): RefusedClick | null {
    this.heldShapesWait = false;
    this.syncLaidTrack();
    this.refusalEdit = edit;
    this.refusalTargets = placed;
    this.refusalHeld = this.heldByOwnTrack(edit);
    try {
      return this.trackWorld.withoutLaid(edit.trackSkip.moving, this.refusalWithoutLaid);
    } finally {
      this.refusalEdit = null;
      this.refusalTargets = null;
      this.refusalHeld = NO_COMPONENTS;
    }
  }

  private heldByOwnTrack({ models, pieces }: GroupEdit): ReadonlySet<number> {
    const support = this.trackWorld.support();
    if (support === null || pieces.length === 0) return NO_COMPONENTS;
    const known = this.ownTrackHolds.get(pieces);
    if (known?.support === support && known.models === models) return known.components;
    if (!models.every(({ placeable }) => this.connectorTables.loaded(placeable))) {
      return NO_COMPONENTS;
    }
    const owners = new Set<number>();
    const components = new Set<number>();
    try {
      for (const piece of pieces) {
        const studs = piece.index === null ? this.studSetAt(piece, piece.pose) : null;
        if (!studs) continue;
        const owner = this.takeLaidOwner();
        this.search.insertFixed(owner, studs);
        owners.add(owner);
      }
      const partners = new Set<number>();
      for (const { placeable, pose, component } of owners.size > 0 ? models : []) {
        if (components.has(component)) continue;
        this.search.partnersOfConnectors(this.connectedOf(placeable).model, pose, partners);
        if (anyIn(partners, owners)) components.add(component);
      }
    } finally {
      for (const owner of [...owners].toReversed()) {
        this.search.removeFixed(owner);
        this.releaseLaidOwner(owner);
      }
    }
    this.ownTrackHolds.set(pieces, { support, models, components });
    return components;
  }

  private readonly temporaryStudModels = new WeakMap<
    TrackDrawing,
    { support: TrackSupport | null; models: Map<string, ModelConnectors | null> }
  >();

  private studSetAt(piece: PieceMember, pose: Pose16): ModelConnectors | null {
    const drawing = this.trackWorld.drawing();
    if (!drawing) return null;
    const support = this.trackWorld.support();
    let cache = this.temporaryStudModels.get(drawing);
    if (!cache || cache.support !== support) {
      cache = { support, models: new Map() };
      this.temporaryStudModels.set(drawing, cache);
    }
    const key = `${piece.piece}:${piece.yPlates}:${piece.rise}:${pose.position.join(",")}:${pose.heading}`;
    const models = cache.models;
    if (models.has(key)) {
      const known = models.get(key) ?? null;
      models.delete(key);
      models.set(key, known);
      return known;
    }
    const table = drawing.studTableAt(piece, pose);
    const model = table ? this.studSetModel(table) : null;
    if (models.size >= TEMPORARY_STUD_MODELS) {
      const oldest = models.keys().next();
      if (!oldest.done) models.delete(oldest.value);
    }
    models.set(key, model);
    return model;
  }

  private readonly refusalWithoutLaid = (): RefusedClick | null => {
    const edit = this.refusalEdit;
    const placed = this.refusalTargets;
    if (edit === null || placed === null) return null;
    return this.withLaidSupportsMoved(edit, placed.piecePoses, this.refusalWithdrawn);
  };

  private withLaidSupportsMoved<T>(
    edit: GroupEdit,
    targets: ReadonlyArray<Pose16>,
    during: (withdrawn: ReadonlySet<number>) => T,
  ): T {
    const moving = this.refusalSearchIds(edit.exempt);
    if (edit.pieces.length === 0) return during(moving);
    const carried = this.carriedLaidOf(edit, moving);
    if (carried.supports.length === 0) return during(moving);
    const withdrawn = new Set(moving);
    const reposed: number[] = [];
    try {
      for (const support of carried.supports) {
        withdrawn.add(support.owner);
        const at = edit.pieces.findIndex(({ index }) => index === support.index);
        const piece = edit.pieces[at];
        const target = targets[at];
        const model = piece && target ? this.reposedStudSet(carried, piece, target) : null;
        if (!model) continue;
        const owner = this.takeLaidOwner();
        this.search.insertFixed(owner, model);
        reposed.push(owner);
      }
      return during(withdrawn);
    } finally {
      for (const owner of reposed.toReversed()) {
        this.search.removeFixed(owner);
        this.releaseLaidOwner(owner);
      }
    }
  }

  private carriedLaidOf(edit: GroupEdit, moving: ReadonlySet<number>): CarriedLaid {
    const known = this.carriedLaid.get(edit.pieces);
    if (known && known.exempt === edit.exempt && known.sets === this.syncedLaidSets) return known;
    const partners = new Set<number>();
    partners.clear();
    for (const id of moving) {
      const found = new Set<number>();
      this.search.matedPartners(id, found);
      for (const partner of found) partners.add(partner);
    }
    const carried = {
      exempt: edit.exempt,
      sets: this.syncedLaidSets,
      supports:
        partners.size === 0
          ? NO_LAID_SUPPORTS
          : this.laidSupportsOf(edit.pieces.flatMap(({ index }) => index ?? [])).filter((support) =>
              partners.has(support.owner),
            ),
      tables: new Map<string, ModelConnectors | null>(),
    };
    this.carriedLaid.set(edit.pieces, carried);
    return carried;
  }

  private reposedStudSet(
    carried: CarriedLaid,
    piece: PieceMember,
    target: Pose16,
  ): ModelConnectors | null {
    const key = `${piece.index}:${target.position.join(",")}:${target.heading}`;
    const known = carried.tables.get(key);
    if (known !== undefined) return known;
    const model = this.studSetAt(piece, target);
    carried.tables.set(key, model);
    return model;
  }

  private readonly refusalWithdrawn = (withdrawn: ReadonlySet<number>): RefusedClick | null =>
    this.search.withdrawn(withdrawn, this.refusalOfWithdrawn);

  private readonly refusalOfWithdrawn = (): RefusedClick | null => {
    const edit = this.refusalEdit;
    const placed = this.refusalTargets;
    if (edit === null || placed === null) return null;
    return (
      this.newMembersRefusal(edit) ??
      edit.block ??
      this.unreadConnectors(edit.models) ??
      this.modelRefusal(edit, placed.modelPoses, this.refusalHeld) ??
      this.pieceRefusal(edit, placed.piecePoses) ??
      this.ridingRefusal(edit, placed)
    );
  };

  private searchIdsOf(models: ReadonlySet<PlacedModel>): ReadonlySet<number> {
    return this.searchIdsInto(models, new Set<number>());
  }

  private searchIdsInto(models: Iterable<PlacedModel>, ids: Set<number>): ReadonlySet<number> {
    ids.clear();
    for (const model of models) {
      const id = this.searchIds.get(model.id);
      if (id !== undefined) ids.add(id);
    }
    return ids;
  }

  private unreadConnectors(models: ReadonlyArray<ModelMember>): RefusedClick | null {
    for (let index = 0; index < models.length; index++) {
      const member = models[index];
      if (!member || this.connectorTables.loaded(member.placeable)) continue;
      const { placeable, pose } = member;
      return refusedAt(
        placeable.id,
        pose,
        `${placeable.label}: its connectors are still being read, so it can't be checked there yet.`,
      );
    }
    return null;
  }

  private roadSnapOffset(
    members: ReadonlyArray<ModelMember>,
    targets: ReadonlyArray<PlacementPose>,
    placedRoads: PlacedRoads,
  ): { readonly dx: number; readonly dz: number } {
    let best: { readonly dx: number; readonly dz: number; readonly distance: number } | null = null;
    for (let index = 0; index < members.length; index++) {
      const surface = members[index]?.placeable.road;
      const pose = targets[index];
      if (!surface || !pose) continue;
      const height = this.groupRoadHeight;
      height.fixedYLdu = pose.yPlates * PLATE_LDU;
      const snaps = this.groupRoadSnaps;
      if (!placedRoads.snapToEdge(surface, pose.rot, 1, height, pose.x, pose.z, HELD_TURN, snaps)) {
        continue;
      }
      const dx = (snaps.x[0] ?? 0) - pose.x;
      const dz = (snaps.z[0] ?? 0) - pose.z;
      const distance = planeHypot(dx, dz);
      if (!best || distance < best.distance) best = { dx, dz, distance };
    }
    if (!best || !this.roadCleanShifted(members, targets, placedRoads, best.dx, best.dz))
      return NO_OFFSET;
    return best;
  }

  private roadCleanShifted(
    members: ReadonlyArray<ModelMember>,
    targets: ReadonlyArray<PlacementPose>,
    placedRoads: PlacedRoads,
    dx: number,
    dz: number,
  ): boolean {
    for (let index = 0; index < members.length; index++) {
      const surface = members[index]?.placeable.road;
      const pose = targets[index];
      if (!surface || !pose) continue;
      const shifted = { ...pose, x: pose.x + dx, z: pose.z + dz };
      if (placedRoads.overlaps(this.reusedRoadProbe(surface, shifted))) return false;
    }
    return true;
  }

  private modelRefusal(
    check: ModelCheck,
    poses: ReadonlyArray<PlacementPose>,
    held: ReadonlySet<number> = NO_COMPONENTS,
  ): RefusedClick | null {
    const { models: members, exempt, placedRoads, trackSkip: skip, riding } = check;
    const components = this.componentSupport;
    components.begin(members.length);
    for (const component of held) components.support(component);
    const order = this.memberRanking.rank(poses, members);
    for (let ranked = 0; ranked < poses.length; ranked++) {
      const index = order[ranked] ?? 0;
      const pose = poses[index];
      const member = members[index];
      if (!pose || !member) continue;
      const { placeable, component } = member;
      if (!isPlacementPose(pose.x, pose.z, pose.yPlates, pose.rot)) {
        return refusedAt(placeable.id, pose, unstorablePoseRefusal(placeable.label, pose));
      }
      const { yPlates } = pose;
      const connected = this.connectedOf(placeable);
      const choice = this.groupChoice;
      this.search.check(connected, pose, RESTS_ON_TABLE_Y_PLATES, choice);
      const hit = choice.accepted ? null : this.refusalHit(choice.overlap, placeable);
      if (hit) {
        const refused = this.refusedFor(
          placeable.id,
          pose,
          hitReason(hit),
          NO_ROAD_CELLS,
          placeable.label,
        );
        return { ...refused, overlapped: hit.placed };
      }
      if (choice.accepted) components.support(component);
      const low = components.lowestOf(component);
      components.offerLowest(component, index, yPlates, poses[low]?.yPlates ?? yPlates);
      const track = this.trackPlacementReason(placeable, pose, exempt, skip);
      if (track !== null) {
        const cause = this.unjudgedTrackReason(track) ?? track;
        return this.refusedFor(placeable.id, pose, cause, NO_ROAD_CELLS, placeable.label);
      }
      const road = this.roadOverlap(placeable, placedRoads, pose);
      if (road) {
        return this.refusedFor(placeable.id, pose, road.reason, road.counts, placeable.label);
      }
      const cut = this.standingTrainCut(placeable, pose, riding);
      if (cut !== null) {
        return this.refusedFor(placeable.id, pose, cut, NO_ROAD_CELLS, placeable.label);
      }
    }
    for (let k = 0; k < components.count; k++) {
      const component = components.componentAt(k);
      const index = components.lowestOf(component);
      const base = members[index]?.placeable;
      const basePose = poses[index];
      if (components.supported(component) || !base || !basePose) continue;
      const cause = hitReason(null, basePose.yPlates);
      const standing = unsupportedCountText(members, components, base.label);
      if (cause.code === CORE_REASON.noSupport && standing !== null) {
        return this.refusedFor(base.id, basePose, { ...cause, detail: standing });
      }
      return this.refusedFor(base.id, basePose, cause, NO_ROAD_CELLS, base.label);
    }
    return null;
  }

  private pieceRefusal(edit: GroupEdit, poses: ReadonlyArray<Pose16>): RefusedClick | null {
    const track = this.trackWorld.drawing();
    if (!track || edit.pieces.length === 0) return null;
    this.trackWorld.ensureObstacles();
    const { moving, owners } = edit.trackSkip;
    for (let index = 0; index < edit.pieces.length; index++) {
      const member = edit.pieces[index];
      const pose = poses[index];
      if (!member || !pose) continue;
      const { piece, yPlates, rise } = member;
      const blocked = track.pieceBlock(piece, pose, yPlates, rise, moving, owners);
      if (!blocked) continue;
      const label = this.pieceLabel(member);
      const at = { ...latticeCentre(track.pieceBox(member.piece, pose)), rot: 0 };
      return this.refusedFor(this.pieceItem(member.piece), at, blocked, NO_ROAD_CELLS, label);
    }
    return null;
  }

  private pieceLabel(member: PieceMember): string {
    const track = this.trackWorld.drawing();
    if (!track) return "";
    if (member.index !== null) return track.footprintAt(member.index).label;
    const { piece } = track.pieceByIndex(member.piece);
    return catalogPartTitle({ id: piece.part, title: piece.title }, () => this.catalog.parts());
  }

  private pieceItem(piece: number): string {
    return `${TRACK_PIECE_PREFIX}${this.trackWorld.drawing()?.pieceByIndex(piece).piece.id ?? ""}`;
  }

  private laidPieceRefusal(placement: number, reason: string): RefusedClick {
    const view = this.pieceView(placement);
    return refusedAt(view.item, { ...latticeCentre(view.box), rot: 0 }, reason);
  }

  private groupBlock(
    models: ReadonlyArray<PlacedModel>,
    pieces: ReadonlyArray<PieceMember>,
    action: BlockAction,
    staged: StagedPieces = NOTHING_STAGED,
  ): RefusedClick | null {
    return (
      this.supportBlock(models, pieces, action, staged) ??
      (action === "take-out" || staged !== NOTHING_STAGED
        ? this.trainBlock(models, pieces, action, staged)
        : this.ridingTrains([], models, pieces, action).block) ??
      (action === "delete" || action === "take-out"
        ? null
        : this.seatsBlock(pieces, new Set(models)))
    );
  }

  private supportBlock(
    chosen: ReadonlyArray<PlacedModel>,
    pieces: ReadonlyArray<PieceMember>,
    action: BlockAction,
    staged: StagedPieces = NOTHING_STAGED,
  ): RefusedClick | null {
    const [only, second] = chosen;
    const laid = this.laidSupportsOf(pieces.flatMap(({ index }) => index ?? []));
    if (!only && laid.length === 0) return null;
    const stranding = this.strandedBy(chosen, NO_SWAPPING, laid, staged.placed);
    const verb = ACTION_VERBS[action];
    if (stranding.kind === "none") return null;
    const stranded = stranding.rider;
    const left = stranded.placeable.label;
    const ending = action === "turn" ? "floating or cut into it" : "floating";
    const rests = (subject: string) =>
      `${subject}: ${left} rests on it, so ${ACTING_ON_IT[action]} would leave ${left} ${ending}. ${remedy(action, left)}`;
    const base = this.carrierAmong(stranded, chosen);
    if (base) return refusedAt(base.placeable.id, base.handle, rests(subjectOf(base, staged)));
    const strandedModel = this.searchModels.get(stranded.searchId);
    const piece =
      (strandedModel ? laidCarrierAmong(strandedModel, laid) : null) ?? (only ? null : laid[0]);
    if (piece) return this.laidPieceRefusal(piece.index, rests(this.pieceView(piece.index).label));
    if (!only) return null;
    const models = action === "carry" ? "the models on the table" : "the selected models";
    const reason = second
      ? `${left} connects only through ${models}, so ${verb} them would leave ${left} unconnected. ${remedy(action, left)}`
      : `${subjectOf(only, staged)}: ${left} connects only through it, so ${ACTING_ON_IT[action]} would leave ${left} unconnected. ${remedy(action, left)}`;
    const marker = firstByPlacement(chosen) ?? only;
    return refusedAt(marker.placeable.id, marker.handle, reason);
  }

  private trainBlock(
    models: ReadonlyArray<PlacedModel>,
    pieces: ReadonlyArray<PieceMember>,
    action: BlockAction,
    staged: StagedPieces = NOTHING_STAGED,
  ): RefusedClick | null {
    const verb = ACTION_VERBS[action];
    for (const model of models) {
      const [standing] = this.trainsOnTrackOf([model], []);
      if (!standing) continue;
      const passenger = this.trainLabelOf(standing.pose);
      const track = staged === NOTHING_STAGED ? "its" : `${model.placeable.label}'s`;
      const reason = `${subjectOf(model, staged)}: ${passenger} stands on ${track} track, so ${ACTING_ON_IT[action]} would leave the train off the rails. Delete ${passenger} first.`;
      return refusedAt(model.placeable.id, model.handle, reason);
    }
    for (const { index } of pieces) {
      const standing = index === null ? null : this.railYard.standingOn(index);
      if (index === null || !standing) continue;
      const train = this.trainLabelOf(standing.pose);
      const reason = `${train} stands on this track piece, so ${verb} it would leave the train off the rails. Delete ${train} first.`;
      return this.laidPieceRefusal(index, reason);
    }
    return null;
  }

  private seatsBlock(
    pieces: ReadonlyArray<PieceMember>,
    exempt: ReadonlySet<PlacedModel>,
  ): RefusedClick | null {
    const track = this.trackWorld.drawing();
    const [first] = pieces;
    if (!track || !first) return null;
    const staying = this.placed.models().filter((model) => !exempt.has(model));
    if (!seatsPending(staying, track.verticalRange())) return null;
    const at = { ...latticeCentre(track.pieceBox(first.piece, first.pose)), rot: 0 };
    return refusedAt(
      this.pieceItem(first.piece),
      at,
      `${this.pieceLabel(first)}: ${SEATS_PENDING}.`,
    );
  }

  private carriersOf(rider: SupportRider): ReadonlyArray<number> {
    return this.search.restingOn(
      this.connectedOf(rider.placeable).volumes,
      rider.pose,
      rider.searchId,
    );
  }

  private laidOwnerOf(placement: number): number | null {
    const key = this.trackWorld.drawing()?.laidStudSetKey(placement);
    return (key === undefined ? undefined : this.laidSets.get(key)?.owner) ?? null;
  }

  private restsOn(model: PlacedModel): ReadonlyArray<number> {
    const searchId = this.searchIds.get(model.id);
    return searchId === undefined ? [] : this.carriersOf(this.riderOf(searchId));
  }

  private laidSupportsOf(pieces: ReadonlyArray<number>): ReadonlyArray<LaidSupport> {
    const track = this.trackWorld.drawing();
    if (!track || pieces.length === 0) return NO_LAID_SUPPORTS;
    const supports: LaidSupport[] = [];
    for (const index of pieces) {
      const fixed = this.laidSets.get(track.laidStudSetKey(index));
      if (fixed?.supports) supports.push({ index, owner: fixed.owner, box: fixed.supports });
    }
    return supports;
  }

  private carrierAmong(
    rider: SupportRider,
    chosen: ReadonlyArray<PlacedModel>,
  ): PlacedModel | null {
    const carriers = this.carriersOf(rider);
    return firstByPlacement(chosen, (model) => {
      const id = this.searchIds.get(model.id);
      return id !== undefined && carriers.includes(id);
    });
  }

  private commitGroup(
    kind: EditKind,
    edit: GroupEdit,
    placement: GroupPlacement,
    eventTimeMs: number,
    refused: string,
    pivot: LatticePoint | null,
    kitName: string | null = null,
    leftOut: ReadonlyArray<LeftOutPieceV2> = NO_LEFT_OUT,
    pinFrame: number | null = null,
  ): void {
    const { modelPoses, piecePoses } = placement;
    const targets = { modelPoses, piecePoses };
    if (placement.waits) {
      this.queuedGroup = {
        kind,
        edit,
        targets,
        eventTimeMs,
        refused,
        pivot,
        kitName,
        leftOut,
        pinFrame,
      };
    } else {
      this.dropQueuedGroup();
    }
    if (placement.waits && !placement.refusal) {
      this.showSelection();
      return;
    }
    if (placement.refusal) {
      this.showSelection();
      if (placement.waits) this.update({ selectionRefusal: placement.refusal.reason });
      else
        this.refuse(
          placement.refusal,
          `${refused} ${placement.refusal.reason}`,
          groupAction(kind, kitName),
        );
      return;
    }
    const child = this.selection.child;
    const landed =
      edit.landing === null ? null : this.landedDocument(edit, edit.landing, placement);
    const leftOutChange =
      leftOut.length === 0 ? null : { before: this.leftOut, after: [...this.leftOut, ...leftOut] };
    const builders = this.buildersHere(edit);
    const grouping =
      kitName === null ? this.copiedGrouping(edit, builders) : this.kitGrouping(kitName, edit);
    const lifts: PlacementRequest[] = (placement.lifts ?? []).map((model) => ({
      placement: model.placement,
      to: null,
    }));
    const { riders = NOTHING_CARRIED } = edit;
    const riding = new Set(riders.models.map((model) => model.placement));
    const moves: PlacementRequest[] = edit.models.map((member, index) => {
      const to = placement.modelPoses[index];
      if (!to) throw new Error(`the placement has no pose for member ${index}`);
      if (member.model) {
        const ref = member.model.placement;
        return { placement: ref, to, ...(riding.has(ref) && { ridesAlong: true }) };
      }
      const layer = landed?.modelLayers[index];
      const tagged = withBuilder(
        this.asNewPlacement(to, grouping.groupOf(member.pose.group)),
        builders,
      );
      return { placement: null, to: layer === undefined ? tagged : { ...tagged, layer } };
    });
    const pins =
      pinFrame === null || placement.refusal !== null
        ? NO_PIN_POSES
        : this.groupPinOffers({ ...edit, frameModel: pinFrame }, placement).seated;
    const [first] = edit.models;
    const pinLayer = first?.model ? first.pose.layer : this.layers.activeLayer();
    const pinned = pins.map((pin) => ({
      placement: null,
      to: {
        ...pin,
        layer: pinLayer,
        group: grouping.groupOf(
          pinFrame === null ? null : (edit.models[pinFrame]?.pose.group ?? null),
        ),
      },
    }));
    const requests = [...lifts, ...moves, ...(placement.refill ?? NO_REFILL_REQUESTS), ...pinned];
    const change: TrackChange = {
      ...this.trackChange(
        builders === null
          ? edit.pieces
          : edit.pieces.map((piece) => {
              if (piece.index !== null || piece.owner === undefined) return piece;
              const { owner: arrived, ...unowned } = piece;
              const owner = builders.get(arrived);
              return owner === undefined ? unowned : { ...unowned, owner };
            }),
        placement.piecePoses,
        grouping.groupOf,
        landed?.pieceLayers ?? null,
      ),
      ...(riders.pieces.length > 0 && { ridesAlong: new Set(riders.pieces) }),
    };
    const consists = this.ridingRequests(edit, placement);
    this.groupJoins =
      pins.length > 0 ||
      this.matedJoints(
        edit,
        edit.models.map((_, index) => index),
        modelPoses,
      ) > 0;
    const applied = this.history.commit(
      kind,
      requests,
      change,
      null,
      grouping.change,
      leftOutChange,
      consists,
      landed?.document ?? null,
    );
    const seatedPins = this.noteJoiningPins(applied, pins.length);
    const view = this.show(applied, eventTimeMs);
    for (const seated of seatedPins) this.groupPins.add(seated);
    const members =
      pins.length + riding.size === 0
        ? view.added
        : view.added.filter(({ placement: ref }) => !seatedPins.has(ref) && !riding.has(ref));
    const [moved, other] = members;
    if (child && moved?.placeable === child.model.placeable && !other) {
      this.select([{ kind: "child", model: moved, node: child.node }], pivot);
      return;
    }
    const selectedTrains = edit.trains.flatMap(({ ref, selected }) =>
      selected && ref.handle ? [ref.handle] : [],
    );
    this.select(restoredMembers(members, change, selectedTrains), pivot);
  }

  private landedDocument(
    edit: GroupEdit,
    landing: HeldLanding,
    placement: GroupTargets,
  ): LandedDocument {
    const before = this.layers.table();
    const made = blueBrickLayers(before, landing.layers);
    if (!made.ok) throw new Error(`the map's layers can't be added: ${issueText(made.issues)}`);
    const { table, ids } = made.value;
    const layerOf = (blueBrickLayer: number): number => {
      const id = ids[blueBrickLayer];
      if (id === null || id === undefined) {
        throw new Error(`BlueBrick layer ${blueBrickLayer} has no layer in this world`);
      }
      return id;
    };
    const refs = this.catalog.refs();
    const relayered = relayeredNotes(
      { notes: landing.notes, layerIds: landing.layers.layerIds },
      ids,
    );
    const anchored = relayered.map((body, index): NoteBody => {
      if (body.kind !== "ruler") return body;
      let ruler = body;
      for (const anchor of landing.anchors) {
        if (anchor.note !== index) continue;
        const pose = placement.modelPoses[anchor.member];
        const ref = pose ? refs[pose.refId] : undefined;
        const end = ruler[anchor.end];
        if (!pose || ref === undefined || end.on !== "point") continue;
        const record = {
          ref,
          color: pose.colorId,
          x: pose.x,
          z: pose.z,
          yPlates: pose.yPlates,
          rot: pose.rot,
        };
        ruler = { ...ruler, [anchor.end]: modelEnd(record, end) };
      }
      return ruler;
    });
    const notes = this.annotations.landing(anchored, table, placement.modelPoses);
    if (!notes.ok) throw new Error(`the map's notes can't be added: ${issueText(notes.issues)}`);
    const created = table.layers.find((layer) => before.layer(layer.id) === undefined);
    return {
      document: {
        notes: anchored.length === 0 ? null : notes.value,
        layers: created ? { action: "create", layer: created.id, before, after: table } : null,
        event:
          landing.event === null ? null : { before: this.events.event(), after: landing.event },
      },
      modelLayers: landing.modelLayers.map(layerOf),
      pieceLayers: landing.pieceLayers.map(layerOf),
    };
  }

  private kitGrouping(name: string, { models, pieces, innerGroups }: GroupEdit): CommitGrouping {
    const tags = [
      ...models.filter(isNewMember).map(({ pose }) => pose.group),
      ...pieces.filter(isNewPiece).map(({ group }) => group),
    ];
    const adopted = this.groupTable.adopted(name, innerGroups ?? NO_INNER_GROUPS, tags);
    if (!adopted.ok) throw new Error(`group "${name}" can't be made: ${issueText(adopted.issues)}`);
    const { table, id, inside } = adopted.value;
    return {
      change: { action: "group", groups: [id], before: this.groupTable, after: table },
      groupOf: (carried) => (carried === null ? id : (inside.get(carried) ?? id)),
    };
  }

  private copiedGrouping(
    edit: GroupEdit,
    builders: ReadonlyMap<number, number> | null,
  ): CommitGrouping {
    let source = edit.copiedGroups;
    if (!source) return LOOSE_GROUPING;
    const tags = [
      ...edit.models.map(({ pose }) => pose.group),
      ...edit.pieces.map(({ group }) => group),
    ];
    if (tags.every((tag) => tag === null)) return LOOSE_GROUPING;
    if (builders !== null) {
      const mapped = GroupTable.of(
        source.groups.map((group) => {
          if (group.owner === undefined) return group;
          const { owner: arrived, ...unowned } = group;
          const owner = builders.get(arrived);
          return owner === undefined ? unowned : { ...unowned, owner };
        }),
        "groups",
      );
      if (!mapped.ok) throw new Error(`copied groups can't be made: ${issueText(mapped.issues)}`);
      source = mapped.value;
    }
    const copies = this.groupTable.copiesOf(source, tags);
    if (!copies.ok) {
      throw new Error(`copied groups can't be made: ${issueText(copies.issues)}`);
    }
    const { table, groups, copyOf } = copies.value;
    return {
      change: { action: "group", groups, before: this.groupTable, after: table },
      groupOf: copyOf,
    };
  }

  undo(eventTimeMs: number): void {
    if (this.queuedClick?.waitsOnLayout) {
      this.afterQueuedClick.push(() => this.undo(eventTimeMs));
      return;
    }
    if (this.cancelledUnfinished()) return;
    this.settleEdit(() => {
      if (this.plans.editsWaiting()) throw LAYOUT_PENDING;
      const next = this.history.nextUndo();
      if (this.historyStepBlocked(UNDO, next, REASON.nothingToUndo)) return;
      this.replay(eventTimeMs, "undo");
    });
  }

  redo(eventTimeMs: number): void {
    if (this.queuedClick?.waitsOnLayout) {
      this.afterQueuedClick.push(() => this.redo(eventTimeMs));
      return;
    }
    if (this.cancelledUnfinished()) return;
    this.settleEdit(() => {
      if (this.plans.editsWaiting()) throw LAYOUT_PENDING;
      const next = this.history.nextRedo();
      if (this.historyStepBlocked(REDO, next, REASON.nothingToRedo)) return;
      this.replay(eventTimeMs, "redo");
    });
  }

  private cancelledUnfinished(): boolean {
    const { fillTool, measure, tables } = this;
    if (measure?.drafting || tables?.dragging) {
      measure?.cancel();
      tables?.cancel();
      this.showGuides();
      return true;
    }
    const unfinished =
      this.gesture !== null ||
      this.clickQueued() ||
      this.railDragging ||
      (fillTool?.drafting === true && !fillTool.cancelled) ||
      (this.notes.view().noteTool?.draft ?? null) !== null;
    if (unfinished) this.cancelGesture();
    return unfinished;
  }

  private followHistorySwap(direction: ReplayDirection): void {
    const serial =
      direction === "undo" ? this.history.nextUndoSerial() : this.history.nextRedoSerial();
    const swap = serial === null ? undefined : this.moduleSwaps.get(this.history)?.get(serial);
    if (swap !== undefined) this.followModuleSwap(swap, direction);
  }

  private historyStepBlocked(
    action: OutcomeAction,
    next: EditSummary | null,
    empty: ReasonCode,
  ): boolean {
    if (this.state.readOnly) {
      reportRefused(this.outcomes, action, reasonFor(readOnlyReason(this.state)));
      return true;
    }
    if (next === null) {
      reportUnchanged(this.outcomes, action, reasonFor(empty));
      return true;
    }
    const refusal = this.throwRefusal(next);
    if (refusal === null) return false;
    this.refuseTrack(refusal, action);
    return true;
  }

  private replay(eventTimeMs: number, direction: ReplayDirection): void {
    const heldTable = this.state.mode === "table" ? (this.tables?.armedTable ?? null) : null;
    this.cancelGestureNow();
    this.followHistorySwap(direction);
    const edit = direction === "undo" ? this.history.undo() : this.history.redo();
    if (!edit) return;
    const pivot = edit.kind === "rotate" ? this.selection.rememberedPivot : null;
    const before = this.selection.members;
    const update = this.show(edit, eventTimeMs);
    const { added } = update;
    if (heldTable) this.holdTableTypeAgain(heldTable);
    if (this.tracks.holding()) this.showHeldPiece();
    if (this.active) return;
    if (!GROUP_EDITS.has(edit.kind)) {
      if (this.selectionMidEdit()) this.select(keptSelection(before, update), pivot);
      return;
    }
    if (edit.kind === "move-to-layer" && before.length > 0) {
      this.select(keptSelection(before, update), pivot);
      return;
    }
    const restored = restoredMembers(
      reselected(
        added.filter((model) => !this.groupPins.has(model.placement)),
        edit,
        direction,
      ),
      edit.track,
      addedTrains(edit),
    );
    if (restored.length > 0) this.select(restored, pivot);
    else this.followSelection(edit.track);
  }

  private holdTableTypeAgain(held: ArmedTable): void {
    const tables = this.tables;
    if (!tables || this.state.mode !== "table") return;
    if (!this.plans.tableTypes().some((type) => type.id === held.typeId)) return;
    tables.arm(held.typeId, held.turn);
    this.showGuides();
  }

  private followSelection(track: TrackChange): void {
    const dropped = this.selection.dropRemoved();
    if (this.selection.followTrackChange(track) || dropped) this.showSelection();
  }

  goTo(x: number, z: number): void {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return;
    this.camera.goTo(x, z, false);
  }

  setViewDistance(distanceLdu: number): void {
    if (!Number.isFinite(distanceLdu) || distanceLdu <= 0) return;
    this.camera.setDistance(distanceLdu);
  }

  planContents(planId: string): Decoded<PlanContents> {
    const region = this.plans.plans().find((plan) => plan.id === planId);
    if (!region) return { ok: false, issues: [{ path: "plan", message: "is no longer open" }] };
    const unchecked = this.plans.issues(planId).find((issue) => issue.rule === "unchecked");
    if (unchecked)
      return { ok: false, issues: [{ path: region.name, message: unchecked.message }] };
    const { models, pieces } = this.planMembers(planId);
    const unheld = this.unheldInPlan(region.name, models);
    if (unheld) return { ok: false, issues: [unheld] };
    const vehicles = uniquePlaceables(this.vehiclesOf(this.trainsInPlan(planId)));
    const imported = this.importCredits(placeablesOf(models), "save the plan");
    const trainImports = this.importCredits(vehicles, "save the plan");
    if (!imported.ok || !trainImports.ok) {
      return { ok: false, issues: [...issuesOf(imported), ...issuesOf(trainImports)] };
    }
    const records = this.memberRecords(models, pieces);
    return {
      ok: true,
      value: {
        region,
        ...records,
        placed: [...records.placed, ...creditsOf(vehicles)],
        imported: imported.value,
        trainImports: trainImports.value,
        trainsLeft: this.trainsInPlan(planId).map(({ pose }) => this.trainLabelOf(pose)),
        missing: this.missingFrom(planId),
        labelsLeft: this.labelsAmong(models, pieces),
      },
    };
  }

  private missingFrom(planId: string): PlanMissingPieces | null {
    const inPlan = ({ x, z }: LatticePoint): boolean =>
      this.scopeHolds({ kind: "plan", planId }, x, z);
    const leftOut = this.leftOut.filter(inPlan);
    const placements = this.unresolved
      .filter(inPlan)
      .map(({ layer: _layer, owner: _owner, group: _group, name: _name, ...record }) => record);
    const track = this.unresolvedTrack
      .filter((record) => inPlan(trackRecordSpot(record)))
      .map(({ layer: _layer, owner: _owner, group: _group, ...record }, index) => ({
        ...record,
        index,
      }));
    return leftOut.length + placements.length + track.length === 0
      ? null
      : { leftOut, placements, track };
  }

  private labelsAmong(
    models: ReadonlyArray<PlacedModel>,
    pieces: ReadonlyArray<number>,
  ): MemberLabels {
    const members: ReadonlyArray<SelectionMember> = [
      ...models.map((model) => ({ kind: "model", model }) as const),
      ...pieces.map((placement) => ({ kind: "track", placement }) as const),
    ];
    const groups = new Set(members.flatMap((member) => this.grouping.outermostOf(member) ?? []));
    const handles = models.map(({ handle }) => handle);
    return {
      names: handles.filter(({ name }) => name !== null).length,
      builders: handles.filter(
        ({ owner, group }) => builderOf(owner, group, this.groupTable) !== null,
      ).length,
      groups: groups.size,
    };
  }

  placedCredits(): ReadonlyArray<ModelCredit> {
    return creditsOf(this.worldPlaceables());
  }

  importedCredits(kept: ReadonlyArray<string>): ReadonlyArray<WorldImportCredit> {
    const carried = [...this.worldPlaceables(), ...this.keptPlaceables(kept)];
    return this.oneEachFile(carried).flatMap((placeable) => {
      const sha256 = importedSha256(placeable.id);
      if (sha256 === null || placeable.credit === null) return [];
      return [{ sha256, credit: placeable.credit, parts: this.catalog.importParts(placeable) }];
    });
  }

  private keptPlaceables(kept: ReadonlyArray<string>): Placeable[] {
    const loaded = this.catalog.placeables();
    return kept.flatMap((sha256) => {
      const refId = this.catalog.itemRefId(importRef(sha256));
      const placeable = refId === null ? null : (loaded[refId] ?? null);
      return placeable === null ? [] : [placeable];
    });
  }

  private oneEachFile(placeables: ReadonlyArray<Placeable>): ReadonlyArray<Placeable> {
    const seen = new Set<string>();
    return placeables.filter((placeable) => {
      const sha256 = importedSha256(placeable.id);
      if (sha256 === null) return true;
      if (seen.has(sha256)) return false;
      seen.add(sha256);
      return true;
    });
  }

  placedImports(): ReadonlyArray<string> {
    return this.worldPlaceables().flatMap((placeable) => {
      const sha256 = importedSha256(placeable.id);
      return sha256 === null ? [] : [sha256];
    });
  }

  private worldPlaceables(): Placeable[] {
    return uniquePlaceables([
      ...this.placed.models().map(({ placeable }) => placeable),
      ...this.vehiclesOf(this.consists.consists()),
    ]);
  }

  private vehiclesOf(trains: ReadonlyArray<ConsistHandle>): Placeable[] {
    return trains.flatMap((train) =>
      vehicleRefs(train.pose).map((refId) => this.placeableAt(refId)),
    );
  }

  saveWorld(): Promise<boolean> {
    return this.session.saveWorld();
  }

  private trainsInPlan(planId: string): ConsistHandle[] {
    return this.consists.consists().filter((train) => {
      const box = this.railYard.box(train);
      return box !== null && this.plans.containsBox(planId, box);
    });
  }

  private importCredits(
    placeables: ReadonlyArray<Placeable>,
    action: string,
  ): Decoded<ReadonlyArray<ModelImportCredit>> {
    const imported: ModelImportCredit[] = [];
    const issues: Issue[] = [];
    for (const placeable of this.oneEachFile(placeables)) {
      const sha256 = importedSha256(placeable.id);
      if (sha256 === null) continue;
      const parts = this.catalog.importParts(placeable);
      if (parts === null || placeable.credit === null) {
        const message = this.studChecks.has(placeable)
          ? `is still being checked; ${action} once its import finishes`
          : "has no import report, so its parts can't be credited; import it again";
        issues.push({ path: placeable.label, message });
        continue;
      }
      imported.push({ sha256, credit: placeable.credit, parts });
    }
    return issues.length > 0 ? { ok: false, issues } : { ok: true, value: imported };
  }

  selectionContents(): Decoded<KitContents> {
    if (!this.selection.movable) {
      return { ok: false, issues: [{ path: "selection", message: KIT_SELECTION_REFUSED }] };
    }
    const { models, pieces } = this.selection;
    const unheld = this.unheldInKit(models, pieces);
    if (unheld) return { ok: false, issues: [unheld] };
    const imported = this.importCredits(placeablesOf(models), "save the kit");
    if (!imported.ok) return imported;
    return {
      ok: true,
      value: {
        ...this.memberRecords(models, pieces),
        imported: imported.value,
        trainsLeft: this.trainsOnTrackOf(models, pieces).map(({ pose }) => this.trainLabelOf(pose)),
      },
    };
  }

  trainLabels(
    consists: ReadonlyArray<ConsistRecordV1>,
    imports: ReadonlyArray<ImportedFile>,
  ): ReadonlyArray<string> {
    const items = new Map(this.catalogItems.map((item) => [item.group, item.label]));
    const files = new Map(imports.map((file) => [file.sha256, file.name]));
    const label = (ref: string): string => {
      const sha256 = importedSha256(ref);
      const file = sha256 === null ? undefined : files.get(sha256);
      return items.get(ref) ?? file ?? this.unloadedPartName(ref);
    };
    return consists.map(
      (consist) =>
        consist.name ??
        consistLabel([consist, ...(consist.coupled ?? [])].map((vehicle) => label(vehicle.ref))),
    );
  }

  private trainsOnTrackOf(
    models: ReadonlyArray<PlacedModel>,
    pieces: ReadonlyArray<number>,
  ): ConsistHandle[] {
    const laid = this.trackWorld.pieceCount;
    const placements = [...pieces];
    for (const model of models) {
      const range = this.trackWorld.carriedRange(model);
      if (range) for (let p = laid + range[0]; p < laid + range[1]; p++) placements.push(p);
    }
    const standing = placements.flatMap((placement) => this.railYard.standingOn(placement) ?? []);
    return [...new Set(standing)];
  }

  private unheldInKit(
    models: ReadonlyArray<PlacedModel>,
    pieces: ReadonlyArray<number>,
  ): Issue | null {
    const components = this.joinedComponents(models);
    if (new Set(components).size < 2) return null;
    const laid = new Set(this.laidSupportsOf(pieces).map((support) => support.owner));
    const standing = new Set(
      models.flatMap((model, i) =>
        standsOnTable(model) || this.standsOnLaid(model, laid) ? [components[i]] : [],
      ),
    );
    const loose = models.find((_, i) => !standing.has(components[i]));
    return loose ? { path: loose.placeable.label, message: KIT_UNHELD } : null;
  }

  private standsOnLaid(model: PlacedModel, laid: ReadonlySet<number>): boolean {
    const id = this.searchIds.get(model.id);
    if (laid.size === 0 || id === undefined) return false;
    const partners = new Set<number>();
    this.search.matedPartners(id, partners);
    return anyIn(partners, laid);
  }

  private memberRecords(
    models: ReadonlyArray<PlacedModel>,
    pieces: ReadonlyArray<number>,
  ): MemberRecords {
    const refs = this.catalog.refs();
    const placements = models.map(({ handle }) => {
      const ref = refs[handle.refId];
      if (ref === undefined) throw new Error(`placement refId ${handle.refId} has no catalog id`);
      const { colorId, x, z, yPlates, rot, name } = handle;
      return { ref, color: colorId, x, z, yPlates, rot, ...(name === null ? {} : { name }) };
    });
    const laid = this.trackWorld.records();
    const track = pieces.map((piece, index): TrackRecordV2 => {
      const record = laid[piece];
      if (!record) throw new Error(`track piece ${piece} has no laid record`);
      const { ref, heading, position, yPlates, rise, color } = record;
      return {
        index,
        ref,
        heading,
        position,
        yPlates,
        ...(rise === undefined ? {} : { rise }),
        ...(color === undefined ? {} : { color }),
      };
    });
    return {
      placements,
      track,
      placed: creditsOf(placeablesOf(models)),
      laysThirdParty: (this.trackWorld.drawing()?.thirdPartyIssues(track) ?? []).length > 0,
    };
  }

  private unheldInPlan(planName: string, members: ReadonlyArray<PlacedModel>): Issue | null {
    const around = boxAround(members.map((model) => model.box));
    if (around === null) return null;
    const inside = new Set(members);
    const near = new Set(
      this.placed.models().filter((model) => !inside.has(model) && boxesTouch(model.box, around)),
    );
    const mated = members.filter((model) => !standsOnTable(model) && this.mateCountOf(model) > 0);
    const leaning = this.search.withdrawn(this.searchIdsOf(near), () =>
      mated.find((model) => this.mateCountOf(model) === 0),
    );
    if (leaning) {
      return {
        path: leaning.placeable.label,
        message:
          "rests only on models outside the plan, so it wouldn't be held where the plan opens. Widen the plan to take in what it rests on, or move it",
      };
    }
    if (!members.some(standsOnTable)) {
      return {
        path: planName,
        message:
          "has no model standing on the table, so nothing would hold it up where it opens. Widen the plan to take in what holds its models up",
      };
    }
    return null;
  }

  private planMembers(planId: string): {
    readonly models: ReadonlyArray<PlacedModel>;
    readonly pieces: ReadonlyArray<number>;
  } {
    const byId = new Map(this.placed.models().map((model) => [model.id, model]));
    const view = this.plans.placements();
    const models: PlacedModel[] = [];
    const pieces: number[] = [];
    for (let row = view.first(); row !== NO_ROW; row = view.next(row)) {
      if (!this.plans.contains(planId, row)) continue;
      const segment = view.segmentOf(row);
      switch (segment) {
        case "model": {
          const model = byId.get(view.sourceOf(row));
          if (!model) throw new Error(`plan row for model ${view.sourceOf(row)} has no placement`);
          models.push(model);
          break;
        }
        case "track":
          pieces.push(view.sourceOf(row));
          break;
        default: {
          const unhandled: never = segment;
          throw new Error(`unhandled plan segment ${String(unhandled)}`);
        }
      }
    }
    return { models, pieces };
  }

  pictureMembers(): ReadonlyArray<GhostMember> {
    const members = this.placed
      .shownModels()
      .map(({ handle, placeable }) =>
        ghostMember(
          { ...placeable.parts, studs: placeable.studs },
          handle.x,
          handle.yPlates,
          handle.z,
          handle.rot,
        ),
      );
    const laid = this.trackWorld.laidInstances();
    if (laid && laid.count > 0) members.push(ghostMember(laid, 0, 0, 0, 0));
    for (const { instances, x, z } of this.railYard.standingGhosts()) {
      members.push(ghostMember(instances, x, 0, z, 0));
    }
    return members;
  }

  async partsIn(shards: ReadonlyArray<WorldShardV2>): Promise<number | null> {
    await this.ensureStoredPlaceables({ shards, consists: [] });
    const poses = shardPoses(shards, (ref, color) => this.catalog.resolveRef(ref, color));
    if (!poses.ok) return null;
    return poses.value.reduce((parts, { refId }) => parts + this.placeableAt(refId).parts.count, 0);
  }

  private async storedMembers(
    source: ReadonlyArray<WorldShardV2>,
    keepBuilders = false,
  ): Promise<Decoded<Omit<Copied, "pivot" | "trains" | "groups">>> {
    const shards = keepBuilders
      ? source
      : source.map((shard) => ({
          ...shard,
          placements: shard.placements.map(withoutOwner),
          track: shard.track.map(withoutOwner),
        }));
    await this.ensureStoredPlaceables({ shards, consists: [] });
    const poses = shardPoses(shards, (ref, color) => this.catalog.resolveRef(ref, color));
    if (!poses.ok) return poses;
    const records = worldTrack(shards);
    const track = this.trackWorld.drawing();
    if (records.length > 0 && !track) {
      return {
        ok: false,
        issues: [
          { path: "track", message: "can't be laid: this app's bundle has no track pieces" },
        ],
      };
    }
    const laid = track?.laidPieces(records) ?? { ok: true, value: [] };
    if (!laid.ok) return laid;
    const refused = this.state.allowThirdParty ? [] : (track?.thirdPartyIssues(records) ?? []);
    if (refused.length > 0) return { ok: false, issues: refused };
    const models = poses.value.map((pose) => ({
      model: null,
      placeable: this.placeableAt(pose.refId),
      pose,
      component: WHOLE_GROUP_COMPONENT,
    }));
    const pieces = laid.value.map((at): PieceMember => {
      const { piece, pose, yPlates, rise, layer, group, color, owner } = at;
      return {
        index: null,
        piece,
        pose,
        yPlates,
        rise,
        layer,
        group,
        color,
        ...(owner === undefined ? {} : { owner }),
      };
    });
    return { ok: true, value: { models, pieces } };
  }

  async addPlan({ plan, shards, missing }: StoredPlan): Promise<PlanOpening> {
    const stored = await this.storedMembers(shards);
    if (!stored.ok) return { kind: "refused", issues: stored.issues };
    let opening: PlanOpening = { kind: "opened" };
    await this.whenLayoutAnswers(() => {
      opening = this.openStoredPlan(plan, shards, stored.value, missing);
    });
    return opening;
  }

  private openStoredPlan(
    plan: StoredPlan["plan"],
    shards: StoredPlan["shards"],
    { models, pieces }: Omit<Copied, "pivot" | "trains" | "groups">,
    missing: StoredPlan["missing"],
  ): PlanOpening {
    const modelPoses = models.map((member) => member.pose);
    const targets = { modelPoses, piecePoses: pieces.map((piece) => piece.pose) };
    const refusal = this.groupRefusal(this.pasteEdit(models, pieces), targets);
    if (refusal) {
      if (this.holdsExactly(modelPoses, worldTrack(shards))) return { kind: "present" };
      return planRefusal(plan.name, refusal);
    }
    const change = this.plans.addition(plan);
    const requests = modelPoses.map((to) => ({ placement: null, to: this.asNewPlacement(to) }));
    const layer = this.layers.activeLayer();
    const tags = layer === BASE_LAYER_ID ? {} : { layer };
    const unloaded =
      missing && missing.placements.length + missing.track.length > 0
        ? {
            placements: missing.placements.map((record) => ({
              ...record,
              ref: this.currentRef(record.ref),
              ...tags,
            })),
            track: missing.track.map((record) => ({
              ...record,
              ref: this.currentPieceRef(record.ref),
              ...tags,
            })),
          }
        : null;
    const planLayer = this.planLayerFor(change);
    const opened = this.history.commit(
      "open-plan",
      requests,
      this.trackChange(pieces, targets.piecePoses),
      change,
      null,
      missing && missing.leftOut.length > 0
        ? { before: this.leftOut, after: [...this.leftOut, ...missing.leftOut] }
        : null,
      [],
      unloaded
        ? { ...(planLayer ?? { notes: null, layers: null, event: null }), unloaded }
        : planLayer,
    );
    this.show(opened, performance.now());
    if (change.after.activePlanId !== null) this.camera.viewPlan(change.after.activePlanId);
    return { kind: "opened" };
  }

  private holdsExactly(
    poses: ReadonlyArray<PlacementPose>,
    track: ReadonlyArray<TrackRecordV2>,
  ): boolean {
    if (poses.length + track.length === 0) return false;
    const placed = new Set(this.placed.models().map((model) => placementKey(poseOf(model))));
    const laid = new Set(this.trackWorld.records().map(laidPieceKey));
    return (
      poses.every((pose) => placed.has(placementKey(pose))) &&
      track.every((record) => laid.has(laidPieceKey(record)))
    );
  }

  undoHistoryRevision(): number {
    return this.history.revision;
  }

  async undoHistory(): Promise<KeptUndoHistory | null> {
    const names = this.historyNames();
    const history = this.history.stored(names, this.historyBinding());
    if (history === null) return null;
    const stamp = this.historyStamp();
    const swaps = this.moduleSwaps.get(this.history);
    const moduleSwaps = [...history.done, ...history.undone].flatMap(({ serial }) => {
      const swap = swaps?.get(serial);
      return swap === undefined ? [] : [[serial, swap] as const];
    });
    return {
      stamp: await stamp,
      history,
      ...(moduleSwaps.length === 0 ? {} : { moduleSwaps }),
      titles: [...history.done, ...history.undone].flatMap(({ serial }) => {
        const title = this.stepTitles.get(serial);
        return title === undefined ? [] : [[serial, title] as const];
      }),
    };
  }

  async restoreUndoHistory(kept: unknown): Promise<boolean> {
    if (!isKeptUndoHistory(kept)) return false;
    const history = this.history;
    const revision = history.revision;
    const stamp = await this.historyStamp();
    if (kept.stamp !== stamp || this.history !== history || history.revision !== revision)
      return false;
    if (!history.restoreStored(kept.history, this.historyNames(), this.historyBinding()))
      return false;
    this.stepTitles = new Map(kept.titles);
    if (Array.isArray(kept.moduleSwaps)) {
      this.moduleSwaps.set(history, new Map(kept.moduleSwaps));
    }
    await this.loadKeptPlaceables();
    if (this.history !== history) return false;
    this.update({ history: this.historyView() });
    return true;
  }

  private async loadKeptPlaceables(): Promise<void> {
    const loaded = await Promise.allSettled(
      [...this.history.namedRefs()].map((refId) => this.catalog.load(refId)),
    );
    const placeables = loaded.flatMap((result) =>
      result.status === "fulfilled" ? [result.value] : [],
    );
    for (const placeable of placeables) this.requestMeshes(placeable);
    await Promise.allSettled(placeables.map((placeable) => this.connectorTables.load(placeable)));
  }

  private historyNames(): HistoryNames {
    const drawing = this.trackWorld.drawing();
    let pieces: Map<string, number> | null = null;
    return {
      refName: (refId) => this.catalog.refs()[refId] ?? null,
      refId: (name, colorId) => this.catalog.resolveRef(name, colorId)?.refId ?? null,
      pieceName: (piece) => {
        if (!drawing) return null;
        try {
          return drawing.pieceByIndex(piece).piece.id;
        } catch {
          return null;
        }
      },
      pieceIndex: (name) => {
        if (!drawing) return null;
        if (pieces === null) {
          pieces = new Map();
          for (const part of drawing.pieceParts()) {
            if (!pieces.has(part.piece.id)) pieces.set(part.piece.id, part.catalogIndex);
          }
        }
        return pieces.get(name) ?? null;
      },
    };
  }

  private historyBinding(): HistoryBinding {
    return {
      placementRef: (handle) => this.placed.placementOf(handle),
      consists: () => this.consists.consists(),
      consistRef: (handle) => this.consistRefs.get(handle) ?? null,
    };
  }

  private async historyStamp(): Promise<string> {
    const world = this.world;
    const refs = this.catalog.refs();
    const known = this.stampRefs;
    if (
      this.stampWorld !== world ||
      known === null ||
      known.length !== refs.length ||
      known.some((ref, index) => ref !== refs[index])
    ) {
      this.stampChunks.clear();
      this.stampWorld = world;
      this.stampRefs = refs;
    }
    const chunks = world.chunks();
    const digests: string[] = [];
    for (const chunk of chunks) {
      if (chunk.liveCount === 0) continue;
      const cached = this.stampChunks.get(chunk.key);
      if (cached && cached.revision === chunk.revision) {
        digests.push(cached.digest);
        continue;
      }
      const digest = await digestText(chunkStamp(world, chunk, refs));
      this.stampChunks.set(chunk.key, { revision: chunk.revision, digest });
      digests.push(digest);
    }
    digests.sort();
    const rest = JSON.stringify(
      [
        digests,
        this.trackRecords(),
        this.consistRecords(),
        this.annotations.records(),
        this.plans.plans(),
        this.plans.activePlanId(),
        this.plans.tableTypes(),
        this.layers.table().layers,
        this.groupTable.groups,
        this.events.event(),
        this.stationList,
        this.stationRouteList,
      ],
      (_key, value: unknown) => (typeof value === "bigint" ? `${value}n` : value),
    );
    return digestText(rest);
  }

  contents(): WorldContents {
    return {
      allowThirdParty: this.state.allowThirdParty,
      world: this.world,
      refs: this.catalog.refs(),
      track: this.trackRecords(),
      consists: [...this.consistRecords(), ...this.unresolvedConsists],
      notes: this.annotations.records(),
      groups: this.groupTable,
      unresolved: this.unresolved,
      leftOut: this.leftOut,
      stations: this.stationList,
      stationRoutes: this.stationRouteList,
      stationNextId: this.stationNextId,
    };
  }

  private trackRecords(): ReadonlyArray<TrackRecordV2> {
    const laid = this.trackWorld.records();
    if (this.unresolvedTrack.length === 0) return laid;
    return [...laid, ...laidOrder(this.unresolvedTrack, laid.length)];
  }

  private consistRecords(): ReadonlyArray<ConsistRecordV1> {
    return this.consists.consists().map(({ pose }) => ({
      ref: this.catalog.refs()[pose.refId] ?? "",
      color: pose.colorId,
      ...(pose.name === undefined ? {} : { name: pose.name }),
      ...(pose.leadReversed ? { leadReversed: true } : {}),
      track: this.pieceRecord(pose.anchor.track),
      route: pose.anchor.route,
      reversed: pose.anchor.reversed,
      offsetLdu: pose.anchor.offsetLdu,
      ...(pose.coupled.length > 0
        ? {
            coupled: pose.coupled.map((vehicle) => ({
              ref: this.catalog.refs()[vehicle.refId] ?? "",
              color: vehicle.colorId,
              reversed: vehicle.reversed,
            })),
          }
        : {}),
    }));
  }

  private pieceRecord(track: TrackPieceRef): ConsistPieceV1 {
    switch (track.kind) {
      case "laid":
        return laidPieceRecord(this.trackWorld.pieceCatalog(), track);
      case "carried": {
        const { refId, colorId, x, z, yPlates, rot } = track.carrier;
        const ref = this.catalog.refs()[refId] ?? "";
        return { on: "model", ref, color: colorId, x, z, yPlates, rot, piece: track.piece };
      }
      default: {
        const unhandled: never = track;
        throw new Error(`unhandled track piece ref ${String(unhandled)}`);
      }
    }
  }

  private pieceRef(record: ConsistPieceV1, resolve: ResolveItem): TrackPieceRef | null {
    switch (record.on) {
      case "track":
        return laidPieceRef(this.trackWorld.pieceCatalog(), {
          ...record,
          ref: this.trackWorld.drawing()?.movedPieceId(record.ref) ?? record.ref,
        });
      case "model": {
        const target = resolve(record.ref, record.color);
        if (!target) return null;
        const { x, z, yPlates, rot, piece } = record;
        const carrier = { refId: target.refId, colorId: target.colorId, x, z, yPlates, rot };
        return { kind: "carried", carrier, piece };
      }
      default: {
        const unhandled: never = record;
        throw new Error(`unhandled consist piece ${String(unhandled)}`);
      }
    }
  }

  private noteStudShapes(placeable: Placeable, model: ModelConnectors): void {
    const { seats } = placeable.studLattice;
    for (let c = 0; c < model.shape.length; c++) {
      if (model.gender[c] !== GENDER_MALE) continue;
      const at = c * ORIGIN_INTS;
      const cellX = ((model.origin[at] ?? 0) / SIXTEENTHS_PER_LDU - HALF_STUD_LDU) / STUD_LDU;
      const cellZ = ((model.origin[at + 2] ?? 0) / SIXTEENTHS_PER_LDU - HALF_STUD_LDU) / STUD_LDU;
      const baseLdu = (model.origin[at + 1] ?? 0) / SIXTEENTHS_PER_LDU;
      if (!Number.isInteger(cellX) || !Number.isInteger(cellZ)) continue;
      if (seats.has(cellX, cellZ, baseLdu)) this.markStudShape(model.shape[c] ?? NO_SHAPE);
    }
  }

  private markStudShape(shape: number): void {
    if (shape < 0) return;
    if (shape >= this.studShapeFlags.length) {
      const grown = new Uint8Array(Math.max(shape + 1, this.studShapeFlags.length * 2));
      grown.set(this.studShapeFlags);
      this.studShapeFlags = grown;
    }
    this.studShapeFlags[shape] = 1;
  }

  private readonly layoutVolumes: LayoutVolumes = {
    volumes: (source) => {
      const jobs = new ModelJobs();
      stageModelVolumes(jobs, source);
      const staged = { ...stageModelTable([], NO_INSTANCES, this.shapes), jobs: jobs.jobs };
      const built = readModelJobs(this.layoutLink.modelBuild(staged), 0);
      const volumes = built[0];
      if (!volumes) throw new Error("a model's volumes need the layout module");
      return volumes;
    },
  };

  private modelJobsOf(
    placeable: Placeable,
    tables: ReadonlyArray<ConnectorTable | null>,
  ): Pick<BodyFacts, "prebuiltVolumes" | "prebuiltStuds" | "prebuiltBoxes"> {
    const known = this.modelTables.prebuilt.of(placeable);
    const jobs = new ModelJobs();
    let volumes = -1;
    if (!known?.volumes && placeable.cells && placeable.slabBoxes) {
      volumes = jobs.jobs.length;
      stageModelVolumes(jobs, placeable);
    }
    const parts = this.catalog.parts();
    const primitives = this.catalog.studPrimitiveBoxes();
    let studs = -1;
    if (!known?.studs) {
      studs = jobs.jobs.length;
      stageStudSolids(jobs, {
        instances: placeable.partTransforms,
        parts,
        tables,
        primitiveBoxes: primitives,
      });
    }
    const measured = placeable.partBoxes;
    const boxCount = Math.floor(measured.length / PART_BOX_INTS);
    let boxes = -1;
    if (!known?.boxes && boxCount > 0) {
      const length = boxCount * PART_BOX_INTS;
      const { floats } = jobs.modelStage(1, length);
      for (let k = 0; k < length; k++) floats[k] = measured[k] ?? 0;
      boxes = jobs.modelCall(MODEL_BOXES, boxCount);
    }
    const built =
      jobs.jobs.length === 0
        ? []
        : readModelJobs(
            this.layoutLink.modelBuild({
              ...stageModelTable(tables, placeable.partTransforms, this.shapes),
              jobs: jobs.jobs,
            }),
            placeable.partTransforms.count,
          );
    const prebuiltVolumes = known?.volumes ?? built[volumes];
    const prebuiltStuds = known?.studs ?? built[studs];
    const prebuiltBoxes = known?.boxes ?? built[boxes];
    return {
      ...(prebuiltVolumes ? { prebuiltVolumes } : {}),
      ...(prebuiltStuds ? { prebuiltStuds } : {}),
      ...(prebuiltBoxes ? { prebuiltBoxes } : {}),
    };
  }

  private connectedOf(placeable: Placeable): Connected {
    let connected = this.connected.get(placeable.id);
    if (!connected) {
      const tables = this.connectorTables.loaded(placeable);
      if (!tables) throw new Error(`${placeable.id} has no connector tables loaded yet`);
      const track = this.trackWorld.modelTrack(placeable);
      const built = this.modelJobsOf(placeable, tables.tables);
      connected = this.search.body(
        placeable.id,
        bodyFacts(placeable, tables.tables, this.catalog.parts(), {
          trackEnds: track?.openEnds ?? [],
          trackPieces: track?.modelPieces ?? [],
          table: tables.table,
          ...built,
          primitiveBoxes: this.catalog.studPrimitiveBoxes(),
        }),
      );
      this.connected.set(placeable.id, connected);
      const raw = rawSlanted(tables.tables, placeable.partTransforms);
      const slanted = rawHasSlanted(raw);
      if (slanted) {
        this.slantedIds.add(placeable.id);
        this.slantedModels.add(connected.studs.model);
      }
      this.slantedBodies.set(connected.studs.model, connected);
      if (this.layoutModule.status.state !== "loaded") {
        this.slantedSources.set(connected.studs.model, raw);
        this.slantedSourcesPending++;
      } else this.layoutLink.slantedHold(connected, raw, slanted);
      this.slantedParts.set(connected.studs.model, placeable);
      this.slantedPartsCount++;
      this.noteStudShapes(placeable, connected.model);
      this.warmUnseatable(placeable, connected.model);
    }
    return connected;
  }

  private warmUnseatable(placeable: Placeable, model: ModelConnectors): void {
    if (this.layoutModule.status.state !== "loaded") {
      this.unseatableUnwarmed.push(placeable);
      return;
    }
    const held = this.unseatableHeld;
    held.pose = this.unseatableWarmPose;
    held.shift = placeable.frameShift;
    held.connectors = this.connectorSites.model(model, this.shapes);
    held.sites = this.connectorSites.tilted(this.connectorSitesOf(placeable));
    this.layoutLink.unseatableWarm(held);
    this.reserveUnseatableCopies();
  }

  private releaseUnseatable(id: string): void {
    this.unseatableUnwarmed = this.unseatableUnwarmed.filter((placeable) => placeable.id !== id);
  }

  private reserveUnseatableCopies(): void {
    const held = this.unseatableHeld;
    const wanted = this.connected.size + this.searchModels.size;
    while (this.unseatablePlaced.length < wanted) {
      this.unseatablePlaced.push({
        owner: 0,
        pose: this.unseatableWarmPose,
        shift: held.shift,
        connectors: held.connectors,
        sites: held.sites,
      });
    }
  }

  private volumesOf(placeable: Placeable): FrozenVolumes {
    let volumes = this.frozenVolumes.get(placeable);
    if (!volumes) {
      volumes = FrozenVolumes.ofPlaceable(
        placeable,
        this.modelTables.prebuilt.of(placeable)?.volumes ?? this.layoutVolumes.volumes(placeable),
      );
      this.frozenVolumes.set(placeable, volumes);
    }
    return volumes;
  }

  private searchable(model: PlacedModel): void {
    if (this.searchIds.has(model.id)) return;
    const { x, z, yPlates, rot } = model.handle;
    const id = this.nextSearchId++;
    const pose = { x, z, yPlates, rot };
    this.search.add(id, this.connectedOf(model.placeable), pose, restsOnTable(model));
    this.search.ownerTop(id, topOfLdu(model));
    this.searchIds.set(model.id, id);
    this.searchModels.set(id, model);
    this.blockerModels.set(placementSubjectId(model.handle), model);
  }

  private researched(id: number, model: PlacedModel): void {
    const { x, z, yPlates, rot } = model.handle;
    const pose = { x, z, yPlates, rot };
    this.search.remove(id);
    this.search.add(id, this.connectedOf(model.placeable), pose, restsOnTable(model));
    this.search.ownerTop(id, topOfLdu(model));
    this.searchModels.set(id, model);
  }

  private unsearchable(model: PlacedModel): void {
    const id = this.searchIds.get(model.id);
    if (id === undefined) return;
    this.search.remove(id);
    this.searchIds.delete(model.id);
    this.searchModels.delete(id);
    this.placedViews.delete(id);
    this.blockerModels.delete(placementSubjectId(model.handle));
  }

  private trackSolidsArrived(): void {
    if (!this.trackWorld.solidsAwaited()) return;
    this.trackWorld.solidsArrived();
    this.facts.noteTrackChanged();
    this.queueFactFlush();
    this.rehover();
    const drag = this.tracks.refreshDragPreview(this.state.mode === "track");
    if (drag) this.update(drag);
    else this.refreshTrackPreview();
    this.replayShapesWaits();
    this.replayHandSwap();
  }

  private solidsArrived(): void {
    if (!this.solidsAwaited) return;
    this.solidsAwaited = false;
    this.rehover();
    this.replayShapesWaits();
  }

  private replayShapesWaits(): void {
    const gesture = this.gesture;
    if ((gesture?.kind === "move" || gesture?.kind === "paste") && this.hovering) {
      this.aimHeld(gesture);
    }
    const queued = this.queuedClick;
    if (queued && this.active && queued.item === this.active.id) this.replayQueued(queued);
    this.replayQueuedGroup();
  }

  private strandedBy(
    removed: Iterable<PlacedModel>,
    swapping: ReadonlySet<number>,
    laid: ReadonlyArray<LaidSupport> = NO_LAID_SUPPORTS,
    staged: ReadonlyArray<PlacedPiece> = NOTHING_STAGED.placed,
    standing: ReadonlyMap<number, SupportRider> = NO_STAGED_RIDERS,
    anchors: ReadonlyArray<number> = NO_ANCHORS,
  ): ModelStranding {
    const ids = this.searchIdsInto(removed, this.strandIds);
    for (const anchor of anchors) this.strandIds.add(anchor);
    for (const { owner } of laid) this.strandIds.add(owner);
    if (ids.size === 0) return NOT_STRANDED;
    const riders = this.stagedRiders(staged, standing);
    try {
      const overrides = new Map<number, boolean>();
      for (const [other, rider] of riders) {
        overrides.set(other, lowestOnTable(rider.placeable, rider.pose.yPlates));
      }
      for (const other of swapping) overrides.set(other, true);
      const stranding = this.search.strandedByRemoval(ids, overrides);
      switch (stranding.kind) {
        case "none":
          return NOT_STRANDED;
        case "stranded":
          return {
            kind: "stranded",
            rider: riders.get(stranding.placement) ?? this.riderOf(stranding.placement),
          };
        default: {
          const unhandled: never = stranding;
          throw new Error(`unhandled stranding ${String(unhandled)}`);
        }
      }
    } finally {
      for (const searchId of riders.keys()) {
        if (!standing.has(searchId)) this.search.remove(searchId);
      }
    }
  }

  private stagedRiders(
    staged: ReadonlyArray<PlacedPiece>,
    standing: ReadonlyMap<number, SupportRider>,
  ): ReadonlyMap<number, SupportRider> {
    if (staged.length === 0) return standing;
    const riders = new Map(standing);
    for (const { placeable, pose } of staged) {
      const searchId = this.pooledSearchId(this.stagedSearchIds, riders.size);
      const rider = { placeable, pose: latticePoseOf(pose), searchId };
      this.search.add(searchId, this.connectedOf(placeable), rider.pose, true);
      riders.set(searchId, rider);
    }
    return riders;
  }

  private pooledSearchId(pool: number[], index: number): number {
    const known = pool[index];
    if (known !== undefined) return known;
    const id = this.nextSearchId++;
    pool.push(id);
    return id;
  }

  private riderOf(searchId: number): SupportRider {
    const model = this.searchModel(searchId);
    return { placeable: model.placeable, pose: latticePoseOf(poseOf(model)), searchId };
  }

  private searchModel(placement: number): PlacedModel {
    const model = this.searchModels.get(placement);
    if (!model) throw new Error(`search placement ${placement} has no model`);
    return model;
  }

  private syncModelTrack(): boolean {
    if (!this.trackWorld.syncModelTrack()) return false;
    this.tracks.clearEnds();
    this.railsChanged();
    this.update(this.tracks.view());
    return true;
  }

  private syncModelTrackSoon(): boolean {
    let changed = false;
    this.settleOr("model track", () => {
      if (!this.modelTrackOwed) changed = this.trackWorld.syncModelTrack();
      else changed = true;
      if (!changed) return;
      this.modelTrackOwed = true;
      this.tracks.clearEnds();
      this.railsChanged();
      this.update(this.tracks.view());
      this.facts.noteTrackChanged();
      this.queueFactFlush();
      this.modelTrackOwed = false;
    });
    return changed && !this.modelTrackOwed;
  }

  private trackViewSoon(): Partial<ReturnType<ITrackEditSession["view"]>> {
    try {
      const view = this.tracks.view();
      return view;
    } catch (error) {
      if (!isLayoutPending(error)) throw error;
      this.settleOr("track view", () => this.update(this.tracks.view()));
      return {};
    }
  }

  private railsChanged(): void {
    const rails = this.trackWorld.playRails();
    this.forgetParallelTracks();
    this.railYard.setTrack(rails.track, rails.carriers, rails.layers);
    this.railsRevision++;
    this.refreshTrains();
  }

  loadReport(): WorldLoadReport {
    const { movedParts, unloadedParts } = this.state;
    return {
      moved: movedParts,
      unloaded:
        unloadedParts === null
          ? null
          : {
              counts: {
                placements: this.unresolved.length,
                trackPieces: this.unresolvedTrack.length,
                trains: this.unresolvedConsists.length,
              },
              reason: unloadedParts,
            },
    };
  }

  validate(stored: StoredContents): ReadonlyArray<Issue> {
    const restored = this.restore(stored, "checked", (ref, color) =>
      this.catalog.resolveRef(ref, color),
    );
    return restored.ok ? [] : restored.issues;
  }

  async reload(stored: StoredContents): Promise<ReadonlyArray<Issue>> {
    const kept = new Set(this.selection.members.map((member) => this.memberKey(member)));
    const pivot = this.selection.rememberedPivot;
    const issues = await this.loadContents(
      { ...stored, plans: withActivePlan(stored.plans, this.plans.activePlanId()) },
      "reloaded",
    );
    if (issues.length > 0 || kept.size === 0) return issues;
    const members = this.membersWithKeys(kept);
    this.select(members, members.length === kept.size ? pivot : null);
    return issues;
  }

  private memberKey(member: SelectionMember): string {
    switch (member.kind) {
      case "model":
        return modelKey(member.model);
      case "child":
        return childKey(member.model, member.node);
      case "track": {
        const record = this.trackWorld.records()[member.placement];
        return record ? pieceKey(record) : "";
      }
      case "train": {
        const index = this.consists.consists().indexOf(member.train);
        const record = this.consistRecords()[index];
        return record ? trainKey(record) : "";
      }
      case "vehicle": {
        const index = this.consists.consists().indexOf(member.train);
        const record = this.consistRecords()[index];
        return record ? vehicleKey(record, member.member) : "";
      }
      default: {
        const unhandled: never = member;
        throw new Error(`unhandled selection member ${String(unhandled)}`);
      }
    }
  }

  private membersWithKeys(keys: ReadonlySet<string>): SelectionMember[] {
    const members: SelectionMember[] = [];
    const children = keptChildren(keys);
    for (const model of this.placed.models()) {
      const key = modelKey(model);
      if (keys.has(key)) members.push({ kind: "model", model });
      for (const node of children.get(key) ?? []) members.push({ kind: "child", model, node });
    }
    this.trackWorld.records().forEach((record, placement) => {
      if (keys.has(pieceKey(record))) members.push({ kind: "track", placement });
    });
    const trains = this.consists.consists();
    this.consistRecords().forEach((record, index) => {
      const train = trains[index];
      if (!train) return;
      if (keys.has(trainKey(record))) members.push({ kind: "train", train });
      for (let member = 0; member <= (record.coupled?.length ?? 0); member++) {
        if (keys.has(vehicleKey(record, member))) members.push({ kind: "vehicle", train, member });
      }
    });
    return members;
  }

  async load(
    stored: StoredContents,
    worldName: string,
    leaveOpenWorld: () => Promise<void>,
  ): Promise<ReadonlyArray<Issue>> {
    const issues = await this.loadContents(stored, "opened", leaveOpenWorld);
    if (issues.length === 0) this.reportOpened(worldName);
    return issues;
  }

  private reportOpened(worldName: string): void {
    const offLattice = this.placed.models().flatMap(({ placeable, handle }) => {
      const [x, z] =
        handle.offGrid === null || handle.offGrid === undefined
          ? [handle.x, handle.z]
          : contentAt(handle.offGrid, handle.x, handle.z, handle.rot);
      const off = offLatticeText(placeable.label, x, z);
      return off === null ? [] : [off];
    });
    const leftOut = groupedLeftOut(this.leftOut);
    const omitted = this.leftOut
      .map((piece) => leftOutText({ ...piece, name: `${piece.name} from ${piece.layout}` }))
      .join("; ");
    const reason = layoutHeldReason(offLattice, omitted);
    if (reason !== null) {
      const opened = {
        file: worldName,
        item: null,
        report: null,
        studio: null,
        offLattice: NO_OFF_LATTICE_PARTS,
        restTie: null,
      } as const;
      const reported = leftOut.length === 0 ? opened : { ...opened, leftOut };
      this.update({ modelImport: { ...reported, status: "opened", reason } });
    } else if (this.state.modelImport?.status === "opened") {
      this.update({ modelImport: null });
    }
  }

  private copiedElsewhere(copied: Copied): Copied {
    const { builders, groups } = copied;
    if (builders || !groups) return copied;
    return {
      ...copied,
      models: copied.models.map((member) => {
        const owner = builderOf(member.pose.owner, member.pose.group, groups);
        return owner === null ? member : { ...member, pose: { ...member.pose, owner } };
      }),
      pieces: copied.pieces.map((piece) => {
        const owner = builderOf(piece.owner, piece.group, groups);
        return owner === null ? piece : { ...piece, owner };
      }),
      builders: this.roster.contributors(),
    };
  }

  private async loadContents(
    stored: StoredContents,
    opening: "opened" | "reloaded",
    leaveOpenWorld: () => Promise<void> = NOTHING_TO_LEAVE,
  ): Promise<ReadonlyArray<Issue>> {
    this.hoverStale = true;
    this.forgetPick();
    await this.loadStoredPlaceables(stored);
    await leaveOpenWorld();
    const restored = this.restore(stored, "kept", (ref, color) => this.readyTarget(ref, color));
    if (!restored.ok) return restored.issues;
    this.copied = this.copied && this.copiedElsewhere(this.copied);
    this.worldsLoaded += 1;
    this.replaceWorld(restored.value, opening);
    this.unresolved = restored.value.unresolved;
    this.unresolvedTrack = restored.value.unresolvedTrack;
    this.unresolvedConsists = restored.value.unresolvedConsists;
    this.plans.setUnloaded(this.unloadedPoints());
    this.setLeftOut(stored.document.leftOut ?? NO_LEFT_OUT);
    this.stationList = stored.stations.length === 0 ? NO_STATIONS : stored.stations;
    this.stationNextId = stored.stationNextId;
    this.stationRouteList =
      stored.stationRoutes.length === 0 ? NO_STATION_ROUTES : stored.stationRoutes;
    this.groupTable = stored.groups;
    this.paint.follow(this.groupTable.groups);
    if (this.paint.enabled) this.repaintBuilders();
    const noteIssues = this.annotations.load({
      notes: this.annotations.settled(stored.notes, this.world, this.unresolved),
      document: stored.document,
      world: this.world,
      unloaded: this.unresolved,
    });
    if (noteIssues.length > 0) return noteIssues;
    this.reportedPlans = stored.plans;
    if (opening === "reloaded") this.plans.reload(stored.plans);
    else this.plans.open(stored.plans);
    const allowThirdParty =
      stored.document.allowThirdParty === true ||
      (this.trackWorld.drawing()?.laidThirdParty() ?? 0) > 0;
    const movedParts = this.movedReason(stored);
    this.olderNumbers = movedParts !== null;
    this.update({
      selectionFilter: { ...this.state.selectionFilter, layer: null },
      allowThirdParty,
      thirdPartyRefusal: null,
      catalog: this.catalogWithThirdParty(allowThirdParty),
      movedParts,
      unloadedParts: this.unloadedReason(restored.value),
      unloaded: this.unloadedViews(),
    });
    for (const placeable of new Set(this.placed.models().map((model) => model.placeable))) {
      this.requestMeshes(placeable);
    }
    this.trackWorld.requestLaidMeshes();
    this.settleOr("roads", () => this.refreshRoads());
    this.syncModelTrack();
    this.railsChanged();
    this.restoreConsists(restored.value.consists);
    this.refreshTrains();
    this.facts.flush(this.factUpdates);
    const fullRebuild = new PlanDelta();
    writeFullRebuild(fullRebuild, this.placed.models(), this.trackWorld);
    this.plans.apply(fullRebuild);
    this.trackWorld.invalidateObstacles();
    this.layoutChanged();
    this.markVersionStale();
    this.update(this.tracks.view());
    return [];
  }

  private restore(
    { shards, consists, notes, document }: StoredContents,
    misfits: "checked" | "kept",
    resolve: ResolveItem,
  ): Decoded<RestoredWorld> {
    const world = new World();
    const { shards: resolvable, unresolved } = withoutUnresolved(shards, resolve);
    const handles = addShards(world, resolvable, resolve);
    if (!handles.ok) return handles;
    const unloaded = unresolved.map((record) => ({ ...record, ref: this.currentRef(record.ref) }));
    const noteIssues = this.annotations.check({
      notes: misfits === "kept" ? this.annotations.settled(notes, world, unloaded) : notes,
      document,
      world,
      unloaded,
    });
    if (noteIssues.length > 0) return { ok: false, issues: noteIssues };
    const records = worldTrack(shards);
    const refused =
      document.allowThirdParty || misfits === "kept"
        ? null
        : (this.trackWorld.drawing()?.unallowedThirdParty(records) ?? null);
    if (refused) return { ok: false, issues: [refused] };
    const drawing = this.trackWorld.drawing();
    const lays = (record: TrackRecordV2): boolean =>
      drawing !== null &&
      drawing.laysPiece(record.ref) &&
      drawing.laidPieces([{ ...record, index: 0 }]).ok;
    const unresolvedTrack = records
      .filter((record) => !lays(record))
      .map((record) => ({ ...record, ref: this.currentPieceRef(record.ref) }));
    const trackIssues = this.trackWorld.restore(laidOrder(records.filter(lays)));
    if (trackIssues.length > 0) return { ok: false, issues: trackIssues };
    const trains = this.restoredConsists(consists, resolve);
    return {
      ok: true,
      value: {
        world,
        handles: handles.value,
        consists: trains.poses,
        unresolved: unloaded,
        unresolvedTrack,
        unresolvedConsists: trains.unresolved,
      },
    };
  }

  private restoredConsists(
    consists: ReadonlyArray<ConsistRecordV1>,
    resolve: ResolveItem,
  ): RestoredConsists {
    const poses: ConsistPose[] = [];
    const unresolvedConsists: ConsistRecordV1[] = [];
    for (const record of consists) {
      const vehicles = [record, ...(record.coupled ?? [])];
      const known = vehicles.every(({ ref, color }) => resolve(ref, color));
      const piece = this.pieceRef(record.track, resolve);
      if (!known || !piece) {
        const current = this.currentConsist(record);
        const listedId = this.unloadedIds.get(record);
        if (listedId !== undefined) this.unloadedIds.set(current, listedId);
        unresolvedConsists.push(current);
        continue;
      }
      const target = this.trainVehicle(record);
      const coupled = (record.coupled ?? []).flatMap((vehicle) => {
        const resolved = this.trainVehicle(vehicle);
        return resolved ? [{ ...resolved, reversed: vehicle.reversed }] : [];
      });
      if (!target || coupled.length + 1 < vehicles.length) {
        unresolvedConsists.push(this.currentConsist(record));
        continue;
      }
      const pose: ConsistPose = {
        refId: target.refId,
        colorId: target.colorId,
        leadReversed: record.leadReversed === true,
        ...(record.name === undefined ? {} : { name: record.name }),
        anchor: {
          track: piece,
          route: record.route,
          reversed: record.reversed,
          offsetLdu: record.offsetLdu,
        },
        coupled,
      };
      if (consistPoseProblem(pose) === null) poses.push(pose);
      else unresolvedConsists.push(this.currentConsist(record));
    }
    return { poses, unresolved: unresolvedConsists };
  }

  private restoreConsists(consists: ReadonlyArray<ConsistPose>): ReadonlySet<PlacementHandle> {
    const restored = new Set<PlacementHandle>();
    for (const consist of consists) {
      const split = this.splitRefused(consist);
      for (const pose of split.poses) {
        const handle = this.consists.add(pose);
        this.consistRefs.set(handle, this.history.adoptConsist(handle));
        this.parkConsist(handle);
      }
      const handles = split.refused.map((model) =>
        this.world.add(
          model.refId,
          model.colorId,
          model.x,
          model.z,
          model.yPlates,
          model.rot,
          0,
          null,
        ),
      );
      this.placed.addAll(
        handles.flatMap((handle) => {
          const placeable = this.catalog.placeables()[handle.refId];
          return placeable ? [{ placement: this.history.adopt(handle), handle, placeable }] : [];
        }),
      );
      for (const handle of handles) {
        restored.add(handle);
        const placeable = this.catalog.placeables()[handle.refId];
        if (!placeable) continue;
        this.requestMeshes(placeable);
        this.requestFarModel(placeable);
      }
    }
    return restored;
  }

  private splitRefused(pose: ConsistPose): {
    readonly poses: ConsistPose[];
    readonly refused: RefusedPlacement[];
  } {
    const members = consistMembers(pose);
    const placeableOf = (refId: number) => this.catalog.placeables()[refId] ?? null;
    const runs = members.map(({ refId }) => {
      const placeable = placeableOf(refId);
      return placeable === null || this.catalog.playModel(placeable) !== null;
    });
    if (runs.every(Boolean)) return { poses: [pose], refused: [] };
    const train = { pose };
    const trainMembers = members.flatMap(({ refId, reversed }) => {
      const placeable = placeableOf(refId);
      if (!placeable) return [];
      const model = this.catalog.playModel(placeable) ?? this.catalog.standingModel(placeable);
      return model ? [{ model, reversed, train }] : [];
    });
    const saved =
      trainMembers.length === members.length
        ? this.railYard.savedMembers(pose, trainMembers)
        : null;
    if (saved === null || saved.length < members.length) return { poses: [pose], refused: [] };
    const poses: ConsistPose[] = [];
    const refused: RefusedPlacement[] = [];
    let from = 0;
    while (from < members.length) {
      const running = runs[from] === true;
      let to = from + 1;
      while (to < members.length && (runs[to] === true) === running) to++;
      if (running) {
        const anchor = from === 0 ? pose.anchor : (saved?.[from]?.front ?? pose.anchor);
        poses.push(consistOf(members.slice(from, to), anchor, from === 0 ? pose.name : undefined));
      } else {
        for (let member = from; member < to; member++) {
          const memberRef = members[member];
          const at = saved?.[member];
          if (!memberRef || !at) continue;
          refused.push({
            refId: memberRef.refId,
            colorId: memberRef.colorId,
            x: Math.round(at.x),
            z: Math.round(at.z),
            yPlates: at.yPlates,
            rot: quarterTurn(at.modelYaw),
          });
        }
      }
      from = to;
    }
    return { poses, refused };
  }

  async addArrived(worldName: string): Promise<ReadonlyArray<Issue>> {
    const resolve: ResolveItem = (ref, color) => this.readyTarget(ref, color);
    const resolves = ({ ref, color }: StoredItem) => resolve(ref, color) !== null;
    await this.loadStoredPlaceables({
      shards: worldShards(this.unresolved, []),
      consists: this.unresolvedConsists,
    });
    const placements = this.unresolved.filter(resolves);
    const consists = this.unresolvedConsists.filter((record) =>
      [record, ...(record.coupled ?? [])].every(resolves),
    );
    if (placements.length === 0 && consists.length === 0) {
      this.update(this.unloadedState());
      return [];
    }
    const shards = worldShards(placements, []);
    const trains = this.restoredConsists(consists, resolve);
    const handles = addShards(this.world, shards, resolve);
    if (!handles.ok) return handles.issues;
    const fresh = new Set<PlacementHandle>(handles.value);
    const report = this.placed.addAll(
      handles.value.flatMap((handle) => {
        const placeable = this.catalog.placeables()[handle.refId];
        return placeable ? [{ placement: this.history.adopt(handle), handle, placeable }] : [];
      }),
    );
    const added = this.placed.models().filter((model) => fresh.has(model.handle));
    for (const model of added) this.searchable(model);
    for (const placeable of new Set(added.map((model) => model.placeable))) {
      this.requestMeshes(placeable);
      this.requestFarModel(placeable);
      this.prepareRefill(placeable);
    }
    const placed = new Set(placements);
    const trainsIn = new Set(consists);
    this.unresolved = this.unresolved.filter((record) => !placed.has(record));
    this.annotations.unloadedArrived(this.unresolved);
    this.unresolvedConsists = [
      ...this.unresolvedConsists.filter((record) => !trainsIn.has(record)),
      ...trains.unresolved,
    ];
    this.plans.setUnloaded(this.unloadedPoints());
    this.settleOr("roads", () => this.refreshRoads());
    const carriedTrackChanged = this.syncModelTrack();
    this.railsChanged();
    const restored = this.restoreConsists(trains.poses);
    for (const model of this.placed.models()) {
      if (!restored.has(model.handle)) continue;
      added.push(model);
      this.searchable(model);
      this.prepareRefill(model.placeable);
    }
    this.refreshTrains();
    if (carriedTrackChanged) this.facts.noteTrackChanged();
    const delta = this.planDelta;
    delta.reset();
    this.appendModelView(delta, { added, removed: [], report });
    if (carriedTrackChanged) this.trackWorld.writeIssues(delta);
    this.plans.apply(delta);
    this.trackWorld.invalidateObstacles();
    this.layoutChanged();
    this.markVersionStale();
    this.update({
      placements: this.world.size,
      studs: this.placed.studTotals(),
      ...this.unloadedState(),
      ...this.tracks.view(),
    });
    this.reportOpened(worldName);
    return [];
  }

  private unloadedState(): Pick<EditorSnapshot, "unloadedParts" | "unloaded"> {
    return {
      unloadedParts: this.unloadedReason({
        unresolved: this.unresolved,
        unresolvedTrack: this.unresolvedTrack,
        unresolvedConsists: this.unresolvedConsists,
      }),
      unloaded: this.unloadedViews(),
    };
  }

  private currentRef(ref: string): string {
    return this.catalog.movedRef(ref) ?? ref;
  }

  private currentPieceRef(ref: string): string {
    return this.trackWorld.drawing()?.movedPieceId(ref) ?? ref;
  }

  private currentConsist(record: ConsistRecordV1): ConsistRecordV1 {
    const { track, coupled } = record;
    return {
      ...record,
      ref: this.currentRef(record.ref),
      track:
        track.on === "track"
          ? { ...track, ref: this.currentPieceRef(track.ref) }
          : { ...track, ref: this.currentRef(track.ref) },
      ...(coupled
        ? { coupled: coupled.map((vehicle) => ({ ...vehicle, ref: this.currentRef(vehicle.ref) })) }
        : {}),
    };
  }

  private unloadedReason({
    unresolved,
    unresolvedTrack,
    unresolvedConsists,
  }: Pick<RestoredWorld, "unresolved" | "unresolvedTrack" | "unresolvedConsists">): Reason | null {
    const records = unresolved.length + unresolvedTrack.length + unresolvedConsists.length;
    if (records === 0) return null;
    const subjects = [
      ...unresolved.flatMap(({ ref, color }) => [
        partSubject(ref, this.unloadedPartName(ref)),
        colourSubject(color, this.colorName(color)),
      ]),
      ...unresolvedTrack.map(({ ref }, i): Subject => ({
        kind: SUBJECT.trackPiece,
        id: `track ${i}`,
        name: partNumber(ref),
      })),
      ...unresolvedConsists.map((record, i): Subject => ({
        kind: SUBJECT.train,
        id: `train ${i}`,
        name: this.unloadedTrain(record),
      })),
    ];
    return { ...reasonFor(REASON.partsUnloaded, subjects), count: records };
  }

  private unloadedId(kind: string, record: object): string {
    const known = this.unloadedIds.get(record);
    if (known !== undefined) return known;
    const count = this.unloadedCounts.get(kind) ?? 0;
    this.unloadedCounts.set(kind, count + 1);
    const id = `${kind} ${count}`;
    this.unloadedIds.set(record, id);
    return id;
  }

  private unloadedViews(): ReadonlyArray<UnloadedView> {
    const placed = this.unresolved.map((record): UnloadedView => {
      const what = this.unloadedWhat(record);
      return {
        id: this.unloadedId("placement", record),
        what,
        label: `${what} at stud ${studText(record.x)}, ${studText(record.z)}`,
        at: {
          x: record.x,
          y: record.yPlates * PLATE_LDU,
          z: record.z,
          layer: record.layer ?? BASE_LAYER_ID,
        },
      };
    });
    const laid = this.unresolvedTrack.map((record): UnloadedView => {
      const { x, z } = trackRecordSpot(record);
      const what = `track piece ${this.unloadedPieceName(record)}`;
      return {
        id: this.unloadedId("track", record),
        what,
        label: `${what} at stud ${studText(x)}, ${studText(z)}`,
        at: { x, y: record.yPlates * PLATE_LDU, z, layer: record.layer ?? BASE_LAYER_ID },
      };
    });
    const trains = this.unresolvedConsists.map((record): UnloadedView => {
      const what = `train ${this.unloadedTrain(record)}`;
      return { id: this.unloadedId("train", record), what, label: what, at: null };
    });
    return [...placed, ...laid, ...trains];
  }

  removeUnloaded(id: string): void {
    if (this.state.readOnly) return;
    const named = (record: object): boolean => this.unloadedIds.get(record) === id;
    const removedPlacement = this.unresolved.find(named);
    const removedTrack = this.unresolvedTrack.find(named);
    const removedTrain = this.unresolvedConsists.find(named);
    if (!removedPlacement && !removedTrack && !removedTrain) return;
    const removedTrackRecords = removedTrack ? this.trackRecords() : [];
    this.unresolved = this.unresolved.filter((record) => record !== removedPlacement);
    this.unresolvedTrack = this.unresolvedTrack.filter((record) => record !== removedTrack);
    this.unresolvedConsists = this.unresolvedConsists.filter((record) => record !== removedTrain);
    this.partsRevision++;
    this.update({
      unloadedParts: this.unloadedReason({
        unresolved: this.unresolved,
        unresolvedTrack: this.unresolvedTrack,
        unresolvedConsists: this.unresolvedConsists,
      }),
      unloaded: this.unloadedViews(),
    });
    this.plans.setUnloaded(this.unloadedPoints());
    if (removedPlacement && this.annotations.unloadedRemoved(removedPlacement, this.unresolved)) {
      this.session.notesEdited();
    }
    this.session.unloadedRemoved(removedPlacement ? [removedPlacement] : [], removedTrackRecords);
  }

  private unloadedTrain(record: ConsistRecordV1): string {
    const vehicle = [record, ...(record.coupled ?? [])].find(
      ({ ref, color }) => !this.readyTarget(ref, color),
    );
    return vehicle
      ? this.unloadedWhat(vehicle)
      : `${partNumber(record.ref)} on ${partNumber(record.track.ref)}`;
  }

  private colorName(code: number): string {
    const color = this.bundleColors?.find((entry) => entry.code === code);
    return color ? colorDisplayName(color.name) : `colour ${code}`;
  }

  private movedReason({ shards, consists }: StoredContents): Reason | null {
    const moved = new Map<string, string>();
    const track = this.trackWorld.drawing();
    const noteCatalogRef = (ref: string): void => {
      const to = this.catalog.movedRef(ref);
      if (to !== null) moved.set(ref, to);
    };
    const noteTrackRef = (ref: string): void => {
      const to = track?.movedPieceId(ref) ?? null;
      if (to !== null) moved.set(ref, to);
    };
    for (const shard of shards) {
      for (const { ref } of shard.placements) noteCatalogRef(ref);
      for (const { ref } of shard.track) noteTrackRef(ref);
    }
    for (const consist of consists) {
      for (const { ref } of [consist, ...(consist.coupled ?? [])]) noteCatalogRef(ref);
      if (consist.track.on === "track") noteTrackRef(consist.track.ref);
      else noteCatalogRef(consist.track.ref);
    }
    if (moved.size === 0) return null;
    const subjects = [...moved]
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .flatMap(([from, to]) => [
        oldPartSubject(from, partNumber(from)),
        partSubject(to, partNumber(to)),
      ]);
    return { ...reasonFor(REASON.partsMoved, subjects), count: moved.size };
  }

  openedWithOlderNumbers(): boolean {
    return this.olderNumbers;
  }

  private trainVehicle({
    ref,
    color,
  }: StoredItem): { readonly refId: number; readonly colorId: number } | null {
    const target = this.catalog.resolveRef(ref, color);
    const placeable = target && this.catalog.placeables()[target.refId];
    return placeable && !this.catalog.playModel(placeable) && !this.catalog.standingModel(placeable)
      ? null
      : target;
  }

  private keepModelTablesOfWorld(): void {
    const ids = new Set(this.placed.models().map((model) => model.placeable.id));
    if (this.active) ids.add(this.active.id);
    this.modelTables.prebuilt.keepOnly(ids);
    this.trackWorld.keepStagedTracksOf(ids);
  }

  onWorldClosed(listener: () => void): void {
    this.worldClosedListeners.push(listener);
  }

  private keepsToolOnReload(): boolean {
    const { mode } = this.state;
    return mode === "measure" || mode === "table" || noteToolOf(mode) !== null;
  }

  private replaceWorld({ world, handles }: RestoredWorld, opening: "opened" | "reloaded"): void {
    this.forgetReplacements();
    this.tracks.setPiering(false);
    this.cancelGestureNow();
    this.notes.resetWorld();
    for (const listener of this.worldClosedListeners) listener();
    if (this.state.mode === "track") {
      if (this.tracks.holding()) this.chooseItem(this.activeTrackTool());
    } else if (opening !== "reloaded" || !this.keepsToolOnReload()) {
      this.chooseItem(null);
    }
    this.showFrameRefusal(null);
    this.select([]);
    this.cancelFill();
    this.clearRulers();
    this.placed.clear();
    this.insideViewRequest++;
    if (this.state.insideView !== "off") this.update({ insideView: "off" });
    this.railYard.clear();
    this.carriedKey = null;
    this.consistRefs.clear();
    this.trackWorld.adoptRestored();
    this.trackWorld.drawing()?.setTallestTrain(this.tallestTrains.current());
    this.search.clear();
    this.laidSets.clear();
    this.freeLaidOwners.length = 0;
    this.nextLaidOwner = HIGHEST_LAID_OWNER;
    this.syncedLaidSets = null;
    this.syncedLaidRevision = UNSYNCED_LAID_REVISION;
    this.searchIds.clear();
    this.searchModels.clear();
    this.placedViews.clear();
    this.blockerModels.clear();
    this.tracks.resetWorld();
    this.world = world;
    this.consists = new ConsistLayout();
    this.history = new EditHistory(world, this.consists, this.annotations, this.layerLocks);
    this.stepTitles = new Map();
    const placeables = this.catalog.placeables();
    for (const refId of new Set(handles.map((handle) => handle.refId))) {
      const placeable = placeables[refId];
      if (placeable) this.requestFarModel(placeable);
    }
    this.placed.addAll(
      handles.flatMap((handle) => {
        const placeable = this.catalog.placeables()[handle.refId];
        return placeable ? [{ placement: this.history.adopt(handle), handle, placeable }] : [];
      }),
    );
    this.queuedEdits.length = 0;
    this.noteQueuedEdits();
    this.deferredWork.clear();
    this.trackJoinSoundBefore = null;
    this.queuedClick = null;
    this.layoutLink.resetJournal();
    for (const model of this.placed.models()) this.searchable(model);
    this.facts.noteWorld(this.placed.models());
    this.keepModelTablesOfWorld();
    this.bridgedPieces.clear();
    this.syncedSeatPieces = null;
    this.forgetLayout();
    this.update({
      placements: world.size,
      history: this.historyView(),
      studs: this.placed.studTotals(),
      catalogError: null,
      lastFill: null,
    });
    this.settleOr("opened world", this.finishOpenedWorld);
  }

  private readonly finishOpenedWorld = (): void => {
    this.syncLaidTrack();
    this.syncTrackBridges();
    if (this.trackWorld.drawing() !== null && this.state.mode === "track") {
      this.trackWorld.setObstacles();
    }
    this.trackWorld.setRoads([]);
    this.update({ ...this.tracks.view() }, null);
    this.repaintTrackPreview();
  };

  get worldNameMaxLength(): number {
    return this.session.worldNameMaxLength;
  }

  get versionsLimit(): number {
    return this.session.versionsLimit;
  }

  get versions(): ReadonlyArray<WorldVersionEntry> {
    return this.session.versions;
  }

  get comparison(): VersionComparison | null {
    return this.shownComparison;
  }

  worldNameIssue(name: string): string | null {
    return this.session.worldNameIssue(name);
  }

  newWorld(name: string): Promise<boolean> {
    return this.session.newWorld(name);
  }

  openWorld(id: string): Promise<boolean> {
    return this.session.openWorld(id);
  }

  versionCount(id: string): Promise<number | null> {
    return this.session.versionCount(id);
  }

  deleteWorld(id: string): Promise<boolean> {
    return this.session.deleteWorld(id);
  }

  worldRenameIssue(id: string, name: string): string | null {
    return this.session.worldRenameIssue(id, name);
  }

  renameWorld(id: string, name: string): Promise<boolean> {
    return this.session.renameWorld(id, name);
  }

  worldPicture(id: string): Promise<string | null> {
    return this.session.worldPicture(id);
  }

  watchWorldPictures(listener: (id: string) => void): () => void {
    return this.session.watchWorldPictures(listener);
  }

  retrySave(): Promise<void> {
    return this.session.retrySave();
  }

  takeEditing(): Promise<boolean> {
    return this.session.takeEditing();
  }

  giveBackEditing(): void {
    this.session.giveBackEditing();
  }

  holdPointer(pressed: boolean): void {
    this.pointerPressed = pressed;
  }

  async settleGesture(): Promise<boolean> {
    const deadline = performance.now() + GESTURE_SETTLE_LIMIT_MS;
    while (this.editPending()) {
      if (performance.now() > deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, GESTURE_SETTLE_POLL_MS));
    }
    return true;
  }

  private editPending(): boolean {
    return (
      this.gesture !== null ||
      this.pointerPressed ||
      this.railDragging ||
      this.tracks.dragging() ||
      this.tracks.piering() ||
      this.clickQueued()
    );
  }

  saveAgainIfFailed(): Promise<void> {
    return this.session.saveAgainIfFailed();
  }

  keepStoredWorld(): Promise<void> {
    return this.session.keepStoredWorld();
  }

  discardUnsavedEdits(): Promise<boolean> {
    return this.session.discardUnsavedEdits();
  }

  exportWorld(): Promise<ReportedWorldExport> {
    return this.session.exportWorld();
  }

  ldrawExported(outcome: LdrawExportOutcome): void {
    this.session.ldrawExported(outcome);
  }

  async exportLdraw(): Promise<ExportedWorld> {
    try {
      const { worldName, exported } = await this.writeLdrawLayout();
      this.session.ldrawExported({ fileName: exported.fileName, failure: null, worldName });
      return exported;
    } catch (error) {
      this.session.ldrawExported({ fileName: "", failure: errorText(error) });
      throw error;
    }
  }

  private async writeLdrawLayout(): Promise<{
    readonly worldName: string;
    readonly exported: ExportedWorld;
  }> {
    const capture = () => ({
      source: snapshotLayoutLdrawSource({
        models: this.placed.models(),
        track: this.trackWorld.laidPoses(),
        layers: this.layers.table(),
        trains: this.consists.consists().length,
        unloaded: this.unresolved.length + this.unresolvedTrack.length,
      }),
      stem: exportFileStem(this.exportName()),
    });
    let captured = capture();
    const [header, catalog] = await Promise.all([
      this.session.ldrawExportHeader(() => {
        captured = capture();
      }),
      this.catalog.ldrawCatalog(),
    ]);
    const { source, stem } = captured;
    const input = await layoutLdrawInput(
      header,
      source,
      catalog,
      this.catalog.parts(),
      this.catalog.colors(),
      stem,
    );
    const text = await this.catalog.writeLayout(input);
    return {
      worldName: header.worldName,
      exported: { fileName: `${stem}.mpd`, bytes: new TextEncoder().encode(text) },
    };
  }

  importWorld(bytes: Uint8Array, fileName?: string): Promise<boolean> {
    return this.session.importWorld(bytes, fileName);
  }

  retryWorldImport(): Promise<boolean> {
    return this.session.retryWorldImport();
  }

  exportPlan(planId: string): Promise<ExportedWorld | null> {
    return this.session.exportPlan(planId);
  }

  openPlan(file: ModelFileInput): Promise<boolean> {
    return this.session.openPlan(file);
  }

  addToWorld(file: ModelFileInput): Promise<boolean> {
    return this.session.addToWorld(file);
  }

  saveKit(name: string, library: KitLibrary): Promise<ExportedWorld | null> {
    return this.session.saveKit(name, library);
  }

  placeKit(id: string): Promise<boolean> {
    const kit = this.session.view().kits.find((entry) => entry.id === id);
    const pick = this.beginPick(kit?.name ?? id);
    return this.duringPick(
      pick,
      () => this.session.placeKit(id),
      (placed) => !placed,
    );
  }

  addKitFiles(files: ReadonlyArray<ChosenFile>): Promise<boolean> {
    return this.session.addKitFiles(files);
  }

  exportKit(id: string): Promise<ExportedWorld | null> {
    return this.session.exportKit(id);
  }

  removeKit(id: string): Promise<boolean> {
    return this.session.removeKit(id);
  }

  saveVersion(name: string): Promise<boolean> {
    return this.session.saveVersion(name);
  }

  openVersion(version: number): Promise<boolean> {
    return this.session.openVersion(version);
  }

  compareWithVersion(version: number | null): Promise<boolean> {
    return this.session.compareWithVersion(version);
  }

  removeVersion(version: number): Promise<boolean> {
    return this.session.removeVersion(version);
  }

  trackRoutes(): ReadonlyArray<TrackRouteView> {
    return this.trackWorld.routes();
  }

  async rollingDiagnostics(item: string): Promise<RollingDiagnosticsPanel | null> {
    const view = await this.catalog.rollingDiagnostics(item);
    return view === null ? null : rollingDiagnosticsPanel(view);
  }

  dump(): EditorDump {
    return {
      refs: this.catalog.itemIds(),
      chunkCounts: this.world
        .chunks()
        .filter((chunk) => chunk.liveCount > 0)
        .map(
          (chunk) =>
            [chunk.originX / CHUNK_LDU, chunk.originZ / CHUNK_LDU, chunk.liveCount] as const,
        )
        .toSorted((a, b) => a[0] - b[0] || a[1] - b[1]),
      laidTrack: this.trackWorld.records(),
      trackEnds: this.trackWorld.openEnds(),
      frameShifts: this.loadedPlaceables().map(fileShift),
      away: this.placed.awayCounts(),
      covers: this.loadedPlaceables().map((p) => ({
        id: p.id,
        studsDrawnPerPlacement: p.studs.count,
        studsPending: p.studsPending,
        studsCulledAtBake: p.bakedCoveredStuds,
        footprintCells: p.cells.footprintCells,
        flatCells: p.cells.flatCells,
        heightPlates: p.cells.heightPlates,
      })),
      bakes: this.loadedPlaceables().flatMap((placeable) => {
        const { lattice, cells } = this.catalog.baked(placeable) ?? { lattice: null, cells: null };
        return lattice && cells
          ? [
              {
                id: placeable.id,
                lattice,
                cells: cellsView(cells),
              },
            ]
          : [];
      }),
      placements: dumpPlacements(this.world),
      groups: this.groupTable.groups,
      roadPlacements: this.liveRoads.models.map((model, id) => ({
        id,
        item: model.placeable.id,
        x: model.handle.x,
        z: model.handle.z,
        yPlates: model.handle.yPlates,
        rot: model.handle.rot,
      })),
      roads: this.liveRoads.reportByRank(),
      crossings: this.trackWorld.crossings().map(({ crossing, trackPlacements, ramps }) => ({
        tracks: trackPlacements,
        roads: crossing.roads.map((id) => this.liveRoads.rankOf(id)),
        roadwayCells: crossing.roadwayCells,
        ramps: ramps.map(({ part, x, y, z, rot, studMates }) => ({
          part,
          x,
          y,
          z,
          rot,
          studMates,
        })),
      })),
      studs: this.placed.studTotals(),
      rampPreviewParts: this.rampPreviewParts,
      studChecks: this.studChecks.size,
    };
  }
}
