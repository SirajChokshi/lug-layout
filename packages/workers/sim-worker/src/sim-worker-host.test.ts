import {
  LAYOUT_IMPORTS,
  LayoutKernel,
  TrackGraph,
  TrackLayout,
  layoutExportsFrom,
} from "@brr/domain";
import { HALF_TURN_16, pose16, POSE16_IDENTITY, STUD_LDU, zeta16 } from "@brr/math";
import { RpcEndpoint, SIM_PROTOCOL, type RpcPort } from "@brr/rpc";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import {
  createSimSession,
  MANUAL_ROUTE,
  ROUTE_AUTOPILOT_DWELLING,
  ROUTE_AUTOPILOT_RUNNING,
  type SimCommand,
  type SimLoad,
  type SimReply,
  type SimRequest,
  type SimSessionFactory,
} from "@brr/sim";
import { Container } from "inversify";
import { afterEach, expect, it } from "vitest";
import type { ISimClock } from "./sim-worker-host.ts";
import { simWorkerModule } from "./sim-worker.module.ts";
import { SIM_CLOCK, SIM_SESSION_FACTORY, SIM_WORKER_HOST } from "./tokens.ts";

const kernel = new LayoutKernel(
  layoutExportsFrom(
    new WebAssembly.Instance(
      new WebAssembly.Module(await engineModuleBytes("layout")),
      LAYOUT_IMPORTS,
    ).exports,
  ),
);

const simEngine = new WebAssembly.Module(await engineModuleBytes("sim"));

const STRAIGHT_STUDS = 16n;
const PIECES = 6;
const TICK_MS = 1000 / 60;

class ManualClock implements ISimClock {
  ms = 0;
  private callback: (() => void) | undefined;
  now(): number {
    return this.ms;
  }
  repeat(_intervalMs: number, callback: () => void): () => void {
    this.callback = callback;
    return () => {
      this.callback = undefined;
    };
  }
  advance(ms: number): void {
    this.ms += ms;
    this.callback?.();
  }
}

const channels: MessageChannel[] = [];
afterEach(() => {
  for (const channel of channels.splice(0)) {
    channel.port1.close();
    channel.port2.close();
  }
});

