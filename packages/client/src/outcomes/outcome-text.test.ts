import { settleOutcome, type Change, type Subject } from "@brr/schema/outcome";
import { describe, expect, it } from "vitest";
import { outcomeText } from "./outcome-text.ts";

const model = (id: string, name?: string): Subject => ({
  kind: "core:placement",
  id,
  ...(name === undefined ? {} : { name }),
});
const piece = (id: string): Subject => ({ kind: "lug:track-piece", id });
const part = (id: string): Subject => ({ kind: "core:part", id });
const loose = (id: string): Subject => ({ kind: "lug:loose-part", id });

function deleted(...subjects: Subject[]): string {
  const changes = subjects.map((subject): Change => ({ kind: "removed", subject }));
  return outcomeText({ name: "Delete", done: "Deleted" }, settleOutcome(changes, [], "refused"))
    .headline;
}

describe("outcomeText", () => {
  it("names what a command took away besides what it made, and counts mixed subjects by kind", () => {
    const placedOverPlates: Change[] = [
      { kind: "removed", subject: model("1") },
      { kind: "removed", subject: model("2") },
      { kind: "added", subject: model("3", "3811 Baseplate 32 x 32") },
    ];
    const deletedMixed: Change[] = [
      { kind: "removed", subject: model("1") },
      { kind: "removed", subject: model("2") },
      { kind: "removed", subject: piece("4") },
    ];
    expect([
      outcomeText({ name: "Place", done: "Placed" }, settleOutcome(placedOverPlates, [], "refused"))
        .headline,
      outcomeText({ name: "Delete", done: "Deleted" }, settleOutcome(deletedMixed, [], "refused"))
        .headline,
    ]).toEqual([
      "Placed 3811 Baseplate 32 x 32, removed 2 models",
      "Deleted 2 models and 1 track piece",
    ]);
  });

  it("counts what it skipped in the headline and gives each reason in the detail", () => {
    const changes: Change[] = [
      { kind: "added", subject: { kind: "lug:catalog-item", id: "import:1", name: "pile.ldr" } },
      { kind: "skipped", subject: part("99999999.dat"), count: 2, reason: 0 },
      { kind: "skipped", subject: part("3001.dat"), count: 1, reason: 1 },
    ];
    const reasons = [
      { code: "lug:explained" as const, subjects: [], detail: "99999999.dat isn't in the library" },
      { code: "lug:explained" as const, subjects: [], detail: "colour 9999 is unknown" },
    ];
    expect(
      outcomeText({ name: "Import", done: "Imported" }, settleOutcome(changes, reasons, "refused")),
    ).toEqual({
      tone: "partial",
      headline: "Imported pile.ldr, skipped 3 parts",
      detail: "99999999.dat isn't in the library; colour 9999 is unknown",
    });
  });

  it("calls loose parts parts, models models and a mix pieces", () => {
    expect([
      deleted(loose("1"), loose("2")),
      deleted(model("1"), model("2")),
      deleted(loose("1"), model("2"), piece("3")),
    ]).toEqual(["Deleted 2 parts", "Deleted 2 models", "Deleted 2 pieces and 1 track piece"]);
  });
});
