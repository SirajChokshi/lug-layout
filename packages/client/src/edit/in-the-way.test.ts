import type { ISceneBackend, WorldBox } from "@brr/render";
import { isDeepStrictEqual } from "node:util";
import { expect, it, vi } from "vitest";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import { trackToolId } from "./track-edit-session.ts";
import {
  importUsersBricks,
  startAimedEditor,
  type AimedBackend,
} from "./aimed-editor.test-support.ts";

const BOX_FLOATS = 6;
const LOOSE_BRICK = 1;
const STUD_LDU = 20;
const HOVER_MOVES = 6;
const POST_AWAY_X = 2000;
const TIMEOUT_MS = 120_000;
const SETTLE_FRAMES = 40;
const FRAME_MS = 16;
const SHOWN_TIMEOUT_MS = 30_000;

let requested: FrameRequestCallback[] = [];

async function settled(): Promise<void> {
  for (let frame = 0; frame < SETTLE_FRAMES; frame++) {
    const callbacks = requested;
    requested = [];
    for (const callback of callbacks) callback(performance.now() + frame * FRAME_MS);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function startFramedEditor(): Promise<{ editor: Editor; backend: AimedBackend }> {
  requested = [];
  const starting = startAimedEditor();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    requested.push(callback);
    return requested.length;
  });
  const { editor, backend } = await starting;
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  return { editor, backend };
}

async function shown<T>(read: () => T, wanted: unknown): Promise<T> {
  const deadline = performance.now() + SHOWN_TIMEOUT_MS;
  for (;;) {
    await settled();
    const got = read();
    if (isDeepStrictEqual(got, wanted) || performance.now() >= deadline) return got;
  }
}

async function placeAt(editor: Editor, backend: AimedBackend, item: string, x: number, z: number) {
  await chosen(editor, item);
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  await settled();
  editor.click(0, 0, 0);
  await settled();
}

async function garageAndPost() {
  const { editor, backend } = await startFramedEditor();
  const scene: ISceneBackend = backend;
  const verdicts = vi.spyOn(scene, "setGhostVerdict");
  const garage = await importUsersBricks(editor, "my-garage.ldr", [
    "1 7 0 0 0 1 0 0 0 1 0 0 0 1 3867.dat",
    "1 4 400 -20 0 1 0 0 0 1 0 0 0 1 3001.dat",
  ]);
  const post = await importUsersBricks(editor, "my-post.ldr", [
    "1 1 0 -24 0 1 0 0 0 1 0 0 0 1 3003.dat",
  ]);
  await placeAt(editor, backend, garage, 0, 0);
  const placed = [...editor["searchModels"].values()][0];
  if (!placed) throw new Error("my garage isn't placed");
  const boxes = placed.worldPartBoxes();
  const at = LOOSE_BRICK * BOX_FLOATS;
  const brick: WorldBox = {
    minX: boxes[at] ?? 0,
    minY: boxes[at + 1] ?? 0,
    minZ: boxes[at + 2] ?? 0,
    maxX: boxes[at + 3] ?? 0,
    maxY: boxes[at + 4] ?? 0,
    maxZ: boxes[at + 5] ?? 0,
  };
  const overBrick = { x: (brick.minX + brick.maxX) / 2, z: (brick.minZ + brick.maxZ) / 2 };
  return { editor, backend, garage, post, placed, brick, overBrick, verdicts };
}

it(
  "outlines the garage's loose brick, as the refusal names it, for a post held over it and for a placed post dragged onto it",
  async () => {
    const { editor, backend, post, brick, overBrick, verdicts } = await garageAndPost();
    await chosen(editor, post);
    backend.aim(overBrick.x, overBrick.z);
    editor.pointerMove(0, 0);
    const wanted = {
      held: { refusal: "Overlaps the Brick 2 × 4 of my-garage", outlined: [brick] },
      moved: { refusal: "my-post: overlaps the Brick 2 × 4 of my-garage", outlined: [brick] },
    };
    const held = await shown(
      () => ({
        refusal: editor.snapshot().hover?.refusal,
        outlined: verdicts.mock.calls.at(-1)?.[0]?.blockers,
      }),
      wanted.held,
    );
    await placeAt(editor, backend, post, POST_AWAY_X, 0);
    editor.chooseItem(null);
    await settled();
    backend.aim(POST_AWAY_X, 0);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    await settled();
    editor.selectDragStart(0, 0, false);
    backend.aim(overBrick.x, overBrick.z);
    editor.selectDragMove(0, 0);
    const moved = await shown(() => {
      const gesture = editor.snapshot().gesture;
      return {
        refusal: gesture?.kind === "move" ? gesture.refusal : null,
        outlined: verdicts.mock.calls.at(-1)?.[0]?.blockers,
      };
    }, wanted.moved);
    expect({ held, moved }).toEqual(wanted);
  },
  TIMEOUT_MS,
);

