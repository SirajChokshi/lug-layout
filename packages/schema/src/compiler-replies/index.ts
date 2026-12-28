import type * as v from "valibot";
import { BlueBrickRead, BlueBrickRelayed } from "../bluebrick/index.ts";
import {
  CompilerBake,
  CompilerBakeNeeds,
  CompilerCompile,
  CompilerLayoutFrames,
  CompilerLayoutParts,
  CompilerLayoutWritten,
  CompilerModelRead,
  type CompilerRequest,
  CompilerTrackGeometry,
  CompilerWheelsetRides,
  ImportedTrackParts,
  MeasuredPierCourses,
  PartFilesAssembled,
  StudioRead,
  type TrackGeometryQuery,
} from "../bundle/index.ts";

export const CompilerReplies = {
  readModel: CompilerModelRead,
  readStudio: StudioRead,
  assemblePartFiles: PartFilesAssembled,
  readBlueBrick: BlueBrickRead,
  relayBlueBrick: BlueBrickRelayed,
  layoutParts: CompilerLayoutParts,
  layoutFrames: CompilerLayoutFrames,
  writeLayout: CompilerLayoutWritten,
  compile: CompilerCompile,
  bakeNeeds: CompilerBakeNeeds,
  bake: CompilerBake,
  wheelsetRides: CompilerWheelsetRides,
  trackGeometry: CompilerTrackGeometry,
} as const satisfies Readonly<Record<CompilerRequest["op"], v.GenericSchema>>;

export const TrackGeometryResults = {
  "import-pieces": ImportedTrackParts,
  "pier-courses": MeasuredPierCourses,
} as const satisfies Partial<Readonly<Record<TrackGeometryQuery["op"], v.GenericSchema>>>;
