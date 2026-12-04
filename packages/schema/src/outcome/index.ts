import * as v from "valibot";

export const CORE_NAMESPACE = "core";
export const MAX_SUBJECT_ID_LENGTH = 256;

const CODE_PATTERN = /^[a-z][a-z0-9-]{0,31}:[a-z][a-z0-9-]{0,63}$/u;

export type CodeText = `${string}:${string}`;

export const PLACEMENT_SUBJECT = "core:placement";
export const CONNECTOR_SUBJECT = "core:connector";
export const PART_SUBJECT = "core:part";
export const SECTION_SUBJECT = "core:section";

export const CORE_REASON = {
  collides: "core:collides",
  noSupport: "core:no-support",
  shapesPending: "core:shapes-pending",
  shapeMissing: "core:shape-missing",
  connectorsPending: "core:connectors-pending",
  emptyFile: "core:empty-file",
  notLdraw: "core:not-ldraw",
  damagedLines: "core:damaged-lines",
  noParts: "core:no-parts",
  submodelLoop: "core:submodel-loop",
  submodelTooDeep: "core:submodel-too-deep",
  offGrid: "core:off-grid",
  bakeFailed: "core:bake-failed",
  nothingDrawn: "core:nothing-drawn",
} as const;
export type CoreReasonCode = (typeof CORE_REASON)[keyof typeof CORE_REASON];

export const CORE_REMEDY = {
  turn: "core:turn",
  clear: "core:clear",
  copyAgain: "core:copy-again",
} as const;

export const SIXTEENTHS_OF_A_TURN = 16;

export const Code = v.pipe(
  v.string(),
  v.regex(CODE_PATTERN, "is not a code: namespace:name in lowercase letters, digits and '-'"),
  v.transform((text) => text as CodeText),
);

export const Subject = v.strictObject({
  kind: Code,
  id: v.pipe(v.string(), v.minLength(1), v.maxLength(MAX_SUBJECT_ID_LENGTH)),
  name: v.optional(v.string()),
});
export type Subject = v.InferOutput<typeof Subject>;

const Sixteenths = v.pipe(v.number(), v.safeInteger());

export const Place = v.strictObject({ x: Sixteenths, y: Sixteenths, z: Sixteenths });
export type Place = v.InferOutput<typeof Place>;

const Count = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(0xffff_ffff));

const Turn = v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(SIXTEENTHS_OF_A_TURN - 1));

export const NO_REMEDIES = "lists no remedies; leave the list out when there are none";

export const Remedy = v.strictObject({
  code: Code,
  subjects: v.array(Subject),
  turn: v.optional(Turn),
});
export type Remedy = v.InferOutput<typeof Remedy>;

export const Reason = v.strictObject({
  code: Code,
  subjects: v.array(Subject),
  at: v.optional(Place),
  count: v.optional(Count),
  detail: v.optional(v.string()),
  remedies: v.optional(v.pipe(v.array(Remedy), v.minLength(1, NO_REMEDIES))),
});
export type Reason = v.InferOutput<typeof Reason>;

export const Change = v.variant("kind", [
  v.strictObject({ kind: v.literal("added"), subject: Subject }),
  v.strictObject({ kind: v.literal("removed"), subject: Subject }),
  v.strictObject({ kind: v.literal("replaced"), subject: Subject, by: Subject }),
  v.strictObject({ kind: v.literal("moved"), subject: Subject }),
  v.strictObject({ kind: v.literal("joined"), subject: Subject, with: Subject }),
  v.strictObject({ kind: v.literal("unjoined"), subject: Subject, with: Subject }),
  v.strictObject({
    kind: v.literal("skipped"),
    subject: v.optional(Subject),
    count: Count,
    reason: Count,
  }),
  v.strictObject({ kind: v.literal("extension"), code: Code, subjects: v.array(Subject) }),
]);
export type Change = v.InferOutput<typeof Change>;

export const OUTCOME_STATUSES = ["applied", "partly-applied", "refused", "no-change"] as const;
export type OutcomeStatus = (typeof OUTCOME_STATUSES)[number];
export type IfNothing = "refused" | "no-change";

