import { afterEach, expect, it, vi } from "vitest";
import { trackToolId } from "../edit/track-edit-session.ts";
import { spokenText } from "../outcomes/outcome-text.ts";
import { LAYER_SERVICE, LAYOUT_LINK, OUTCOMES, PLAN_SERVICE, TRACK_WORLD } from "../tokens.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

const MOST_TRIPS_PER_MOVE = 15;
const MOST_TRIPS_PER_CROSSING = 7;
const MOST_TRIPS_PER_TABLE_DROP = 4;
const MOST_TRIPS_PER_HOLD = 12;
const MOST_TRIPS_PER_STROKE = 8;
const ROAD_PLATE = "ldraw:44336p01@2";
const BASEPLATE = "ldraw:3811@2";
const WIDE_BASEPLATE = "ldraw:4186@2";
const BASEPLATE_LDU = 640;
const STUD_LDU = 20;
const COLUMNS = 5;
const OWED_ELSEWHERE = 512;
const NDC_SPAN_LDU = 4000;
const BLOCKED_TEXT =
  "Can't move: 3811 Baseplate 32 × 32, Green: overlaps 3867 Baseplate 16 × 16, Green";
const LOCATED_BLOCKED_TEXT = `${BLOCKED_TEXT} (24.5 studs right and 80.5 studs forward from the layout's starting point)`;

type Opened = Awaited<ReturnType<typeof editorOn>>;

async function put(
  { editor, backend }: Opened,
  wires: Wire[],
  item: string,
  spots: ReadonlyArray<readonly [number, number]>,
): Promise<void> {
  editor.chooseItem(item);
  await settle(wires);
  while (editor.snapshot().pendingItem !== null) await settle(wires);
  for (const [x, z] of spots) {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    await settle(wires);
    editor.click(0, 0, 0);
    await settle(wires);
  }
  editor.chooseItem(null);
  editor["frameWork"](performance.now());
  await settle(wires);
}

function floor(count: number): Array<readonly [number, number]> {
  return Array.from({ length: count }, (_, k) => [
    (k % COLUMNS) * BASEPLATE_LDU,
    Math.floor(k / COLUMNS) * BASEPLATE_LDU,
  ]);
}

async function tripsUntil(wires: Wire[], done: () => boolean, act: () => void): Promise<number> {
  const [current] = wires;
  if (!current) throw new Error("no layout worker started");
  let trips = 0;
  act();
  for (let traffic = -1; traffic !== current.traffic && !done();) {
    traffic = current.traffic;
    current.deliverToWorker();
    current.deliverToMain();
    await new Promise((resolve) => setImmediate(resolve));
    if (traffic !== current.traffic) trips++;
  }
  await settle(wires);
  return trips;
}

function standing({ editor }: Opened): ReadonlyArray<string> {
  const { x, z } = editor.dump().placements;
  return Array.from(x, (at, k) => `${at} ${z[k]}`);
}

function shifted(spots: ReadonlyArray<string>, dz: number): ReadonlyArray<string> {
  return spots.map((spot) => {
    const [x, z] = spot.split(" ");
    return `${x} ${Number(z) + dz}`;
  });
}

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
  while (editor.snapshot().pendingItem !== null) await settle(wires);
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

it("moves twenty selected models in as many round trips to the layout worker as five, but for one that asks about the first few models alone", async () => {
  const trips: number[] = [];
  const moved: boolean[] = [];
  for (const count of [5, 20]) {
    const wires: Wire[] = [];
    const opened = await editorOn(wires);
    await put(opened, wires, BASEPLATE, floor(count));
    const before = standing(opened);
    opened.editor.selectAll();
    await settle(wires);
    const target = shifted(before, STUD_LDU).join();
    const arrived = () => standing(opened).join() === target;
    trips.push(
      await tripsUntil(wires, arrived, () => opened.editor.moveSelectionBy(0, STUD_LDU, 0)),
    );
    moved.push(before.length === count && arrived());
  }
  const [five = 0, twenty = 0] = trips;

  expect({ moved, few: five <= 6, more: Math.max(0, twenty - five - 1) }).toEqual({
    moved: [true, true],
    few: true,
    more: 0,
  });
}, 240_000);

