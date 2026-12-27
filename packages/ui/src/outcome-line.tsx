import type { IOutcomes, OutcomeSurface, ReportedOutcome } from "@brr/client";
import { useEffect, useState, useSyncExternalStore } from "react";

export const OUTCOME_SHOWN_MS = 8000;
const RESERVED_ROW = "\u00a0";

export function useLatestOutcome(
  outcomes: IOutcomes,
  surface: OutcomeSurface,
): ReportedOutcome | null {
  return useSyncExternalStore(
    (listener) => outcomes.subscribe(listener),
    () => outcomes.latestOn(surface),
  );
}

export function useShownOutcome(
  outcomes: IOutcomes,
  surface: OutcomeSurface,
): ReportedOutcome | null {
  const shown = useSyncExternalStore(
    (listener) => outcomes.subscribe(listener),
    () => outcomes.shown(),
  );
  return shown.findLast((reported) => reported.surface === surface) ?? null;
}

const announcedElsewhere = new WeakSet<ReportedOutcome>();

export function announceOutcomesElsewhere(outcomes: IOutcomes, after: number): void {
  for (const reported of outcomes.recent()) {
    if (reported.serial > after) announcedElsewhere.add(reported);
  }
}

export function OutcomeLine({ outcomes }: { readonly outcomes: IOutcomes }) {
  const latest = useShownOutcome(outcomes, "canvas");
  const [expired, setExpired] = useState(0);
  useEffect(() => {
    if (latest === null) return undefined;
    const timer = window.setTimeout(() => setExpired(latest.serial), OUTCOME_SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [latest]);
  const shown = latest !== null && latest.serial !== expired ? latest : null;
  return (
    <div className="tool-outcome-overlay">
      <span className="tool-outcome-reserve" aria-hidden="true">
        {RESERVED_ROW}
      </span>
      <p
        className="tool-outcome"
        role="status"
        aria-live={shown !== null && announcedElsewhere.has(shown) ? "off" : "polite"}
        aria-atomic="true"
        data-tone={shown?.text.tone}
        data-status={shown?.outcome.status}
      >
        {shown !== null && (
          <span key={shown.serial}>
            <strong>
              {shown.text.headline}
              {shown.text.detail !== null && ": "}
            </strong>
            {shown.text.detail !== null && (
              <span className="tool-outcome-detail">{shown.text.detail}</span>
            )}
          </span>
        )}
      </p>
    </div>
  );
}
