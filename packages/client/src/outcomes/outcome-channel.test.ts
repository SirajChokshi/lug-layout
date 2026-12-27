import { refusedOutcome, type Change, type Reason } from "@brr/schema/outcome";
import { describe, expect, it } from "vitest";
import { OutcomeChannel, RECENT_OUTCOMES, reportRefused } from "./outcome-channel.ts";
import { CHANGE, REASON } from "./outcome-codes.ts";

const MORE_THAN_KEPT = RECENT_OUTCOMES + 8;
const OVERLAPS: Reason = { code: REASON.explained, subjects: [], detail: "overlaps my-cottage" };

function placing(n: number) {
  return { name: `Place ${n}`, done: `Placed ${n}` };
}

function reportedMany(outcomes: OutcomeChannel, count: number): void {
  for (let n = 1; n <= count; n++) {
    reportRefused(outcomes, placing(n), OVERLAPS);
  }
}

function serials(reported: ReadonlyArray<{ readonly serial: number }>): ReadonlyArray<number> {
  return reported.map(({ serial }) => serial);
}

function serialsFrom(first: number, last: number): ReadonlyArray<number> {
  return Array.from({ length: last - first + 1 }, (_, k) => first + k);
}

describe("OutcomeChannel", () => {
  it("keeps and shows the last 32 reports in the order they were made, the newest last, with each one's own action and text", () => {
    const outcomes = new OutcomeChannel();
    const before = {
      latest: outcomes.latest(),
      recent: outcomes.recent(),
      shown: outcomes.shown(),
    };
    reportedMany(outcomes, MORE_THAN_KEPT);

    expect({
      before,
      recent: serials(outcomes.recent()),
      shown: serials(outcomes.shown()),
      latest: outcomes.latest(),
      oldestKept: outcomes.recent()[0]?.action.name,
    }).toEqual({
      before: { latest: null, recent: [], shown: [] },
      recent: serialsFrom(MORE_THAN_KEPT - RECENT_OUTCOMES + 1, MORE_THAN_KEPT),
      shown: serialsFrom(MORE_THAN_KEPT - RECENT_OUTCOMES + 1, MORE_THAN_KEPT),
      latest: {
        serial: MORE_THAN_KEPT,
        action: placing(MORE_THAN_KEPT),
        outcome: refusedOutcome(OVERLAPS),
        surface: "canvas",
        text: {
          tone: "refused",
          headline: `Place ${MORE_THAN_KEPT}`,
          detail: "overlaps my-cottage",
        },
      },
      oldestKept: `Place ${MORE_THAN_KEPT - RECENT_OUTCOMES + 1}`,
    });
  });

  it("drops what it shows without forgetting what it keeps, shows only what's reported after, and tells subscribers only when something changed", () => {
    const outcomes = new OutcomeChannel();
    let told = 0;
    outcomes.subscribe(() => {
      told++;
    });
    outcomes.dropShown();
    const toldBeforeAnyReport = told;
    reportedMany(outcomes, MORE_THAN_KEPT);
    outcomes.dropShown();
    const afterDropping = { recent: serials(outcomes.recent()), shown: serials(outcomes.shown()) };
    outcomes.dropShown();
    const toldAfterDropping = told;
    reportRefused(outcomes, placing(MORE_THAN_KEPT + 1), OVERLAPS);

    expect({
      toldBeforeAnyReport,
      afterDropping,
      toldAfterDropping,
      recent: serials(outcomes.recent()),
      shown: serials(outcomes.shown()),
    }).toEqual({
      toldBeforeAnyReport: 0,
      afterDropping: {
        recent: serialsFrom(MORE_THAN_KEPT - RECENT_OUTCOMES + 1, MORE_THAN_KEPT),
        shown: [],
      },
      toldAfterDropping: MORE_THAN_KEPT + 1,
      recent: serialsFrom(MORE_THAN_KEPT - RECENT_OUTCOMES + 2, MORE_THAN_KEPT + 1),
      shown: [MORE_THAN_KEPT + 1],
    });
  });

  it("hands readers the same lists until something is reported or dropped, and new lists after, as React's external stores need", () => {
    const outcomes = new OutcomeChannel();
    reportedMany(outcomes, 2);
    const recent = outcomes.recent();
    const shown = outcomes.shown();
    const unchanged = { recent: outcomes.recent() === recent, shown: outcomes.shown() === shown };
    reportedMany(outcomes, 1);
    const afterReport = { recent: outcomes.recent() !== recent, shown: outcomes.shown() !== shown };
    const shownBeforeDrop = outcomes.shown();
    const recentBeforeDrop = outcomes.recent();
    outcomes.dropShown();

    expect({
      unchanged,
      afterReport,
      afterDrop: {
        recent: outcomes.recent() === recentBeforeDrop,
        shown: outcomes.shown() !== shownBeforeDrop,
      },
    }).toEqual({
      unchanged: { recent: true, shown: true },
      afterReport: { recent: true, shown: true },
      afterDrop: { recent: true, shown: true },
    });
  });

  it("adds a change to a report in its place, tells its listeners, and leaves a report it no longer keeps alone", () => {
    const outcomes = new OutcomeChannel();
    const forgotten = reportRefused(outcomes, placing(0), OVERLAPS);
    reportedMany(outcomes, RECENT_OUTCOMES - 1);
    const laid = outcomes.report(placing(1), { status: "applied", changes: [], reasons: [] });
    const later = reportRefused(outcomes, placing(2), OVERLAPS, "document");
    let told = 0;
    outcomes.subscribe(() => told++);
    const loop: Change = { kind: "extension", code: CHANGE.loopClosed, subjects: [] };
    outcomes.addChange(forgotten, loop);
    outcomes.addChange(laid, loop);

    expect(told).toBe(1);
    expect(outcomes.latest()).toBe(later);
    expect(outcomes.latestOn("canvas")).toEqual({
      ...laid,
      outcome: { ...laid.outcome, changes: [loop] },
      text: { ...laid.text, headline: "Placed 1, closed the loop" },
    });
    expect(serials(outcomes.shown())).toEqual(serialsFrom(3, later.serial));
  });
});