function straightLine(): SimLoad {
  const exit = pose16(zeta16([STRAIGHT_STUDS, 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 0);
  const entry = pose16(POSE16_IDENTITY.position, HALF_TURN_16);
  const layout = new TrackLayout([{ connectors: [entry, exit], routes: [{ from: 0, to: 1 }] }]);
  let last = layout.place(0, POSE16_IDENTITY, 0);
  for (let i = 1; i < PIECES; i++) last = layout.attach(0, 0, { placement: last, connector: 1 });
  const graph = TrackGraph.of(layout, kernel);
  const straight = { kind: "straight", lengthLdu: Number(STRAIGHT_STUDS) * STUD_LDU } as const;
  return {
    graph: {
      edgeCount: graph.edgeCount,
      switchCount: graph.switchCount,
      endXLdu: graph.endXLdu,
      endZLdu: graph.endZLdu,
      endHeading: graph.endHeading,
      edgeFromEnd: graph.edgeFromEnd,
      edgeToEnd: graph.edgeToEnd,
      successorStart: graph.successorStart,
      successors: graph.successors,
      edgeSwitch: graph.edgeSwitch,
      placementCount: graph.placementCount,
      edgePlacement: graph.edgePlacement,
      edgeRoute: graph.edgeRoute,
      endPlacement: graph.endPlacement,
      endPartner: graph.endPartner,
      switchEnd: graph.switchEnd,
    },
    routeSegments: Array.from({ length: PIECES }, () => [straight]),
    capacity: { trains: 1, vehicles: 1 },
    trains: [
      {
        spec: {
          vehicles: [{ lengthLdu: 690, frontBogieLdu: 175, rearBogieLdu: 515 }],
          maxSpeedLduPerS: 400,
          accelerationLduPerS2: 200,
          brakingLduPerS2: 300,
        },
        placement: { edge: 8, offsetLdu: 100 },
      },
    ],
    autopilotSeed: null,
    openEnds: "brake",
  };
}

function connect(createSession: SimSessionFactory = createSimSession): {
  client: RpcEndpoint<SimRequest, SimReply>;
  clock: ManualClock;
  frames: SimReply[];
  settle: () => Promise<void>;
} {
  const channel = new MessageChannel();
  channels.push(channel);
  channel.port1.start();
  channel.port2.start();
  let inFlight = 0;
  let delivered: (() => void) | undefined;
  const tracked = (port: MessagePort): RpcPort => ({
    postMessage: (message, transfer) => {
      inFlight++;
      port.postMessage(message, transfer);
    },
    addEventListener: (type, listener) => {
      port.addEventListener(type, (event) => {
        listener(event);
        inFlight--;
        if (inFlight === 0) delivered?.();
      });
    },
  });
  const clock = new ManualClock();
  const container = new Container();
  container.load(simWorkerModule(tracked(channel.port2)));
  container.rebind(SIM_CLOCK).toConstantValue(clock);
  container.rebind(SIM_SESSION_FACTORY).toConstantValue(createSession);
  container.get(SIM_WORKER_HOST).serve();
  const client = new RpcEndpoint<SimRequest, SimReply>(tracked(channel.port1), SIM_PROTOCOL);
  const frames: SimReply[] = [];
  client.listen((reply) => frames.push(reply));
  const settle = (): Promise<void> =>
    inFlight === 0
      ? Promise.resolve()
      : new Promise((resolve) => {
          delivered = resolve;
        });
  return { client, clock, frames, settle };
}

it("streams fixed ticks over the port", async () => {
  const { client, clock, frames, settle } = connect();
  const loaded = await client.request({ kind: "load", load: straightLine(), engine: simEngine });
  expect(loaded.kind).toBe("loaded");
  const throttled = await client.request({
    kind: "command",
    command: { kind: "throttle", train: 0, speedLduPerS: 400 },
  });
  expect(throttled).toEqual({ kind: "commanded", accepted: true, tick: 0 });
  client.post({ kind: "run", running: true });
  await settle();
  for (let i = 0; i < 300; i++) clock.advance(TICK_MS / 2);
  await settle();
  const last = frames.at(-1);
  expect(last?.kind).toBe("frame");
  if (last?.kind !== "frame") return;
  expect(last.frame.tick).toBe(150);
});

it("runs a train on a route the layout module finds for it", async () => {
  const { client, clock, frames, settle } = connect();
  const layout = new WebAssembly.Module(await engineModuleBytes("layout"));
  const loaded = await client.request({
    kind: "load",
    load: { ...straightLine(), layout },
    engine: simEngine,
  });
  expect(loaded.kind).toBe("loaded");
  if (loaded.kind !== "loaded") return;
  expect(loaded.loaded.routes.map((routes) => routes.map((route) => route.kind))).toEqual([
    ["shuttle"],
  ]);
  const dispatched = await client.request({ kind: "command", command: { kind: "dispatch" } });
  expect(dispatched).toEqual({ kind: "commanded", accepted: true, tick: 0 });
  client.post({ kind: "run", running: true });
  await settle();
  for (let i = 0; i < 300; i++) clock.advance(TICK_MS / 2);
  await settle();
  const last = frames.at(-1);
  expect(last?.kind).toBe("frame");
  if (last?.kind !== "frame") return;
  const { routeStateStart, trainRouteStart, trainSpeedStart } = loaded.loaded.layout;
  expect(last.frame.data[trainRouteStart]).toBe(0);
  expect(last.frame.data[trainSpeedStart]).toBeGreaterThan(0);
  const routeState = last.frame.data[routeStateStart];
  expect(routeState).toBe(7);
  expect([ROUTE_AUTOPILOT_RUNNING, ROUTE_AUTOPILOT_DWELLING]).not.toContain(routeState);
});

it("hands a train on its own route to the autopilot, and back to its route when the route is picked again", async () => {
  const { client, clock, frames, settle } = connect();
  const layout = new WebAssembly.Module(await engineModuleBytes("layout"));
  const loaded = await client.request({
    kind: "load",
    load: { ...straightLine(), layout },
    engine: simEngine,
  });
  if (loaded.kind !== "loaded") throw new Error("the line did not load");
  const { routeStateStart, trainRouteStart } = loaded.loaded.layout;
  const after = async (command: SimCommand) => {
    const reply = await client.request({ kind: "command", command });
    client.post({ kind: "run", running: true });
    await settle();
    for (let i = 0; i < 20; i++) clock.advance(TICK_MS);
    await settle();
    client.post({ kind: "run", running: false });
    const last = frames.at(-1);
    if (last?.kind !== "frame") throw new Error("no frame arrived");
    return {
      accepted: reply.kind === "commanded" && reply.accepted,
      route: last.frame.data[trainRouteStart],
      state: last.frame.data[routeStateStart],
    };
  };

  const dispatched = await after({ kind: "dispatch" });
  const autopiloted = await after({ kind: "autopilot", train: 0, on: true });
  const routedAgain = await after({ kind: "route", train: 0, route: 0 });

  expect({ dispatched, autopiloted, routedAgain }).toEqual({
    dispatched: { accepted: true, route: 0, state: 7 },
    autopiloted: { accepted: true, route: MANUAL_ROUTE, state: ROUTE_AUTOPILOT_RUNNING },
    routedAgain: { accepted: true, route: 0, state: 7 },
  });
});

it("stops the clock and says so once when a tick throws, instead of failing silently on every tick after it, and runs again after the next load", async () => {
  let breaks = true;
  const { client, clock, frames, settle } = connect((scenario) => {
    const session = createSimSession(scenario);
    if (breaks) {
      session.simulation.step = () => {
        throw new Error("unreachable");
      };
    }
    return session;
  });
  const load = { kind: "load", load: straightLine(), engine: simEngine } as const;
  const run = async () => {
    await client.request(load);
    client.post({ kind: "run", running: true });
    await settle();
    frames.length = 0;
    for (let i = 0; i < 4; i++) clock.advance(TICK_MS);
    await settle();
    return frames.map((reply) => (reply.kind === "failed" ? reply.message : reply.kind));
  };

  const broken = await run();
  breaks = false;
  const mended = await run();

  expect({ broken, mended }).toEqual({
    broken: ["Error: unreachable"],
    mended: ["frame", "frame", "frame", "frame"],
  });
});
