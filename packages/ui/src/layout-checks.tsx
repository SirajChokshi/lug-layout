import { BridgeHeadroom } from "./bridge-headroom.tsx";
import { InspectorSection, NamedGlance } from "./inspector-section.tsx";
import {
  checksHeldWarning,
  issueTallyText,
  planTally,
  planVerdictText,
  roadsMeet,
  type IEditor,
  type IEditorCamera,
  type IPlanService,
  type PlacementKey,
  type PlanIssue,
  type PlanVerdict,
} from "@brr/client";
import { useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { IssueRows, MarksLocked, PlanChecks, type ShowPlacements } from "./plan-panel.tsx";
import { useCanvasReveal } from "./canvas-reveal.ts";
import { RoadChecks } from "./roads-panel.tsx";
import { useShellSnapshot } from "./use-editor.ts";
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

function glance(
  plans: IPlanService,
  outside: number,
  placed: number,
  heldWarning: string | null,
  roadIssues: number,
  crossings: number,
): ReactNode {
  const active = plans.plans().find((plan) => plan.id === plans.activePlanId()) ?? null;
  const held = heldWarning === null ? [] : ["held warning"];
  const parts: string[] = [];
  if (outside > 0) {
    const where = active ? " outside plans" : "";
    parts.push(`${counted(outside, "warning", "warnings")}${where}`);
  } else if (!active && placed > 0 && roadIssues === 0 && crossings === 0) {
    parts.push("no warnings");
  }
  if (roadIssues > 0) parts.push(`${counted(roadIssues, "road edge", "road edges")} to look at`);
  if (crossings > 0) parts.push(counted(crossings, "level crossing", "level crossings"));
  if (!active) return [...held, ...parts].join(" · ");
  const verdict = shortVerdict(plans.displayedCoverage(active.id).verdict);
  return (
    <NamedGlance
      before={held.map((text) => `${text} · `).join("")}
      name={active.name}
      after={`: ${[verdict, ...parts].join(" · ")}`}
    />
  );
}

function OutsideChecks({
  issues,
  placed,
  anyPlan,
  selection,
  currentRow,
  onShow,
}: {
  readonly issues: ReadonlyArray<PlanIssue>;
  readonly placed: number;
  readonly anyPlan: boolean;
  readonly selection: ReadonlyArray<PlacementKey>;
  readonly currentRow: RefObject<HTMLButtonElement | null>;
  readonly onShow: ShowPlacements;
}) {
  const title = anyPlan ? "Outside any plan" : "Layout rules";
  if (placed === 0 || issues.length === 0) return null;
  return (
    <details className="layout-checks-outside" open={issues.length <= FOLDED_PAST}>
      <summary className="plan-warnings">
        {title}: {counted(issues.length, "warning", "warnings")}
      </summary>
      <IssueRows issues={issues} selection={selection} currentRow={currentRow} onShow={onShow} />
      <p className="plan-note">
        Outside a plan these are warnings to look at. Inside a plan they're errors to fix, except a
        dead-end siding and track that's a part of your own, which stay warnings.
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
  const heldWarning = useSyncExternalStore(
    (listener) => editor.subscribe(listener),
    () => checksHeldWarning(editor.snapshot()),
  );
  const snapshot = useShellSnapshot(editor);
  const roadIssues = roadsMeet(snapshot.roads, snapshot.track?.crossings)
    ? snapshot.roads.toLookAtCount
    : 0;
  const crossings = snapshot.roads.placements === 0 ? 0 : (snapshot.track?.crossings.length ?? 0);
  const [open, setOpen] = useState(() => !compact);
  const regions = plans.plans();
  const outsideHeadroom = plans.headroom(null);
  const outside = plans.sandboxIssues();
  const placed = plans.placementCount();
  const selected = editor.selectedPlacements();
  const currentRow = useRef<HTMLButtonElement>(null);
  const revealCanvas = useCanvasReveal();
  const show: ShowPlacements = (placements) => {
    editor.selectPlacements(placements);
    const box = editor.placementsBox(placements);
    if (box) camera.focus(box);
    revealCanvas();
  };
  return (
    <InspectorSection
      title="Checks"
      className="layout-checks"
      glance={
        <span
          className={heldWarning === null ? "checks-glance" : "checks-glance plan-warnings"}
          data-sandbox-warnings={outside.length}
        >
          {glance(plans, outside.length, placed, heldWarning, roadIssues, crossings)}
        </span>
      }
      open={open}
      onOpenChange={setOpen}
    >
      {heldWarning === null ? null : (
        <p className="plan-warnings checks-held" data-checks-held={heldWarning}>
          {heldWarning}
        </p>
      )}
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
            const { verdict } = plans.displayedCoverage(plan.id);
            const tally = verdict.kind === "unchecked" ? planTally(plans, plan.id) : verdict.tally;
            return (
              <li key={plan.id} data-plan-check={plan.id} data-plan-verdict={verdict.kind}>
                <div className="layout-checks-plan-head">
                  <span
                    className={verdictClass(verdict)}
                    data-plan-verdict={verdict.kind}
                    data-plan-errors={tally.errors}
                    data-plan-warnings={tally.warnings}
                  >
                    <span data-plan-name>{plan.name}</span>:{" "}
                    <span data-plan-verdict-text>{planVerdictText(verdict)}</span>
                  </span>
                  <button type="button" onClick={() => onShowPlan(plan.id)}>
                    Show
                  </button>
                </div>
                <MarksLocked value={readOnly}>
                  <PlanChecks
                    camera={camera}
                    editor={editor}
                    plans={plans}
                    plan={plan}
                    onShowPlan={onShowPlan}
                  />
                </MarksLocked>
              </li>
            );
          })}
        </ul>
      )}
      {outsideHeadroom !== null && (
        <section className="plan-section" aria-label="Headroom under raised track">
          <p>Headroom under raised track{regions.length > 0 ? " outside any plan" : ""}</p>
          <BridgeHeadroom view={outsideHeadroom} onShow={show} />
        </section>
      )}
      <OutsideChecks
        issues={outside}
        placed={placed}
        anyPlan={regions.length > 0}
        selection={selected}
        currentRow={currentRow}
        onShow={show}
      />
      <RoadChecks editor={editor} camera={camera} snapshot={snapshot} />
    </InspectorSection>
  );
}
