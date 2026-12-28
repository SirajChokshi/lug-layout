import {
  decodeRunVerdict,
  encodeRunInput,
  type CarriedRuns,
  type RunFrameInput,
  type RunFrameLookup,
  type RunMove,
  type RunScene,
  type RunVerdict,
} from "@brr/domain";
export interface RunFrameLayout {
  runFrameJudge(input: Float64Array, fit?: true): Promise<Float64Array | null>;
  crossingCheck(input: Float64Array): Promise<Float64Array | null>;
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
  private layout: RunFrameLayout | null = null;
  private readonly listeners = new Set<() => void>();
  private outstanding = 0;
  private answers = 0;

  revision(): number {
    return this.answers;
  }

  prepare(layout: RunFrameLayout): void {
    this.layout = layout;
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

  async fitSurfaces(input: Float64Array): Promise<Float64Array | null> {
    try {
      return (await this.layout?.runFrameJudge(input, true)) ?? null;
    } catch {
      return null;
    }
  }

  async crossings(input: Float64Array): Promise<Float64Array> {
    this.outstanding++;
    try {
      const output = await this.layout?.crossingCheck(input);
      if (!output || output.length === 0)
        throw new Error("the layout worker couldn't check the crossings");
      return output;
    } finally {
      this.outstanding--;
    }
  }

  private changed(): void {
    this.answers++;
    for (const listener of this.listeners) listener();
  }

  private send(
    input: RunFrameInput,
    scene: RunScene,
    moves: ReadonlyArray<RunMove>,
    done: (verdict: RunVerdict | null) => void,
  ): void {
    this.outstanding++;
    const encoded = encodeRunInput(scene, moves, input);
    const layout = this.layout;
    void (layout === null ? Promise.resolve(null) : layout.runFrameJudge(encoded))
      .then((output) => (output === null ? null : decodeRunVerdict(output)))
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
