import { FRAME_OFFSET_INTS, addFrameOffsets, frameOffsetKey } from "../connect/frame-snap.ts";
import { errorText } from "./error-text.ts";

export type FrameVariantOutcome =
  | { readonly kind: "added"; readonly item: string }
  | { readonly kind: "refused"; readonly reason: string };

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
const BUILDING: FrameVariantLookup = { kind: "building" };

export class FrameVariants {
  private readonly families = new Map<string, FrameFamily>();
  private readonly settled = new Map<string, FrameVariantLookup>();
  private readonly building = new Set<string>();
  private readonly target = new Int32Array(FRAME_OFFSET_INTS);

  constructor(private readonly host: FrameVariantHost) {}

  sourceOf(item: string): string {
    return this.families.get(item)?.source ?? item;
  }

  variantFor(held: string, residual: ArrayLike<number>): FrameVariantLookup {
    const family = this.families.get(held);
    const source = family?.source ?? held;
    addFrameOffsets(family?.offset ?? NO_OFFSET, residual, this.target);
    const key = `${source} ${frameOffsetKey(this.target)}`;
    const settled = this.settled.get(key);
    if (settled !== undefined) return settled;
    if (this.building.has(key)) return BUILDING;
    this.building.add(key);
    const offset = Int32Array.from(this.target);
    this.host.build(source, offset).then(
      (outcome) => this.settle(key, source, offset, held, outcome),
      (error: unknown) =>
        this.settle(key, source, offset, held, { kind: "refused", reason: errorText(error) }),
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
    this.building.delete(key);
    if (outcome.kind === "refused") {
      const refusal = { source, offsetSixteenths: offset, reason: outcome.reason };
      this.settled.set(key, { kind: "refused", refusal });
      this.host.refused(refusal, held);
      return;
    }
    this.families.set(outcome.item, { source, offset });
    this.settled.set(key, { kind: "variant", item: outcome.item });
    this.host.built(outcome.item, held);
  }
}
