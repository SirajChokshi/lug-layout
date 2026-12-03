export interface ReasonSpot {
  readonly x: number;
  readonly z: number;
  readonly yPlates: number;
}

export type ReasonBlocker =
  | { readonly kind: "model"; readonly id: number }
  | { readonly kind: "piece"; readonly index: number }
  | { readonly kind: "train"; readonly label: string }
  | { readonly kind: "layer"; readonly id: number };

export type ReasonRemedy =
  | { readonly kind: "turn"; readonly quarterTurns: number }
  | { readonly kind: "onto-rails" }
  | { readonly kind: "clear"; readonly blocker: ReasonBlocker };

export type NoFacts = Readonly<Record<never, never>>;

export interface Reason<Code extends string = string, Facts extends object = NoFacts> {
  readonly code: Code;
  readonly facts: Facts;
  readonly blockers: ReadonlyArray<ReasonBlocker>;
  readonly at: ReasonSpot | null;
  readonly remedies: ReadonlyArray<ReasonRemedy>;
}

export interface ReasonParts {
  readonly blockers?: ReadonlyArray<ReasonBlocker>;
  readonly at?: ReasonSpot | null;
  readonly remedies?: ReadonlyArray<ReasonRemedy>;
}

const NO_BLOCKERS: ReadonlyArray<ReasonBlocker> = [];
const NO_REMEDIES: ReadonlyArray<ReasonRemedy> = [];
const NO_FACTS: NoFacts = {};

export function reasonOf<Code extends string>(code: Code, parts?: ReasonParts): Reason<Code>;
export function reasonOf<Code extends string, Facts extends object>(
  code: Code,
  parts: ReasonParts,
  facts: Facts,
): Reason<Code, Facts>;
export function reasonOf<Code extends string, Facts extends object>(
  code: Code,
  parts: ReasonParts = {},
  facts?: Facts,
): Reason<Code, Facts | NoFacts> {
  return {
    code,
    facts: facts ?? NO_FACTS,
    blockers: parts.blockers ?? NO_BLOCKERS,
    at: parts.at ?? null,
    remedies: parts.remedies ?? NO_REMEDIES,
  };
}