it("names the blocked model of a selection and moves nothing, and says so again at once while hundreds of other answers from the layout worker are owed", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires);
  const { editor, container } = opened;
  await put(opened, wires, BASEPLATE, floor(12));
  const chosen = Array.from(editor["placed"].models(), ({ handle }) => handle);
  await put(opened, wires, "ldraw:3867@2", [[BASEPLATE_LDU, 3 * BASEPLATE_LDU - 160]]);
  editor.selectPlacements(chosen);
  await settle(wires);
  const before = standing(opened);
  const selected = editor.selectedPlacements().length;
  const outcomes = container.get(OUTCOMES);
  editor.moveSelectionBy(0, STUD_LDU, 0);
  await settle(wires);
  const first = outcomes.latest();
  const link = container.get(LAYOUT_LINK);
  link["owedReplies"] += OWED_ELSEWHERE;
  editor.moveSelectionBy(0, STUD_LDU, 0);
  const second = outcomes.latest();
  link["owedReplies"] -= OWED_ELSEWHERE;
  await settle(wires);

  expect({
    selected,
    after: standing(opened),
    said: [first, second].map((outcome) => (outcome === null ? null : spokenText(outcome.text))),
    again: (second?.serial ?? 0) - (first?.serial ?? 0),
  }).toEqual({
    selected: 12,
    after: before,
    said: [LOCATED_BLOCKED_TEXT, LOCATED_BLOCKED_TEXT],
    again: 1,
  });
}, 240_000);

it("moves models, track and the train on it together, and an undo pressed before the layout worker answers takes it all back", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires);
  const { editor, backend } = opened;
  await put(opened, wires, BASEPLATE, floor(10));
  await put(opened, wires, "omr:2150-1", [[BASEPLATE_LDU, BASEPLATE_LDU]]);
  editor.chooseItem(trackToolId("ldraw:74746"));
  backend.aim(-800, -1200);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  for (let step = 1; step <= 8; step++) {
    backend.aim(-800 + step * 200, -1200);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
  await settle(wires);
  await put(opened, wires, "omr:10133-1", [[0, -1200]]);
  const all = () => ({
    models: standing(opened),
    track: editor.dump().laidTrack.map(({ position }) => position.join(" ")),
    trains: editor.snapshot().trains.length,
  });
  const before = all();
  const target = shifted(before.models, STUD_LDU).join();
  editor.selectAll();
  await settle(wires);
  const trips = await tripsUntil(
    wires,
    () => standing(opened).join() === target,
    () => editor.moveSelectionBy(0, STUD_LDU, 0),
  );
  const after = all();
  editor.undo(0);
  await settle(wires);
  const undone = all();
  editor.selectAll();
  await settle(wires);
  editor.moveSelectionBy(0, STUD_LDU, 0);
  editor.undo(0);
  await settle(wires);

  expect({
    models: before.models.length,
    pieces: before.track.length,
    trains: before.trains,
    trips: trips <= MOST_TRIPS_PER_MOVE ? "few" : trips,
    moved: after.models.join() === target,
    piecesMoved: after.track.every((position, k) => position !== before.track[k]),
    trainsAfter: after.trains,
    undone,
    undoneAtOnce: all(),
  }).toEqual({
    models: 11,
    pieces: 5,
    trains: 1,
    trips: "few",
    moved: true,
    piecesMoved: true,
    trainsAfter: 1,
    undone: before,
    undoneAtOnce: before,
  });
}, 240_000);

it("nudges and turns a baseplate that carries nine pieces of track in as many round trips to the layout worker as with three", async () => {
  const seen: Array<{ laid: number; trips: number[]; carried: boolean[] }> = [];
  for (const rows of [[0], [-320, 0, 320]]) {
    const wires: Wire[] = [];
    const opened = await editorOn(wires);
    const { editor, backend } = opened;
    await put(opened, wires, WIDE_BASEPLATE, [[0, 0]]);
    const plates = Array.from(editor["placed"].models(), ({ handle }) => handle);
    editor.chooseItem(trackToolId("ldraw:74746"));
    for (const z of rows) {
      backend.aim(-480, z);
      editor.pointerMove(0, 0);
      editor.dragStart(0, 0);
      for (let x = -320; x <= 480; x += 160) {
        backend.aim(x, z);
        editor.dragMove(0, 0);
      }
      editor.dragEnd(0, 0, 0);
      await settle(wires);
    }
    editor.chooseItem(null);
    editor["frameWork"](performance.now());
    await settle(wires);
    const track = () => editor.dump().laidTrack.map(({ position }) => position.join(" "));
    const laid = track().length;
    const trips: number[] = [];
    const carried: boolean[] = [];
    for (const act of [() => editor.moveSelectionBy(0, STUD_LDU, 0), () => editor.rotate(0)]) {
      editor.selectPlacements(plates);
      await settle(wires);
      const models = JSON.stringify(editor.dump().placements);
      const before = track();
      const moved = () => JSON.stringify(editor.dump().placements) !== models;
      trips.push(await tripsUntil(wires, moved, act));
      carried.push(track().every((position, k) => position !== before[k]));
    }
    seen.push({ laid, trips, carried });
  }
  const [three, nine] = seen;

  expect({ three, nine }).toEqual({
    three: { laid: 3, trips: nine?.trips, carried: [true, true] },
    nine: { laid: 9, trips: three?.trips, carried: [true, true] },
  });
}, 240_000);

