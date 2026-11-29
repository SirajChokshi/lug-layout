import { FRAME_OFFSET_INTS, addFrameOffsets, frameOffsetKey } from "../connect/frame-snap.ts";
import { errorText } from "./error-text.ts";

export type FrameVariantOutcome =
  | { readonly kind: "added"; readonly item: string }
  | { readonly kind: "refused"; readonly reason: string };

export interface FrameVariantHost {
  build(source: string, offsetSixteenths: Int32Array): Promise<FrameVariantOutcome>;
  built(variant: string, forHeld: string): void;
  refused(source: string, offsetSixteenths: Int32Array, reason: string): void;
}

interface FrameFamily {
  readonly source: string;
  readonly offset: Int32Array;
}

const NO_OFFSET = new Int32Array(FRAME_OFFSET_INTS);

export class FrameVariants {
  private readonly families = new Map<string, FrameFamily>();
  private readonly variants = new Map<string, string>();
  private readonly refusals = new Set<string>();
  private readonly building = new Set<string>();
  private readonly target = new Int32Array(FRAME_OFFSET_INTS);

  constructor(private readonly host: FrameVariantHost) {}

  variantFor(held: string, residual: ArrayLike<number>): string | null {
    const family = this.families.get(held);
    const source = family?.source ?? held;
    addFrameOffsets(family?.offset ?? NO_OFFSET, residual, this.target);
    const key = `${source} ${frameOffsetKey(this.target)}`;
    const known = this.variants.get(key);
    if (known !== undefined) return known;
    if (this.refusals.has(key) || this.building.has(key)) return null;
    this.building.add(key);
    const offset = Int32Array.from(this.target);
    this.host.build(source, offset).then(
      (outcome) => this.settle(key, source, offset, held, outcome),
      (error: unknown) =>
        this.settle(key, source, offset, held, { kind: "refused", reason: errorText(error) }),
    );
    return null;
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
      this.refusals.add(key);
      this.host.refused(source, offset, outcome.reason);
      return;
    }
    this.families.set(outcome.item, { source, offset });
    this.variants.set(key, outcome.item);
    this.host.built(outcome.item, held);
  }
}
