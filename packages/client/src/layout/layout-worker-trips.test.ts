import { afterEach, expect, it, vi } from "vitest";
import { trackToolId } from "../edit/track-edit-session.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

const MOST_TRIPS_PER_MOVE = 15;
const MOST_TRIPS_PER_HOLD = 10;
const MOST_TRIPS_PER_STROKE = 8;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function tripsOf(wire: Wire, act: () => void): Promise<number> {
  let trips = 0;
  act();
  for (let traffic = -1; traffic !== wire.traffic;) {
    traffic = wire.traffic;
    wire.deliverToWorker();
    wire.deliverToMain();
    await new Promise((resolve) => setImmediate(resolve));
    if (traffic !== wire.traffic) trips++;
  }
  return trips;
}

it("moves a selected model beside track in a few round trips to the layout worker, however many checks the move needs", async () => {
  const wires: Wire[] = [];
  const { editor, backend } = await editorOn(wires);
  editor.chooseItem(trackToolId("ldraw:74746"));
  backend.aim(-1600, 0);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  for (let step = 1; step <= 16; step++) {
    backend.aim(-1600 + step * 200, 0);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
  await settle(wires);
  editor.chooseItem("omr:2150-1");
  await settle(wires);
  backend.aim(0, 600);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor.click(0, 0, 0);
  await settle(wires);
  editor["frameWork"](performance.now());
  await settle(wires);
  editor.chooseItem(null);
  editor.click(0, 0, 0);
  await settle(wires);
  const [current] = wires;
  if (!current) throw new Error("no layout worker started");
  const before = Array.from(editor.dump().placements.z);
  current.sent.length = 0;
  const trips = await tripsOf(current, () => editor.moveSelectionBy(0, 20, 0));

  expect({
    before,
    after: Array.from(editor.dump().placements.z),
    trips: trips <= MOST_TRIPS_PER_MOVE ? "few" : trips,
  }).toEqual({ before: [600], after: [620], trips: "few" });
}, 120_000);

it("refuses a held road plate over the baseplate under laid track in a few round trips to the layout worker, however many pieces lie on it", async () => {
  const wires: Wire[] = [];
  const { editor, backend } = await editorOn(wires);
  const hover = async (x: number, z: number) => {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    await settle(wires);
  };
  editor.chooseItem("ldraw:3811@2");
  await hover(0, 0);
  editor.click(0, 0, 0);
  await settle(wires);
  editor.chooseItem(trackToolId("ldraw:74746"));
  for (const x of [-240, -40, 160]) {
    await hover(x, -300);
    editor.dragStart(0, 0);
    backend.aim(x, 300);
    editor.dragMove(0, 0);
    await settle(wires);
    editor.dragEnd(0, 0, 0);
    await settle(wires);
  }
  editor["frameWork"](performance.now());
  await settle(wires);
  editor.chooseItem("ldraw:44336p01@2");
  await hover(1200, 0);
  const [current] = wires;
  if (!current) throw new Error("no layout worker started");
  const trips = await tripsOf(current, () => {
    backend.aim(0, 0);
    editor.pointerMove(0, 0);
  });
  const cause = editor.snapshot().hover?.cause;

  expect({
    laid: editor["trackWorld"].pieceCount,
    code: cause?.code,
    held: cause?.subjects[0]?.kind,
    trips: trips <= MOST_TRIPS_PER_HOLD ? "few" : trips,
  }).toEqual({ laid: 6, code: "lug:replace-strands", held: "lug:track-piece", trips: "few" });
}, 120_000);

it("previews a track stroke over road plates in a few round trips to the layout worker, however many pieces it lays", async () => {
  const wires: Wire[] = [];
  const { editor, backend } = await editorOn(wires);
  const hover = async (x: number) => {
    backend.aim(x, 0);
    editor.pointerMove(0, 0);
    await settle(wires);
  };
  editor.chooseItem("ldraw:44336p01@2");
  for (const x of [0, 640, 1280]) {
    await hover(x);
    editor.click(0, 0, 0);
    await settle(wires);
  }
  editor.chooseItem(trackToolId("ldraw:74746"));
  await hover(-700);
  editor.dragStart(0, 0);
  const [current] = wires;
  if (!current) throw new Error("no layout worker started");
  const previewed = [];
  for (const x of [-100, 900, 1700]) {
    const trips = await tripsOf(current, () => {
      backend.aim(x, 0);
      editor.dragMove(0, 0);
    });
    const pieces = editor.snapshot().track?.drag?.pieces;
    previewed.push({ pieces, trips: trips <= MOST_TRIPS_PER_STROKE ? "few" : trips });
  }

  expect(previewed).toEqual([
    { pieces: 2, trips: "few" },
    { pieces: 5, trips: "few" },
    { pieces: 8, trips: "few" },
  ]);
}, 120_000);