const STATUS_WORDS: Readonly<Record<OutcomeStatus, string>> = {
  applied: "applied",
  "partly-applied": "partly applied",
  refused: "refused",
  "no-change": "no change",
};

export interface OutcomeParts {
  readonly status: OutcomeStatus;
  readonly changes: ReadonlyArray<Change>;
  readonly reasons: ReadonlyArray<Reason>;
}

export function isEffective(change: Change): boolean {
  return change.kind !== "skipped";
}

function isCore(code: CodeText): boolean {
  return code.startsWith(`${CORE_NAMESPACE}:`);
}

function changeIssue(change: Change, at: number, reasons: number): string | null {
  if (change.kind === "extension" && isCore(change.code)) {
    return `change ${at} is an extension in the core namespace; core kinds have their own variants`;
  }
  if (change.kind !== "skipped") return null;
  if (change.count === 0) return `change ${at} skips nothing`;
  if (change.reason >= reasons) {
    return `change ${at} names reason ${change.reason}, but the outcome lists ${reasons}`;
  }
  return null;
}

export function outcomeIssue({ status, changes, reasons }: OutcomeParts): string | null {
  for (const [at, change] of changes.entries()) {
    const issue = changeIssue(change, at, reasons.length);
    if (issue !== null) return issue;
  }
  const effective = changes.some(isEffective);
  const skipped = changes.findIndex((change) => !isEffective(change));
  switch (status) {
    case "applied":
      if (!effective) return "an outcome marked applied changes nothing";
      if (skipped >= 0) {
        return `change ${skipped} skips something, so the outcome is partly applied, not applied`;
      }
      return null;
    case "partly-applied":
      if (!effective) return "an outcome marked partly applied changes nothing";
      if (skipped < 0) return "an outcome marked partly applied skips nothing";
      return null;
    case "refused":
    case "no-change":
      if (effective) return `an outcome marked ${STATUS_WORDS[status]} carries a change`;
      if (reasons.length === 0) return `an outcome marked ${STATUS_WORDS[status]} gives no reason`;
      return null;
    default: {
      const unhandled: never = status;
      throw new Error(`unhandled status ${String(unhandled)}`);
    }
  }
}

export const Outcome = v.pipe(
  v.strictObject({
    status: v.picklist(OUTCOME_STATUSES),
    changes: v.array(Change),
    reasons: v.array(Reason),
  }),
  v.rawCheck(({ dataset, addIssue }) => {
    if (!dataset.typed) return;
    const issue = outcomeIssue(dataset.value);
    if (issue !== null) addIssue({ message: issue });
  }),
);
export type Outcome = v.InferOutput<typeof Outcome>;

export function settledStatus(changes: ReadonlyArray<Change>, ifNothing: IfNothing): OutcomeStatus {
  const effective = changes.some(isEffective);
  if (!effective) return ifNothing;
  return changes.some((change) => !isEffective(change)) ? "partly-applied" : "applied";
}

export function settleOutcome(
  changes: ReadonlyArray<Change>,
  reasons: ReadonlyArray<Reason>,
  ifNothing: IfNothing,
): Outcome {
  const settled = { status: settledStatus(changes, ifNothing), changes, reasons };
  const issue = outcomeIssue(settled);
  if (issue !== null) throw new Error(issue);
  return { status: settled.status, changes: [...changes], reasons: [...reasons] };
}

export function refusedOutcome(why: Reason): Outcome {
  return { status: "refused", changes: [], reasons: [why] };
}

export function unchangedOutcome(why: Reason): Outcome {
  return { status: "no-change", changes: [], reasons: [why] };
}

export function reasonFor(code: CodeText, subjects: ReadonlyArray<Subject> = []): Reason {
  return { code, subjects: [...subjects] };
}

export class ReasonError extends Error {
  readonly reason: Reason;

  constructor(reason: Reason, message: string) {
    super(message);
    this.name = "ReasonError";
    this.reason = reason;
  }
}

export function reasonOfError(error: unknown): Reason | null {
  return error instanceof ReasonError ? error.reason : null;
}
