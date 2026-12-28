import type { SimTrack } from "@brr/domain";
import { Autopilot } from "./blocks/autopilot.ts";
import { BlockKeeper } from "./blocks/block-keeper.ts";
import { BlockMap, type BlockTopology } from "./blocks/block-map.ts";
import { RoutePlanner } from "./routing/route-planner.ts";
import { TrainRoutes } from "./routing/train-routes.ts";
import { SimSession, type SimScenario } from "./sim-session.ts";
import { SIM_TICK_HZ, Simulation, type SimCapacity } from "./simulation.ts";

const AUTOPILOT_DWELL_SECONDS = 3;
const AUTOPILOT_RETRY_SECONDS = 2;

export function createSimSession(scenario: SimScenario): SimSession {
  const { track, capacity, railway } = scenario;
  const keeper = railway ? blockKeeper(railway.topology, track, capacity) : null;
  const seed = railway?.autopilotSeed ?? null;
  const simulation = new Simulation(
    track,
    capacity,
    scenario.openEnds ?? "brake",
    keeper,
    keeper && seed !== null ? autopilot(keeper, seed, capacity) : null,
    scenario.obstacles ?? null,
  );
  scenario.switchStates?.forEach((state, index) => simulation.setSwitch(index, state));
  for (const train of scenario.trains) simulation.addTrain(train.spec, train.placement);
  if (railway?.kernel) {
    simulation.attachRoutes(
      TrainRoutes.open(
        railway.kernel,
        railway.topology,
        track,
        simulation.trains,
        simulation.trainEdge.subarray(0, simulation.trains),
        simulation.vehicles,
      ),
    );
  }
  return new SimSession(simulation);
}

function blockKeeper(topology: BlockTopology, track: SimTrack, capacity: SimCapacity): BlockKeeper {
  const map = new BlockMap(topology, track.edgeLength);
  return new BlockKeeper(map, new RoutePlanner(map), capacity.trains);
}

function autopilot(keeper: BlockKeeper, seed: number, capacity: SimCapacity): Autopilot {
  return new Autopilot(
    keeper.blocks,
    keeper,
    seed,
    capacity.trains,
    AUTOPILOT_DWELL_SECONDS * SIM_TICK_HZ,
    AUTOPILOT_RETRY_SECONDS * SIM_TICK_HZ,
  );
}
