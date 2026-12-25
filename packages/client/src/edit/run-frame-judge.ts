import { layoutKernelOf } from "../layout/layout-kernel-instance.ts";
import {
  decodeRunVerdict,
  type LayoutKernel,
  encodeRunInput,
  type CarriedRuns,
  type RunFrameInput,
  type RunFrameLookup,
  type RunMove,
  type RunScene,
  type RunVerdict,
} from "@brr/domain";
import {
  PLAN_PROTOCOL,
  RpcEndpoint,
  type PlanWorkerReply,
  type PlanWorkerRequest,
  type RpcPort,
} from "@brr/rpc";

export interface PlanWorkerPort extends RpcPort {
  addEventListener: RpcPort["addEventListener"] & ((type: "error", listener: () => void) => void);
}

export interface PlanWorkerLink {
  readonly port: PlanWorkerPort;
  readonly layout: Promise<WebAssembly.Module | null>;
}

interface Answer {
  verdict: RunVerdict | null;
  readonly moves: Map<string, boolean>;
  readonly revision: number;
}

type PlanEndpoint = RpcEndpoint<PlanWorkerRequest, PlanWorkerReply>;

const WORKER_STARTS_PER_QUESTION = 2;

function moveKey(move: RunMove): string {
  return `${move.axis}:${move.by}`;
}

class RunFrameJudge {
  private opened: Promise<PlanEndpoint | null> | null = null;
  private readonly listeners = new Set<() => void>();
  private outstanding = 0;
  private answers = 0;

  revision(): number {
    return this.answers;
  }

  private starter: (() => PlanWorkerLink) | null = null;

  prepare(starter: () => PlanWorkerLink): void {
    this.starter = starter;
  }

  busy(): boolean {
    return this.outstanding > 0;
  }

  subscribe<T extends object>(owner: T, listener: (owner: T) => void): void {
    const held = new WeakRef(owner);
    const listening = (): void => {
      const current = held.deref();
      if (current === undefined) this.listeners.delete(listening);
      else listener(current);
    };
    this.listeners.add(listening);
  }

  lookup(input: RunFrameInput): RunFrameLookup {
    const answers = new WeakMap<RunScene, Answer>();
    const asking = new WeakSet<RunScene>();
    return {
      verdict: (scene, moves) => {
        const stored = answers.get(scene);
        const known = stored?.revision === input.bodyRevision ? stored : undefined;
        const asked = moves.filter(
          (move) => known === undefined || !known.moves.has(moveKey(move)),
        );
        if ((known === undefined || asked.length > 0) && !asking.has(scene)) {
          asking.add(scene);
          const revision = input.bodyRevision;
          this.send(input, scene, asked, (verdict) => {
            asking.delete(scene);
            if (revision !== input.bodyRevision) {
              answers.delete(scene);
              this.changed();
              return;
            }
            const answer = known ?? { verdict, moves: new Map<string, boolean>(), revision };
            if (verdict !== null) {
              answer.verdict = verdict;
              asked.forEach((move, k) =>
                answer.moves.set(moveKey(move), verdict.moves[k] === true),
              );
            } else {
              asked.forEach((move) => answer.moves.set(moveKey(move), false));
            }
            answers.set(scene, answer);
            this.changed();
          });
        }
        if (known === undefined || known.verdict === null) return null;
        return {
          ...known.verdict,
          moves: moves.map((move) => known.moves.get(moveKey(move)) === true),
        };
      },
    };
  }

  private changed(): void {
    this.answers++;
    for (const listener of this.listeners) listener();
  }

  private open(): Promise<PlanEndpoint | null> {
    if (this.opened !== null) return this.opened;
    if (this.starter === null) return Promise.resolve(null);
    const { port, layout } = this.starter();
    const endpoint: PlanEndpoint = new RpcEndpoint(port, PLAN_PROTOCOL);
    const opened = layout.then((module) => {
      if (module === null) return null;
      endpoint.post({ kind: "layout", module });
      return endpoint;
    });
    port.addEventListener("error", () => {
      if (this.opened === opened) this.opened = null;
      endpoint.close(new Error("the plan worker stopped"));
    });
    this.opened = opened;
    return opened;
  }

  private async judge(
    input: RunFrameInput,
    scene: RunScene,
    moves: ReadonlyArray<RunMove>,
  ): Promise<RunVerdict | null> {
    for (let start = 0; start < WORKER_STARTS_PER_QUESTION; start++) {
      const encoded = encodeRunInput(scene, moves, input);
      const endpoint = await this.open();
      if (endpoint === null) return null;
      const reply = await endpoint
        .request({ kind: "judge", input: encoded }, [encoded.buffer])
        .catch(() => null);
      if (reply !== null) return reply.kind === "judged" ? decodeRunVerdict(reply.output) : null;
    }
    return null;
  }

  private send(
    input: RunFrameInput,
    scene: RunScene,
    moves: ReadonlyArray<RunMove>,
    done: (verdict: RunVerdict | null) => void,
  ): void {
    this.outstanding++;
    const settle = (verdict: RunVerdict | null): void => {
      this.outstanding--;
      done(verdict);
    };
    void this.judge(input, scene, moves).then(settle, () => settle(null));
  }
}

export const runJudge = new RunFrameJudge();

export function attachRunJudge(runs: CarriedRuns | null): CarriedRuns | null {
  if (runs !== null && runs.lookup === null) runs.lookup = runJudge.lookup(runs.input);
  return runs;
}
export function servePlanRequests(
  port: RpcPort,
  kernelOf: (module: WebAssembly.Module) => Promise<LayoutKernel>,
): void {
  const endpoint = new RpcEndpoint<PlanWorkerReply, PlanWorkerRequest>(port, PLAN_PROTOCOL);
  let kernel: Promise<LayoutKernel> | null = null;
  endpoint.listen((message, id) => {
    if (message.kind === "layout") {
      kernel = kernelOf(message.module);
      return;
    }
    (kernel ?? Promise.reject(new Error("the plan worker has no layout module")))
      .then((loaded) => {
        const output = loaded.runFrame(message.input);
        endpoint.reply(id, { kind: "judged", output }, [output.buffer]);
      })
      .catch((error: unknown) =>
        endpoint.reply(id, {
          kind: "failed",
          message: error instanceof Error ? error.message : String(error),
        }),
      );
  });
}

export function inProcessPlanWorker(): PlanWorkerPort {
  const channel = new MessageChannel();
  servePlanRequests(channel.port1, async (module) => layoutKernelOf(module));
  channel.port1.start();
  channel.port2.start();
  return channel.port2;
}
