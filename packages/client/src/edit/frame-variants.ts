import { FRAME_OFFSET_INTS, addFrameOffsets, frameOffsetKey } from "../connect/frame-snap.ts";
import { errorText } from "./error-text.ts";
import type { ImportRetry } from "./world-session.ts";

export type FrameVariantOutcome =
  | { readonly kind: "added"; readonly item: string }
  | { readonly kind: "refused"; readonly reason: string; readonly retry?: ImportRetry };

export interface FrameRefusal {
  readonly source: string;
  readonly offsetSixteenths: Int32Array;
  readonly reason: string;
}

export type FrameVariantLookup =
  | { readonly kind: "variant"; readonly item: string }
  | { readonly kind: "building" }
  | { readonly kind: "refused"; readonly refusal: FrameRefusal };

export interface FrameVariantHost {
  build(source: string, offsetSixteenths: Int32Array): Promise<FrameVariantOutcome>;
  built(variant: string, forHeld: string): void;
  refused(refusal: FrameRefusal, forHeld: string): void;
}

interface FrameFamily {
  readonly source: string;
  readonly offset: Int32Array;
}

const NO_OFFSET = new Int32Array(FRAME_OFFSET_INTS);
const NO_HELD = "";
const BUILDING: FrameVariantLookup = { kind: "building" };

function sameOffset(a: ArrayLike<number>, b: Int32Array): boolean {
  for (let d = 0; d < FRAME_OFFSET_INTS; d++) {
    if ((a[d] ?? 0) !== b[d]) return false;
  }
  return true;
}

export class FrameVariants {
  private readonly families = new Map<string, FrameFamily>();
  private readonly settled = new Map<string, FrameVariantLookup>();
  private readonly building = new Set<string>();
  private readonly target = new Int32Array(FRAME_OFFSET_INTS);
  private lastHeld: string | null = null;
  private readonly lastResidual = new Int32Array(FRAME_OFFSET_INTS);
  private lastLookup: FrameVariantLookup = BUILDING;
  private unanswered: string | null = null;
  private onSeat = false;

  constructor(private readonly host: FrameVariantHost) {}

  sourceOf(item: string): string {
    return this.families.get(item)?.source ?? item;
  }

  standsAt(item: string, offset: Int32Array): boolean {
    addFrameOffsets(NO_OFFSET, offset, this.target);
    return sameOffset(this.families.get(item)?.offset ?? NO_OFFSET, this.target);
  }

  recall(item: string, source: string, offset: Int32Array): void {
    this.families.set(item, { source, offset });
    this.settled.set(`${source} ${frameOffsetKey(offset)}`, { kind: "variant", item });
    this.lastHeld = null;
  }

  variantOf(source: string, offset: ArrayLike<number>): FrameVariantLookup {
    return this.lookUp(source, offset, NO_HELD);
  }

  startAim(): void {
    if (!this.onSeat) this.forgetUnanswered();
    this.onSeat = false;
  }

  variantFor(held: string, residual: ArrayLike<number>): FrameVariantLookup {
    this.onSeat = true;
    if (held === this.lastHeld && sameOffset(residual, this.lastResidual)) return this.lastLookup;
    const lookup = this.lookUp(held, residual);
    this.lastHeld = held;
    for (let d = 0; d < FRAME_OFFSET_INTS; d++) this.lastResidual[d] = residual[d] ?? 0;
    this.lastLookup = lookup;
    return lookup;
  }

  private lookUp(held: string, residual: ArrayLike<number>, forHeld = held): FrameVariantLookup {
    const family = this.families.get(held);
    const source = family?.source ?? held;
    addFrameOffsets(family?.offset ?? NO_OFFSET, residual, this.target);
    const key = `${source} ${frameOffsetKey(this.target)}`;
    if (forHeld !== NO_HELD && key !== this.unanswered) this.forgetUnanswered();
    const settled = this.settled.get(key);
    if (settled !== undefined) return settled;
    if (this.building.has(key)) return BUILDING;
    this.building.add(key);
    const offset = Int32Array.from(this.target);
    this.host.build(source, offset).then(
      (outcome) => this.settle(key, source, offset, forHeld, outcome),
      (error: unknown) =>
        this.settle(key, source, offset, forHeld, { kind: "refused", reason: errorText(error) }),
    );
    return BUILDING;
  }

  private settle(
    key: string,
    source: string,
    offset: Int32Array,
    held: string,
    outcome: FrameVariantOutcome,
  ): void {
    this.lastHeld = null;
    this.building.delete(key);
    if (outcome.kind === "refused") {
      const refusal = { source, offsetSixteenths: offset, reason: outcome.reason };
      this.settled.set(key, { kind: "refused", refusal });
      this.host.refused(refusal, held);
      if (outcome.retry !== undefined && held !== NO_HELD) this.keepWhileOnSeat(key);
      return;
    }
    this.families.set(outcome.item, { source, offset });
    this.settled.set(key, { kind: "variant", item: outcome.item });
    this.host.built(outcome.item, held);
  }

  private keepWhileOnSeat(key: string): void {
    this.forgetUnanswered();
    this.unanswered = key;
    this.lastHeld = null;
  }

  private forgetUnanswered(): void {
    if (this.unanswered === null) return;
    this.settled.delete(this.unanswered);
    this.unanswered = null;
    this.lastHeld = null;
  }
}
