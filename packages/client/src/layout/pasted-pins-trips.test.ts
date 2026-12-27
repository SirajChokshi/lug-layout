import { LAYOUT_BATCH } from "@brr/domain";
import { afterEach, expect, it, vi } from "vitest";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { LAYOUT_LINK } from "../tokens.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function pasteAfterMove(bricks: number) {
  const wires: Wire[] = [];
  const { editor, backend, container } = await editorOn(wires, true);
  const link = container.get(LAYOUT_LINK);
  const pumped = async <T>(promise: Promise<T>): Promise<T> => {
    const state = { done: false };
    const finish = () => {
      state.done = true;
    };
    void promise.then(finish, finish);
    while (!state.done) await settle(wires);
    return promise;
  };
  const flush = async () => {
    for (let k = 0; k < 3; k++) {
      await settle(wires);
      editor["frameWork"](performance.now());
    }
    await settle(wires);
  };
  const zs = Array.from(
    { length: bricks },
    (_, k) => Math.round(((k - (bricks - 1) / 2) * 80) / 20) * 20,
  );
  const text = [
    "0 My module with Technic holes",
    "0 Name: my-pin-module.ldr",
    "0 Author: Brick Railroad tests",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
    ...[-310, 310].flatMap((x) => zs.map((z) => `1 0 ${x} -24 ${z} 0 0 1 0 1 0 -1 0 0 3701.dat`)),
    "",
  ].join("\n");
  expect(
    await pumped(
      editor.importModelFile({
        name: "my-pin-module.ldr",
        bytes: new TextEncoder().encode(text),
      }),
    ),
  ).toBe(true);
  for (let k = 0; k < 100 && editor.snapshot().studChecks > 0; k++) await settle(wires);
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error("my-pin-module.ldr didn't import");

  const place = async (x: number, z: number) => {
    await pumped(chosen(editor, item));
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    await flush();
    editor.click(0, 0, 0);
    await flush();
    editor.chooseItem(null);
    await flush();
  };
  await place(0, 0);
  await place(2000, 0);
  await place(3000, 1200);

  const select = async (x: number, z: number) => {
    editor.chooseItem(null);
    editor.selectPlacements([]);
    await flush();
    backend.aim(x, z);
    editor.click(0, 0, 0);
    await flush();
  };
  await select(2000, 0);
  editor.copySelection();
  await flush();

  editor.pasteClipboard();
  await flush();
  backend.aim(680, 0);
  editor.pointerMove(0, 0);
  await vi.waitFor(
    async () => {
      await flush();
      const gesture = editor.snapshot().gesture;
      const bridges = gesture?.kind === "paste" ? gesture.placement?.bridges : undefined;
      expect(bridges?.some((bridge) => bridge.pin !== null && !bridge.waiting)).toBe(true);
    },
    { timeout: 30_000 },
  );
  editor.chooseItem(null);
  await flush();

  await select(3000, 1200);
  backend.aim(3000, 1200);
  editor.selectDragStart(0, 0, false);
  await flush();
  backend.aim(3200, 1200);
  editor.selectDragMove(0, 0);
  await flush();

  const wire = wires[0];
  if (!wire) throw new Error("no layout worker started");
  let sentAt = wire.sent.length;
  editor.selectDragEnd(0, 0, 0);
  backend.aim(680, 0);
  editor.pasteClipboard();
  editor.pointerMove(0, 0);
  editor.click(0, 0, 0);

  let trips = 0;
  let quiet = 0;
  for (let round = 0; round < 400 && quiet < 15; round++) {
    const traffic = wire.traffic;
    wire.deliverToWorker();
    wire.deliverToMain();
    await new Promise((resolve) => setImmediate(resolve));
    editor["frameWork"](performance.now());
    let asked = false;
    for (const request of wire.sent.slice(sentAt)) {
      if (request.kind !== "batch") continue;
      const words = request.words;
      for (let at = 0; at < request.count;) {
        const asking = words[at] === LAYOUT_BATCH.ask;
        const head = asking ? 4 : 3;
        asked ||= asking;
        at += head + (words[at + head - 1] ?? 0);
      }
    }
    sentAt = wire.sent.length;
    if (asked) trips++;
    if (wire.traffic === traffic && !link.waiting) quiet++;
    else quiet = 0;
  }

  const { refs, placements } = editor.dump();
  const modules = placements.refId.flatMap((ref, i) =>
    refs[ref] === item ? [[placements.x[i], placements.z[i]]] : [],
  );
  return {
    trips,
    modules,
    pins: placements.refId.filter((ref) => refs[ref] !== item).length,
    gesture: editor.snapshot().gesture,
  };
}

it("pastes my own module with all its Technic pins right after a move, in as few worker round trips for many pins as for few", async () => {
  const few = await pasteAfterMove(1);
  const many = await pasteAfterMove(8);
  const modules = [
    [0, 0],
    [2000, 0],
    [3200, 1200],
    [640, 0],
  ];
  expect({ few, many: { ...many, trips: many.trips - few.trips } }).toEqual({
    few: { trips: few.trips, modules, pins: 3, gesture: null },
    many: { trips: 0, modules, pins: 24, gesture: null },
  });
}, 120_000);
