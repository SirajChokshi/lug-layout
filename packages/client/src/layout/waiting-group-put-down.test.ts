import { PART_BUNDLE_LOADER } from "@brr/catalog";
import { worldShards } from "@brr/schema/world";
import { afterEach, expect, it, vi } from "vitest";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import type { PointerInput } from "../input/input-controller.ts";
import { INPUT_CONTROLLER, PLACEABLE_CATALOG, WORLD_SESSION } from "../tokens.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

const SIDING = "my-arch-siding.ldr";
const SIDING_FILE = [
  `0 ${SIDING}, a user's own model`,
  `0 Name: ${SIDING}`,
  "0 Author: lug-layout test",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 16 -160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 16 160 0 0 1 0 0 0 1 0 0 0 1 74746.dat",
  "1 4 350 -8 20 1 0 0 0 1 0 0 0 1 3024.dat",
  "1 4 350 -8 80 1 0 0 0 1 0 0 0 1 3024.dat",
  "1 4 350 -32 50 0 0 1 0 1 0 -1 0 0 3659.dat",
  "",
].join("\n");
const ANOTHER_SHAPE = "FxTrackR56";
const STRAIGHT_LDU = 320;
const FAR_LDU = 800;
const AWAY_LDU = -1600;
const WAITING =
  "my-arch-siding: waiting for part shapes to check it against Train Track 9V Straight…";
const PUT_DOWN = ["paste", "kit", "move"] as const;

type PutDown = (typeof PUT_DOWN)[number];
type Waiting = Awaited<ReturnType<typeof sidingWaitingBesideTrack>>;

interface Committing {
  commitGroup(): void;
  commitSelectionEdit(): void;
}