it(
  "a click refused by the garage's loose brick names the brick and doesn't say to move it, as only the whole garage can move",
  async () => {
    const { editor, backend, post, overBrick } = await garageAndPost();
    await chosen(editor, post);
    backend.aim(overBrick.x, overBrick.z);
    editor.pointerMove(0, 0);
    await shown(() => editor.snapshot().hover?.refusal, "Overlaps the Brick 2 × 4 of my-garage");
    editor.click(0, 0, 0);
    const wanted = {
      tone: "refused",
      headline: "Can't place",
      detail: "overlaps the Brick 2 × 4 of my-garage",
    };
    expect(await shown(() => editor["outcomes"].latest()?.text, wanted)).toEqual(wanted);
  },
  TIMEOUT_MS,
);

it(
  "names the held garage's own loose brick when that brick, standing clear of its baseplate, is what meets a placed post",
  async () => {
    const { editor, backend, garage, post, overBrick } = await garageAndPost();
    await placeAt(editor, backend, post, POST_AWAY_X, 0);
    await chosen(editor, garage);
    backend.aim(POST_AWAY_X - overBrick.x, -overBrick.z);
    editor.pointerMove(0, 0);
    const wanted = "Its Brick 2 × 4 overlaps my-post";
    expect(await shown(() => editor.snapshot().hover?.refusal, wanted)).toBe(wanted);
  },
  TIMEOUT_MS,
);

it(
  "names the whole wall, not one brick of it, for a post held over the end of a row of bricks that stands on no baseplate, and outlines the whole wall",
  async () => {
    const { editor, backend } = await startFramedEditor();
    const scene: ISceneBackend = backend;
    const verdicts = vi.spyOn(scene, "setGhostVerdict");
    const wall = await importUsersBricks(editor, "my-wall.ldr", [
      "1 4 -140 0 0 1 0 0 0 1 0 0 0 1 3022.dat",
      "1 4 -80 -20 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 0 -20 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 80 -20 0 1 0 0 0 1 0 0 0 1 3001.dat",
    ]);
    const post = await importUsersBricks(editor, "my-post.ldr", [
      "1 1 0 -24 0 1 0 0 0 1 0 0 0 1 3003.dat",
    ]);
    await placeAt(editor, backend, wall, 0, 0);
    const placed = [...editor["searchModels"].values()][0];
    if (!placed) throw new Error("my wall isn't placed");
    const boxes = placed.worldPartBoxes();
    const end = 3 * BOX_FLOATS;
    await chosen(editor, post);
    backend.aim(
      ((boxes[end] ?? 0) + (boxes[end + 3] ?? 0)) / 2,
      ((boxes[end + 2] ?? 0) + (boxes[end + 5] ?? 0)) / 2,
    );
    editor.pointerMove(0, 0);
    const wanted = {
      hover: { refusal: "Overlaps my-wall", outlined: [placed.box] },
      said: "overlaps my-wall · move or delete it first",
    };
    const hover = await shown(
      () => ({
        refusal: editor.snapshot().hover?.refusal,
        outlined: verdicts.mock.calls.at(-1)?.[0]?.blockers,
      }),
      wanted.hover,
    );
    editor.click(0, 0, 0);
    const said = await shown(() => editor["outcomes"].latest()?.text.detail, wanted.said);
    expect({ hover, said }).toEqual(wanted);
  },
  TIMEOUT_MS,
);

it(
  "works out the garage's part boxes no more than once, not at every stud a refused post is moved to over its loose brick",
  async () => {
    const { editor, backend, post, placed, overBrick } = await garageAndPost();
    const boxed = vi.spyOn(placed, "worldPartBoxes");
    await chosen(editor, post);
    const refusal = "Overlaps the Brick 2 × 4 of my-garage";
    const hovers: unknown[] = [];
    const wanted: unknown[] = [];
    const counts: number[] = [];
    for (let move = 0; move < HOVER_MOVES; move++) {
      const x = overBrick.x + (move % 2) * STUD_LDU;
      backend.aim(x, overBrick.z);
      editor.pointerMove(0, 0);
      wanted.push({ refusal, x });
      hovers.push(
        await shown(() => {
          const hover = editor.snapshot().hover;
          return { refusal: hover?.refusal, x: hover?.placement?.pose.x };
        }, wanted.at(-1)),
      );
      counts.push(boxed.mock.calls.length);
    }
    expect(hovers).toEqual(wanted);
    expect(counts[0]).toBeLessThanOrEqual(1);
    expect(counts).toEqual(counts.map(() => counts[0]));
  },
  TIMEOUT_MS,
);

