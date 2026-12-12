import { measureSteady } from "@brr/config/allocation";
import { Session } from "node:inspector/promises";
import { expect, it, vi } from "vitest";
import {
  importUsersBricks,
  startAimedEditor,
  type AimedBackend,
} from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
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
const PROFILED_CYCLES = 20_000;
const ALLOCATION_SAMPLING_BYTES = 64;
const ALLOCATING_STACKS = 8;
const FRAMES_PER_STACK = 6;
const NO_STACKS: ReadonlyArray<string> = [];
const TIMEOUT_MS = 240_000;

interface AllocationNode {
  readonly selfSize: number;
  readonly callFrame: {
    readonly functionName: string;
    readonly url: string;
  };
  readonly children: ReadonlyArray<AllocationNode>;
}

function nothing(): void {}

function mySpur(): ReadonlyArray<string> {
  return [
    "1 0 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
    `1 0 ${STRAIGHT_LDU} 0 0 1 0 0 0 1 0 0 0 1 74746.dat`,
    `1 4 ${STRAIGHT_LDU / 2} -24 120 1 0 0 0 1 0 0 0 1 3001.dat`,
  ];
}

async function placeAt(editor: Editor, backend: AimedBackend, item: string, x: number, z: number) {
  await chosen(editor, item);
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);
}

function frameName({ callFrame }: AllocationNode): string {
  const file = callFrame.url.slice(callFrame.url.lastIndexOf("/") + 1);
  return `${callFrame.functionName || "(anonymous)"} (${file})`;
}

function stacksUnder(
  node: AllocationNode,
  subject: string,
  callers: ReadonlyArray<string>,
  within: boolean,
  out: Map<string, number>,
): void {
  const inside = within || node.callFrame.functionName === subject;
  const stack = [frameName(node), ...callers].slice(0, FRAMES_PER_STACK);
  if (inside && node.selfSize > 0) {
    const key = stack.join(" < ");
    out.set(key, (out.get(key) ?? 0) + node.selfSize);
  }
  for (const child of node.children) stacksUnder(child, subject, stack, inside, out);
}

async function allocatingStacks(cycle: () => void): Promise<ReadonlyArray<string>> {
  for (let k = 0; k < WARM_CYCLES; k++) cycle();
  const session = new Session();
  session.connect();
  await session.post("HeapProfiler.enable");
  await session.post("HeapProfiler.startSampling", {
    samplingInterval: ALLOCATION_SAMPLING_BYTES,
    includeObjectsCollectedByMajorGC: true,
    includeObjectsCollectedByMinorGC: true,
  });
  for (let k = 0; k < PROFILED_CYCLES; k++) cycle();
  const { profile } = await session.post("HeapProfiler.stopSampling");
  session.disconnect();
  const stacks = new Map<string, number>();
  stacksUnder(profile.head, cycle.name, [], false, stacks);
  return [...stacks]
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, ALLOCATING_STACKS)
    .map(([stack, bytes]) => `${(bytes / PROFILED_CYCLES).toFixed(1)} B a cycle: ${stack}`);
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

    expect.soft(await allocatingStacks(withdrawAndSettle)).toEqual(NO_STACKS);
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
