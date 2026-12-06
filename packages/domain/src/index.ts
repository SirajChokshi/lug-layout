export {
  NO_STUD,
  NO_TOP,
  PLACEMENT_CELL_INTS,
  PLACEMENT_JOINED,
  PLACEMENT_MISMATCHED,
  RoadNetwork,
  closesRoadEdge,
  placedCells,
  roadwayCells,
  type RoadCellStatus,
  type RoadEdgeSegment,
  type RoadFitSource,
  type RoadJoinReport,
  type RoadPlacement,
  type RoadSide,
  type RoadSurface,
} from "./road-joins.ts";
export { RoadFit } from "./road-fit.ts";
export {
  NAMED_PARTNERS,
  NOTHING_BESIDE,
  RoadMeeting,
  UNNAMED_PARTNER,
  type RoadSurroundings,
} from "./road-meeting.ts";
export {
  NO_LABELS,
  SLOT_LIVE,
  World,
  groupAt,
  isLayerId,
  isPlacementName,
  ownerAt,
  type ChunkView,
  type PlacementHandle,
  type PlacementLabels,
} from "./world.ts";
export {
  EditHistory,
  NO_TRACK_CHANGE,
  labelsOf,
  layOnLayer,
  type AppliedChange,
  type AppliedConsistChange,
  type AppliedEdit,
  type AppliedGroupChange,
  type ConsistRef,
  type EditKind,
  type EditSummary,
  type EventChange,
  type HistoryStep,
  type LayerLocks,
  type PlanChange,
  type PlacementFollower,
  type PlacementPose,
  type PlacementRef,
  type PlacementRequest,
  type PoseChange,
  type PlacementTags,
  type TaggedPose,
  type TrackChange,
  type TrackPieceAt,
} from "./edit-history.ts";
export {
  attachedEnds,
  followPlacements,
  modelEnd,
  namesPlacement,
  noteAt,
  rulerEndPoint,
  rulerSpan,
  sameRulerEnd,
  withNote,
  withReplacedNote,
  withoutNote,
  type NoteBody,
  type NoteChange,
  type NoteEntry,
  type NotePoint,
  type NoteSpan,
  type NoteState,
  type PlacementMove,
} from "./notes/note-state.ts";
export { SavedNoteShards, type NoteShardChange } from "./notes/saved-note-shards.ts";
export {
  NO_SNAP_MODEL,
  snapRulerEnd,
  type RulerSnap,
  type RulerSnapKind,
  type SnapModel,
} from "./notes/ruler-snap.ts";
export { studRect, zoneContains, type ZoneOutline } from "./notes/zone-outline.ts";
export {
  DEFAULT_NOTES_LAYER_NAME,
  LayerTable,
  type CreatedLayer,
  type LayerAction,
  type LayerChange,
  type LayerPatch,
} from "./layers/layer-table.ts";
export {
  GroupTable,
  groupingChange,
  relabellingChange,
  ungroupingChange,
  type GroupAction,
  type GroupLabels,
  type GroupMembers,
  type GroupRetag,
  type GroupTableChange,
  type GroupTagged,
} from "./groups/group-table.ts";
export {
  ConsistHandle,
  ConsistLayout,
  consistPoseProblem,
  sameCarrier,
  type CarriedPieceRef,
  type CarrierPose,
  type ConsistAnchor,
  type ConsistPose,
  type LaidPieceRef,
  type TrackPieceRef,
} from "./rail/consist-layout.ts";
export {
  RAIL_SPOT_FLOATS,
  RailNetwork,
  RailRun,
  SPOT_DISTANCE,
  SPOT_EDGE,
  SPOT_OFFSET,
} from "./rail/rail-network.ts";
export { runningGearSpanProblem, type RunningGearSpan } from "./running-gear-span.ts";
export {
  pointOnSegment,
  placeSegments,
  reversedSegments,
  segmentsEnd,
  wrapAngle,
  type PlacedSegment,
  type PlanPose,
  type SimPathSegment,
} from "./rail/route-geometry.ts";
export {
  backwardEdge,
  buildSimTrack,
  forwardEdge,
  LEVEL_TRACK,
  trackLift,
  trackPoint,
  type BuiltSimTrack,
  type SimRoute,
  type SimTrack,
  type SimTrackInput,
  type TrackLift,
} from "./rail/sim-track.ts";
export { placementLift, rampShear, type RampShear } from "./track/ramp-lift.ts";
export { simTrackFromGraph, type TrackGraphTopology } from "./rail/graph-track.ts";
export {
  GEOMETRY_FIELDS,
  PIVOT_POINT_FLOATS,
  RunningGearPoser,
  VEHICLE_LIFT_START,
  VEHICLE_POSE_FLOATS,
  packGeometry,
  packSpecOnlyGeometry,
  rigidLift,
  rigidPitch,
  writeRigidFrame,
  type CouplerGeometry,
  type CouplerMount,
  type GuideGeometry,
  type PathSampler,
  type VehicleGeometry,
} from "./rail/running-gear.ts";
export { pierCourses, type CourseStacks } from "./track/pier-courses.ts";
export { sidesClosed, type SixteenthBox } from "./closed-sides.ts";
export { rampRises, reachablePlates, runHeights, type RunHeights } from "./track/ramp-heights.ts";
export {
  INT8_MAX,
  TrackLayout,
  type TrackEndRef,
  type TrackPieceSpec,
  type TrackRoute,
} from "./track/track-layout.ts";
export {
  NO_EDGE,
  NO_END,
  NO_SWITCH,
  TrackGraph,
  type CoincidentEndsIssue,
  type TrackGraphIssue,
} from "./track/track-graph.ts";
export { trackRuns } from "./track/track-runs.ts";
export {
  endYPlatesOf,
  pieceEnds,
  type PieceEnds,
  type PiecePlacement,
} from "./track/piece-ends.ts";
export { TrackPaths } from "./track/track-paths.ts";
export {
  prepareInsertions,
  straightThrough,
  trackInsertions,
  type InsertionEnds,
  type StraightThrough,
  type TrackInsertion,
} from "./track/track-insertion.ts";
export {
  arranged,
  arrangementSpan,
  pieceArrangement,
  type ArrangedPiece,
  type ArrangementSpan,
  type TrackArrangement,
} from "./track/track-arrangement.ts";
export {
  crossingOf,
  crossoverBlueprint,
  doubleOvalBlueprint,
  ovalBlueprint,
  passingSidingBlueprint,
  reversingLoopBlueprint,
  turnoutOf,
  type Crossing,
  type RouteEnds,
  type Turnout,
} from "./track/track-blueprints.ts";
export {
  NO_REVERSING_SECTIONS,
  ReversingSectionFinder,
  ReversingSections,
  type ReversingTopology,
} from "./track/reversing-sections.ts";
export { SidingEndFinder, type SidingTopology } from "./track/siding-ends.ts";
export {
  NEAR_MISS_RADIUS_LDU,
  WORLD_TRACK_FRAME,
  endGaps,
  trackEndsJoin,
  type EndGap,
  type TrackEnd,
  type TrackFrame,
} from "./track/end-gaps.ts";
export {
  floorRects,
  isMarker,
  mmRectFromWorld,
  mmRectInWorld,
  rectContains,
  rectsOverlap,
  regionAround,
  regionAroundEach,
  regionOriginX,
  regionOriginZ,
  roomOriginCentredOn,
  roomRect,
  studsInside,
  type EndMark,
  type LduRect,
  type IsolatedLoop,
  type MarkedEnd,
  type MmRect,
  type PlanAisle,
  type PlanArea,
  type PlanFootprint,
  type PlanObstacle,
  type PlanRegion,
  type PlanState,
  type PlanTable,
  type PlanVenue,
  type PieceBox,
  type StudRect,
  type TablePair,
  type TableType,
  type VenueItems,
  type VenueList,
} from "./plan/plan-region.ts";
export {
  joinedTables,
  tableJoints,
  topOfEachTable,
  withTablesJoined,
  withoutTable,
  type TableJoint,
} from "./plan/table-tops.ts";
export {
  EndMarks,
  MARK_CONTINUES,
  MARK_DEAD_END,
  NO_MARK,
  markedEnds,
  withEndMarked,
  type TrackEndPoint,
} from "./plan/marked-ends.ts";
export { REACH_ARC_STEP_LDU, reachBands, type ReachBands } from "./plan/plan-reach-band.ts";
export {
  LoopMarks,
  NO_LOOP,
  isolatedLoops,
  loopKey,
  withLoopIsolated,
  type ReversingLoop,
} from "./plan/isolated-loops.ts";
export {
  freeTableName,
  lowestFreeTableNumber,
  placedTableCounts,
  retypedRegion,
  tableName,
  tableNeeds,
  tableTypeRect,
  tableTypeSize,
  turnedTable,
  withTypeKept,
  type TableNeeds,
  type TableTurn,
  type TableTypeNeed,
  type UntypedTableNeed,
} from "./plan/table-library.ts";
export {
  BOX_MAX_X,
  BOX_MAX_Y,
  BOX_MAX_Z,
  BOX_MIN_X,
  BOX_MIN_Y,
  BOX_MIN_Z,
  BOX_STRIDE,
  bomMappingIssues,
  boundsMeetSeam,
  checkPlan,
  CoverageScratch,
  coverageContext,
  placementInRegion,
  placementInside,
  heldPlanFacts,
  placementIssueCount,
  placementIssues,
  placementKeyText,
  regionContext,
  regionOf,
  trackCrossesSeam,
  trackOffTables,
  uncheckedPlan,
  uncoveredPieces,
  UNDECIDED,
  type CoverageContext,
  type IssueSeverity,
  type PlacementKey,
  type PlanCheck,
  type PlanIssue,
  type PlanPlacement,
  type CarriedTrack,
  type HeldPlanFacts,
  type ConnectionCheck,
  type PlateClearance,
  type PlanRegionContext,
  type PlanRuleId,
  type TableTop,
} from "./plan/plan-rules.ts";
export {
  BOX_PLAN_UNREADABLE,
  BOX_READ,
  BOX_Y_UNREADABLE,
  LABEL_AT,
  LABEL_NAMED,
  LABEL_NUMBERED,
  MODEL_SEGMENT,
  NO_ROW,
  PlanRows,
  RowList,
  TRACK_SEGMENT,
  placementLabel,
} from "./plan/plan-rows.ts";
export { PlanDelta, WRITE_ADD, WRITE_UPDATE } from "./plan/plan-delta.ts";
export { pointInRoom, unloadedIssue, type UnloadedPoint } from "./plan/unloaded-placements.ts";
export { PlanEvaluation, type MarkedEndCounts, type PlateHeights } from "./plan/plan-evaluation.ts";
export { RECT_FLOATS, type PlanShape } from "./plan/plan-shape.ts";
export { ALONG_X, ALONG_Z } from "./plan/plan-table-edges.ts";
export {
  MEETING_AXIS,
  MEETING_FLOATS,
  MEETING_FROM,
  MEETING_JOINED,
  MEETING_LINE,
  MEETING_TO,
  NO_MEETINGS,
  meetingStretches,
  sameMeetings,
  type SeamTally,
} from "./plan/seam-meetings.ts";
export {
  FACT_CONNECTIONS,
  FACT_CUSTOM_PARTS,
  FACT_FLAGS,
  FACT_OVERLAP_SEGMENT,
  FACT_OVERLAP_SOURCE,
  FACT_ROAD_JOINED,
  FACT_ROAD_MISMATCHED,
  FACT_STRIDE,
  FACT_UNMAPPED_BRICKLINK,
  FACT_UNMAPPED_REBRICKABLE,
  FLAG_UNMEASURED,
  NO_OVERLAP_PARTNER,
  clearFacts,
  emptyFacts,
  type PlacementFacts,
} from "./plan/plan-facts.ts";
export { disksCover, type ReachContext } from "./plan/plan-reach.ts";
export {
  TRACK_OPEN_END,
  TRACK_UNIDENTIFIED,
  TRACK_LAID_UNVERIFIED,
  TRACK_REVERSING,
  TRACK_SIDING_END,
  TRACK_UNJOINED_ENDS,
  TRACK_UNVERIFIED,
  TrackIssueRows,
  planPointText,
} from "./plan/track-issue-rows.ts";
export {
  drawingKit,
  MAX_TURN_CURVES,
  type DrawingKit,
  type DrawingKitResult,
  type TurnSign,
} from "./track/drawing-kit.ts";
export {
  advance,
  connectorPose,
  continuingExit,
  continuingMove,
  freePlacement,
  layMoves,
  seatsOnStuds,
  trackMove,
  type PlacedPiece,
  type TrackMove,
  type TrackPieceDef,
} from "./track/track-pose.ts";
export {
  prepareTurnSequences,
  runMoves,
  type TrackRun,
  type TrackSegment,
} from "./track/track-solver.ts";
export {
  CLOSURE_BUDGET,
  SYNCHRONOUS_CLEAR_CLOSURE,
  beginClosure,
  type ClearClosureJob,
  type ClosureJob,
  type ResumableClearClosure,
  solveClosure,
  UNLIMITED_BUDGET,
  type ClosureResult,
  type SearchBudget,
} from "./track/closure.ts";
export {
  clearClosure,
  shortClearClosure,
  type ClearClosureResult,
  type ClosureSite,
  type SupportSite,
} from "./track/clear-closure.ts";
export { KernelClearClosure } from "./track/kernel-clear-closure.ts";
export { KitOutlines, type MoveFrame } from "./track/kit-outlines.ts";
export {
  PROJECTED_ARC,
  PROJECTED_DISTANCE,
  PROJECTED_TANGENT,
  PROJECTION_FLOATS,
  PROJECTION_QUERY_FLOATS,
  QUERY_FROM_ARC,
  QUERY_TANGENT_HALF_SPAN,
  QUERY_TO_ARC,
  QUERY_X,
  QUERY_Z,
  StrokePath,
} from "./track/stroke-path.ts";
export {
  StrokeRouter,
  type FollowedRun,
  type StrokeGoal,
  type StrokeJoin,
  type StrokeSite,
  type StudlessScan,
} from "./track/stroke-router.ts";
export {
  NO_OBSTACLE,
  OUTLINE_BOX_FLOATS,
  ObstacleSkips,
  RUN_CROSSING,
  TrackClearance,
  footprintOutline,
  boxesOverlap,
  outlineBox,
  outlineContains,
  outlinesOverlap,
  placedOutline,
  placedOutlineInto,
  poseLdu,
  rotateOutline,
  rotateOutlineInto,
  rotateOutlineOffsetInto,
  studlessTopBlocker,
  studlessTopOf,
  type PlacementFrame,
  type TrackOutlineSource,
} from "./track/track-clearance.ts";
export {
  FOOTPRINT_FLOATS,
  HEADING_FOOTPRINT_FLOATS,
  convexHull,
  headingFootprints,
  planHull,
  verticalRange,
} from "./track/heading-footprints.ts";
export { cellChunkKey } from "./cell-chunk-key.ts";
export {
  DirtyShards,
  addShards,
  shardPoses,
  withoutUnresolved,
  worldPlacements,
  type PlacementTarget,
  type ResolvableShards,
  type ShardChange,
} from "./world-shards.ts";
export {
  BomCounter,
  byPartThenColor,
  PartTally,
  type BomLine,
  type PartSink,
} from "./bom/bom-counter.ts";
export { ChunkQueryCache } from "./chunk-query-cache.ts";
export {
  countPlacements,
  PlacedCounts,
  regionHolds,
  type PlacementContents,
  type PlacementRegion,
} from "./bom/count-placements.ts";
export {
  INHERITED_COLOR,
  catalogOf,
  resolveLines,
  toCatalog,
  type CatalogBom,
  type StickerFold,
  type CatalogLine,
  type CatalogSystem,
  type ColorCrosswalkEntry,
  type Crosswalk,
  type MissingMapping,
  type PartComponent,
  type PartCrosswalkEntry,
  type ResolvedLine,
  type ThirdPartyLine,
  type UnmappedLine,
} from "./bom/catalog-ids.ts";
export {
  realElementsOf,
  type CheckedElement,
  type MappedElement,
  type RealElements,
  type RealElementsLevel,
  type UnverifiableElement,
  type UnverifiableReason,
} from "./bom/real-elements.ts";
export {
  brickLinkWantedListXml,
  plainBomCsv,
  rebrickableCsv,
  type UncountedItem,
  type UncountedWhy,
} from "./bom/export-formats.ts";
export {
  ownVsBuy,
  readOwnedPartsCsv,
  type OwnBuyLine,
  type OwnedPart,
  type OwnedParts,
  type OwnedPartsRead,
  type OwnVsBuy,
  type RejectedRow,
  type UnknownOwnedPart,
} from "./bom/owned-parts.ts";
export {
  AXIS_FREE,
  AXIS_NEG_X,
  AXIS_NEG_Y,
  AXIS_NEG_Z,
  AXIS_POS_X,
  AXIS_POS_Y,
  AXIS_POS_Z,
  ConnectorTable,
  connectorOriginLdu,
  GENDER_FEMALE,
  GENDER_MALE,
  SOURCE_INFERRED,
  SOURCE_PATCH,
  SOURCE_PRIMITIVE,
  SOURCE_SHADOW,
  axisDimension,
  axisSign,
  oppositeAxis,
  STATUS_UNVERIFIED,
  STATUS_VERIFIED,
} from "./connect/connector-table.ts";
export type { ConnectorColumns } from "./connect/connector-columns.ts";
export {
  CAP_FAR,
  CAP_ROOT,
  SECTION_AXLE,
  SECTION_ROUND,
  SECTION_SQUARE,
  SECTION_FLARE_JOINS_NEXT,
  SECTION_FLARE_JOINS_PREVIOUS,
  SECTION_MALE_FINGER,
  SECTION_FEMALE_FINGER,
  NO_GROUP,
  SnapShapes,
} from "./connect/snap-shapes.ts";
export { SnapMating, type MateFreedom } from "./connect/mating.ts";
export {
  ModelConnectors,
  NO_INSTANCE,
  WORLD_TRACK_RUN,
  type ModelTrackPiece,
  type ModelTrackPieces,
  offLatticeInstances,
  REGION_FLOATS,
  REGION_MAX_X,
  REGION_MAX_Y,
  REGION_MAX_Z,
  REGION_MIN_X,
  REGION_MIN_Y,
  REGION_MIN_Z,
} from "./connect/model-connectors.ts";
export { SideConnectors, type PlanCells } from "./connect/side-connectors.ts";
export { rotatedAxis } from "./connect/lattice-frame.ts";
export {
  MATE_PASS_MODEL,
  MATE_PASS_PART,
  MATE_PASS_SUBMODEL,
  MatePairs,
  type MatePass,
} from "./connect/mate-pairs.ts";
export {
  ALL_COORDINATES,
  IDENTIFICATION_RESIDUAL_LDU,
  IdentifiedPoint,
  MODEL_ROOT,
  NO_FRAME,
  SubmodelFrames,
  TRANSFORM_FLOATS,
  coordinatesAcross,
  identifyDirection,
  identifyPoint,
  type PartInstances,
  type SubmodelInstances,
} from "./connect/submodel-frames.ts";
export { CandidatePoses, type LatticePose, type SnapWindow } from "./connect/candidate-poses.ts";
export {
  ENGAGED_AXIS,
  ENGAGED_FROM,
  ENGAGED_RADIUS,
  ENGAGED_TO,
  ENGAGED_U,
  ENGAGED_V,
  ENGAGEMENT_FLOATS,
  MateReport,
  NOT_ENGAGED,
  NO_PARTNER,
  NO_SHAPE,
} from "./connect/mate-report.ts";
export type { MateFinder, PartNamingFinder, PlacementNamingFinder } from "./connect/mate-finder.ts";
export { NO_PROPOSAL_SLOT, ProposalProgress } from "./connect/proposal-progress.ts";
export { LatticeStudFinder } from "./connect/lattice-stud-finder.ts";
export { KernelLatticeStudFinder } from "./connect/kernel-lattice-stud-finder.ts";
export { KernelSparseConnectorFinder } from "./connect/kernel-sparse-connector-finder.ts";
export {
  CANDIDATE_GAP,
  CANDIDATE_HEADING,
  CANDIDATE_HEIGHT,
  CANDIDATE_HELD,
  CANDIDATE_JOINS,
  CANDIDATE_PLACEMENT,
  CANDIDATE_POSITION,
  CANDIDATE_TARGET,
  CANDIDATE_WORDS,
  CONNECTOR_GROUP,
  CONNECTOR_HEADING,
  CONNECTOR_HEIGHT,
  CONNECTOR_KIND,
  CONNECTOR_POSITION,
  CONNECTOR_WORDS,
  LAYOUT_EXPORT_NAMES,
  LAYOUT_PROTOCOL,
  LayoutKernel,
  MAX_CANDIDATES,
  NO_ANCHOR,
  NO_TARGET,
  type LayoutExportName,
  type LayoutExports,
  type KernelCompletion,
  type KernelJoin,
  type KernelPose,
  type KernelHeld,
  type KernelClosureBegin,
  type KernelClosureStatus,
  type KernelHeldPart,
  type KernelKit,
  type KernelKitFrame,
  type KernelProposals,
  type KernelRegion,
  type LayoutPluginInfo,
  type MateClassTables,
  type PartLoad,
  type Placing,
  type PluginLoad,
  type SnapAim,
} from "./layout-kernel.ts";
export { CONNECTOR_WORDS_FORMAT, connectorWords, type FaceColumns } from "./connector-words.ts";
export { SparseConnectorFinder } from "./connect/sparse-connector-finder.ts";
export { TrackEndFinder } from "./connect/track-end-finder.ts";
export type { ClearedBlock } from "./track/stroke-router.ts";
export {
  LAID_TRACK_OWNER,
  NO_EXCEPT,
  NO_TRACK_INSTANCE,
  NetworkMates,
  TrackNetwork,
  WORLD_NETWORK_FRAME,
  latticeNetworkFrame,
  memberEnds,
  type NetworkEndRef,
  type NetworkHeldEnd,
  type NetworkMember,
  type NetworkPieceEnd,
  type NetworkWindow,
  type TrackNetworkIndex,
} from "./track/track-network.ts";
export { KernelTrackNetwork } from "./track/kernel-track-network.ts";
export { ConnectionSolver } from "./connect/connection-solver.ts";
export { IntKeyMap, MISSING as INT_KEY_MISSING } from "./connect/int-key-map.ts";
export {
  NO_TECHNIC_ITEM,
  TECHNIC_BOX_FLOATS,
  TECHNIC_WAIVER_INTS,
  firstOtherAxis,
  modelTechnic,
  placeTechnicInto,
  secondOtherAxis,
  technicItemsOverlap,
  technicScratch,
  PosedTechnicBuffer,
  type PosedTechnic,
  type TechnicColumns,
  type TechnicSet,
} from "./technic-fit.ts";
export { NO_STUD_TOP, StudTopLift } from "./connect/stud-top-lift.ts";
export {
  VolumeIndex,
  FootprintGrid,
  NearFootprints,
  CELL_BOX_INTS,
  HEIGHT_BOX_INTS,
  NO_OVERLAP,
  NO_PART_INSTANCE,
  firstOverlap,
  firstOverlapFrom,
  overlapsAt,
  type CellParts,
  type CellVolumes,
  type OverlapHit,
  type OwnerFilter,
  type OwnerSkip,
  type PairExcuse,
  type VolumeHit,
} from "./volume-index.ts";
export {
  PROBE_RAYS,
  SOLID_BOX_FLOATS,
  SOLID_MATRIX_FLOATS,
  SOLID_TRIANGLE_FLOATS,
  boxesCross,
  composeAffine,
  invertAffine,
  posedBoxBounds,
  solidsCross,
  type PartSolid,
  type StudSolid,
} from "./solid-contact.ts";
export {
  PlacedOutline,
  type AxisEdge,
  type OutlinePoint,
  type OutlineRing,
} from "./plan/placed-outline.ts";
export { OutlineEdges, TrackOutline } from "./plan/track-outline.ts";
export {
  LevelCrossings,
  RoadSurfaceCells,
  levelCrossings,
  type CrossingTrack,
  type LevelCrossing,
  type RampCandidate,
  type RampPart,
} from "./level-crossings.ts";
