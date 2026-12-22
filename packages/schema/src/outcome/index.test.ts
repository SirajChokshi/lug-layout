import { describe, expect, it } from "vitest";
import vectors from "../../../test-fixtures/outcome-vectors.json" with { type: "json" };
import { decode } from "../decode/index.ts";
import { Outcome, settleOutcome, type Change } from "./index.ts";

interface Vector {
  readonly name: string;
  readonly outcome: unknown;
}

const valid: ReadonlyArray<Vector> = vectors.valid;
const invalid: ReadonlyArray<Vector> = vectors.invalid;

describe("the outcome vectors brick-outcome also reads", () => {
  it.each(valid.map((vector) => [vector.name, vector.outcome]))(
    "reads %s unchanged",
    (_, outcome) => {
      expect(decode(Outcome, outcome)).toEqual({ ok: true, value: outcome });
    },
  );

  it.each(invalid.map((vector) => [vector.name, vector.outcome]))("refuses %s", (_, outcome) => {
    expect(decode(Outcome, outcome).ok).toBe(false);
  });
});

describe("settleOutcome", () => {
  const added: Change = { kind: "added", subject: { kind: "core:placement", id: "1" } };
  const skipped: Change = { kind: "skipped", count: 3, reason: 0 };
  const already = [{ code: "lug:already-there" as const, subjects: [] }];

  it("reads the status from the changes", () => {
    expect([
      settleOutcome([added], [], "refused").status,
      settleOutcome([added, skipped], already, "refused").status,
      settleOutcome([skipped], already, "refused").status,
      settleOutcome([skipped], already, "no-change").status,
    ]).toEqual(["applied", "partly-applied", "refused", "no-change"]);
  });

  it("won't settle an empty delta without a reason", () => {
    expect(() => settleOutcome([], [], "no-change")).toThrow(
      "an outcome marked no change gives no reason",
    );
  });
});
