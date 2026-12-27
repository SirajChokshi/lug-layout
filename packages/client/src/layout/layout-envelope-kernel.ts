import type {
  EnvelopeReply,
  KernelClearance,
  KernelGuideway,
  KernelTrainSection,
} from "@brr/domain";
import { inject, injectable } from "inversify";
import { LAYOUT_LINK } from "../tokens.ts";
import type { LayoutLink } from "./layout-link.ts";

export interface GuidewayResult {
  readonly refused: ReadonlyArray<number>;
  readonly failed: string | null;
}

export interface EnvelopeResult {
  readonly made: boolean;
  readonly failed: string | null;
}

export interface EnvelopeKernel {
  guidewayNew(guideway: KernelGuideway): number;
  guidewayResult(handle: number): GuidewayResult | null;
  guidewayDrop(handle: number): void;
  envelopeNew(guideway: number, sections: ReadonlyArray<KernelTrainSection>): number;
  envelopeResult(handle: number): EnvelopeResult | null;
  envelopeDrop(handle: number): void;
  envelopeCheckStart(
    handle: number,
    boxes: Float64Array,
    count: number,
    budget: number,
    units: number,
  ): KernelClearance | null;
  envelopeCheckResume(handle: number, units: number): KernelClearance | null;
  envelopeChecksStart(
    handle: number,
    boxes: Float64Array,
    counts: Int32Array,
    budget: number,
    units: number,
  ): ReadonlyArray<KernelClearance> | null;
  envelopeChecksResume(handle: number): ReadonlyArray<KernelClearance> | null;
  envelopeOutline(handle: number, stepLdu: number, pairs: number): Float64Array | null;
  envelopeOutlineRoutes(count: number): Uint32Array;
  envelopePassing(
    handle: number,
    guideway: number,
    budget: number,
    units: number,
  ): Float64Array | null;
}

interface Outlined {
  readonly segments: Float64Array;
  readonly routes: Uint32Array;
}

interface Job<T> {
  readonly job: number;
  readonly stepLdu: number;
  answer: T | null;
  verdicts?: KernelClearance[];
  received?: number;
}

@injectable()
export class LayoutEnvelopeKernel implements EnvelopeKernel {
  private nextHandle = 1;
  private readonly guideways = new Map<number, GuidewayResult | null>();
  private readonly envelopes = new Map<number, EnvelopeResult | null>();
  private readonly checks = new Map<number, Job<KernelClearance>>();
  private readonly outlines = new Map<number, Job<Outlined>>();
  private readonly passings = new Map<
    number,
    Job<{ readonly result: Float64Array; readonly failed: string | null }>
  >();
  private routes: Uint32Array = new Uint32Array(0);

  constructor(@inject(LAYOUT_LINK) private readonly link: LayoutLink) {
    link.onEnvelopeReply(this.replied);
  }

  private readonly replied = (reply: EnvelopeReply): void => {
    switch (reply.kind) {
      case "guideway":
        if (this.guideways.has(reply.handle)) {
          this.guideways.set(reply.handle, { refused: reply.refused, failed: reply.failed });
        }
        return;
      case "envelope":
        if (this.envelopes.has(reply.handle)) {
          this.envelopes.set(reply.handle, { made: reply.made, failed: reply.failed });
        }
        return;
      case "clearance":
        if (reply.verdict.kind === "cancelled") return;
        for (const job of this.checks.values()) {
          if (job.job !== reply.job) continue;
          if (!reply.more) job.answer = reply.verdict;
          if (reply.verdicts === undefined) continue;
          const received = job.received ?? 0;
          const from = reply.from ?? 0;
          const fresh = reply.verdicts.slice(Math.max(0, received - from));
          (job.verdicts ??= []).push(...fresh);
          job.received = received + fresh.length;
        }
        return;
      case "outline":
        for (const job of this.outlines.values()) {
          if (job.job === reply.job)
            job.answer = { segments: reply.segments, routes: reply.routes };
        }
        return;
      case "passing":
        for (const job of this.passings.values()) {
          if (job.job === reply.job) job.answer = { result: reply.result, failed: reply.failed };
        }
        return;
      default: {
        const unhandled: never = reply;
        throw new Error(`unhandled envelope reply ${String(unhandled)}`);
      }
    }
  };

