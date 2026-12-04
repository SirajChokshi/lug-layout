import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { importedModel, startAimedEditor } from "../edit/aimed-editor.test-support.ts";
import { CursorPick } from "../edit/cursor-pick.ts";
import { chosen } from "../edit/editor-choice.test-support.ts";
import {
  ALLOCATES_NOTHING,
  collectOrThrow,
  warmedThenMeasured,
} from "../edit/young-allocation.test-support.ts";
import { PlacementSearch } from "./placement-search.ts";
import { UNKNOWN } from "./pose-memo.ts";

const CRANE_YARD = "my-wagon-in-a-crane-yard.ldr";
const CRANE_YARD_FILE = new URL(`../../../import/test-data/${CRANE_YARD}`, import.meta.url);
const STUD_LDU = 20;
const BASEPLATE_LDU = 640;
const HOVER_CELLS_ACROSS = 3;
const HOVER_CELLS_DEEP = 2;

afterEach(() => {
  vi.unstubAllGlobals();
});

async function holdingTheYardAroundItsJoin() {
  const { editor, backend } = await startAimedEditor();
  const yard = await importedModel(editor, CRANE_YARD, await readFile(CRANE_YARD_FILE));
  await chosen(editor, yard);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
  await chosen(editor, yard);
  const picks: CursorPick[] = [];
  for (let across = -HOVER_CELLS_ACROSS; across <= HOVER_CELLS_ACROSS; across++) {
    for (let deep = -HOVER_CELLS_DEEP; deep <= HOVER_CELLS_DEEP; deep++) {
      backend.aim(BASEPLATE_LDU + across * STUD_LDU, deep * STUD_LDU);
      editor.pointerMove(0, 0);
      const pick = new CursorPick();
      pick.copy(editor["pick"]);
      picks.push(pick);
    }
  }
  const search = editor["search"];
  if (!(search instanceof PlacementSearch)) {
    throw new Error("the placement search is another class");
  }
  const held = editor["active"];
  if (!held) throw new Error(`${CRANE_YARD} isn't held`);
  return {
    placements: editor.snapshot().placements,
    search,
    model: editor["connectedOf"](held).model,
    picks,
  };
}

function pickAt(picks: ReadonlyArray<CursorPick>, call: number): CursorPick {
  const pick = picks[call % picks.length];
  if (!pick) throw new Error("no hover pick");
  return pick;
}

it("proposes a held user's track model's joins to a placed copy, hover cell after hover cell around the join, without allocating once warm, with inlining off", async () => {
  const collect = collectOrThrow();
  const { placements, search, model, picks } = await holdingTheYardAroundItsJoin();
  const solver = search["solver"];
  const proposals = search["proposals"];
  let proposed = 0;
  for (const pick of picks) {
    solver.proposeMates(model, pick, proposals);
    proposed += proposals.count;
  }
  const hover = (calls: number): void => {
    for (let call = 0; call < calls; call++) {
      solver.proposeMates(model, pickAt(picks, call), proposals);
    }
  };

  expect({
    placements,
    proposedJoins: proposed > 0,
    ...warmedThenMeasured(hover, collect),
  }).toEqual({ placements: 1, proposedJoins: true, ...ALLOCATES_NOTHING });
}, 240_000);

it("counts the placement search's reach disc from its pose memo, hover cell after hover cell around a held user's track model's join to a placed copy, without allocating once warm, with inlining off", async () => {
  const collect = collectOrThrow();
  const { placements, search, model, picks } = await holdingTheYardAroundItsJoin();
  const memo = search["memo"];
  const hover = (calls: number): void => {
    for (let call = 0; call < calls; call++) {
      const pick = pickAt(picks, call);
      search["countLevel"](model, pick, pick.rot, pick.yPlates);
    }
  };
  hover(picks.length);
  const everyCellCounted = picks.every(
    (pick) => memo.dense[memo.slot(pick.x, pick.z, pick.yPlates, pick.rot)] !== UNKNOWN,
  );

  expect({
    placements,
    everyCellCounted,
    ...warmedThenMeasured(hover, collect),
  }).toEqual({ placements: 1, everyCellCounted: true, ...ALLOCATES_NOTHING });
}, 240_000);
