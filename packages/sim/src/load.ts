import { simTrackFromGraph } from "@brr/domain";
import type { SimLoad, SimLoaded } from "./protocol.ts";
import type { SimScenario, SimSession, SimSessionFactory } from "./sim-session.ts";

export interface LoadedSession {
  readonly session: SimSession;
  readonly loaded: SimLoaded;
}

export function loadSession(createSession: SimSessionFactory, load: SimLoad): LoadedSession {
  const built = simTrackFromGraph(load.graph, load.routeSegments, load.routeLifts ?? []);
  const scenario: SimScenario = {
    track: built.track,
    ...(load.switchStates ? { switchStates: load.switchStates } : {}),
    capacity: load.capacity,
    trains: load.trains,
    railway: { topology: load.graph, autopilotSeed: load.autopilotSeed },
    openEnds: load.openEnds,
    obstacles: load.obstacles ?? null,
  };
  const session = createSession(scenario);
  return {
    session,
    loaded: { layout: session.layout },
  };
}
