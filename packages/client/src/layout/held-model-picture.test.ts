import { SIDE_MARK_PIN, type ChunkInstances, type GhostSideMarks } from "@brr/render";
import { afterEach, expect, it, vi } from "vitest";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

const MOST_TRIPS_FOR_SIDES = 4;
const MOST_TRIPS_FOR_TRACK = 7;
const ROAD_PLATE = "ldraw:44336p04@72";
const CURVE = "track-piece:ldraw:74747";
const SWITCH = "track-piece:ldraw:75541-f1";
const MY_PINNED_MODULE = [
  "0 FILE my-pinned-module.ldr",
  "0 Name: my-pinned-module.ldr",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 0 310 -24 -120 0 0 1 0 1 0 -1 0 0 3700.dat",
  "1 0 310 -24 120 0 0 1 0 1 0 -1 0 0 3700.dat",
  "1 0 320 -14 -120 1 0 0 0 1 0 0 0 1 2780.dat",
  "1 0 320 -14 120 1 0 0 0 1 0 0 0 1 2780.dat",
].join("\n");

interface Shown {
  readonly trips: number;
  readonly model: ChunkInstances | null;
  readonly sides: GhostSideMarks | null;
}

function sidesOf({ sides }: Shown): ReadonlyArray<string> {
  return Array.from({ length: sides?.count ?? 0 }, (_, k) => {
    const kind = sides?.kind[k] === SIDE_MARK_PIN ? "pin" : "hole";
    return `${kind} at ${sides?.x[k]}, ${sides?.z[k]}`;
  }).toSorted();
}

async function trip(wire: Wire): Promise<boolean> {
  const { traffic } = wire;
  wire.deliverToWorker();
  wire.deliverToMain();
  await new Promise((resolve) => setImmediate(resolve));
  return wire.traffic !== traffic;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("draws a set and a user's own module in the hand before the layout worker has said how wide their pins and holes are, and marks their sides a few trips later without drawing them again", async () => {
  const wires: Wire[] = [];
  const { editor, backend } = await editorOn(wires, true);
  const imported = { done: false };
  const importing = editor.importModelFile({
    name: "my-pinned-module.ldr",
    bytes: new TextEncoder().encode(MY_PINNED_MODULE),
  });
  void importing.finally(() => {
    imported.done = true;
  });
  while (!imported.done) await settle(wires);
  expect(await importing).toBe(true);
  const module = editor.snapshot().modelImport?.item;
  if (!module) throw new Error("the module didn't import");
  editor.chooseItem(ROAD_PLATE);
  await settle(wires);
  while (editor.snapshot().pendingItem !== null) await settle(wires);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor.click(0, 0, 0);
  await settle(wires);
  editor.chooseItem(null);
  await settle(wires);
  const [wire] = wires;
  if (!wire) throw new Error("no layout worker started");
  const calls: Shown[] = [];
  const made = { trips: 0 };
  vi.spyOn(backend, "setGhost").mockImplementation(((
    model: ChunkInstances | null,
    _sprite?: number | null,
    _glyphs?: unknown,
    sides?: GhostSideMarks | null,
  ) => {
    calls.push({ trips: made.trips, model, sides: sides ?? null });
  }) as typeof backend.setGhost);
  const pickedUp = async (item: string) => {
    calls.length = 0;
    editor.chooseItem(item);
    editor.pointerMove(0, 0);
    while ((await trip(wire)) || editor.snapshot().pendingItem !== null) made.trips++;
    await settle(wires);
    const drawn = calls.find(({ model }) => (model?.count ?? 0) > 0);
    const marked = calls.find((shown) => sidesOf(shown).length > 0);
    const tripsForSides = (marked?.trips ?? Infinity) - (drawn?.trips ?? 0);
    return {
      sameDrawing: marked?.model === drawn?.model,
      sides: marked ? sidesOf(marked) : [],
      tripsForSides: tripsForSides <= MOST_TRIPS_FOR_SIDES ? "few" : tripsForSides,
    };
  };

  expect({ set: await pickedUp("omr:10185-1"), module: await pickedUp(module) }).toEqual({
    set: {
      sameDrawing: true,
      sides: ["hole at -120, 320", "hole at 120, 320", "pin at -120, -340", "pin at 120, -340"],
      tripsForSides: "few",
    },
    module: {
      sameDrawing: true,
      sides: ["pin at 340, -120", "pin at 340, 120"],
      tripsForSides: "few",
    },
  });
}, 120_000);

it("draws a curve and a switch in the hand a few trips to the layout worker after they are first picked up in a world with flat tops, however many antistuds they have", async () => {
  const wires: Wire[] = [];
  const { editor, backend } = await editorOn(wires);
  editor.chooseItem(ROAD_PLATE);
  await settle(wires);
  while (editor.snapshot().pendingItem !== null) await settle(wires);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor.click(0, 0, 0);
  await settle(wires);
  editor.chooseItem(null);
  await settle(wires);
  const [wire] = wires;
  if (!wire) throw new Error("no layout worker started");
  const hand = { drawn: false };
  vi.spyOn(backend, "setGhost").mockImplementation(((model: ChunkInstances | null) => {
    if (model !== null) hand.drawn = true;
  }) as typeof backend.setGhost);
  const tripsUntilDrawn = async (act: () => void) => {
    hand.drawn = false;
    act();
    let trips = 0;
    while (!hand.drawn && (await trip(wire))) trips++;
    await settle(wires);
    return hand.drawn && trips <= MOST_TRIPS_FOR_TRACK ? "few" : { ...hand, trips };
  };
  backend.aim(1200, 0);
  const pickUp = (item: string) => () => {
    editor.chooseItem(item);
    editor.pointerMove(0, 0);
  };

  expect({
    placements: editor.snapshot().placements,
    curve: await tripsUntilDrawn(pickUp(CURVE)),
    turnout: await tripsUntilDrawn(pickUp(SWITCH)),
  }).toEqual({
    placements: 1,
    curve: "few",
    turnout: "few",
  });
}, 120_000);