  guidewayNew(guideway: KernelGuideway): number {
    const handle = this.nextHandle++;
    this.guideways.set(handle, null);
    this.link.envelopes({ op: "guideway", handle, guideway });
    return handle;
  }

  guidewayResult(handle: number): GuidewayResult | null {
    return this.guideways.get(handle) ?? null;
  }

  guidewayDrop(handle: number): void {
    this.guideways.delete(handle);
    this.link.envelopes({ op: "dropGuideway", handle });
  }

  envelopeNew(guideway: number, sections: ReadonlyArray<KernelTrainSection>): number {
    const handle = this.nextHandle++;
    this.envelopes.set(handle, null);
    this.link.envelopes({ op: "envelope", handle, guideway, sections });
    return handle;
  }

  envelopeResult(handle: number): EnvelopeResult | null {
    return this.envelopes.get(handle) ?? null;
  }

  envelopeDrop(handle: number): void {
    this.envelopes.delete(handle);
    this.checks.delete(handle);
    this.outlines.delete(handle);
    this.passings.delete(handle);
    this.link.envelopes({ op: "dropEnvelope", handle });
  }

  envelopeCheckStart(
    handle: number,
    boxes: Float64Array,
    count: number,
    budget: number,
    units: number,
  ): KernelClearance | null {
    const job = this.nextHandle++;
    this.checks.set(handle, { job, stepLdu: 0, answer: null });
    this.link.envelopes({ op: "check", handle, job, boxes: boxes.slice(), count, budget, units });
    return this.envelopeCheckResume(handle, units);
  }

  envelopeCheckResume(handle: number, _units: number): KernelClearance | null {
    const check = this.checks.get(handle);
    if (!check || check.answer === null) return null;
    this.checks.delete(handle);
    return check.answer;
  }

  envelopeChecksStart(
    handle: number,
    boxes: Float64Array,
    counts: Int32Array,
    budget: number,
    units: number,
  ): ReadonlyArray<KernelClearance> | null {
    const job = this.nextHandle++;
    this.checks.set(handle, { job, stepLdu: 0, answer: null });
    this.link.envelopes({ op: "check", handle, job, boxes, count: 0, counts, budget, units });
    return this.envelopeChecksResume(handle);
  }

  envelopeChecksResume(handle: number): ReadonlyArray<KernelClearance> | null {
    const check = this.checks.get(handle);
    if (check === undefined) return null;
    const verdicts = check.verdicts ?? [];
    if (check.answer === null) {
      if (verdicts.length === 0) return null;
      check.verdicts = [];
      return verdicts;
    }
    this.checks.delete(handle);
    return verdicts;
  }

  envelopeOutline(handle: number, stepLdu: number, pairs: number): Float64Array | null {
    let outline = this.outlines.get(handle);
    if (!outline || outline.stepLdu !== stepLdu) {
      outline = { job: this.nextHandle++, stepLdu, answer: null };
      this.outlines.set(handle, outline);
      this.link.envelopes({ op: "outline", handle, job: outline.job, stepLdu, pairs });
    }
    if (outline.answer === null) return null;
    this.outlines.delete(handle);
    this.routes = outline.answer.routes;
    return outline.answer.segments;
  }

  envelopeOutlineRoutes(count: number): Uint32Array {
    return this.routes.subarray(0, count);
  }

  envelopePassing(
    handle: number,
    guideway: number,
    budget: number,
    units: number,
  ): Float64Array | null {
    let passing = this.passings.get(handle);
    if (!passing) {
      passing = { job: this.nextHandle++, stepLdu: 0, answer: null };
      this.passings.set(handle, passing);
      this.link.envelopes({ op: "passing", handle, guideway, job: passing.job, budget, units });
    }
    if (passing.answer === null) return null;
    this.passings.delete(handle);
    if (passing.answer.failed !== null) throw new Error(passing.answer.failed);
    return passing.answer.result;
  }
}
