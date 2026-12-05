import type { IOutcomes, ReportedOutcome } from "@brr/client";
import { useEffect, useState, useSyncExternalStore } from "react";

export const OUTCOME_SHOWN_MS = 8000;
const RESERVED_ROW = "\u00a0";

export function useShownOutcome(outcomes: IOutcomes): ReportedOutcome | null {
  const shown = useSyncExternalStore(
    (listener) => outcomes.subscribe(listener),
    () => outcomes.shown(),
  );
  return shown.at(-1) ?? null;
}

export function OutcomeLine({ outcomes }: { readonly outcomes: IOutcomes }) {
  const latest = useShownOutcome(outcomes);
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
        aria-live="polite"
        aria-atomic="true"
        data-tone={shown?.text.tone}
        data-status={shown?.outcome.status}
      >
        {shown !== null && (
          <span key={shown.serial}>
            <strong>{shown.text.headline}</strong>
            {shown.text.detail !== null && (
              <span className="tool-outcome-detail">{shown.text.detail}</span>
            )}
          </span>
        )}
      </p>
    </div>
  );
}
