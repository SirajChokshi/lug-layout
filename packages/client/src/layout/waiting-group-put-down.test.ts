import { PART_BUNDLE_LOADER } from "@brr/catalog";
import { worldShards } from "@brr/schema/world";
import { afterEach, expect, it, vi } from "vitest";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { HolePins } from "../edit/hole-pins.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import { WORLD_SESSION } from "../tokens.ts";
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
const HOLED = "my-module-with-holes.ldr";
const HOLED_FILE = [
  `0 ${HOLED}, a user's own module with empty Technic holes at an edge`,
  `0 Name: ${HOLED}`,
  "0 Author: lug-layout test",
  "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
  "1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat",
  "1 0 310 -24 -240 0 0 1 0 1 0 -1 0 0 3701.dat",
  "1 0 310 -24 240 0 0 1 0 1 0 -1 0 0 3701.dat",
  "",
].join("\n");
const HOLED_Z = [0, 1280, 2560, 3840];
const NDC_SPAN_LDU = 4000;
const FIRST_SPOT = [-1920, -640] as const;
const CLICKED_SPOT = [1280, 1920] as const;
const AWAY_SPOT = [-2560, 640] as const;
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

interface Measuring {
  measurePool(): Promise<unknown>;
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

async function sidingWaitingBesideTrack(action: PutDown, archComesWhileHeld = false) {
  const wires: Wire[] = [];
  const { editor, backend, container } = await editorOn(wires);
  const loader = container.get(PART_BUNDLE_LOADER);
  const load = loader.loadPartMesh.bind(loader);
  const { gate, opened } = gated();
  const arch = gated();
  if (!archComesWhileHeld) arch.gate.open();
  vi.spyOn(loader, "loadPartMesh").mockImplementation(async (lod, file, priority) => {
    const mesh = await load(lod, file, priority);
    if (lod === "standard" && file.includes("74746")) await opened;
    if (lod === "standard" && file.includes("3659")) await arch.opened;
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
      await finished(wires, editor.holdKit("My siding", { shards, builders: [] }));
    }
    await at(AWAY_LDU, FAR_LDU);
    await at(0, 0);
    if (archComesWhileHeld) {
      arch.gate.open();
      await new Promise((resolve) => setTimeout(resolve, 50));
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

it("drops a group whose put-down waits for the layout worker when the builder presses Escape or undo or starts a drag or the world turns read-only before the answer", async () => {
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
      seen.push({
        action,
        name,
        waited,
        standing: standing(),
        steps: editor.snapshot().history.undoDepth - undoDepth,
        gesture: editor.snapshot().gesture,
      });
      expected.push({ action, name, waited: true, standing: before, steps: 0, gesture: null });
    }
  }

  expect(seen).toEqual(expected);
}, 240_000);

async function holedKitClickedBeforeItsPins(
  escape: "never" | "before the pins" | "after the pins",
) {
  const { gate, opened } = gated();
  const pins = HolePins.prototype as unknown as Measuring;
  const measure = pins.measurePool;
  vi.spyOn(pins, "measurePool").mockImplementation(async function (this: Measuring) {
    await opened;
    return measure.call(this);
  });
  const wires: Wire[] = [];
  const { editor, backend } = await editorOn(wires);
  await finished(
    wires,
    editor.importModelFile({ name: HOLED, bytes: new TextEncoder().encode(HOLED_FILE) }),
  );
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error("the module didn't import");
  const placed = HOLED_Z.map((z) => ({ ref: item, color: 0, x: 0, z, yPlates: 0, rot: 0 }));
  await finished(
    wires,
    editor.holdKit("My modules", { shards: worldShards(placed, []), builders: [] }),
  );
  backend.aim(0, 0);
  const over = async ([x, z]: readonly [number, number]) => {
    editor.pointerMove(x / NDC_SPAN_LDU, -z / NDC_SPAN_LDU);
    await settle(wires);
  };
  await over(FIRST_SPOT);
  await over(CLICKED_SPOT);
  editor.click(CLICKED_SPOT[0] / NDC_SPAN_LDU, -CLICKED_SPOT[1] / NDC_SPAN_LDU, 0);
  await over(AWAY_SPOT);
  const { x: standingBefore } = editor.dump().placements;
  if (escape === "before the pins") editor.cancelGesture();
  const commit = vi.spyOn(editor as unknown as Committing, "commitGroup");
  const asked = () => commit.mock.results.some(({ type }) => type === "throw");
  gate.open();
  for (let round = 0; !asked() && round < 500; round++) {
    wires[0]?.deliverToWorker();
    wires[0]?.deliverToMain(1);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  const waitedForWorker = asked();
  if (escape === "after the pins") editor.cancelGesture();
  await settle(wires);
  const { history, gesture } = editor.snapshot();
  const { x, z } = editor.dump().placements;
  return {
    standingBefore: standingBefore.length,
    waitedForWorker,
    landed: Array.from(x, (left, k) => `${left} ${z[k]}`),
    steps: history.undoDepth,
    gesture,
  };
}

const KIT_LANDED = {
  standingBefore: 0,
  waitedForWorker: true,
  landed: HOLED_Z.map((z) => `${CLICKED_SPOT[0]} ${z}`),
  steps: 1,
  gesture: null,
};

it.each([
  { escape: "never", left: KIT_LANDED },
  { escape: "after the pins", left: KIT_LANDED },
  {
    escape: "before the pins",
    left: { ...KIT_LANDED, waitedForWorker: false, landed: [], steps: 0 },
  },
] as const)(
  "puts a kit down once, where it was clicked, when the pins for its empty holes load after the click, unless the builder presses Escape while they load: Escape pressed $escape",
  async ({ escape, left }) => {
    expect(await holedKitClickedBeforeItsPins(escape)).toEqual(left);
  },
  240_000,
);
