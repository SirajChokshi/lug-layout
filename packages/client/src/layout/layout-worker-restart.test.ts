import { SECTION_ROUND } from "@brr/domain";
import { afterEach, expect, it, vi } from "vitest";
import { chosen } from "../edit/editor-choice.test-support.ts";
import type { IEditor } from "../edit/editor.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import { LAYOUT_LINK, LAYOUT_MODULE, SNAP_SHAPES } from "../tokens.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

const SILENCE_MS = 16_000;
const DECK_FILE = "my-brick-deck.ldr";
const DECK_COLUMNS = 8;
const DECK_ROWS = 4;
const DECK_PLATES = 3;
const DECKS_AT = [-320, 320];
const RUN_FROM = -800;
const RUN_STEP = 200;
const RUN_STEPS = 8;
const NEW_SHAPE_SIZE = 7.3;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function pumped<T>(wires: Wire[], promise: Promise<T>): Promise<T> {
  const ended = { done: false };
  const end = (): void => {
    ended.done = true;
  };
  promise.then(end, end);
  while (!ended.done) await settle(wires);
  return promise;
}

function brickDeck(): Uint8Array<ArrayBuffer> {
  const bricks = Array.from({ length: DECK_COLUMNS * DECK_ROWS }, (_, index) => {
    const x = (index % DECK_COLUMNS) * 80 - 280;
    const z = Math.floor(index / DECK_COLUMNS) * 40 - 60;
    return `1 4 ${x} -24 ${z} 1 0 0 0 1 0 0 0 1 3001.dat`;
  });
  return new TextEncoder().encode(
    [
      "0 My deck of 2 x 4 bricks",
      `0 Name: ${DECK_FILE}`,
      "0 Author: Brick Railroad tests",
      ...bricks,
      "",
    ].join("\n"),
  );
}

async function importedDeck(wires: Wire[], editor: IEditor): Promise<string> {
  await pumped(wires, editor.importModelFile({ name: DECK_FILE, bytes: brickDeck() }));
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error("the deck didn't import");
  return item;
}

async function raisedRunOnDecks(wires: Wire[]) {
  const opened = await editorOn(wires, true);
  const { editor, backend } = opened;
  const deck = await importedDeck(wires, editor);
  editor.chooseItem(trackToolId("ldraw:74746"));
  editor.setTrackBuildPiers(false);
  editor.raiseTrack(DECK_PLATES);
  backend.aim(RUN_FROM, 0);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  for (let step = 1; step <= RUN_STEPS; step++) {
    backend.aim(RUN_FROM + step * RUN_STEP, 0);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
  await settle(wires);
  for (const x of DECKS_AT) {
    await pumped(wires, chosen(editor, deck));
    backend.aim(x, 0);
    editor.pointerMove(0, 0);
    await settle(wires);
    editor.click(0, 0, 0);
    await settle(wires);
  }
  return opened;
}

function stopped(wires: ReadonlyArray<Wire>, index: number): Wire {
  wires[index]?.fail("the layout worker stopped answering");
  const next = wires[index + 1];
  if (!next) throw new Error(`layout worker ${index} wasn't replaced`);
  return next;
}

it("asks a restarted layout worker nothing before it has started and knows the world, so a support check made meanwhile is answered without a second restart", async () => {
  const wires: Wire[] = [];
  const { editor, container } = await raisedRunOnDecks(wires);
  const link = container.get(LAYOUT_LINK);
  const placed = Array.from(editor.dump().placements.x);
  const asked = vi.spyOn(link, "engineAnswer");
  const second = stopped(wires, 0);
  editor.undo(0);
  const restsAsked = asked.mock.calls.filter(([key]) => key.startsWith("rest ")).length;
  const beforeReady = second.sent.map((request) => request.kind);
  await settle(wires);

  expect({
    placed,
    left: Array.from(editor.dump().placements.x),
    restsAsked: restsAsked > 0,
    beforeReady,
    workers: wires.length,
    failures: second.received.filter((reply) => reply.kind === "failed"),
    state: container.get(LAYOUT_MODULE).status.state,
    status: editor.snapshot().status,
    owed: link["owedReplies"],
  }).toEqual({
    placed: DECKS_AT,
    left: DECKS_AT.slice(0, 1),
    restsAsked: true,
    beforeReady: ["start"],
    workers: 2,
    failures: [],
    state: "loaded",
    status: "ready",
    owed: 0,
  });
}, 120_000);

function heldBy(worker: Wire | undefined): boolean[] {
  const search = worker?.session?.search;
  if (!search) throw new Error("the layout worker hasn't started");
  return DECKS_AT.map((_, k) => search.has(k + 1));
}

it("keeps an edit made while the layout worker is replaced when that worker is replaced too, though new connector shapes arrived in between", async () => {
  const wires: Wire[] = [];
  const { editor, container } = await raisedRunOnDecks(wires);
  const placed = heldBy(wires[0]);
  const second = stopped(wires, 0);
  editor.undo(0);
  container.get(SNAP_SHAPES).intern(0, false, [SECTION_ROUND], [NEW_SHAPE_SIZE], [NEW_SHAPE_SIZE]);
  await settle(wires);
  const undone = heldBy(second);
  const third = stopped(wires, 1);
  await settle(wires);

  expect({
    placed,
    undone,
    undoneStill: heldBy(third),
    workers: wires.length,
    status: editor.snapshot().status,
  }).toEqual({
    placed: [true, true],
    undone: [true, false],
    undoneStill: [true, false],
    workers: 3,
    status: "ready",
  });
}, 120_000);

it("restarts a layout worker that stays silent when the only questions it owes were asked together in a list", async () => {
  const wires: Wire[] = [];
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const { container } = await editorOn(wires);
  await settle(wires);
  const link = container.get(LAYOUT_LINK);
  const [first] = wires;
  if (!first) throw new Error("no layout worker started");
  first.holdWorker = true;
  const before = link["owedReplies"];
  expect(() => {
    link.askEach(1, () => {
      link.engineAnswer("rest on nothing", (ticket) => ({
        op: "studdedRest",
        ticket,
        tops: 1,
        outline: new Float64Array(8),
        cells: new Uint32Array(0),
      }));
    });
  }).toThrow("hasn't answered yet");
  const owed = link["owedReplies"];
  vi.advanceTimersByTime(SILENCE_MS);
  vi.useRealTimers();
  await settle(wires);

  expect({ before, owed, workers: wires.length, terminated: first.terminated }).toEqual({
    before: 0,
    owed: 1,
    workers: 2,
    terminated: 1,
  });
}, 120_000);
