import {
  LAYOUT_IMPORTS,
  LayoutKernel,
  KernelSearchWorld,
  LayoutSession,
  layoutExportsFrom,
  resumableClearClosure,
  type LayoutExports,
  type LayoutReply,
  type LayoutRequest,
  type BodyFacts,
  type ClosureKernel,
  type ModelConnectors,
  type WorldBody,
  type WorldModel,
  type ResumableClearClosure,
  ModelJobs,
  SnapMating,
  SnapShapes,
  readModelJobs,
  stageModelTable,
  stageModelVolumes,
  type PartInstances,
  type TableColumns,
} from "@brr/domain";
import type { LayoutVolumes } from "../edit/plan-shapes.ts";
import {
  LAYOUT_RPC_PROTOCOL,
  RpcEndpoint,
  loopbackPorts,
  type LayoutWorkerStart,
  type RpcPort,
} from "@brr/rpc";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import { mainThreadModules } from "../client.module.ts";
import type { EngineModuleSources } from "../engine/engine-modules.ts";
import { withTopsMirror } from "../edit/track-drawing.ts";
import type { ILaidTrack } from "./layout-track-network.ts";
import {
  ENGINE_MODULE_SOURCES,
  LAID_TRACK,
  LAYOUT_CLOSURES,
  LAYOUT_DRIVE,
  LAYOUT_WORKER,
  LAYOUT_LINK,
  LAYOUT_MODULE,
  PLACEMENT_SEARCH,
  SNAP_MATING,
} from "../tokens.ts";
import type { ILayoutDrive, LayoutLink } from "./layout-link.ts";
import { layoutModuleError } from "./layout-module-installer.ts";

let compiledLayout: Promise<WebAssembly.Module> | undefined;

export function layoutModuleBytes(): Promise<Uint8Array<ArrayBuffer>> {
  return engineModuleBytes("layout");
}

export async function layoutEngine(): Promise<EngineModuleSources> {
  return { layout: { bytes: await layoutModuleBytes() }, compiler: null, sim: null };
}

export function layoutExportsOf(instance: WebAssembly.Instance): LayoutExports {
  return layoutExportsFrom(instance.exports);
}

export function layoutKernelOf(module: WebAssembly.Module): LayoutKernel {
  return new LayoutKernel(layoutExportsOf(new WebAssembly.Instance(module, LAYOUT_IMPORTS)));
}

export async function layoutKernelForTests(): Promise<LayoutKernel> {
  compiledLayout ??= layoutModuleBytes().then((bytes) => new WebAssembly.Module(bytes));
  return layoutKernelOf(await compiledLayout);
}

export interface LoopbackLayout {
  readonly start: () => RpcPort;
  readonly drive: ILayoutDrive;
  readonly session: () => LayoutSession | null;
}

const sessions = new WeakMap<RpcPort, () => LayoutSession | null>();
const pinTables = new WeakMap<LayoutSession, ReadonlyArray<TableColumns>>();

export function sessionPinTables(session: LayoutSession): ReadonlyArray<TableColumns> {
  return (pinTables.get(session) ?? []).map((table) => session["mainShaped"](table));
}

export function sessionOf(container: Container): LayoutSession {
  const link = container.get(LAYOUT_LINK);
  const endpoint = link["endpoint"];
  const session = endpoint ? sessions.get(endpoint["port"])?.() : null;
  if (!session) throw new Error("this container runs no loopback layout session");
  return session;
}

export function messageChannelPorts(posted: { count: number }): readonly [RpcPort, RpcPort] {
  const channel = new MessageChannel();
  channel.port1.start();
  channel.port2.start();
  const main: RpcPort = {
    postMessage: (message, transfer) => {
      posted.count++;
      channel.port1.postMessage(message, transfer);
    },
    addEventListener: (type, listener) => channel.port1.addEventListener(type, listener),
  };
  return [main, channel.port2];
}

export function loopbackLayout(
  kernelOf: (module: WebAssembly.Module) => LayoutKernel = layoutKernelOf,
  ports: () => readonly [RpcPort, RpcPort] = loopbackPorts,
): LoopbackLayout {
  let session: LayoutSession | null = null;
  const start = (): RpcPort => {
    const [near, far] = ports();
    sessions.set(near, () => session);
    const host = new RpcEndpoint<LayoutReply, LayoutRequest | LayoutWorkerStart>(
      far,
      LAYOUT_RPC_PROTOCOL,
    );
    const reply = (answer: LayoutReply): void => host.post(answer);
    host.listen((request) => {
      if (request.kind === "pins" && session) pinTables.set(session, request.tables);
      if (request.kind !== "start") {
        session?.handle(request);
        return;
      }
      try {
        session = new LayoutSession(kernelOf(request.module), reply, () => performance.now());
        reply(session.ready);
      } catch (error) {
        reply({ kind: "failed", reason: error instanceof Error ? error.message : String(error) });
      }
    });
    return near;
  };
  const drive: ILayoutDrive = {
    until: (deadlineMs, budget) => {
      session?.drive(deadlineMs, budget);
    },
  };
  return { start, drive, session: () => session };
}

export async function layoutConfig(loopback: LoopbackLayout = loopbackLayout()): Promise<{
  readonly engine: EngineModuleSources;
  readonly startLayoutWorker: () => RpcPort;
  readonly layoutDrive: ILayoutDrive;
}> {
  return {
    engine: await layoutEngine(),
    startLayoutWorker: loopback.start,
    layoutDrive: loopback.drive,
  };
}

const testLayoutBytes = await layoutModuleBytes();

