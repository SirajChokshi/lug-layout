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

export interface PlanWorkerLink {
  readonly port: RpcPort;
  readonly layout: Promise<WebAssembly.Module | null>;
}

interface Answer {
  verdict: RunVerdict | null;
  readonly moves: Map<string, boolean>;
  readonly revision: number;
}

function moveKey(move: RunMove): string {
  return `${move.axis}:${move.by}`;
}

class RunFrameJudge {
  private link: PlanWorkerLink | null = null;
  private endpoint: RpcEndpoint<PlanWorkerRequest, PlanWorkerReply> | null = null;
  private ready: Promise<boolean> | null = null;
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

  async crossings(input: Float64Array): Promise<Float64Array> {
    this.outstanding++;
    try {
      const open = await this.open();
      const endpoint = this.endpoint;
      if (!open || endpoint === null) throw new Error("the plan worker has no layout module");
      const reply = await endpoint.request({ kind: "crossings", input }, [input.buffer]);
      if (reply.kind === "failed") throw new Error(reply.message);
      return reply.output;
    } finally {
      this.outstanding--;
    }
  }

  private changed(): void {
    this.answers++;
    for (const listener of this.listeners) listener();
  }

  private open(): Promise<boolean> {
    if (this.ready !== null) return this.ready;
    if (this.link === null && this.starter !== null) this.link = this.starter();
    const link = this.link;
    if (link === null) return Promise.resolve(false);

    const endpoint = new RpcEndpoint<PlanWorkerRequest, PlanWorkerReply>(link.port, PLAN_PROTOCOL);
    this.endpoint = endpoint;
    this.ready = link.layout.then((module) => {
      if (module === null) return false;
      endpoint.post({ kind: "layout", module });
      return true;
    });
    return this.ready;
  }

  private send(
    input: RunFrameInput,
    scene: RunScene,
    moves: ReadonlyArray<RunMove>,
    done: (verdict: RunVerdict | null) => void,
  ): void {
    this.outstanding++;
    const encoded = encodeRunInput(scene, moves, input);
    void this.open()
      .then(async (open) => {
        const endpoint = this.endpoint;
        if (!open || endpoint === null) return null;
        const reply = await endpoint.request({ kind: "judge", input: encoded }, [encoded.buffer]);
        return reply.kind === "judged" ? decodeRunVerdict(reply.output) : null;
      })
      .then(
        (verdict) => {
          this.outstanding--;
          done(verdict);
        },
        () => {
          this.outstanding--;
          done(null);
        },
      );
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
        const output =
          message.kind === "crossings"
            ? loaded.crossingCheck(message.input)
            : loaded.runFrame(message.input);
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

export function inProcessPlanWorker(): RpcPort {
  const channel = new MessageChannel();
  servePlanRequests(channel.port1, async (module) => layoutKernelOf(module));
  channel.port1.start();
  channel.port2.start();
  return channel.port2;
}
