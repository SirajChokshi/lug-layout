import type { SimPathSegment, TrackGraphTopology, TrackLift } from "@brr/domain";
import type { SimCommand, SimFrameLayout, SimTrainLoad } from "./sim-session.ts";
import type { OpenEndRule, SimCapacity } from "./simulation.ts";
import type { SimEngineModule } from "./sim-engine.ts";
import type { SimObstacles } from "./train-clearance.ts";

export interface SimLoad {
  readonly graph: TrackGraphTopology;
  readonly routeSegments: ReadonlyArray<ReadonlyArray<SimPathSegment>>;
  readonly routeLifts?: ReadonlyArray<TrackLift>;
  readonly switchStates?: Uint8Array;
  readonly capacity: SimCapacity;
  readonly trains: ReadonlyArray<SimTrainLoad>;
  readonly autopilotSeed: number | null;
  readonly openEnds: OpenEndRule;
  readonly obstacles?: SimObstacles;
  readonly layout?: unknown;
  readonly trackside?: Float64Array;
}

export interface SimTrainRoute {
  readonly kind: "loop" | "shuttle";
  readonly behind: boolean;
  readonly lengthLdu: number;
  readonly edges: Int32Array;
}

export interface SimLoaded {
  readonly layout: SimFrameLayout;
  readonly routes: ReadonlyArray<ReadonlyArray<SimTrainRoute>>;
  readonly trackside?: Float64Array;
}

export interface SimFrameMessage {
  readonly tick: number;
  readonly stateHash: number;
  readonly data: Float64Array;
}

export type SimRegroupCommand = Extract<SimCommand, { readonly kind: "uncouple" | "couple" }>;

export interface SimRegrouped {
  readonly layout: SimFrameLayout;
  readonly vehicleOrder: Int32Array;
  readonly routes: ReadonlyArray<ReadonlyArray<SimTrainRoute>>;
}

export type SimRequest =
  | { readonly kind: "load"; readonly load: SimLoad; readonly engine: SimEngineModule | null }
  | { readonly kind: "run"; readonly running: boolean }
  | { readonly kind: "command"; readonly command: SimCommand }
  | { readonly kind: "recycle"; readonly buffer: Float64Array };

export type SimReply =
  | { readonly kind: "loaded"; readonly loaded: SimLoaded }
  | { readonly kind: "frame"; readonly frame: SimFrameMessage }
  | {
      readonly kind: "commanded";
      readonly accepted: boolean;
      readonly tick: number;
      readonly regrouped?: SimRegrouped;
    }
  | { readonly kind: "failed"; readonly message: string };
