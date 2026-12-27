import type { PlacementBody } from "@brr/domain";
import { afterEach, expect, it, vi } from "vitest";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { LAYOUT_LINK } from "../tokens.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

const TORSO = [
  "1 0 0 -40 0 1 0 0 0 1 0 0 0 1 3815.dat",
  "1 0 0 -28 0 1 0 0 0 1 0 0 0 1 3817.dat",
  "1 0 0 -28 0 1 0 0 0 1 0 0 0 1 3816.dat",
  "1 4 0 -72 0 1 0 0 0 1 0 0 0 1 973.dat",
];

it.each([
  { name: "upright", turn: "1 0 0 0 1 0 0 0 1", shoulder: { x: 12, z: 0 } },
  { name: "turned", turn: "0 0 1 0 1 0 -1 0 0", shoulder: { x: 0, z: -12 } },
])(
  "restores slanted connectors of custom imported models after worker restarts: $name",
  async ({ name, turn, shoulder }) => {
    const wires: Wire[] = [];
    const { editor, backend, container } = await editorOn(wires, true);
    const link = container.get(LAYOUT_LINK);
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
    const until = async (condition: () => boolean): Promise<void> => {
      const deadline = Date.now() + 10_000;
      while (!condition() && Date.now() < deadline) {
        editor.pointerMove(0, 0);
        await frames();
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    };
    const imported = async (file: string, lines: ReadonlyArray<string>): Promise<string> => {
      const text = [`0 ${file}`, `0 Name: ${file}`, "0 Author: Brick Railroad tests", ...lines, ""];
      expect(
        await finished(
          editor.importModelFile({ name: file, bytes: new TextEncoder().encode(text.join("\n")) }),
        ),
      ).toBe(true);
      while (editor.snapshot().studChecks > 0) await frames();
      const item = editor.snapshot().modelImport?.item;
      if (!item) throw new Error(`${file} didn't import`);
      return item;
    };
    const aim = async (item: string, x: number, z: number): Promise<void> => {
      await finished(chosen(editor, item));
      backend.aim(x, z);
      editor.pointerMove(0, 0);
      await frames();
    };
    const place = async (item: string, x: number, z: number): Promise<void> => {
      const count = editor.snapshot().placements;
      await aim(item, x, z);
      await until(() => editor.snapshot().hover?.placement?.accepted === true);
      editor.click(0, 0, 0);
      await until(
        () =>
          editor.snapshot().placements === count + 1 && editor.snapshot().queuedPlacement === null,
      );
      expect(editor.snapshot().placements).toBe(count + 1);
      editor.chooseItem(null);
      await frames();
    };
    const bodyOf = (item: string): PlacementBody => {
      const body = editor["connected"].get(item);
      if (!body) throw new Error(`${item} has no body`);
      return body;
    };
    const state = (item: string) => {
      const session = wires[wires.length - 1]?.session;
      if (!session) throw new Error("the layout worker hasn't started");
      const body = session["bodies"].get(link.bodyId(bodyOf(item)));
      if (!body) throw new Error(`${item} isn't in the layout worker`);
      const kernel = session["kernel"];
      const model = session.search.slantedOf(body);
      const open = kernel.slantedOf(model);
      const parts = kernel["slantedParts"].get(model);
      return {
        open: open === null ? null : Array.from(open),
        parts: parts === undefined ? null : Array.from(parts),
      };
    };
    const restart = async (): Promise<void> => {
      const count = wires.length;
      wires[count - 1]?.fail("the layout worker stopped answering");
      await frames();
      expect(wires.length).toBe(count + 1);
    };
    const armHover = async (arm: string) => {
      await aim(arm, shoulder.x, shoulder.z);
      await until(() => {
        const placement = editor.snapshot().hover?.placement;
        return placement?.accepted === true && placement.joints > 0;
      });
      const placement = editor.snapshot().hover?.placement;
      return {
        accepted: placement?.accepted ?? false,
        joints: placement?.joints ?? 0,
        pose: placement?.pose ?? null,
      };
    };

    const torso = await imported(
      `my-${name}-torso.ldr`,
      TORSO.map((line) => {
        const words = line.split(" ");
        return [...words.slice(0, 5), ...turn.split(" "), ...words.slice(14)].join(" ");
      }),
    );
    const other = await imported(`my-${name}-other-torso.ldr`, [
      ...TORSO,
      "1 2 0 -96 0 1 0 0 0 1 0 0 0 1 3022.dat",
    ]);
    const arm = await imported(`my-${name}-arm.ldr`, ["1 4 0 0 0 1 0 0 0 1 0 0 0 1 3819.dat"]);

    await place("ldraw:3811@2", 0, 0);
    await place(torso, 0, 0);
    await place(other, 160, 160);
    const seated = await armHover(arm);
    expect(seated.accepted).toBe(true);
    expect(seated.joints).toBeGreaterThan(0);
    editor["stageSlantedParts"]();
    link.flush();
    await frames();

    const before = [torso, other, arm].map(state);
    for (const model of before) {
      expect(model.open?.length ?? 0).toBeGreaterThan(0);
      expect(model.parts?.length ?? 0).toBeGreaterThan(0);
    }
    const otherModel = editor["placed"].models().find((model) => model.placeable.id === other);
    const otherPlacement = otherModel ? editor["searchIds"].get(otherModel.id) : undefined;
    if (otherPlacement === undefined) throw new Error("the second torso wasn't placed");
    expect(wires[0]?.session?.search.has(otherPlacement)).toBe(true);

    const sharedIds = [torso, arm].map((item) => link.bodyId(bodyOf(item)));
    for (const item of [torso, arm]) {
      const placeable = editor["slantedParts"].get(bodyOf(item).studs.model);
      if (!placeable) throw new Error(`${item} isn't in the catalog`);
      editor["studsLanded"](placeable, placeable);
      editor["connectedOf"](placeable);
    }
    link.flush();
    await frames();
    editor["stageSlantedParts"]();
    link.flush();
    await frames();
    expect([torso, arm].map((item) => link.bodyId(bodyOf(item)))).toEqual(sharedIds);
    const currentSession = wires[wires.length - 1]?.session;
    if (!currentSession) throw new Error("the layout worker hasn't started");
    for (const item of [torso, arm]) {
      const body = currentSession["bodies"].get(link.bodyId(bodyOf(item)));
      if (!body) throw new Error(`${item} isn't in the layout worker`);
      expect(
        currentSession["kernel"].slantedBodyOf(currentSession.search.slantedOf(body)),
      ).toBeDefined();
    }
    expect(await armHover(arm)).toEqual(seated);
    expect([torso, other, arm].map(state)).toEqual(before);

    await restart();
    expect([torso, other, arm].map(state)).toEqual(before);
    expect(await armHover(arm)).toEqual(seated);

    const torsoBody = bodyOf(torso);
    const original = wires[0]?.sent
      .flatMap((request) =>
        request.kind === "engine" && request.call.op === "slantedHold" ? [request.call] : [],
      )
      .find((call) => call.body === link.bodyId(torsoBody));
    if (!original) throw new Error("the torso's connectors weren't sent");

    editor.chooseItem(null);
    editor.undo(0);
    link.slantedRelease(torsoBody);
    link.flush();
    await frames();

    for (let k = 0; k < 2; k++) {
      await restart();
      const worker = wires[wires.length - 1];
      expect(worker?.session?.search.has(otherPlacement)).toBe(false);
      expect(state(torso)).toEqual({ open: null, parts: null });
      expect(state(other)).toEqual(before[1]);
      expect(state(arm)).toEqual(before[2]);
    }

    link.slantedHold(torsoBody, original.raw, original.slanted);
    link.flush();
    await frames();
    await restart();
    expect(state(torso).open).toEqual(before[0]?.open);

    editor["stageSlantedParts"]();
    link.flush();
    await frames();
    const restaged = state(torso);
    expect(restaged.parts).toEqual(before[0]?.parts);

    wires[wires.length - 1]?.fail("the layout worker stopped answering");
    link.slantedRelease(bodyOf(arm));
    await frames();
    expect(state(arm)).toEqual({ open: null, parts: null });
    await restart();
    expect(state(arm)).toEqual({ open: null, parts: null });
    expect(state(torso)).toEqual(restaged);

    await until(
      () =>
        editor["turnedFrames"]["building"].size === 0 &&
        editor["frameVariants"]["building"].size === 0,
    );
    for (const worker of wires) {
      expect(worker.received.filter((reply) => reply.kind === "failed")).toEqual([]);
    }
  },
  120_000,
);
