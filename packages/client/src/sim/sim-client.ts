import { RpcEndpoint, SIM_PROTOCOL, type RpcPort } from "@brr/rpc";
import type {
  SimCommand,
  SimRegroupCommand,
  SimRegrouped,
  SimFrameMessage,
  SimLoad,
  SimLoaded,
  SimReply,
  SimRequest,
} from "@brr/sim";
import { inject, injectable } from "inversify";
import { ENGINE_MODULES, SIM_WORKER_FACTORY } from "../tokens.ts";
import { EngineModuleUnreachable, type IEngineModules } from "../engine/engine-modules.ts";

export interface ISimClient {
  load(load: SimLoad): Promise<SimLoaded>;
  run(running: boolean): void;
  command(command: SimCommand): Promise<boolean>;
  regroup(command: SimRegroupCommand): Promise<SimRegrouped | null>;
  latestFrame(): SimFrameMessage | null;
}

function unexpected(reply: SimReply, wanted: SimReply["kind"]): Error {
  if (reply.kind === "failed") return new Error(`sim worker: ${reply.message}`);
  return new Error(`sim worker answered ${reply.kind}, expected ${wanted}`);
}

export interface SimWorkerPort extends RpcPort {
  addEventListener: RpcPort["addEventListener"] & ((type: "error", listener: () => void) => void);
}

export type SimWorkerFactory = () => SimWorkerPort;

interface Connection {
  readonly endpoint: RpcEndpoint<SimRequest, SimReply>;
  readonly unloaded: Promise<never>;
}

function engineUnloaded(cause?: unknown): Error {
  return new Error(
    "the train engine didn't download. Check your connection, then start Play again.",
    { cause },
  );
}

@injectable()
export class SimWorkerProxy implements ISimClient {
  private connection: Connection | null;
  private latest: SimFrameMessage | null = null;
  private unansweredLoads = 0;
  private holdingFrames = false;
  private heldFrame: SimFrameMessage | null = null;

  constructor(
    @inject(SIM_WORKER_FACTORY) private readonly startWorker: SimWorkerFactory,
    @inject(ENGINE_MODULES) private readonly engine: IEngineModules,
  ) {
    this.connection = this.connect();
  }

  private connect(): Connection {
    const port = this.startWorker();
    const endpoint = new RpcEndpoint<SimRequest, SimReply>(port, SIM_PROTOCOL);
    const { promise: unloaded, reject } = Promise.withResolvers<never>();
    unloaded.catch(() => undefined);
    const connection: Connection = { endpoint, unloaded };
    let answered = false;
    port.addEventListener("message", () => {
      answered = true;
    });
    port.addEventListener("error", () => {
      if (answered) return;
      if (this.connection === connection) this.connection = null;
      reject(engineUnloaded());
    });
    endpoint.listen((reply) => {
      if (reply.kind !== "frame" || this.unansweredLoads > 0) return;
      const previous = this.holdingFrames ? this.heldFrame : this.latest;
      if (this.holdingFrames) this.heldFrame = reply.frame;
      else this.latest = reply.frame;
      if (previous) {
        endpoint.post({ kind: "recycle", buffer: previous.data }, [previous.data.buffer]);
      }
    });
    return connection;
  }

  private connected(): Connection {
    this.connection ??= this.connect();
    return this.connection;
  }

  private request(request: SimRequest): Promise<SimReply> {
    const { endpoint, unloaded } = this.connected();
    return Promise.race([endpoint.request(request), unloaded]);
  }

  async load(load: SimLoad): Promise<SimLoaded> {
    this.latest = null;
    this.unansweredLoads++;
    try {
      const engine = await this.engine.module("sim").catch((error: unknown) => {
        throw error instanceof EngineModuleUnreachable ? engineUnloaded(error) : error;
      });
      const reply = await this.request({ kind: "load", load, engine });
      if (reply.kind !== "loaded") throw unexpected(reply, "loaded");
      return reply.loaded;
    } finally {
      this.unansweredLoads--;
    }
  }

  run(running: boolean): void {
    this.connection?.endpoint.post({ kind: "run", running });
  }

  async command(command: SimCommand): Promise<boolean> {
    const reply = await this.request({ kind: "command", command });
    if (reply.kind !== "commanded") throw unexpected(reply, "commanded");
    return reply.accepted;
  }

  async regroup(command: SimRegroupCommand): Promise<SimRegrouped | null> {
    this.holdingFrames = true;
    try {
      const reply = await this.request({ kind: "command", command });
      if (reply.kind !== "commanded") throw unexpected(reply, "commanded");
      return reply.accepted ? (reply.regrouped ?? null) : null;
    } finally {
      this.holdingFrames = false;
      const held = this.heldFrame;
      this.heldFrame = null;
      if (held) {
        const previous = this.latest;
        this.latest = held;
        if (previous) {
          this.connection?.endpoint.post({ kind: "recycle", buffer: previous.data }, [
            previous.data.buffer,
          ]);
        }
      }
    }
  }

  latestFrame(): SimFrameMessage | null {
    return this.latest;
  }
}