interface Opened {
  sessionChanged(): void;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function until(wires: Wire[], done: () => boolean): Promise<void> {
  for (let round = 0; !done() && round < 2000; round++) {
    await settle(wires);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

async function finished<T>(wires: Wire[], work: Promise<T>): Promise<T> {
  const state = { done: false };
  void work.then(
    () => (state.done = true),
    () => (state.done = true),
  );
  await until(wires, () => state.done);
  return work;
}

function gated() {
  const gate = { open: () => {} };
  const opened = new Promise<void>((resolve) => {
    gate.open = resolve;
  });
  return { gate, opened };
}

async function sidingWaitingBesideTrack(action: PutDown, anotherComesWhileHeld = false) {
  const wires: Wire[] = [];
  const { editor, backend, container } = await editorOn(wires);
  const loader = container.get(PART_BUNDLE_LOADER);
  const load = loader.loadPartMesh.bind(loader);
  const { gate, opened } = gated();
  const another = { ...gated(), asked: false, arrived: false };
  if (!anotherComesWhileHeld) another.gate.open();
  vi.spyOn(loader, "loadPartMesh").mockImplementation(async (lod, file, priority) => {
    const mesh = await load(lod, file, priority);
    if (lod === "standard" && file.includes("74746")) await opened;
    if (lod === "standard" && file.includes(ANOTHER_SHAPE)) {
      another.asked = true;
      await another.opened;
    }
    return mesh;
  });
  const at = async (x: number, z: number) => {
    backend.aim(x, z);
    editor.pointerMove(0, 0);
    await settle(wires);
  };
  const imported = await finished(
    wires,
    editor.importModelFile({ name: SIDING, bytes: new TextEncoder().encode(SIDING_FILE) }),
  );
  const item = editor.snapshot().modelImport?.item;
  if (!imported || !item) throw new Error("the siding didn't import");
  await finished(wires, chosen(editor, item));
  await at(0, FAR_LDU);
  editor.click(0, 0, 0);
  await settle(wires);
  editor.chooseItem(trackToolId("ldraw:74746"));
  await at(STRAIGHT_LDU, 0);
  editor.dragStart(0, 0);
  backend.aim(4 * STRAIGHT_LDU, 0);
  editor.dragMove(0, 0);
  await settle(wires);
  editor.dragEnd(0, 0, 0);
  await settle(wires);
  editor.chooseItem(null);
  await at(0, FAR_LDU);
  editor.click(0, 0, 0);
  await settle(wires);
  const standing = () => {
    const { x, z } = editor.dump().placements;
    return Array.from(x, (left, k) => `${left} ${z[k]}`);
  };
  const before = standing();
  const { undoDepth } = editor.snapshot().history;
  if (action === "move") editor.moveSelectionBy(0, -FAR_LDU, 0);
  else {
    if (action === "paste") {
      editor.copySelection();
      editor.pasteClipboard();
    } else {
      const shards = worldShards([{ ref: item, color: 0, x: 0, z: 0, yPlates: 0, rot: 0 }], []);
      await finished(
        wires,
        editor.holdKit("My siding", { shards, builders: [] }, editor.claimHand()),
      );
    }
    await at(AWAY_LDU, FAR_LDU);
    await at(0, 0);
    if (anotherComesWhileHeld) {
      await until(wires, () => another.asked);
      container.get(PLACEABLE_CATALOG).subscribe(() => (another.arrived = true));
      another.gate.open();
      await until(wires, () => another.arrived);
      await settle(wires);
    }
    editor.click(0, 0, 0);
    await at(AWAY_LDU, FAR_LDU);
  }
  await settle(wires);
  return { editor, backend, container, wires, gate, standing, before, undoDepth };
}

it("puts a pasted group, a kit and a moved selection down once, where they were clicked, when that was beside track whose shape was still loading, the pointer has moved on and the layout worker answers after it", async () => {
  const seen: unknown[] = [];
  for (const action of PUT_DOWN) {
    const { editor, wires, gate, standing, before, undoDepth } =
      await sidingWaitingBesideTrack(action);
    const waiting = { standing: standing(), refusal: editor.snapshot().selectionRefusal };
    gate.open();
    await until(wires, () => editor.snapshot().history.undoDepth > undoDepth);
    await settle(wires);
    const landed = { standing: standing(), steps: editor.snapshot().history.undoDepth - undoDepth };
    editor.undo(0);
    await settle(wires);
    seen.push({ action, before, waiting, landed, undone: standing() });
  }

  expect(seen).toEqual(
    PUT_DOWN.map((action) => ({
      action,
      before: [`0 ${FAR_LDU}`],
      waiting: { standing: [`0 ${FAR_LDU}`], refusal: WAITING },
      landed: { standing: action === "move" ? ["0 0"] : [`0 ${FAR_LDU}`, "0 0"], steps: 1 },
      undone: [`0 ${FAR_LDU}`],
    })),
  );
}, 240_000);

it("puts a pasted group down when another shape arrived before the click and the track's shape after it", async () => {
  const { editor, wires, gate, standing, undoDepth } = await sidingWaitingBesideTrack(
    "paste",
    true,
  );
  const waiting = { standing: standing(), refusal: editor.snapshot().selectionRefusal };
  gate.open();
  await until(wires, () => editor.snapshot().history.undoDepth > undoDepth);
  await settle(wires);

  expect({ waiting, standing: standing() }).toEqual({
    waiting: { standing: [`0 ${FAR_LDU}`], refusal: WAITING },
    standing: [`0 ${FAR_LDU}`, "0 0"],
  });
}, 240_000);

const INTERRUPTIONS = {
  escape: ({ editor }: Waiting) => editor.cancelGesture(),
  undo: ({ editor }: Waiting) => editor.undo(0),
  drag: ({ editor, backend }: Waiting) => {
    backend.aim(0, FAR_LDU);
    editor.selectDragStart(0, 0, false);
    editor.cancelGesture();
  },
  "read-only": ({ editor, container }: Waiting) => {
    const session = container.get(WORLD_SESSION);
    vi.spyOn(session, "view").mockReturnValue({ ...session.view(), readOnly: true });
    (editor as unknown as Opened).sessionChanged();
  },
};

it("lands a group whose put-down waits for the layout worker before Escape, undo or a new drag, and drops it when the world turns read-only before the answer", async () => {
  const seen: unknown[] = [];
  const expected: unknown[] = [];
  for (const action of PUT_DOWN) {
    for (const [name, interrupt] of Object.entries(INTERRUPTIONS)) {
      const waiting = await sidingWaitingBesideTrack(action);
      const { editor, wires, gate, standing, before, undoDepth } = waiting;
      const committing = editor as unknown as Committing;
      const commits = [
        vi.spyOn(committing, "commitGroup"),
        vi.spyOn(committing, "commitSelectionEdit"),
      ];
      const asked = () =>
        commits.some(({ mock }) => mock.results.some(({ type }) => type === "throw"));
      gate.open();
      for (let round = 0; !asked() && round < 2000; round++) {
        wires[0]?.deliverToWorker();
        wires[0]?.deliverToMain(1);
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      const waited = asked() && editor.snapshot().history.undoDepth === undoDepth;
      interrupt(waiting);
      await settle(wires);
      const placed = action === "move" ? ["0 0"] : [...before, "0 0"];
      let redone: string[] | null = null;
      if (name === "undo") {
        editor.redo(0);
        await settle(wires);
        redone = standing();
        editor.undo(0);
        await settle(wires);
      }
      seen.push({
        action,
        name,
        waited,
        standing: standing(),
        steps: editor.snapshot().history.undoDepth - undoDepth,
        gesture: editor.snapshot().gesture,
        redone,
      });
      expected.push({
        action,
        name,
        waited: true,
        standing: name === "escape" || name === "drag" ? placed : before,
        steps: name === "escape" || name === "drag" ? 1 : 0,
        gesture: null,
        redone: name === "undo" ? placed : null,
      });
    }
  }

  expect(seen).toEqual(expected);
}, 240_000);

it.each(PUT_DOWN)(
  "lands a waiting %s once where it was put down, then completes the drag the builder started meanwhile",
  async (action) => {
    const { editor, backend, wires, gate, standing, before, undoDepth } =
      await sidingWaitingBesideTrack(action);
    backend.aim(0, 0);
    editor.pointerMove(0, 0);
    const kind = editor.selectDragStart(0, 0, false);
    backend.aim(AWAY_LDU, 0);
    editor.pointerMove(0, 0);
    editor.selectDragMove(0, 0);
    editor.selectDragEnd(0, 0, 0);
    const meanwhile = standing();

    gate.open();
    await until(wires, () => editor.snapshot().history.undoDepth >= undoDepth + 2);
    await settle(wires);
    const landed = standing();
    const steps = editor.snapshot().history.undoDepth - undoDepth;
    editor.undo(0);
    await settle(wires);

    expect({
      started: kind !== null,
      meanwhile,
      landed: landed.toSorted(),
      steps,
      undone: standing().toSorted(),
      gesture: editor.snapshot().gesture,
    }).toEqual({
      started: true,
      meanwhile: before,
      landed: action === "move" ? [`${AWAY_LDU} 0`] : [`${AWAY_LDU} 0`, `0 ${FAR_LDU}`].toSorted(),
      steps: 2,
      undone: action === "move" ? ["0 0"] : [`0 ${FAR_LDU}`, "0 0"].toSorted(),
      gesture: null,
    });
  },
  240_000,
);

function pointerOf(shiftKey: boolean, touch: boolean): PointerInput {
  return {
    pointerId: 1,
    touch,
    button: 0,
    clientX: 320,
    clientY: 240,
    ndcX: 0,
    ndcY: 0,
    shiftKey,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    timeStampMs: 0,
    view: { left: 0, top: 0, right: 640, bottom: 480 },
  };
}

it.each([
  { gesture: "shift-click", selected: ["model", "track"] },
  { gesture: "tap while selecting several", selected: ["model", "track"] },
  { gesture: "tap while selecting several behind a put-down", selected: ["track"] },
  { gesture: "double click", selected: ["track", "track", "track"] },
] as const)(
  "keeps what a $gesture selects while a moved selection waits for part shapes",
  async ({ gesture, selected }) => {
    const { editor, backend, container, wires, gate, undoDepth } =
      await sidingWaitingBesideTrack("move");
    const input = container.get(INPUT_CONTROLLER);
    const touch = gesture.startsWith("tap");
    if (touch) input.setSelectingSeveral(true);
    if (gesture.endsWith("put-down")) editor.chooseItem(null);
    backend.aim(3 * STRAIGHT_LDU, 0);
    const pointer = pointerOf(gesture === "shift-click", touch);
    const press = (): void => {
      input.pointerDown(pointer);
      input.pointerUp(pointer, false);
    };
    press();
    if (gesture === "double click") {
      press();
      input.doubleClick(pointer);
    }
    await settle(wires);
    gate.open();
    await until(wires, () => editor.snapshot().history.undoDepth > undoDepth);
    await settle(wires);

    expect(editor.snapshot().selection?.members.map(({ kind }) => kind)).toEqual(selected);
  },
  240_000,
);

it.each([
  { next: "Delete", placements: 0, track: 2 },
  { next: "Clear", placements: 1, track: 3 },
] as const)(
  "applies $next after a shift-click made while a moved selection waits for part shapes",
  async ({ next, placements, track }) => {
    const { editor, backend, container, wires, gate, undoDepth } =
      await sidingWaitingBesideTrack("move");
    const input = container.get(INPUT_CONTROLLER);
    backend.aim(3 * STRAIGHT_LDU, 0);
    const pointer = pointerOf(true, false);
    input.pointerDown(pointer);
    input.pointerUp(pointer, false);
    if (next === "Clear") editor.selectPlacements([]);
    input.keyDown({
      key: "Delete",
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      repeat: false,
      composing: false,
      timeStampMs: 0,
      focus: { kind: "layout" },
    });
    await settle(wires);
    gate.open();
    await until(wires, () => editor.snapshot().history.undoDepth > undoDepth);
    await settle(wires);

    const { selection, placements: left } = editor.snapshot();
    expect({ selected: selection, left, laid: editor.dump().laidTrack.length }).toEqual({
      selected: null,
      left: placements,
      laid: track,
    });
  },
  240_000,
);

const EARLIER_PICKS = {
  "a library model": async ({ editor, wires }: Waiting) => {
    const picked = editor.pickLibraryModel({
      name: "my-brick.ldr",
      bytes: new TextEncoder().encode("1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n"),
    });
    const claim = editor.claimHand();
    expect((await finished(wires, picked)).kind).toBe("added");
    return claim;
  },
  "track and a turn": async ({ editor }: Waiting) => {
    editor.chooseItem(trackToolId("ldraw:74746"));
    editor.rotate(0, 1);
    expect(editor.inputWaiting()).toBe(true);
    return editor.claimHand();
  },
};

it.each(Object.entries(EARLIER_PICKS))(
  "holds a kit asked for after %s while a pasted group still waits",
  async (_name, pickThenClaim) => {
    const waiting = await sidingWaitingBesideTrack("paste");
    const { editor, wires, gate } = waiting;
    const item = editor.snapshot().modelImport?.item ?? "";
    const shards = worldShards([{ ref: item, color: 0, x: 0, z: 0, yPlates: 0, rot: 0 }], []);
    const claim = await pickThenClaim(waiting);
    const issues = await finished(wires, editor.holdKit("Kit", { shards, builders: [] }, claim));
    gate.open();
    await until(wires, () => editor.snapshot().gesture?.kind === "paste");
    await settle(wires);
    const { activeItem, gesture } = editor.snapshot();

    expect({ issues, activeItem, carried: gesture?.kind ?? null }).toEqual({
      issues: [],
      activeItem: null,
      carried: "paste",
    });
  },
  120_000,
);

it("holds kits asked for while a pasted group waits in turn, before what the builder does after them", async () => {
  const { editor, wires, gate, undoDepth } = await sidingWaitingBesideTrack("paste");
  const item = editor.snapshot().modelImport?.item ?? "";
  const shards = worldShards([{ ref: item, color: 0, x: 0, z: 0, yPlates: 0, rot: 0 }], []);
  const hold = (name: string) =>
    finished(wires, editor.holdKit(name, { shards, builders: [] }, editor.claimHand()));
  const issues = [...(await hold("First")), ...(await hold("Second"))];
  editor.chooseItem(null);
  gate.open();
  await until(wires, () => editor.snapshot().history.undoDepth > undoDepth);
  await settle(wires);
  const { activeItem, gesture } = editor.snapshot();

  expect({ issues, activeItem, carried: gesture?.kind ?? null }).toEqual({
    issues: [],
    activeItem: null,
    carried: null,
  });
}, 60_000);

it("keeps the cue of a failed import, and of a newer pick, when a handoff waits behind a pasted group", async () => {
  const cues: unknown[] = [];
  for (const failed of [true, false]) {
    const { editor, wires, gate, undoDepth } = await sidingWaitingBesideTrack("paste");
    if (failed) {
      await finished(
        wires,
        editor.importModelFile({ name: "my-broken.ldr", bytes: new TextEncoder().encode("none") }),
      );
    } else {
      await finished(
        wires,
        editor.pickLibraryModel({
          name: "my-brick.ldr",
          bytes: new TextEncoder().encode("1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n"),
        }),
      );
      editor.loadingPick("Newer");
    }
    gate.open();
    await until(wires, () => editor.snapshot().history.undoDepth > undoDepth);
    await settle(wires);
    cues.push(editor.snapshot().pickCue);
  }

  expect(cues).toEqual([
    { name: "my-broken", failed: true },
    { name: "Newer", failed: false },
  ]);
}, 60_000);
