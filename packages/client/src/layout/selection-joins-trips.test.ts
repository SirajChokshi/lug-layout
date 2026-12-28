import { afterEach, expect, it, vi } from "vitest";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

const BASEPLATE = "ldraw:3811@2";
const STATION = "omr:2150-1";
const APART_LDU = 1280;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function groupedStations(count: number) {
  const wires: Wire[] = [];
  const { editor, backend } = await editorOn(wires);
  const put = async (item: string) => {
    editor.chooseItem(item);
    await settle(wires);
    while (editor.snapshot().pendingItem !== null) await settle(wires);
    for (let k = 0; k < count; k++) {
      backend.aim((k % 3) * APART_LDU, Math.floor(k / 3) * APART_LDU);
      editor.pointerMove(0, 0);
      await settle(wires);
      editor.click(0, 0, 0);
      await settle(wires);
    }
    editor.chooseItem(null);
    editor["frameWork"](performance.now());
    await settle(wires);
  };
  await put(BASEPLATE);
  const floor = new Set(Array.from(editor["placed"].models(), ({ handle }) => handle));
  await put(STATION);
  const placed = Array.from(editor["placed"].models(), ({ handle }) => handle);
  const stations = placed.filter((handle) => !floor.has(handle));
  let studs = 0;
  for (const station of stations) {
    editor.selectPlacements([station]);
    await settle(wires);
    studs += Number.parseInt(editor.snapshot().selectionJoins?.lines[0] ?? "", 10);
  }
  editor.selectPlacements(stations);
  await settle(wires);
  const [wire] = wires;
  if (!wire) throw new Error("no layout worker started");
  let trips = 0;
  editor.groupSelection(0);
  for (let quiet = 0; quiet < 3; quiet++) {
    const before = wire.traffic;
    wire.deliverToWorker();
    wire.deliverToMain();
    await new Promise((resolve) => setImmediate(resolve));
    editor["frameWork"](performance.now());
    if (wire.traffic !== before) {
      trips++;
      quiet = -1;
    }
  }
  const chosen = editor.selectedPlacements().length;
  return { chosen, studs, trips, joins: editor.snapshot().selectionJoins };
}

it("says what nine grouped models stand on after as many round trips to the layout worker as for three, and counts the studs that hold each of them alone", async () => {
  const three = await groupedStations(3);
  const nine = await groupedStations(9);

  expect([three.studs, nine.studs].every((studs) => studs > 0)).toBe(true);
  expect([three, nine]).toEqual(
    [three, nine].map(({ studs }, index) => ({
      chosen: index === 0 ? 3 : 9,
      studs,
      trips: 1,
      joins: {
        joined: true,
        lines: [`${studs} studs of 3811 Baseplate 32 × 32, Green hold it`],
      },
    })),
  );
}, 240_000);
