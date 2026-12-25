import {
  decodeRunVerdict,
  encodeRunInput,
  PlanKernel,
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
  readonly engine: () => Promise<WebAssembly.Module | null>;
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
          const unasked = (): boolean => asking.delete(scene);
          this.send(input, scene, asked, unasked, (verdict) => {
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

  private open(): Promise<boolean> {
    if (this.ready !== null) return this.ready;
    if (this.link === null && this.starter !== null) this.link = this.starter();
    const link = this.link;
    if (link === null) return Promise.resolve(false);

    this.endpoint ??= new RpcEndpoint<PlanWorkerRequest, PlanWorkerReply>(link.port, PLAN_PROTOCOL);
    const endpoint = this.endpoint;
    this.ready = link.engine().then(
      (module) => {
        if (module === null) return false;
        endpoint.post({ kind: "engine", module });
        return true;
      },
      (error: unknown) => {
        this.ready = null;
        throw error;
      },
    );
    return this.ready;
  }

  private send(
    input: RunFrameInput,
    scene: RunScene,
    moves: ReadonlyArray<RunMove>,
    unasked: () => void,
    done: (verdict: RunVerdict | null) => void,
  ): void {
    this.outstanding++;
    const encoded = encodeRunInput(scene, moves, input);
    const settle = (verdict: RunVerdict | null): void => {
      this.outstanding--;
      done(verdict);
    };
    void this.open().then(
      (open) => {
        const endpoint = this.endpoint;
        if (!open || endpoint === null) return settle(null);
        return endpoint
          .request({ kind: "judge", input: encoded }, [encoded.buffer])
          .then((reply) => (reply.kind === "judged" ? decodeRunVerdict(reply.output) : null))
          .then(settle, () => settle(null));
      },
      () => {
        this.outstanding--;
        unasked();
      },
    );
  }
}

export const runJudge = new RunFrameJudge();

export function attachRunJudge(runs: CarriedRuns | null): CarriedRuns | null {
  if (runs !== null && runs.lookup === null) runs.lookup = runJudge.lookup(runs.input);
  return runs;
}

export function inProcessPlanWorker(): RpcPort {
  const channel = new MessageChannel();
  const endpoint = new RpcEndpoint<PlanWorkerReply, PlanWorkerRequest>(
    channel.port1,
    PLAN_PROTOCOL,
  );
  let kernel: Promise<PlanKernel> | null = null;
  endpoint.listen((message, id) => {
    if (message.kind === "engine") {
      kernel = WebAssembly.instantiate(message.module).then(
        (instance) => new PlanKernel(instance.exports),
      );
      return;
    }
    (kernel ?? Promise.reject(new Error("the plan worker has no plan module")))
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
  channel.port1.start();
  channel.port2.start();
  return channel.port2;
}
