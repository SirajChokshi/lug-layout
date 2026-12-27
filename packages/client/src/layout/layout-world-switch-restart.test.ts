import { afterEach, expect, it, vi } from "vitest";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { HOLE_PINS, LAYOUT_LINK, LAYOUT_ROADS } from "../tokens.ts";
import { isLayoutPending } from "./layout-link.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("restores custom models and road data when the layout worker restarts before or after switching worlds", async () => {
  const wires: Wire[] = [];
  const { editor, backend, container } = await editorOn(wires, true);
  const link = container.get(LAYOUT_LINK);
  const roads = container.get(LAYOUT_ROADS);
  const frames = async (): Promise<void> => {
    for (let k = 0; k < 3; k++) {
      await settle(wires);
      editor["frameWork"](performance.now());
    }
    await settle(wires);
  };
  const finished = async <T>(pending: Promise<T>): Promise<T> => {
    const done = { value: false };
    void pending.then(
      () => {
        done.value = true;
      },
      () => {
        done.value = true;
      },
    );
    while (!done.value) {
      await frames();
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    return pending;
  };
  const answer = async <T>(read: () => T): Promise<T> => {
    for (let k = 0; k < 20; k++) {
      try {
        return read();
      } catch (error) {
        if (!isLayoutPending(error)) throw error;
        link.flush();
        await frames();
      }
    }
    throw new Error("the layout worker didn't answer");
  };
  const restart = async (): Promise<void> => {
    const count = wires.length;
    wires[count - 1]?.fail("the layout worker stopped answering");
    wires[count]?.pump();
    expect(
      wires
        .slice(count)
        .flatMap((worker) => worker.received.filter((reply) => reply.kind === "failed")),
    ).toEqual([]);
    await settle(wires);
    expect(
      wires
        .slice(count)
        .flatMap((worker) => worker.received.filter((reply) => reply.kind === "failed")),
    ).toEqual([]);
    await frames();
    expect(wires.length).toBe(count + 1);
  };

  const text = [
    "0 My custom tower",
    "0 Name: my-custom-tower.ldr",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 14 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "",
  ].join("\n");
  expect(
    await finished(
      editor.importModelFile({
        name: "my-custom-tower.ldr",
        bytes: new TextEncoder().encode(text),
      }),
    ),
  ).toBe(true);
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error("the custom tower didn't import");

  const place = async (x: number): Promise<void> => {
    await finished(chosen(editor, item));
    backend.aim(x, 0);
    editor.pointerMove(0, 0);
    for (let k = 0; k < 100 && editor.snapshot().hover?.placement?.accepted !== true; k++) {
      editor.pointerMove(0, 0);
      await frames();
    }
    editor.click(0, 0, 0);
    for (let k = 0; k < 100 && editor.snapshot().placements !== 1; k++) await frames();
    expect(editor.snapshot().placements).toBe(1);
    editor.chooseItem(null);
    await frames();
  };
  const heights = async () => [
    await answer(() => roads.resting(0, 0, 0)),
    await answer(() => roads.resting(320, 0, 0)),
  ];
  const cells = {
    count: 1,
    cellX: Int32Array.of(0),
    cellZ: Int32Array.of(0),
    bottomLdu: Int32Array.of(0),
    topLdu: Int32Array.of(24),
  };
  const lift = () =>
    answer(() => {
      const out = new Uint8Array(1);
      roads.lift(
        cells,
        { x: 0, z: 0, yPlates: 0, rot: 0 },
        new Uint32Array(0),
        0,
        Int32Array.of(0),
        0,
        out,
      );
      return Array.from(out);
    });

  await place(0);
  const first = editor.snapshot().world?.id ?? "";
  const firstHeights = await heights();
  expect(firstHeights[0]).toBeGreaterThan(0);
  await finished(container.get(HOLE_PINS).start());
  link.flush();
  await frames();

  expect(await finished(editor.newWorld("Second"))).toBe(true);
  await place(320);
  const secondHeights = await heights();
  expect(secondHeights[0]).toBe(0);
  expect(secondHeights[1]).toBeGreaterThan(0);

  await restart();
  expect(await heights()).toEqual(secondHeights);
  const lifted = await lift();

  expect(await finished(editor.openWorld(first))).toBe(true);
  await frames();
  expect(await heights()).toEqual(firstHeights);

  await restart();
  expect(await heights()).toEqual(firstHeights);
  expect(await lift()).toEqual(lifted);

  expect(wires[wires.length - 1]?.session?.["holes"]["active"]).toBe(true);

  for (const worker of wires) {
    expect(worker.received.filter((reply) => reply.kind === "failed")).toEqual([]);
    expect(
      worker.received.filter((reply) => reply.kind === "answer" && reply.error != null),
    ).toEqual([]);
  }
}, 120_000);
