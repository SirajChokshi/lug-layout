import { errorText } from "./error-text.ts";
import { frameTurnKey, type FrameTurn } from "./turned-frame-file.ts";
import type { FrameVariantOutcome } from "./frame-variants.ts";

export interface TurnedFamily {
  readonly source: string;
  readonly sourceRot: number;
  readonly key: string;
  readonly compensation: readonly [number, number, number];
}

export type TurnedLookup =
  | { readonly kind: "variant"; readonly item: string }
  | { readonly kind: "building" }
  | { readonly kind: "refused"; readonly reason: string };

export interface TurnedFrameHost {
  build(source: string, turned: FrameTurn): Promise<FrameVariantOutcome>;
  fileShiftOf(item: string): readonly [number, number, number] | null;
  foldedOf(
    variantShift: readonly [number, number, number],
    folded: readonly [number, number, number],
  ): Promise<{
    readonly folded: readonly [number, number, number];
    readonly moved: boolean;
  } | null>;
  built(variant: string, held: string, sourceRot: number): void;
  refused(held: string): void;
}

const BUILDING: TurnedLookup = { kind: "building" };
const COMPENSATION_ROUNDS = 3;
export class TurnedFrames {
  private readonly families = new Map<string, TurnedFamily>();
  private readonly settled = new Map<string, TurnedLookup>();
  private readonly building = new Set<string>();

  constructor(private readonly host: TurnedFrameHost) {}

  familyOf(item: string): TurnedFamily | null {
    return this.families.get(item) ?? null;
  }

  variantFor(held: string, source: string, sourceRot: number, seat: FrameTurn): TurnedLookup {
    const key = `${source} ${sourceRot} ${frameTurnKey(seat)}`;
    const settled = this.settled.get(key);
    if (settled !== undefined) return settled;
    if (this.building.has(key)) return BUILDING;
    this.building.add(key);
    const compensation: [number, number, number] = [0, 0, 0];
    const family = { source, sourceRot, key, compensation };
    void this.build(source, seat, compensation).then(
      (outcome) => this.settle(key, family, held, outcome),
      (error: unknown) =>
        this.settle(key, family, held, {
          kind: "refused",
          reason: errorText(error),
        }),
    );
    return BUILDING;
  }

  private async build(
    source: string,
    seat: FrameTurn,
    compensation: [number, number, number],
  ): Promise<FrameVariantOutcome> {
    let outcome: FrameVariantOutcome = { kind: "refused", reason: "no turned copy was made" };
    for (let round = 0; round < COMPENSATION_ROUNDS; round++) {
      const shift = [0, 1, 2].map((k) => (seat.shift[k] ?? 0) - (compensation[k] ?? 0));
      outcome = await this.host.build(source, { turn: seat.turn, shift });
      if (outcome.kind === "refused") return outcome;
      const own = this.host.fileShiftOf(outcome.item);
      if (own === null) return { kind: "refused", reason: "the turned copy did not load" };
      const next = await this.host.foldedOf(own, compensation);
      if (next === null) return { kind: "refused", reason: "the layout engine is not loaded" };
      if (!next.moved) return outcome;
      compensation[0] = next.folded[0];
      compensation[1] = next.folded[1];
      compensation[2] = next.folded[2];
    }
    return { kind: "refused", reason: "the turned copy's frame did not settle" };
  }

  private settle(
    key: string,
    family: TurnedFamily,
    held: string,
    outcome: FrameVariantOutcome,
  ): void {
    this.building.delete(key);
    if (outcome.kind === "refused") {
      this.settled.set(key, { kind: "refused", reason: outcome.reason });
      this.host.refused(held);
      return;
    }
    const sourceRot = this.families.get(outcome.item)?.sourceRot ?? family.sourceRot;
    this.families.set(outcome.item, { ...family, sourceRot });
    this.settled.set(key, { kind: "variant", item: outcome.item });
    this.host.built(outcome.item, held, family.sourceRot);
  }
}
