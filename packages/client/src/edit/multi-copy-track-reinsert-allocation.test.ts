import { measureSteady } from "@brr/config/allocation";
import { expect, it, vi } from "vitest";
import { allocatingStacks } from "./allocating-stacks.test-support.ts";
import { importUsersBricks, placeAt, startAimedEditor } from "./aimed-editor.test-support.ts";
import { Editor } from "./editor.ts";
import { sessionOf } from "../layout/layout-module.test-support.ts";

const STUD_LDU = 20;
const STRAIGHT_LDU = 16 * STUD_LDU;
const MY_SPUR = "my-track-spur.ldr";
const SPUR_PIECES = 2;
const COPIES = 3;
const COPY_SPACING_Z_LDU = 40 * STUD_LDU;
const CYCLE_WINDOWS = { windowCalls: 100, warmWindows: 40, maxWindows: 800, budgetMs: 120_000 };
const WARM_CYCLES = 4_000;
const CYCLE_SAMPLING = { calls: 20_000, samplingBytes: 64, framesPerStack: 6 };
const NO_STACKS: ReadonlyArray<string> = [];
const TIMEOUT_MS = 240_000;

function nothing(): void {}

function mySpur(): ReadonlyArray<string> {
  return [
    "1 0 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    `1 0 ${STRAIGHT_LDU} 0 0 1 0 0 0 1 0 0 0 1 74746.dat`,
    `1 4 ${STRAIGHT_LDU / 2} -24 120 1 0 0 0 1 0 0 0 1 3001.dat`,
  ];
}

it(
  "withdraws three dragged copies of a user's own track spur from the editor's placement search and settles them back, as the track world does whenever it syncs mid-drag, every copy reinserted and the track network answering as placed, building nothing in either generation per cycle once its windows read steady and hold, with inlining off",
  async () => {
    const { editor, backend, container } = await startAimedEditor();
    if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
    expect(editor.snapshot().engine.layout.state).toBe("loaded");
    const spur = await importUsersBricks(editor, MY_SPUR, mySpur());
    for (let k = 0; k < COPIES; k++) {
      await placeAt(editor, backend, spur, 0, k * COPY_SPACING_Z_LDU);
    }
    editor.chooseItem(null);
    editor.selectAll();
    const grabX = STRAIGHT_LDU / 2;
    backend.aim(grabX, 0);
    editor.selectDragStart(0, 0, false);
    backend.aim(grabX + STUD_LDU, 0);
    editor.selectDragMove(0, 0);
    const held = editor["gesture"];
    if (held?.kind !== "move") throw new Error("my three spurs aren't held");
    const search = sessionOf(container).search;
    const { trackEnds: finder, network } = search;
    const withheld = editor["heldSearchIds"](held.exempt);
    const withdrawAndSettle = (): void => {
      search.withdrawn(withheld, nothing);
      search.settleWithdrawn();
    };
    const answers = () =>
      JSON.stringify([network.openEnds(), network.joins(), network.memberCount]);
    search.settleWithdrawn();
    const placedAnswers = answers();
    const inserted = vi.spyOn(finder, "insert");
    withdrawAndSettle();
    const reinserted = inserted.mock.calls.filter(([model]) => model.trackPieces.count > 0).length;
    inserted.mockRestore();

    for (let k = 0; k < WARM_CYCLES; k++) withdrawAndSettle();
    expect
      .soft(
        await allocatingStacks(withdrawAndSettle, {
          ...CYCLE_SAMPLING,
          subject: withdrawAndSettle.name,
        }),
      )
      .toEqual(NO_STACKS);
    expect({
      heldCopies: held.models.length,
      reinserted,
      members: network.memberCount,
      joins: network.joins(),
      answersAsPlaced: answers() === placedAnswers,
      perCycle: measureSteady(withdrawAndSettle, CYCLE_WINDOWS),
    }).toEqual({
      heldCopies: COPIES,
      reinserted: COPIES,
      members: COPIES * SPUR_PIECES,
      joins: COPIES * (SPUR_PIECES - 1),
      answersAsPlaced: true,
      perCycle: { young: 0, old: 0 },
    });
  },
  TIMEOUT_MS,
);
