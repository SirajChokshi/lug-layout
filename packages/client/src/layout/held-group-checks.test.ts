import { afterEach, expect, it, vi } from "vitest";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { placementFeedback } from "../edit/placement-feedback.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import { LAYOUT_LINK } from "../tokens.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

const BASEPLATE = "ldraw:3811@2";
const ROAD = "ldraw:44336p04@72";
const SPAN = 640;
const COLUMNS = 4;
const ROWS = 3;
const MOST_TRIPS = 30;
const CHECKING_WAIT_MS = 200;
const FREE_DZ = 6 * SPAN;
const TAP_DZ = 100;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function townWithCustomSheds(wires: Wire[]) {
  const { editor, backend, container } = await editorOn(wires, true);
  const frames = async (): Promise<void> => {
    for (let k = 0; k < 3; k++) {
      await settle(wires);
      editor["frameWork"](performance.now());
    }
    await settle(wires);
  };
  const finished = async <T>(pending: Promise<T>): Promise<T> => {
    const done = { value: false };
    void pending.finally(() => {
      done.value = true;
    });
    while (!done.value) {
      await frames();
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    return pending;
  };
  const shed = [
    "0 My custom shed",
    "0 Name: my-custom-shed.ldr",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 14 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "",
  ].join("\n");
  expect(
    await finished(
      editor.importModelFile({ name: "my-custom-shed.ldr", bytes: new TextEncoder().encode(shed) }),
    ),
  ).toBe(true);
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error("the custom shed didn't import");

  const put = async (id: string, spots: ReadonlyArray<readonly [number, number]>) => {
    await finished(chosen(editor, id));
    for (const [x, z] of spots) {
      const before = editor.snapshot().placements;
      backend.aim(x, z);
      editor.pointerMove(0, 0);
      await frames();
      editor.click(0, 0, 0);
      await frames();
      expect(editor.snapshot().placements).toBe(before + 1);
    }
    editor.chooseItem(null);
    await frames();
  };
  const cells = Array.from(
    { length: COLUMNS * ROWS },
    (_, k) => [(k % COLUMNS) * SPAN, Math.floor(k / COLUMNS) * SPAN] as const,
  );
  await put(
    BASEPLATE,
    cells.filter(([, z]) => z > 0),
  );
  await put(
    ROAD,
    cells.filter(([, z]) => z === 0),
  );
  await put(
    item,
    cells.filter(([, z]) => z > 0).map(([x, z]) => [x + 80, z + 80] as const),
  );
  editor.chooseItem(trackToolId("ldraw:74746"));
  backend.aim(-800, -1200);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  for (let step = 1; step <= 8; step++) {
    backend.aim(-800 + step * 200, -1200);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
  await frames();
  editor.chooseItem(null);
  await frames();
  editor.selectAll();
  await frames();
  editor.copySelection();
  await frames();
  const [wire] = wires;
  if (!wire) throw new Error("no layout worker started");
  const tone = () => placementFeedback(editor.snapshot())?.tone ?? null;
  const world = () => ({
    models: editor.dump().placements.x.length,
    track: editor.dump().laidTrack.length,
  });
  const aim = (dz: number) => {
    const pivot = editor["copied"]?.pivot;
    if (!pivot) throw new Error("nothing was copied");
    backend.aim(pivot.x, pivot.z + dz);
    editor.pointerMove(0, 0);
  };
  return { editor, aim, frames, wire, tone, world, link: container.get(LAYOUT_LINK) };
}

it("checks a pasted group of custom sheds, baseplates, roads and track in a few round trips", async () => {
  const wires: Wire[] = [];
  const { editor, aim, frames, wire, tone, world, link } = await townWithCustomSheds(wires);
  const before = world();
  expect(before.models).toBe(20);
  expect(before.track).toBeGreaterThan(0);
  aim(0);
  await frames();
  let trips = 0;
  editor.pasteClipboard();
  for (let round = 0; round < 2000; round++) {
    const traffic = wire.traffic;
    wire.deliverToWorker();
    wire.deliverToMain();
    await new Promise((resolve) => setImmediate(resolve));
    editor["frameWork"](performance.now());
    if (wire.traffic !== traffic) trips++;
    if (tone() === "refused" || (!link.waiting && wire.traffic === traffic && round > 4)) break;
  }
  expect(tone()).toBe("refused");
  expect(trips).toBeLessThan(MOST_TRIPS);
}, 240_000);

it.each([true, false])(
  "gives a pasted group no verdict before it is aimed and says it is checking while it waits for the layout worker, and a click then places nothing that overlaps (with track: %s)",
  async (withTrack) => {
    const wires: Wire[] = [];
    const { editor, aim, frames, wire, tone, world } = await townWithCustomSheds(wires);
    if (!withTrack) {
      editor.selectPlacements(editor.selectedPlacements().slice(0, world().models));
      await frames();
      editor.copySelection();
      await frames();
    }
    const before = world();
    editor.pointerLeave();
    editor.pasteClipboard();
    await frames();
    const unaimed = tone();
    aim(FREE_DZ);
    await frames();
    const free = tone();

    wire.holdMain = true;
    aim(0);
    wire.deliverToWorker();
    await new Promise((resolve) => setTimeout(resolve, CHECKING_WAIT_MS));
    const checking = tone();
    editor.click(0, 0, 0);
    wire.holdMain = false;
    await frames();
    const refused = tone();
    const afterRefusal = world();

    aim(FREE_DZ);
    await frames();
    editor.pointerLeave(true);
    wire.holdMain = true;
    aim(TAP_DZ);
    editor.click(0, 0, 0);
    editor.pointerLeave(true);
    wire.holdMain = false;
    await frames();
    await new Promise((resolve) => setTimeout(resolve, CHECKING_WAIT_MS));
    await frames();
    const tapped = tone();

    aim(FREE_DZ);
    await frames();
    editor.click(0, 0, 0);
    await frames();

    expect({ unaimed, free, checking, refused, afterRefusal, tapped, placed: world() }).toEqual({
      unaimed: null,
      free: "fits",
      checking: "waiting",
      refused: "refused",
      afterRefusal: before,
      tapped: "refused",
      placed: { models: 2 * before.models, track: (withTrack ? 2 : 1) * before.track },
    });
  },
  240_000,
);
