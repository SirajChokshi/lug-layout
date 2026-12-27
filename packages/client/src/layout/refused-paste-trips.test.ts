import { afterEach, expect, it, vi } from "vitest";
import { LAYOUT_LINK } from "../tokens.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("refuses pasting a group over itself after a few round trips and still pastes it into free space", async () => {
  const wires: Wire[] = [];
  const { editor, backend, container } = await editorOn(wires);
  const count = 12;
  editor.chooseItem("ldraw:3811@2");
  await settle(wires);
  while (editor.snapshot().pendingItem !== null) await settle(wires);
  for (let k = 0; k < count; k++) {
    backend.aim((k % 4) * 640, Math.floor(k / 4) * 640);
    editor.pointerMove(0, 0);
    await settle(wires);
    editor.click(0, 0, 0);
    await settle(wires);
  }
  editor.chooseItem(null);
  editor["frameWork"](performance.now());
  await settle(wires);
  const original = Array.from(editor.dump().placements.x);
  expect(original).toHaveLength(count);

  editor.selectAll();
  await settle(wires);
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor.copySelection();
  await settle(wires);
  editor.pasteClipboard();
  await settle(wires);

  const [wire] = wires;
  if (!wire) throw new Error("no layout worker started");
  let trips = 0;
  backend.aim(0, 640);
  editor.pointerMove(0, 0);
  for (let round = 0; round < 2000; round++) {
    const before = wire.traffic;
    wire.deliverToWorker();
    wire.deliverToMain();
    await new Promise((resolve) => setImmediate(resolve));
    editor["frameWork"](performance.now());
    if (wire.traffic !== before) trips++;
    else if (!container.get(LAYOUT_LINK).waiting && round > 4) break;
  }
  const gesture = editor["gesture"];
  const placement = gesture?.kind === "paste" ? gesture.placement : null;
  expect(placement?.refusal).toBeTruthy();
  expect(container.get(LAYOUT_LINK).waiting).toBe(false);
  expect(trips).toBeLessThan(40);

  editor.click(0, 0, 0);
  await settle(wires);
  expect(editor.dump().placements.x).toHaveLength(count);

  backend.aim(0, 3200);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor["frameWork"](performance.now());
  await settle(wires);
  editor.click(0, 0, 0);
  await settle(wires);
  expect(editor.dump().placements.x).toHaveLength(count * 2);
  editor.undo(0);
  await settle(wires);
  expect(Array.from(editor.dump().placements.x)).toEqual(original);
}, 120_000);
