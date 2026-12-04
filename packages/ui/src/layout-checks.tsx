import {
  issueTallyText,
  placementKeyText,
  planVerdict,
  planVerdictText,
  type IEditor,
  type IEditorCamera,
  type IPlanService,
  type PlanIssue,
  type PlanVerdict,
} from "@brr/client";
import { useRef, useState, type RefObject } from "react";
import { IssueRows, useFocusKeptOnCurrentRow, type ShowPlacements } from "./plan-panel.tsx";
import { usePlanVersion } from "./use-plan-version.ts";

const FOLDED_PAST = 8;

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function verdictClass(verdict: PlanVerdict): string {
  switch (verdict.kind) {
    case "buildable":
      return "plan-ok";
    case "waiting":
      return verdict.tally.errors + verdict.tally.warnings === 0
        ? "plan-unchecked"
        : "plan-warnings";
    case "toFix":
      return verdict.tally.errors > 0 ? "plan-errors" : "plan-warnings";
    case "unchecked":
      return "plan-errors";
    default: {
      const unhandled: never = verdict;
      throw new Error(`unhandled verdict ${String(unhandled)}`);
    }
  }
}

function shortVerdict(verdict: PlanVerdict): string {
  switch (verdict.kind) {
    case "buildable":
      return "buildable as planned";
    case "unchecked":
      return "couldn't be checked";
    case "toFix":
    case "waiting": {
      const { errors, warnings } = verdict.tally;
      if (errors + warnings === 0)
        return verdict.kind === "waiting" ? "nothing to fix" : "not measured yet";
      return issueTallyText(verdict.tally);
    }
    default: {
      const unhandled: never = verdict;
      throw new Error(`unhandled verdict ${String(unhandled)}`);
    }
  }
}

function glanceText(plans: IPlanService, outside: number, placed: number): string {
  const active = plans.plans().find((plan) => plan.id === plans.activePlanId()) ?? null;
  const parts: string[] = [];
  if (active) parts.push(`${active.name}: ${shortVerdict(planVerdict(plans, active.id))}`);
  if (outside > 0) {
    const where = active ? " outside plans" : "";
    parts.push(`${counted(outside, "warning", "warnings")}${where}`);
  } else if (!active) {
    parts.push(placed === 0 ? "nothing placed" : "no warnings");
  }
  return parts.join(" · ");
}

function OutsideChecks({
  issues,
  placed,
  anyPlan,
  selected,
  currentRow,
  onShow,
}: {
  readonly issues: ReadonlyArray<PlanIssue>;
  readonly placed: number;
  readonly anyPlan: boolean;
  readonly selected: ReadonlySet<string>;
  readonly currentRow: RefObject<HTMLButtonElement | null>;
  readonly onShow: ShowPlacements;
}) {
  const title = anyPlan ? "Outside any plan" : "Layout rules";
  if (placed === 0) return null;
  if (issues.length === 0) {
    return (
      <p className="plan-note" data-sandbox-warnings={0}>
        {title}: no warnings
      </p>
    );
  }
  return (
    <details
      className="layout-checks-outside"
      open={issues.length <= FOLDED_PAST}
      data-sandbox-warnings={issues.length}
    >
      <summary className="plan-warnings">
        {title}: {counted(issues.length, "warning", "warnings")}
      </summary>
      <IssueRows issues={issues} selected={selected} currentRow={currentRow} onShow={onShow} />
      <p className="plan-note">
        Outside a plan these are warnings to look at. Inside a plan they're errors to fix, except a
        dead-end siding, which stays a warning.
      </p>
    </details>
  );
}

export function LayoutChecks({
  editor,
  camera,
  plans,
  ready,
  readOnly,
  compact,
  onShowPlan,
}: {
  readonly editor: IEditor;
  readonly camera: IEditorCamera;
  readonly plans: IPlanService;
  readonly ready: boolean;
  readonly readOnly: boolean;
  readonly compact: boolean;
  readonly onShowPlan: (planId: string) => void;
}) {
  usePlanVersion(plans);
  const [open, setOpen] = useState(() => !compact);
  const regions = plans.plans();
  const outside = plans.sandboxIssues();
  const placed = plans.placementCount();
  const selected = new Set(editor.selectedPlacements().map(placementKeyText));
  const section = useRef<HTMLDetailsElement>(null);
  const currentRow = useRef<HTMLButtonElement>(null);
  const hold = useFocusKeptOnCurrentRow(section, currentRow);
  const show: ShowPlacements = (placements) => {
    hold();
    editor.selectPlacements(placements);
    const selection = editor.snapshot().selection;
    if (selection) camera.focus(selection.box);
  };
  return (
    <details
      ref={section}
      className="layout-checks"
      aria-label="Checks"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <h2>Checks</h2>
        <span className="checks-glance">{glanceText(plans, outside.length, placed)}</span>
      </summary>
      {regions.length === 0 ? (
        <div className="layout-checks-start">
          <button
            type="button"
            data-action="check-this-layout"
            disabled={!ready || readOnly || placed === 0}
            onClick={() => editor.checkLayout()}
          >
            Check this layout
          </button>
          <p className="plan-note">
            Draws a table under everything you've laid and checks it against the plan rules.
          </p>
        </div>
      ) : (
        <ul className="layout-checks-plans">
          {regions.map((plan) => {
            const verdict = planVerdict(plans, plan.id);
            return (
              <li key={plan.id} data-plan-check={plan.id} data-plan-verdict={verdict.kind}>
                <span className={verdictClass(verdict)}>
                  {plan.name}: {planVerdictText(verdict)}
                </span>{" "}
                <button type="button" onClick={() => onShowPlan(plan.id)}>
                  Show
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <OutsideChecks
        issues={outside}
        placed={placed}
        anyPlan={regions.length > 0}
        selected={selected}
        currentRow={currentRow}
        onShow={show}
      />
    </details>
  );
}
