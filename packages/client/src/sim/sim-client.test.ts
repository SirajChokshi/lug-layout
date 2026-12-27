import { TrackGraph, TrackLayout } from "@brr/domain";
import { HALF_TURN_16, POSE16_IDENTITY, STUD_LDU, pose16, zeta16 } from "@brr/math";
import { RpcEndpoint, SIM_PROTOCOL, type RpcPort } from "@brr/rpc";
import {
  createSimSession,
  loadSession,
  type SimLoad,
  type SimReply,
  type SimRequest,
  type SimSession,
} from "@brr/sim";
import { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { layoutKernelForTests } from "../layout/layout-module.test-support.ts";
import { SIM_CLIENT } from "../tokens.ts";
import { EngineModuleUnreachable, type IEngineModules } from "../engine/engine-modules.ts";
import { SimWorkerProxy, type ISimClient, type SimWorkerPort } from "./sim-client.ts";
import { simTopology } from "./sim-track-input.ts";

const kernel = await layoutKernelForTests();

const STRAIGHT_STUDS = 16n;
const PIECES_PER_TRAIN = 6;
const COMMANDS = 4;

const channels: MessageChannel[] = [];

afterEach(() => {
  for (const { port1, port2 } of channels.splice(0)) {
    port1.close();
    port2.close();
  }
});

function lineWithTrains(trains: number): SimLoad {
  const entry = pose16(POSE16_IDENTITY.position, HALF_TURN_16);
  const exit = pose16(zeta16([STRAIGHT_STUDS, 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 0);
  const layout = new TrackLayout([{ connectors: [entry, exit], routes: [{ from: 0, to: 1 }] }]);
  const pieces = trains * PIECES_PER_TRAIN;
  let last = layout.place(0, POSE16_IDENTITY, 0);
  for (let i = 1; i < pieces; i++) last = layout.attach(0, 0, { placement: last, connector: 1 });
  const straight = { kind: "straight", lengthLdu: Number(STRAIGHT_STUDS) * STUD_LDU } as const;
  const spec = {
    vehicles: [{ lengthLdu: 690, frontBogieLdu: 175, rearBogieLdu: 515 }],
    maxSpeedLduPerS: 400,
    accelerationLduPerS2: 200,
    brakingLduPerS2: 300,
  };
  return {
    graph: simTopology(TrackGraph.of(layout, kernel)),
    routeSegments: Array.from({ length: pieces }, () => [straight]),
    capacity: { trains, vehicles: trains },
    trains: Array.from({ length: trains }, (_, train) => ({
      spec,
      placement: { edge: 2 * (train * PIECES_PER_TRAIN + 4), offsetLdu: 100 },
    })),
    autopilotSeed: null,
    openEnds: "brake",
  };
}

function serveSim(port: RpcPort): void {
  const endpoint = new RpcEndpoint<SimReply, SimRequest>(port, SIM_PROTOCOL);
  const spareFrames: Float64Array[] = [];
  let session: SimSession | null = null;
  const postFrame = (): void => {
    if (!session) throw new Error("no scenario is loaded");
    const data = spareFrames.pop() ?? new Float64Array(session.layout.floats);
    session.writeFrame(data);
    const { tick } = session.simulation;
    const frame = { tick, stateHash: session.simulation.stateHash(), data };
    endpoint.post({ kind: "frame", frame }, [data.buffer]);
  };
  endpoint.listen((request, id) => {
    if (request.kind === "load") {
      const current = loadSession(createSimSession, request.load);
      session = current.session;
      spareFrames.length = 0;
      endpoint.reply(id, { kind: "loaded", loaded: current.loaded });
      postFrame();
    } else if (request.kind === "command") {
      endpoint.reply(id, { kind: "commanded", accepted: true, tick: 0 });
      postFrame();
    } else if (request.kind === "recycle") {
      spareFrames.push(request.buffer);
    }
  });
}

function connect(): ISimClient {
  const channel = new MessageChannel();
  channels.push(channel);
  channel.port1.start();
  channel.port2.start();
  serveSim(channel.port2);
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => channel.port1,
    }),
  );
  return container.get(SIM_CLIENT);
}

it("shows only the new trains' frames when Play starts again before the first start has loaded", async () => {
  const sim = connect();
  const abandoned = sim.load(lineWithTrains(1));
  const { layout } = await sim.load(lineWithTrains(2));
  await abandoned;

  const shown = [sim.latestFrame()?.data.length];
  for (let i = 0; i < COMMANDS; i++) {
    await sim.command({ kind: "drive", train: 1, signedSpeedLduPerS: 0 });
    shown.push(sim.latestFrame()?.data.length);
  }

  expect(shown.filter((floats) => floats !== undefined)).toEqual(
    Array.from({ length: COMMANDS }, () => layout.floats),
  );
});

const LOAD = {} as SimLoad;
const LOADED = { layout: "loaded" };
const UNLOADED = /the train engine didn't download. Check your connection, then start Play again/u;
const ENGINE = { module: async () => null, digest: async () => null } satisfies IEngineModules;

class FakeWorker extends EventTarget {
  readonly requests: number[] = [];

  postMessage(message: { readonly id: number }): void {
    this.requests.push(message.id);
  }

  answer(): void {
    const data = {
      protocol: SIM_PROTOCOL.name,
      version: SIM_PROTOCOL.version,
      id: 1_000,
      replyTo: this.requests.at(-1) ?? 0,
      body: { kind: "loaded", loaded: LOADED },
    };
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

function proxyOfFakes(engine: IEngineModules = ENGINE) {
  const workers: FakeWorker[] = [];
  const proxy = new SimWorkerProxy(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker as unknown as SimWorkerPort;
  }, engine);
  return { proxy, workers };
}

it("a load whose worker script fails is refused instead of hanging, and the next load starts a new worker", async () => {
  const { proxy, workers } = proxyOfFakes();
  const hung = proxy.load(LOAD);
  await vi.waitFor(() => expect(workers[0]?.requests).toHaveLength(1));
  workers[0]?.dispatchEvent(new Event("error"));
  await expect(hung).rejects.toThrow(UNLOADED);

  const next = proxy.load(LOAD);
  await vi.waitFor(() => expect(workers[1]?.requests).toHaveLength(1));
  workers[1]?.answer();
  await expect(next).resolves.toBe(LOADED);
});

it("an error from a worker that has answered keeps that worker", async () => {
  const { proxy, workers } = proxyOfFakes();
  const first = proxy.load(LOAD);
  await vi.waitFor(() => expect(workers[0]?.requests).toHaveLength(1));
  workers[0]?.answer();
  await first;
  workers[0]?.dispatchEvent(new Event("error"));
  const second = proxy.load(LOAD);
  await vi.waitFor(() => expect(workers[0]?.requests).toHaveLength(2));
  workers[0]?.answer();
  await second;
  expect(workers).toHaveLength(1);
});

it("an engine module that can't be fetched says what to do, not its address", async () => {
  const { proxy } = proxyOfFakes({
    ...ENGINE,
    module: () =>
      Promise.reject(
        new EngineModuleUnreachable("sim", "https://app.test/sim.wasm", "Failed to fetch"),
      ),
  });
  await expect(proxy.load(LOAD)).rejects.toThrow(UNLOADED);
});
