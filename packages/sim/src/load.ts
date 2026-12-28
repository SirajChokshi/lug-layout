import { simTrackFromGraph, type LayoutKernel } from "@brr/domain";
import type { SimLoad, SimLoaded } from "./protocol.ts";
import type { SimScenario, SimSession, SimSessionFactory } from "./sim-session.ts";

export interface LoadedSession {
  readonly session: SimSession;
  readonly loaded: SimLoaded;
}

export function loadSession(
  createSession: SimSessionFactory,
  load: SimLoad,
  kernel?: LayoutKernel,
): LoadedSession {
  const built = simTrackFromGraph(load.graph, load.routeSegments, load.routeLifts ?? []);
  const scenario: SimScenario = {
    track: built.track,
    ...(load.switchStates ? { switchStates: load.switchStates } : {}),
    capacity: load.capacity,
    trains: load.trains,
    railway: {
      topology: load.graph,
      autopilotSeed: load.autopilotSeed,
      ...(kernel ? { kernel } : {}),
    },
    openEnds: load.openEnds,
    obstacles: load.obstacles ?? null,
  };
  const session = createSession(scenario);
  const trackside = load.trackside ? session.simulation.setTrackside(load.trackside) : null;
  return {
    session,
    loaded: {
      layout: session.layout,
      routes: session.simulation.routes?.offered ?? [],
      ...(trackside ? { trackside } : {}),
    },
  };
}
