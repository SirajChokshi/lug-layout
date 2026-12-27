import type { PlacedModel } from "./placed-chunks.ts";
import { afterEach, expect, it, vi } from "vitest";
import { LAYOUT_PENDING } from "../layout/layout-link.ts";
import { holdingYard, settle, type Wire } from "../layout/layout-worker-boundary.test-support.ts";

const STUD_LDU = 20;
const YARDS = 4;

afterEach(() => {
  vi.unstubAllGlobals();
});

async function fourCraneYards(wires: Wire[]) {
  const { editor, backend } = await holdingYard(wires);
  for (let k = 0; k < YARDS; k++) {
    backend.aim(k * 48 * STUD_LDU, 0);
    editor.pointerMove(0, 0);
    await settle(wires);
    editor.click(0, 0, 0);
    await settle(wires);
  }
  return { facts: editor["facts"], models: editor["placed"].models() };
}

it("checks every model in a world too big for the page to remember the layout worker's earlier answers", async () => {
  const wires: Wire[] = [];
  const { facts, models } = await fourCraneYards(wires);
  const waiting = new Map<number, number>();
  let asked = 0;
  vi.spyOn(facts["search"], "standsOnTable").mockImplementation(
    (placement, _plates, _covered, out) => {
      out.coveredSeen = false;
      const left = waiting.get(placement);
      if (left === 0) {
        waiting.delete(placement);
        return true;
      }
      if (left === undefined) asked++;
      waiting.set(placement, left === undefined ? (asked - 1) % YARDS : left - 1);
      throw LAYOUT_PENDING;
    },
  );
  const out: PlacedModel[] = [];
  const flush = async (rounds: number) => {
    for (let round = 0; round < rounds; round++) {
      facts.flush(out);
      await settle(wires);
    }
  };

  facts.noteWorld(models);
  await flush(YARDS * 4);
  const checked = { owes: facts.owes, asked };
  facts.noteWorld(models);
  await flush(2);
  const kept = facts["standing"].size > 0;
  facts.noteTrackChanged();
  const keptPastTrackChange = facts["standing"].size;

  expect({ models: models.length, checked, kept, keptPastTrackChange }).toEqual({
    models: YARDS,
    checked: { owes: false, asked: YARDS },
    kept: true,
    keptPastTrackChange: 0,
  });
}, 120_000);
