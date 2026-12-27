import type { PlacedModel } from "./placed-chunks.ts";
import { afterEach, expect, it, vi } from "vitest";
import { LAYOUT_PENDING } from "../layout/layout-link.ts";
import { holdingYard, settle, type Wire } from "../layout/layout-worker-boundary.test-support.ts";

const STUD_LDU = 20;
const YARDS = 4;

afterEach(() => {
  vi.restoreAllMocks();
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

it("keeps a neighbour's known track overlap when its recheck waits for the layout worker", async () => {
  const wires: Wire[] = [];
  const { facts, models } = await fourCraneYards(wires);
  const [model] = models;
  if (!model) throw new Error("no yard was placed");
  const before = Array.from(model.facts);
  const overlaps = vi.spyOn(facts["track"], "overlapOf");
  const out: PlacedModel[] = [];
  const rechecked = async (wait: () => void) => {
    wait();
    facts.noteTouching(model.box);
    facts.flush(out);
    const waited = facts.owes;
    for (let round = 0; round < 20 && facts.owes; round++) {
      await settle(wires);
      facts.flush(out);
    }
    return { waited, owes: facts.owes, overlaps: overlaps.mock.calls.length };
  };

  const meetings = await rechecked(() => {
    vi.spyOn(facts["search"], "standsOnTable").mockImplementationOnce(() => {
      throw LAYOUT_PENDING;
    });
  });
  const beside = await rechecked(() => {
    facts["nearbyOf"](model);
    vi.spyOn(facts["search"], "heldBy").mockImplementationOnce(() => {
      throw LAYOUT_PENDING;
    });
  });

  expect({ meetings, beside, after: Array.from(model.facts) }).toEqual({
    meetings: { waited: true, owes: false, overlaps: 0 },
    beside: { waited: true, owes: false, overlaps: 0 },
    after: before,
  });
}, 120_000);
