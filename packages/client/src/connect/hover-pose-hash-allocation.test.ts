import { CandidatePoses } from "@brr/domain";
import { allocationWindows, type HeapAllocation } from "@brr/config/allocation";
import { STUD_LDU } from "@brr/math";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it, vi } from "vitest";
import { expectWhenNotified } from "../notified.test-support.ts";
import { CursorPick } from "../edit/cursor-pick.ts";
import { chosen } from "../edit/editor-choice.test-support.ts";
import type { Editor } from "../edit/editor.ts";
import { startEditor } from "./allocation-editor.test-support.ts";
import { PlacementSearch } from "./placement-search.ts";

const CRANE_YARD = "my-wagon-in-a-crane-yard.ldr";
const CRANE_YARD_FILE = new URL(`../../../import/test-data/${CRANE_YARD}`, import.meta.url);
const BASEPLATE_LDU = 640;
const HOVER_CELLS_ACROSS = 3;
const HOVER_CELLS_DEEP = 2;
const WARM_UP_WINDOWS = 2;
const WINDOW_CALLS = 100_000;
const WINDOWS = 6;

afterEach(() => {
  vi.unstubAllGlobals();
});

async function imported(editor: Editor, name: string, bytes: Uint8Array): Promise<string> {
  expect(await editor.importModelFile({ name, bytes })).toBe(true);
  await expectWhenNotified(editor, () => expect(editor.snapshot().studChecks).toBe(0));
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  return item;
}

async function holdingTheYardAroundItsJoin() {
  const { editor, backend } = await startEditor();
  const yard = await imported(editor, CRANE_YARD, await readFile(CRANE_YARD_FILE));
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

function generations({ young, old }: HeapAllocation) {
  return { young, old };
}

function warmedThenMeasured(hover: () => void) {
  const windows = allocationWindows(hover, {
    windowCalls: WINDOW_CALLS,
    warmWindows: WARM_UP_WINDOWS,
    windows: WINDOWS,
  });
  return { bytesPerWindow: windows.map(generations) };
}

const ALLOCATES_NOTHING = {
  bytesPerWindow: Array.from({ length: WINDOWS }, () => ({ young: 0, old: 0 })),
};

it("proposes a held user's track model's joins to a placed copy, hover cell after hover cell around the join, without allocating in either generation once warm, with inlining off", async () => {
  const { placements, search, model, picks } = await holdingTheYardAroundItsJoin();
  const solver = search["solver"];
  const proposals = new CandidatePoses();
  let proposed = 0;
  for (const pick of picks) {
    solver.proposeMates(model, pick, proposals);
    proposed += proposals.count;
  }
  let call = 0;
  const hover = (): void => {
    solver.proposeMates(model, pickAt(picks, call), proposals);
    call++;
  };

  expect({
    placements,
    proposedJoins: proposed > 0,
    ...warmedThenMeasured(hover),
  }).toEqual({ placements: 1, proposedJoins: true, ...ALLOCATES_NOTHING });
}, 240_000);
