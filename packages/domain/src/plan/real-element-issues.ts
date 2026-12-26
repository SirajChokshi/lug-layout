import {
  FACT_EXPLAINED_NEVER_PRODUCED,
  FACT_NEVER_PRODUCED,
  FACT_SET_DRAWN_NEVER_PRODUCED,
  FACT_UNVERIFIABLE_ELEMENTS,
} from "./plan-facts.ts";
import type {
  IssueSeverity,
  OffTable,
  PlacementKey,
  PlanIssue,
  PlanPlacement,
} from "./plan-rules.ts";

export type RealElementsRuleId = "realElements" | "realElementsUnverifiable";

export interface RealElementsDescription {
  readonly neverProduced: ReadonlyArray<string>;
  readonly explained: ReadonlyArray<string>;
  readonly unverifiable: ReadonlyArray<string>;
  readonly officialSet: string | null;
}

export type ElementsDescriber = (ref: string) => RealElementsDescription | null;

export interface PlacedRealElements {
  readonly realElements?: RealElementsDescription | null;
}

const ON_THE_TABLES: OffTable = {
  overhangMm: 0,
  overhangShownMm: 0,
  nearestTableMm: 0,
  entirelyOffTables: false,
  offTableMm2: 0,
};

export function realElementsIssueCount(facts: Int32Array, at: number): number {
  let count = 0;
  if ((facts[at + FACT_NEVER_PRODUCED] ?? 0) > 0) count++;
  if ((facts[at + FACT_SET_DRAWN_NEVER_PRODUCED] ?? 0) > 0) count++;
  if ((facts[at + FACT_EXPLAINED_NEVER_PRODUCED] ?? 0) > 0) count++;
  if ((facts[at + FACT_UNVERIFIABLE_ELEMENTS] ?? 0) > 0) count++;
  return count;
}

function pairsText(count: number, was: string, were: string): string {
  return count === 1
    ? `1 part and colour pair that ${was}`
    : `${count} part and colour pairs that ${were}`;
}

function listedText(pairs: ReadonlyArray<string> | undefined): string {
  return pairs && pairs.length > 0 ? `: ${pairs.join("; ")}` : "";
}

function neverProducedText(
  label: string,
  count: number,
  pairs: ReadonlyArray<string> | undefined,
): string {
  return `${label} uses ${pairsText(count, "was never produced", "were never produced")}${listedText(pairs)}.`;
}

function setDrawnText(
  label: string,
  count: number,
  described: RealElementsDescription | null | undefined,
): string {
  const set = described?.officialSet ?? null;
  const sold = set === null ? "Its set is" : `Set ${set} is`;
  return `${label} is drawn with ${pairsText(count, "was never produced", "were never produced")}${listedText(described?.neverProduced)}. ${sold} sold with its own parts, so build it from the set.`;
}

interface RealElementsIssue extends PlanIssue {
  readonly pairs: number;
}

export function realElementPairs(issue: PlanIssue): number | null {
  return "pairs" in issue && typeof issue.pairs === "number" ? issue.pairs : null;
}

function elementsIssue(
  rule: RealElementsRuleId,
  severity: IssueSeverity,
  key: PlacementKey,
  pairs: number,
  message: string,
): RealElementsIssue {
  return { rule, severity, placements: [key], pairs, message, ...ON_THE_TABLES };
}

export function realElementsIssues(placement: PlanPlacement, out: PlanIssue[]): void {
  const { key, label, facts } = placement;
  const never = facts?.neverProduced ?? 0;
  if (never > 0) {
    out.push(
      elementsIssue(
        "realElements",
        "error",
        key,
        never,
        neverProducedText(label, never, placement.realElements?.neverProduced),
      ),
    );
  }
  const setDrawn = facts?.setDrawnNeverProduced ?? 0;
  if (setDrawn > 0) {
    out.push(
      elementsIssue(
        "realElements",
        "warning",
        key,
        setDrawn,
        setDrawnText(label, setDrawn, placement.realElements),
      ),
    );
  }
  const explained = facts?.explainedNeverProduced ?? 0;
  if (explained > 0) {
    out.push(
      elementsIssue(
        "realElements",
        "warning",
        key,
        explained,
        neverProducedText(label, explained, placement.realElements?.explained),
      ),
    );
  }
  const unverifiable = facts?.unverifiableElements ?? 0;
  if (unverifiable > 0) {
    out.push(
      elementsIssue(
        "realElementsUnverifiable",
        "warning",
        key,
        unverifiable,
        `${label} has ${pairsText(unverifiable, "can't be checked against real elements", "can't be checked against real elements")}${listedText(placement.realElements?.unverifiable)}.`,
      ),
    );
  }
}