it("leaves a model on a locked layer where it stands when everything is selected and moved", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires);
  const { editor, container } = opened;
  await put(opened, wires, BASEPLATE, floor(10));
  const layers = container.get(LAYER_SERVICE);
  const created = layers.create("Scenery", "parts");
  if (!created.ok) throw new Error("the layer wasn't created");
  layers.setActiveLayer(created.value);
  await put(opened, wires, BASEPLATE, [[0, -2 * BASEPLATE_LDU]]);
  layers.setLocked(created.value, true);
  await settle(wires);
  const before = standing(opened);
  editor.selectAll();
  await settle(wires);
  const selected = editor.selectedPlacements().length;
  editor.moveSelectionBy(0, STUD_LDU, 0);
  await settle(wires);

  expect({ selected, stayed: standing(opened).filter((spot) => before.includes(spot)) }).toEqual({
    selected: 10,
    stayed: [`0 ${-2 * BASEPLATE_LDU}`],
  });
}, 240_000);

it("asks the layout worker each question once and reads at most one unanswered question again per answer while a dragged selection is over a spot where one of its models is blocked", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires);
  const { editor, backend, container } = opened;
  const count = 45;
  const depth = (count / COLUMNS) * BASEPLATE_LDU;
  await put(opened, wires, BASEPLATE, floor(count));
  const chosen = Array.from(editor["placed"].models(), ({ handle }) => handle);
  await put(opened, wires, "ldraw:3867@2", [[2 * BASEPLATE_LDU, depth - 160]]);
  editor.selectPlacements(chosen);
  const now = performance.now();
  editor["frameWork"](now);
  editor["frameWork"](now + 16);
  await settle(wires);
  const before = standing(opened);
  const selected = editor.selectedPlacements().length;
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  const started = editor.selectDragStart(0, 0, false);
  await settle(wires);
  const [current] = wires;
  if (!current) throw new Error("no layout worker started");
  current.received.length = 0;
  const asked = vi.spyOn(container.get(LAYOUT_LINK), "ask");
  const ndcY = -STUD_LDU / NDC_SPAN_LDU;
  editor.pointerMove(0, ndcY);
  editor.selectDragMove(0, ndcY);
  for (let traffic = -1; traffic !== current.traffic;) {
    traffic = current.traffic;
    current.deliverToWorker();
    while (current.deliverToMain(1)) await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  }
  const answers = current.received.filter(({ kind }) => kind === "answer").length;
  const waited = asked.mock.results.filter(({ type }) => type === "throw").length;
  const { gesture } = editor.snapshot();
  const held = gesture?.kind === "move" ? { dz: gesture.dz, refusal: gesture.refusal } : null;
  editor.selectDragEnd(0, ndcY, 0);
  await settle(wires);

  expect({
    selected,
    started,
    held,
    asked: answers > 0 && answers < count,
    readAgain: waited - answers <= answers ? "at most once per answer" : waited - answers,
    after: standing(opened),
  }).toEqual({
    selected: count,
    started: "move",
    held: { dz: STUD_LDU, refusal: BLOCKED_TEXT.replace("Can't move: ", "") },
    asked: true,
    readAgain: "at most once per answer",
    after: before,
  });
}, 240_000);

it("moves a model to where the track it moves with stood in a few round trips, however many of that track's studs it meets there", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires);
  const { editor, backend } = opened;
  editor.chooseItem(trackToolId("ldraw:74746"));
  backend.aim(-800, 0);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  for (let step = 1; step <= 8; step++) {
    backend.aim(-800 + step * 200, 0);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
  await settle(wires);
  await put(opened, wires, "omr:2150-1", [[0, 30 * STUD_LDU]]);
  const before = standing(opened);
  const target = shifted(before, -30 * STUD_LDU).join();
  editor.selectAll();
  await settle(wires);
  const trips = await tripsUntil(
    wires,
    () => standing(opened).join() === target,
    () => editor.moveSelectionBy(0, -30 * STUD_LDU, 0),
  );

  expect({
    before,
    pieces: editor.dump().laidTrack.length,
    after: standing(opened),
    trips: trips <= MOST_TRIPS_PER_MOVE ? "few" : trips,
  }).toEqual({ before: ["0 600"], pieces: 5, after: ["0 0"], trips: "few" });
}, 240_000);

