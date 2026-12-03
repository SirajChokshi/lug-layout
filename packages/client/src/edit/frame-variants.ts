import {
  IDENTITY_ORIENTATION,
  orient,
  orientationWith,
  orientedAxis,
  type Orientation,
} from "@brr/domain";
import { FRAME_OFFSET_INTS, addFrameOffsets, frameOffsetKey } from "../connect/frame-snap.ts";
import { errorText } from "./error-text.ts";

export type FrameVariantOutcome =
  | { readonly kind: "added"; readonly item: string }
  | { readonly kind: "refused"; readonly reason: string };

export interface FrameRefusal {
  readonly source: string;
  readonly offsetSixteenths: Int32Array;
  readonly orientation: Orientation;
  readonly reason: string;
}

export type FrameVariantLookup =
  | { readonly kind: "variant"; readonly item: string }
  | { readonly kind: "building" }
  | { readonly kind: "refused"; readonly refusal: FrameRefusal };

export interface FrameVariantHost {
  build(
    source: string,
    offsetSixteenths: Int32Array,
    orientation: Orientation,
  ): Promise<FrameVariantOutcome>;
  built(variant: string, forHeld: string): void;
  refused(refusal: FrameRefusal, forHeld: string): void;
}

interface FrameFamily {
  readonly source: string;
  readonly offset: Int32Array;
  readonly orientation: Orientation;
}

function composed(after: Orientation, before: Orientation): Orientation {
  return orientationWith(orientedAxis(after, before.x), orientedAxis(after, before.y));
}

const NO_OFFSET = new Int32Array(FRAME_OFFSET_INTS);
const BUILDING: FrameVariantLookup = { kind: "building" };

export class FrameVariants {
  private readonly families = new Map<string, FrameFamily>();
  private readonly settled = new Map<string, FrameVariantLookup>();
  private readonly building = new Set<string>();
  private readonly target = new Int32Array(FRAME_OFFSET_INTS);
  private readonly carried = new Int32Array(FRAME_OFFSET_INTS);

  constructor(private readonly host: FrameVariantHost) {}

  orientationOf(held: string): Orientation {
    return this.families.get(held)?.orientation ?? IDENTITY_ORIENTATION;
  }

  variantFor(
    held: string,
    residual: ArrayLike<number>,
    turn: Orientation = IDENTITY_ORIENTATION,
  ): FrameVariantLookup {
    const family = this.families.get(held);
    const source = family?.source ?? held;
    const before = family?.offset ?? NO_OFFSET;
    orient(turn, before[0] ?? 0, before[1] ?? 0, before[2] ?? 0, this.carried);
    addFrameOffsets(this.carried, residual, this.target);
    const orientation = composed(turn, family?.orientation ?? IDENTITY_ORIENTATION);
    const key = `${source} ${orientation.index} ${frameOffsetKey(this.target)}`;
    const settled = this.settled.get(key);
    if (settled !== undefined) return settled;
    if (this.building.has(key)) return BUILDING;
    this.building.add(key);
    const offset = Int32Array.from(this.target);
    this.host.build(source, offset, orientation).then(
      (outcome) => this.settle(key, { source, offset, orientation }, held, outcome),
      (error: unknown) =>
        this.settle(key, { source, offset, orientation }, held, {
          kind: "refused",
          reason: errorText(error),
        }),
    );
    return BUILDING;
  }

  private settle(
    key: string,
    family: FrameFamily,
    held: string,
    outcome: FrameVariantOutcome,
  ): void {
    this.building.delete(key);
    const { source, offset, orientation } = family;
    if (outcome.kind === "refused") {
      const refusal = { source, offsetSixteenths: offset, orientation, reason: outcome.reason };
      this.settled.set(key, { kind: "refused", refusal });
      this.host.refused(refusal, held);
      return;
    }
    this.families.set(outcome.item, family);
    this.settled.set(key, { kind: "variant", item: outcome.item });
    this.host.built(outcome.item, held);
  }
}
