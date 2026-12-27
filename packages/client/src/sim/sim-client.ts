import { RpcEndpoint, SIM_PROTOCOL, type RpcPort } from "@brr/rpc";
import type {
  SimCommand,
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
  latestFrame(): SimFrameMessage | null;
  onStopped(listener: (error: Error) => void): void;
  abandon(): void;
}

function unexpected(reply: SimReply, wanted: SimReply["kind"]): Error {
  if (reply.kind === "failed") return new Error(`sim worker: ${reply.message}`);
  return new Error(`sim worker answered ${reply.kind}, expected ${wanted}`);
}

export interface SimWorkerPort extends RpcPort {
  readonly terminate?: () => void;
  addEventListener: RpcPort["addEventListener"] & ((type: "error", listener: () => void) => void);
}

export type SimWorkerFactory = () => SimWorkerPort;

interface Connection {
  readonly endpoint: RpcEndpoint<SimRequest, SimReply>;
  readonly lost: Promise<never>;
  readonly end: (error: Error) => void;
  loading: boolean;
}

function engineUnloaded(cause?: unknown): Error {
  return new Error(
    "the train engine didn't download. Check your connection, then start Play again.",
    { cause },
  );
}

function engineStopped(cause?: unknown): Error {
  return new Error("the train engine stopped working. Start Play again.", { cause });
}

@injectable()
export class SimWorkerProxy implements ISimClient {
  private connection: Connection | null;
  private latest: SimFrameMessage | null = null;
  private unansweredLoads = 0;
  private readonly stoppedListeners: Array<(error: Error) => void> = [];
  private loadsAsked = 0;

  constructor(
    @inject(SIM_WORKER_FACTORY) private readonly startWorker: SimWorkerFactory,
    @inject(ENGINE_MODULES) private readonly engine: IEngineModules,
  ) {
    this.connection = this.connect();
  }

  private connect(): Connection {
    const port = this.startWorker();
    const endpoint = new RpcEndpoint<SimRequest, SimReply>(port, SIM_PROTOCOL);
    const { promise: lost, reject } = Promise.withResolvers<never>();
    lost.catch(() => undefined);
    const end = (error: Error): void => {
      port.terminate?.();
      reject(error);
    };
    const connection: Connection = { endpoint, lost, end, loading: false };
    let answered = false;
    port.addEventListener("message", () => {
      answered = true;
    });
    port.addEventListener("error", () => {
      this.lose(connection, answered ? engineStopped() : engineUnloaded());
    });
    endpoint.listen((reply) => {
      if (this.connection !== connection || this.unansweredLoads > 0) return;
      if (reply.kind === "failed") this.reportStopped(engineStopped(reply.message));
      if (reply.kind !== "frame") return;
      const previous = this.latest;
      this.latest = reply.frame;
      if (previous) {
        endpoint.post({ kind: "recycle", buffer: previous.data }, [previous.data.buffer]);
      }
    });
    return connection;
  }

  private lose(connection: Connection, error: Error): void {
    if (this.connection !== connection) return;
    this.connection = null;
    connection.end(error);
    this.reportStopped(error);
  }

  private reportStopped(error: Error): void {
    for (const listener of this.stoppedListeners) listener(error);
  }

  private connectionToLoad(): Connection {
    if (this.connection?.loading) {
      this.connection.end(engineStopped());
      this.connection = null;
    }
    this.connection ??= this.connect();
    return this.connection;
  }

  async load(load: SimLoad): Promise<SimLoaded> {
    const asked = ++this.loadsAsked;
    this.latest = null;
    this.unansweredLoads++;
    try {
      const engine = await this.engine.module("sim").catch((error: unknown) => {
        throw error instanceof EngineModuleUnreachable ? engineUnloaded(error) : error;
      });
      if (asked !== this.loadsAsked) throw engineStopped();
      const connection = this.connectionToLoad();
      connection.loading = true;
      const answer = connection.endpoint.request({ kind: "load", load, engine });
      const reply = await Promise.race([answer, connection.lost]);
      connection.loading = false;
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
    const connection = this.connection;
    if (connection === null) throw engineStopped();
    const answer = connection.endpoint.request({ kind: "command", command });
    const reply = await Promise.race([answer, connection.lost]);
    if (reply.kind === "failed") throw engineStopped(reply.message);
    if (reply.kind !== "commanded") throw unexpected(reply, "commanded");
    return reply.accepted;
  }

  latestFrame(): SimFrameMessage | null {
    return this.latest;
  }

  onStopped(listener: (error: Error) => void): void {
    this.stoppedListeners.push(listener);
  }

  abandon(): void {
    const connection = this.connection;
    const error = engineStopped();
    this.connection = null;
    connection?.end(error);
    this.reportStopped(error);
  }
}
