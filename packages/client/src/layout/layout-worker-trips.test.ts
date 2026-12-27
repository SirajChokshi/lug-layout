import { afterEach, expect, it, vi } from "vitest";
import { trackToolId } from "../edit/track-edit-session.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

const MOST_TRIPS_PER_MOVE = 15;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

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
  let trips = 0;
  editor.moveSelectionBy(0, 20, 0);
  for (let traffic = -1; traffic !== current.traffic;) {
    traffic = current.traffic;
    current.deliverToWorker();
    current.deliverToMain();
    await new Promise((resolve) => setImmediate(resolve));
    if (traffic !== current.traffic) trips++;
  }

  expect({
    before,
    after: Array.from(editor.dump().placements.z),
    trips: trips <= MOST_TRIPS_PER_MOVE ? "few" : trips,
  }).toEqual({ before: [600], after: [620], trips: "few" });
}, 120_000);