it("suggests the ramps of a new level crossing in a few round trips to the layout worker, however many places a ramp could take", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires);
  const { editor, backend, container } = opened;
  editor.chooseItem(trackToolId("ldraw:74746"));
  backend.aim(-800, 0);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  for (let step = 1; step <= 8; step++) {
    backend.aim(-800 + step * 200, 0);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
  await settle(wires);
  await put(opened, wires, "omr:2150-1", [[0, 600]]);
  editor.setPlacementMode("precise");
  editor.chooseItem("ldraw:44336p04@72");
  await settle(wires);
  while (editor.snapshot().pendingItem !== null) await settle(wires);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  const world = container.get(TRACK_WORLD);
  const trips = await tripsUntil(
    wires,
    () => world.crossings().length > 0,
    () => editor.click(0, 0, 0),
  );
  const [crossing] = world.crossings();

  expect({
    places: crossing?.crossing.candidates.length,
    ramps: crossing?.ramps.length,
    trips: trips <= MOST_TRIPS_PER_CROSSING ? "few" : trips,
  }).toEqual({ places: 100, ramps: 4, trips: "few" });
}, 240_000);

it("drops a table carrying models and track in a few round trips to the layout worker, whether or not the worker answered while the table was dragged", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires);
  const { editor, backend, container } = opened;
  await put(opened, wires, BASEPLATE, floor(10));
  await put(opened, wires, "omr:2150-1", [[BASEPLATE_LDU, BASEPLATE_LDU]]);
  editor.chooseItem(trackToolId("ldraw:74746"));
  backend.aim(-800, -1200);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  for (let step = 1; step <= 8; step++) {
    backend.aim(-800 + step * 200, -1200);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
  await settle(wires);
  editor.chooseItem(null);
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: -1600, minZ: -1920, maxX: 3200, maxZ: 1280 });
  await settle(wires);
  editor["frameWork"](performance.now());
  await settle(wires);
  editor.setTableTool(true);
  await settle(wires);
  const seen: Array<{ trips: number | "few"; moved: boolean; pieces: number }> = [];
  for (const answered of [false, true]) {
    const before = standing(opened);
    const track = editor.dump().laidTrack.map(({ position }) => position.join(" "));
    const surface = plans.regionView(planId).tables[0]?.surface;
    const x = ((surface?.minX ?? 0) + (surface?.maxX ?? 0)) / 2;
    const z = ((surface?.minZ ?? 0) + (surface?.maxZ ?? 0)) / 2;
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    editor.dragStart(0, 0);
    backend.aim(x, z + 8 * STUD_LDU);
    editor.dragMove(0, 0);
    if (answered) await settle(wires);
    const target = shifted(before, 8 * STUD_LDU).join();
    const arrived = () => standing(opened).join() === target;
    const trips = await tripsUntil(wires, arrived, () => editor.dragEnd(0, 0, 0));
    seen.push({
      trips: trips <= MOST_TRIPS_PER_TABLE_DROP ? "few" : trips,
      moved: arrived(),
      pieces: editor.dump().laidTrack.filter(({ position }, k) => position.join(" ") !== track[k])
        .length,
    });
  }

  expect(seen).toEqual([
    { trips: "few", moved: true, pieces: 5 },
    { trips: "few", moved: true, pieces: 5 },
  ]);
}, 240_000);

it("refuses a held road plate over the baseplate under laid track in a few round trips to the layout worker, however many pieces lie on it", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires);
  const { editor, backend } = opened;
  await put(opened, wires, BASEPLATE, [[0, 0]]);
  const hover = async (x: number, z: number) => {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    await settle(wires);
  };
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
  editor.chooseItem(ROAD_PLATE);
  await settle(wires);
  while (editor.snapshot().pendingItem !== null) await settle(wires);
  await hover(1200, 0);
  const trips = await tripsUntil(
    wires,
    () => false,
    () => {
      backend.aim(0, 0);
      editor.pointerMove(0, 0);
    },
  );
  const cause = editor.snapshot().hover?.cause;

  expect({
    laid: editor.dump().laidTrack.length,
    code: cause?.code,
    held: cause?.subjects[0]?.kind,
    trips: trips <= MOST_TRIPS_PER_HOLD ? "few" : trips,
  }).toEqual({ laid: 6, code: "lug:replace-strands", held: "lug:track-piece", trips: "few" });
}, 120_000);

it("previews a track stroke over road plates in a few round trips to the layout worker, however many pieces it lays", async () => {
  const wires: Wire[] = [];
  const opened = await editorOn(wires);
  const { editor, backend } = opened;
  await put(opened, wires, ROAD_PLATE, floor(3));
  editor.chooseItem(trackToolId("ldraw:74746"));
  backend.aim(-700, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor.dragStart(0, 0);
  const previewed = [];
  for (const x of [-100, 900, 1700]) {
    const trips = await tripsUntil(
      wires,
      () => false,
      () => {
        backend.aim(x, 0);
        editor.dragMove(0, 0);
      },
    );
    const pieces = editor.snapshot().track?.drag?.pieces;
    previewed.push({ pieces, trips: trips <= MOST_TRIPS_PER_STROKE ? "few" : trips });
  }

  expect(previewed).toEqual([
    { pieces: 2, trips: "few" },
    { pieces: 5, trips: "few" },
    { pieces: 8, trips: "few" },
  ]);
}, 120_000);