it(
  "refuses a post over a loose unlisted part and names that part as the shopping list does",
  async () => {
    const { editor, backend, post, overBrick } = await garageAndPost();
    const catalog = editor["catalog"];
    const parts = catalog
      .parts()
      .map((part) =>
        part.id === "ldraw:3001" ? { ...part, title: "~Brick 2 x 4 (Obsolete)" } : part,
      );
    const spy = vi.spyOn(catalog, "parts").mockReturnValue(parts);
    try {
      await chosen(editor, post);
      backend.aim(overBrick.x, overBrick.z);
      editor.pointerMove(0, 0);
      const wanted = "Overlaps the Brick 2 × 4 (Obsolete) of my-garage";
      expect(await shown(() => editor.snapshot().hover?.refusal, wanted)).toBe(wanted);
      editor.click(0, 0, 0);
      const refused = {
        tone: "refused",
        headline: "Can't place",
        detail: "overlaps the Brick 2 × 4 (Obsolete) of my-garage",
      };
      expect(await shown(() => editor["outcomes"].latest()?.text, refused)).toEqual(refused);
      expect(editor["searchModels"].size).toBe(1);
    } finally {
      spy.mockRestore();
    }
  },
  TIMEOUT_MS,
);

it(
  "says that a track module would cross another module's own track when a click tries to stand it there",
  async () => {
    const { editor, backend } = await startFramedEditor();
    const post = await importUsersBricks(editor, "my-post.ldr", [
      "1 1 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    ]);
    const bridge = await importUsersBricks(editor, "my-bridge.ldr", [
      "1 4 -80 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 4 80 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 0 0 -24 0 1 0 0 0 1 0 0 0 1 74746.dat",
    ]);
    const siding = await importUsersBricks(editor, "my-siding.ldr", [
      "1 0 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
      "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3005.dat",
    ]);
    editor.chooseItem(trackToolId("ldraw:74746"));
    backend.aim(POST_AWAY_X, 0);
    editor.dragStart(0, 0);
    backend.aim(POST_AWAY_X + 12 * STUD_LDU, 0);
    editor.dragMove(0, 0);
    editor.dragEnd(0, 0, 0);
    editor.dropTrackEnd();
    await placeAt(editor, backend, post, 0, 0);
    await placeAt(editor, backend, bridge, -6 * STUD_LDU, 0);
    await placeAt(editor, backend, siding, -14 * STUD_LDU, 2 * STUD_LDU);
    const refused = {
      tone: "refused",
      headline: "Can't place",
      detail: "crosses the Train Track 9V Straight laid there",
    };
    expect(await shown(() => editor["outcomes"].latest()?.text, refused)).toEqual(refused);
    expect(editor["searchModels"].size).toBe(2);
  },
  TIMEOUT_MS,
);

it(
  "takes the place of either of two track modules, whichever of them it was held over before",
  async () => {
    const { editor, backend } = await startFramedEditor();
    const yard = await importUsersBricks(editor, "my-yard.ldr", [
      "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
      "1 16 0 -8 0 1 0 0 0 1 0 0 0 1 74746.dat",
    ]);
    const cappedBrick = await importUsersBricks(editor, "my-capped-brick.ldr", [
      "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
      "1 15 0 -32 0 1 0 0 0 1 0 0 0 1 3020.dat",
    ]);
    editor.setPlacementMode("precise");
    const yards = [0, POST_AWAY_X];
    for (const x of yards) await placeAt(editor, backend, yard, x, 0);
    await chosen(editor, cappedBrick);
    const offered = [];
    for (const x of [...yards, ...yards]) {
      backend.aim(x, 0);
      editor.pointerMove(0, 0);
      await settled();
      const hover = editor.snapshot().hover;
      offered.push({
        replaces: hover?.placement?.lifts.map(({ pose }) => pose.x),
        refusal: hover?.refusal,
      });
    }
    expect(offered).toEqual([...yards, ...yards].map((x) => ({ replaces: [x], refusal: null })));
  },
  TIMEOUT_MS,
);
