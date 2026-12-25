import type * as v from "valibot";
import { BlueBrickRead, BlueBrickRelayed } from "../bluebrick/index.ts";
import {
  CompilerBake,
  CompilerBakeNeeds,
  CompilerCompile,
  CompilerLayoutFrames,
  CompilerLayoutWritten,
  CompilerModelRead,
  type CompilerRequest,
  CompilerTrackGeometry,
  CompilerWheelsetRides,
  ImportedTrackParts,
  StudioRead,
  type TrackGeometryQuery,
} from "../bundle/index.ts";

export const CompilerReplies = {
  readModel: CompilerModelRead,
  readStudio: StudioRead,
  readBlueBrick: BlueBrickRead,
  relayBlueBrick: BlueBrickRelayed,
  layoutFrames: CompilerLayoutFrames,
  writeLayout: CompilerLayoutWritten,
  liftLayoutFrames: CompilerLayoutWritten,
  compile: CompilerCompile,
  bakeNeeds: CompilerBakeNeeds,
  bake: CompilerBake,
  wheelsetRides: CompilerWheelsetRides,
  trackGeometry: CompilerTrackGeometry,
} as const satisfies Readonly<Record<CompilerRequest["op"], v.GenericSchema>>;

export const TrackGeometryResults = {
  "import-pieces": ImportedTrackParts,
} as const satisfies Partial<Readonly<Record<TrackGeometryQuery["op"], v.GenericSchema>>>;
