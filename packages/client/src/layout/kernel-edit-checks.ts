import {
  ownedEndsWords,
  writeOwnedEnds,
  type ConnectionSolver,
  type EditCheckOp,
  type KernelRestFaces,
  type LayoutKernel,
  type ModelConnectors,
} from "@brr/domain";
import type { KernelBodyIndex } from "./kernel-body-index.ts";

const HEADER_WORDS = 4;
const NO_GENERATION = -1;

export class KernelEditChecks {
  private readonly tracked = new Map<number, ModelConnectors>();
  private readonly pending = new Set<number>();
  private generation = NO_GENERATION;
  private answer = new Int32Array(16);
  private readonly noPartners = new Int32Array(1);
  private count = 0;
  private registrations = 0;
  private words = 0;
  private at = 0;
  private view: Uint32Array = new Uint32Array(0);

  constructor(
    private readonly kernel: LayoutKernel,
    private readonly solver: ConnectionSolver,
    readonly bodies: KernelBodyIndex,
    private readonly rests: KernelRestFaces,
  ) {}

  get answered(): number {
    return this.count;
  }

  track(owner: number, model: ModelConnectors): void {
    if (model.trackEndCount === 0) {
      this.untrack(owner);
      return;
    }
    this.tracked.set(owner, model);
    this.pending.add(owner);
    this.sync();
  }

  untrack(owner: number): void {
    if (this.tracked.delete(owner)) {
      this.pending.add(owner);
      this.sync();
    }
    this.kernel.settleMemory();
  }

  clear(): void {
    this.tracked.forEach(this.forget);
    this.tracked.clear();
    this.generation = NO_GENERATION;
    if (this.pending.size > 0) this.sync();
    else this.kernel.settleMemory();
  }

  networkChanged(): void {
    this.tracked.forEach(this.again);
    if (this.pending.size > 0) this.sync();
    else this.kernel.settleMemory();
  }

  private sync(): void {
    const answer = this.answer;
    const count = this.count;
    this.run("partners", this.noPartners, 1);
    this.answer = answer;
    this.count = count;
    this.kernel.settleMemory();
  }

  private readonly forget = (_model: ModelConnectors, owner: number): void => {
    this.pending.add(owner);
  };

  private readonly measure = (owner: number): void => {
    this.registrations++;
    const model = this.tracked.get(owner);
    this.words += model === undefined ? 2 : ownedEndsWords(model);
  };

  private readonly write = (owner: number): void => {
    const model = this.tracked.get(owner);
    if (model === undefined) {
      this.view[this.at++] = owner;
      this.view[this.at++] = 0;
    } else {
      this.at = writeOwnedEnds(this.view, this.at, owner, model);
    }
  };

  private readonly again = (_model: ModelConnectors, owner: number): void => {
    this.pending.add(owner);
  };

  run(op: EditCheckOp, payload: Int32Array, length: number): Int32Array {
    this.registrations = 0;
    this.words = HEADER_WORDS;
    this.pending.forEach(this.measure);
    const staging = this.kernel.editsStaging(this.words + length);
    this.view = staging.words;
    this.at = staging.at;
    const view = this.view;
    view[this.at++] = this.solver.engine.handle;
    view[this.at++] = this.rests.index;
    view[this.at++] = this.bodies.world;
    view[this.at++] = this.registrations;
    this.pending.forEach(this.write);
    const at = this.at;
    for (let i = 0; i < length; i++) view[at + i] = payload[i] ?? 0;
    const answered = this.kernel.edits(op, this.words + length);
    const rows = this.kernel.rows(answered);
    const generation = (rows[0] ?? 0) >>> 0;
    if (this.pending.size > 0) this.pending.clear();
    if (generation !== this.generation) {
      const stale = this.generation !== NO_GENERATION;
      this.generation = generation;
      if (stale && this.tracked.size > 0) {
        this.tracked.forEach(this.again);
        return this.run(op, payload, length);
      }
    }
    const count = answered - 1;
    if (this.answer.length < count) this.answer = new Int32Array(count * 2);
    for (let i = 0; i < count; i++) this.answer[i] = rows[i + 1] ?? 0;
    this.count = count;
    return this.answer;
  }
}
