import { realElementPairs, type IssueSeverity, type PlanIssue } from "@brr/domain";

export interface PlacementIssue {
  readonly severity: IssueSeverity;
  readonly rules: ReadonlyArray<string>;
}

function pairsText(issue: PlanIssue): string {
  const pairs = realElementPairs(issue);
  if (pairs === null) return "part and colour pairs";
  return pairs === 1 ? "1 part and colour pair" : `${pairs} part and colour pairs`;
}

function issueLabel(issue: PlanIssue): string {
  const { rule, severity } = issue;
  switch (rule) {
    case "footprint":
      return "room and tables";
    case "fit":
    case "trackOffTable":
      return "off the tables";
    case "crossesRegion":
      return "past the plan's edge";
    case "unsupported":
      return "not held up";
    case "clearance":
      return "low clearance";
    case "trainClearance":
      return "trains don't clear it";
    case "seam":
    case "trackSeam":
      return "across a seam";
    case "reach":
      return "out of reach";
    case "overlap":
      return "overlaps";
    case "roadJoin":
      return "road doesn't join";
    case "crossingParts":
      return "missing crossing parts";
    case "bomMapping":
      return "no catalog id";
    case "realElements":
      return `${pairsText(issue)} never produced`;
    case "realElementsUnverifiable":
      return `${pairsText(issue)} can't be checked`;
    case "unchecked":
      return "not checked";
    case "unloaded":
      return "not loaded";
    case "leftOut":
      return "left out";
    case "trackOpenEnd":
      return severity === "warning" ? "dead-end siding" : "open end";
    case "trackJoin":
      return "ends meet unjoined";
    case "trackUnverified":
      return "unverified poses";
    case "trackUnidentified":
      return "unidentified track";
    case "trackReversing":
      return "reversing loop";
    case "trackMixedPower":
      return "mixed-power loop";
    case "parallelTrack":
      return "parallel tracks too close";
    default: {
      const unhandled: never = rule;
      throw new Error(`unhandled plan rule ${String(unhandled)}`);
    }
  }
}

function withLabel(labels: ReadonlyArray<string>, label: string): ReadonlyArray<string> {
  return labels.includes(label) ? labels : [...labels, label];
}

export function mergedIssue(
  a: PlacementIssue | null,
  b: PlacementIssue | null,
): PlacementIssue | null {
  if (a === null || b === null) return a ?? b;
  if (a.severity !== b.severity) return a.severity === "error" ? a : b;
  return { severity: a.severity, rules: b.rules.reduce(withLabel, a.rules) };
}

export function placementIssues(
  issues: ReadonlyArray<PlanIssue>,
  keyOf: (placement: PlanIssue["placements"][number]) => string,
): ReadonlyMap<string, PlacementIssue> {
  const byKey = new Map<string, PlacementIssue>();
  for (const issue of issues) {
    const mark: PlacementIssue = {
      severity: issue.severity,
      rules: [issueLabel(issue)],
    };
    for (const placement of issue.placements) {
      const key = keyOf(placement);
      byKey.set(key, mergedIssue(byKey.get(key) ?? null, mark) ?? mark);
    }
  }
  return byKey;
}

export function issueNote(issue: PlacementIssue): string {
  return `${issue.severity}: ${issue.rules.join(", ")}`;
}
