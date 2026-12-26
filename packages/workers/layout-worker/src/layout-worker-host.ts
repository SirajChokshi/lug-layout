import {
  LAYOUT_IMPORTS,
  LayoutKernel,
  LayoutSession,
  layoutExportsFrom,
  type LayoutReply,
  type LayoutRequest,
} from "@brr/domain";
import { LAYOUT_RPC_PROTOCOL, RpcEndpoint, type LayoutWorkerStart, type RpcPort } from "@brr/rpc";

export interface ILayoutClock {
  now(): number;
  soon(callback: () => void): void;
}

const SLICE_MS = 4;
const ALIVE_MS = 1000;
const BACKGROUND_IDLE_MS = 30;

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export class LayoutWorkerHost {
  private readonly endpoint: RpcEndpoint<LayoutReply, LayoutRequest | LayoutWorkerStart>;
  private readonly clock: ILayoutClock;
  private session: LayoutSession | null = null;
  private driving = false;

  constructor(port: RpcPort, clock: ILayoutClock) {
    this.endpoint = new RpcEndpoint(port, LAYOUT_RPC_PROTOCOL);
    this.clock = clock;
  }

  serve(): void {
    this.endpoint.listen((request) => {
      try {
        if (request.kind === "start") void this.start(request.module);
        else this.handle(request);
      } catch (error) {
        this.endpoint.post({ kind: "failed", reason: reasonOf(error) });
      }
    });
  }

  private async start(module: WebAssembly.Module): Promise<void> {
    try {
      const instance = await WebAssembly.instantiate(module, LAYOUT_IMPORTS);
      const kernel = new LayoutKernel(layoutExportsFrom(instance.exports));
      const session = new LayoutSession(kernel, this.reply, () => this.clock.now());
      session.deferBackground();
      session.transferBuffers();
      session.heartbeat(this.alive);
      session.scheduleLater((run) => {
        setTimeout(() => {
          try {
            run();
          } catch (error) {
            this.endpoint.post({ kind: "failed", reason: reasonOf(error) });
            return;
          }
          this.drive();
        }, 0);
      });
      this.session = session;
      this.endpoint.post(session.ready);
      setInterval(this.alive, ALIVE_MS);
    } catch (error) {
      this.endpoint.post({ kind: "failed", reason: reasonOf(error) });
    }
  }

  private readonly reply = (reply: LayoutReply, transfer?: Transferable[]): void => {
    if (reply.kind === "answer") {
      const { argCount, answerCount } = reply;
      const packed = new Float64Array(argCount + answerCount);
      for (let k = 0; k < argCount; k++) packed[k] = reply.args[k] ?? 0;
      for (let k = 0; k < answerCount; k++) packed[argCount + k] = reply.answer[k] ?? 0;
      this.endpoint.post(
        {
          ...reply,
          args: packed.subarray(0, argCount),
          answer: packed.subarray(argCount),
        },
        [packed.buffer],
      );
      return;
    }
    this.endpoint.post(reply, transfer);
  };

  private readonly alive = (): void => {
    if (this.session && !this.session.engineAnswers()) return;
    this.endpoint.post({ kind: "alive" });
  };

  private handle(request: LayoutRequest): void {
    const session = this.session;
    if (!session) throw new Error("the layout worker was asked before it started");
    session.handle(request);
    this.drive();
  }

  private drive(): void {
    if (this.driving || !this.session?.busy) return;
    this.driving = true;
    setTimeout(this.slice, BACKGROUND_IDLE_MS);
  }

  private readonly slice = (): void => {
    this.driving = false;
    const session = this.session;
    if (!session) return;
    try {
      session.drive(this.clock.now() + SLICE_MS);
    } catch (error) {
      this.endpoint.post({ kind: "failed", reason: reasonOf(error) });
      return;
    }
    this.drive();
  };
}

export function messageClock(): ILayoutClock {
  const channel = new MessageChannel();
  const waiting: Array<() => void> = [];
  channel.port1.addEventListener("message", () => {
    const run = waiting.shift();
    run?.();
  });
  channel.port1.start();
  return {
    now: () => performance.now(),
    soon: (callback) => {
      waiting.push(callback);
      channel.port2.postMessage(null);
    },
  };
}
