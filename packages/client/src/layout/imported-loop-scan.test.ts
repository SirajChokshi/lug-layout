import { LAYOUT_ASK, LAYOUT_BATCH } from "@brr/domain";
import { afterEach, expect, it, vi } from "vitest";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import { TRACK_WORLD } from "../tokens.ts";
import { LAYOUT_PENDING } from "./layout-link.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function pumped<T>(wires: Wire[], pending: Promise<T>): Promise<T> {
  const done = { value: false };
  void pending.then(
    () => {
      done.value = true;
    },
    () => {
      done.value = true;
    },
  );
  while (!done.value) await settle(wires);
  return pending;
}

it.each(["loop view", "track preview", "editor update"] as const)(
  "shows the closes for a gap in a user's imported track after the %s waits for the layout worker",
  async (stage) => {
    const wires: Wire[] = [];
    const { editor, backend, container } = await editorOn(wires, true);
    const bytes = new TextEncoder().encode(
      [
        "0 a user's track with a gap",
        "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
        "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
        "1 16 -160 -8 0 1 0 0 0 1 0 0 0 1 74746.dat",
        "1 16 800 -8 0 1 0 0 0 1 0 0 0 1 74746.dat",
        "",
      ].join("\n"),
    );
    expect(
      await pumped(wires, editor.importModelFile({ name: "my-track-with-a-gap.ldr", bytes })),
    ).toBe(true);
    for (let k = 0; k < 400 && editor.snapshot().studChecks > 0; k++) await settle(wires);
    const item = editor.snapshot().modelImport?.item;
    if (!item) throw new Error("the user's track didn't import");
    await pumped(wires, chosen(editor, item));
    backend.aim(0, 0);
    editor.pointerMove(0, 0);
    await settle(wires);
    editor.click(0, 0, 0);
    await settle(wires);
    editor.chooseItem(trackToolId("ldraw:74746"));
    await settle(wires);

    const drawing = container.get(TRACK_WORLD).drawing();
    if (!drawing) throw new Error("no track drawing");
    for (let k = 0; k < 100; k++) {
      editor["frameWork"](performance.now());
      await settle(wires);
      if (!drawing.closer.scanning && !drawing.graphSettling && drawing.openEnds().length === 4)
        break;
    }
    drawing.modelSolidsChanged();
    for (let k = 0; k < 100; k++) {
      try {
        expect(editor["tracks"].view().track?.loops.pairs).toBeNull();
        break;
      } catch (error) {
        if (error !== LAYOUT_PENDING || k === 99) throw error;
        await settle(wires);
      }
    }

    let interrupted = 0;
    const interrupt = (): void => {
      if (!drawing.closer.scanning && interrupted === 0) {
        interrupted++;
        throw LAYOUT_PENDING;
      }
    };
    switch (stage) {
      case "loop view": {
        const original = drawing["loopView"].bind(drawing);
        vi.spyOn(
          drawing as unknown as { loopView: typeof original },
          "loopView",
        ).mockImplementation((closure) => {
          interrupt();
          return original(closure);
        });
        break;
      }
      case "track preview": {
        const original = drawing.ghost.bind(drawing);
        vi.spyOn(drawing, "ghost").mockImplementation(() => {
          interrupt();
          return original();
        });
        break;
      }
      case "editor update": {
        const original = editor["selectionJoinsOf"].bind(editor);
        vi.spyOn(
          editor as unknown as { selectionJoinsOf: typeof original },
          "selectionJoinsOf",
        ).mockImplementation((shown) => {
          interrupt();
          return original(shown);
        });
        break;
      }
      default: {
        const unhandled: never = stage;
        throw new Error(`unhandled stage ${String(unhandled)}`);
      }
    }

    for (let k = 0; k < 100; k++) {
      editor["frameWork"](performance.now());
      await settle(wires);
      if (interrupted > 0) break;
    }
    expect(interrupted).toBe(1);
    expect(drawing.closer.scanning).toBe(false);

    for (let k = 0; k < 20; k++) {
      editor["frameWork"](performance.now());
      await settle(wires);
      const loops = editor.snapshot().track?.loops;
      if (loops && loops.pairs !== null && loops.checked === loops.pairs) break;
    }
    const shown = editor.snapshot().track?.loops;
    expect(shown?.pairs).toBe(drawing.closer.pairCount);
    expect(shown?.checked).toBe(drawing.closer.pairCount);
    expect(shown?.closures.some((closure) => closure.pieces === 2)).toBe(true);
  },
  120_000,
);

function networkAsksIn(wire: Wire, from: number): number {
  let asks = 0;
  for (const request of wire.sent.slice(from)) {
    if (request.kind !== "batch") continue;
    const words = request.words;
    for (let at = 0; at < request.count;) {
      const asking = words[at] === LAYOUT_BATCH.ask;
      const head = asking ? 4 : 3;
      if (asking && words[at + 1] === LAYOUT_ASK.networkAmong) asks++;
      at += head + (words[at + head - 1] ?? 0);
    }
  }
  return asks;
}

it("asks about the rails of every close for a user's imported track in one round trip to the layout worker", async () => {
  const wires: Wire[] = [];
  const { editor, backend, container } = await editorOn(wires, true);
  const rows = [0, 640, 1280].flatMap((z) => [
    `1 2 0 0 ${z} 1 0 0 0 1 0 0 0 1 3811.dat`,
    `1 16 -160 -8 ${z} 1 0 0 0 1 0 0 0 1 74746.dat`,
    `1 16 800 -8 ${z} 1 0 0 0 1 0 0 0 1 74746.dat`,
  ]);
  const bytes = new TextEncoder().encode(
    [
      "0 a user's track with three gaps",
      "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
      ...rows,
      "",
    ].join("\n"),
  );
  expect(await pumped(wires, editor.importModelFile({ name: "my-three-gaps.ldr", bytes }))).toBe(
    true,
  );
  for (let k = 0; k < 400 && editor.snapshot().studChecks > 0; k++) await settle(wires);
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error("the user's track didn't import");
  await pumped(wires, chosen(editor, item));
  backend.aim(0, 0);
  editor.pointerMove(0, 0);
  await settle(wires);
  editor.click(0, 0, 0);
  await settle(wires);
  editor.chooseItem(trackToolId("ldraw:74746"));
  await settle(wires);
  const drawing = container.get(TRACK_WORLD).drawing();
  const wire = wires[0];
  if (!drawing || !wire) throw new Error("no track drawing");
  for (let k = 0; k < 200; k++) {
    try {
      drawing.closer.advance(Number.POSITIVE_INFINITY);
    } catch (error) {
      if (error !== LAYOUT_PENDING) throw error;
    }
    await settle(wires);
    if (!drawing.closer.scanning && !drawing.graphSettling && drawing.closer.closures().length > 1)
      break;
  }
  const closures = drawing.closer.closures().length;
  const start = wire.sent.length;
  let waits = 0;
  for (; waits < 50; waits++) {
    try {
      drawing.loops();
      break;
    } catch (error) {
      if (error !== LAYOUT_PENDING) throw error;
      await settle(wires);
    }
  }
  expect({
    several: closures > 1,
    askedTogether: networkAsksIn(wire, start) > 1,
    waits,
    shown: drawing.loops().closures.length,
  }).toEqual({ several: true, askedTogether: true, waits: 1, shown: closures });
}, 120_000);