export function bindTestLayoutLoader(container: Container): void {
  const loopback = loopbackLayout();
  container.rebind(LAYOUT_WORKER).toConstantValue(loopback.start);
  container.rebind(LAYOUT_DRIVE).toConstantValue(loopback.drive);
  container.rebind(ENGINE_MODULE_SOURCES).toConstantValue({
    layout: { bytes: testLayoutBytes },
    compiler: null,
    sim: null,
  });
}

export function installTestLayoutNow(container: Container): void {
  const link = container.get(LAYOUT_LINK);
  const status = link.startNow(new WebAssembly.Module(testLayoutBytes));
  if (status.state !== "loaded") throw new Error(layoutModuleError(status));
}

export async function installTestLayoutKernel(container: Container): Promise<void> {
  const status = await container.get(LAYOUT_MODULE).install();
  if (status.state !== "loaded") throw new Error(layoutModuleError(status));
}

const workerTrackContainers = new WeakMap<ClosureKernel, Container>();

export async function workerTrackKernel(): Promise<
  readonly [ILaidTrack, () => ResumableClearClosure, ClosureKernel]
> {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      ...(await layoutConfig()),
    }),
  );
  await installTestLayoutKernel(container);
  const closureKernel = container.get(LAYOUT_CLOSURES);
  workerTrackContainers.set(closureKernel, container);
  let closures: ResumableClearClosure | null = null;
  return [
    container.get(LAID_TRACK),
    () => {
      if (closures === null) {
        const engine = resumableClearClosure(closureKernel);
        closures = withTopsMirror(engine, (tops) => engine.mirrored(tops));
      }
      return closures;
    },
    closureKernel,
  ];
}

export async function layoutLinkForTests(): Promise<LayoutLink> {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      ...(await layoutConfig()),
    }),
  );
  await installTestLayoutKernel(container);
  return container.get(LAYOUT_LINK);
}

const NO_INSTANCES: PartInstances = {
  count: 0,
  partIndex: new Int32Array(0),
  matrices: new Float64Array(0),
};

export async function layoutClosuresForTests(): Promise<ClosureKernel> {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      ...(await layoutConfig()),
    }),
  );
  await installTestLayoutKernel(container);
  return container.get(LAYOUT_CLOSURES);
}

export function layoutVolumesOn(link: LayoutLink, shapes: SnapShapes): LayoutVolumes {
  return {
    volumes: (source) => {
      const jobs = new ModelJobs();
      stageModelVolumes(jobs, source);
      const staged = { ...stageModelTable([], NO_INSTANCES, shapes), jobs: jobs.jobs };
      const volumes = readModelJobs(link.modelBuild(staged), 0)[0];
      if (!volumes) throw new Error("a model's volumes need the layout module");
      return volumes;
    },
  };
}

const closureKernels = new WeakMap<() => ResumableClearClosure, ClosureKernel>();
const trackContainers = new WeakMap<() => ResumableClearClosure, Container>();

export async function trackKernelFor(): Promise<
  readonly [ILaidTrack, () => ResumableClearClosure]
> {
  const [laid, closures, kernel] = await workerTrackKernel();
  closureKernels.set(closures, kernel);
  const container = workerTrackContainers.get(kernel);
  if (container) trackContainers.set(closures, container);
  return [laid, closures];
}

export function trackSessionKernel(closures: () => ResumableClearClosure): LayoutKernel {
  const container = trackContainers.get(closures);
  if (!container) throw new Error("these closures came from no test layout worker");
  return sessionOf(container)["kernel"];
}

export function closureKernelOf(closures: () => ResumableClearClosure): ClosureKernel {
  const kernel = closureKernels.get(closures);
  if (!kernel) throw new Error("these closures came from no test layout worker");
  return kernel;
}

export type EngineSearch = KernelSearchWorld & { readonly mating: SnapMating };

export function engineSearchOn(kernel: LayoutKernel, mating?: SnapMating): EngineSearch {
  const search = new KernelSearchWorld(kernel, () => performance.now());
  kernel.follow(search.shapes);
  const known = mating ?? new SnapMating(new SnapShapes());
  search.followShapes(known.shapes);
  return Object.assign(search, { mating: known });
}

export async function engineSearchIn(container: Container): Promise<EngineSearch> {
  return engineSearchOn(await layoutKernelForTests(), container.get(SNAP_MATING));
}

export function testLayoutVolumes(kernel: LayoutKernel): LayoutVolumes {
  const shapes = new SnapShapes();
  return {
    volumes: (source) => {
      const jobs = new ModelJobs();
      stageModelVolumes(jobs, source);
      const staged = {
        ...stageModelTable([], { count: 0, partIndex: [], matrices: new Float64Array(0) }, shapes),
        jobs: jobs.jobs,
      };
      const built = readModelJobs(kernel.modelTable(staged), 0)[0];
      if (!built) throw new Error("a model's volumes need the layout module");
      return built;
    },
  };
}

export function sessionKernel(session: LayoutSession): LayoutKernel {
  return session["kernel"];
}

export function sessionModel(container: Container, model: ModelConnectors): WorldModel {
  const link = container.get(LAYOUT_LINK);
  link["flushFacts"](link["loaded"]());
  return sessionOf(container)["model"](link.modelId(model));
}

export function sessionBody(container: Container, item: string, facts: BodyFacts): WorldBody {
  const link = container.get(LAYOUT_LINK);
  const body = container.get(PLACEMENT_SEARCH).body(item, facts);
  link["flushFacts"](link["loaded"]());
  return sessionOf(container)["body"](link.bodyId(body));
}

export const testRoads: LayoutLink = await layoutLinkForTests();
