import { BASE_LAYER_ID } from "@brr/schema/world";
import { isDeepStrictEqual } from "node:util";
import { afterEach, expect, it, vi } from "vitest";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";
import {
  importUsersBricks,
  startAimedEditor,
  type AimedBackend,
} from "./aimed-editor.test-support.ts";
import { lineText, placementFeedback, placementVerdict } from "./placement-feedback.ts";
import { trackToolId } from "./track-edit-session.ts";

const BASEPLATE = "ldraw:3811@2";
const BASEPLATE_NAME = "3811 Baseplate 32 × 32, Green";
const KIOSK_FILE = "town-kiosk.ldr";
const KIOSK_NAME = "town-kiosk";
const KIOSK_BRICKS = [
  "1 15 0 0 0 1 0 0 0 1 0 0 0 1 3031.dat",
  "1 4 -20 -24 -20 1 0 0 0 1 0 0 0 1 3003.dat",
  "1 4 -20 -24 20 1 0 0 0 1 0 0 0 1 3003.dat",
  "1 4 20 -24 -20 1 0 0 0 1 0 0 0 1 3003.dat",
  "1 4 20 -24 20 1 0 0 0 1 0 0 0 1 3003.dat",
];
const STUD_LDU = 20;
const BASEPLATE_LDU = 640;
const KIOSK_X = -160;
const KIOSK_Z = -160;
const KIOSK_PLATES = 4;
const PAST_THE_EDGE_X = -300;
const BESIDE_THE_EDGE_X = -360;
const DRAGGED_ONTO_X = 500;
const TRACK_TOOL = trackToolId("ldraw:74746");
const STRAIGHT_NAME = "Train Track 9V Straight";
const SIDING_FILE = "my-siding.ldr";
const SIDING_NAME = "my-siding";
const SIDING_BRICKS = ["1 72 0 0 0 1 0 0 0 1 0 0 0 1 74746.dat"];
const TRACK_Z = 600;
const TRACK_FROM_X = -400;
const TRACK_STEP_LDU = 100;
const TRACK_STEPS = 8;
const ACROSS_TRACK_X = 100;
const CLEAR_OF_TRACK_Z = -400;
const FAR_AWAY = 2000;
const SHOW_IT = "click its eye in Layers to show it";
const LEAVE_IT = "Ctrl- or Cmd-drag to leave what's on it";
const TIMEOUT_MS = 120_000;
const SETTLE_FRAMES = 40;
const FRAME_MS = 16;
const SHOWN_TIMEOUT_MS = 30_000;

let requested: FrameRequestCallback[] = [];

afterEach(() => {
  vi.unstubAllGlobals();
});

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

async function hold(editor: Editor, backend: AimedBackend, item: string, x: number, z: number) {
  await chosen(editor, item);
  backend.aim(x, z);
  editor.pointerMove(0, 0);
  await settled();
}

async function placeAt(editor: Editor, backend: AimedBackend, item: string, x: number, z: number) {
  await hold(editor, backend, item, x, z);
  editor.click(0, 0, 0);
  await settled();
}

function standing(editor: Editor): ReadonlyArray<string> {
  const { placements } = editor.dump();
  return Array.from(
    placements.x,
    (x, i) => `${x},${placements.z[i]} y${placements.yPlates[i]} layer ${placements.layer[i]}`,
  ).toSorted();
}

function card(editor: Editor): ReadonlyArray<string> {
  const feedback = placementFeedback(editor.snapshot());
  if (feedback === null) return [];
  const verdict = placementVerdict(feedback.tone);
  return [...(verdict ? [verdict.word] : []), ...feedback.lines.map(lineText)];
}

function said(editor: Editor): unknown {
  return editor["outcomes"].latest()?.text;
}

async function kioskOnHiddenAda(kioskX = KIOSK_X) {
  const { editor, backend } = await startFramedEditor();
  const layers = editor["layers"];
  const kiosk = await importUsersBricks(editor, KIOSK_FILE, KIOSK_BRICKS);
  const ada = layers.create("Ada", "parts");
  if (!ada.ok) throw new Error("layer Ada wasn't made");
  await placeAt(editor, backend, BASEPLATE, 0, 0);
  await placeAt(editor, backend, kiosk, kioskX, KIOSK_Z);
  editor.chooseItem(null);
  expect(layers.setActiveLayer(BASE_LAYER_ID)).toEqual([]);
  expect(layers.setVisible(ada.value, false)).toEqual([]);
  await settled();
  const built = standing(editor);
  return { editor, backend, layers, kiosk, ada: ada.value, built };
}

it(
  "tells a builder who holds a baseplate over a table that looks bare that the baseplate in the way is on hidden layer Ada, on the card and when the click is refused, and stops saying so once Ada is shown",
  async () => {
    const { editor, backend, layers, ada, built } = await kioskOnHiddenAda();
    await hold(editor, backend, BASEPLATE, 0, 0);
    const wanted = {
      built: [`${KIOSK_X},${KIOSK_Z} y0 layer ${ada}`, `0,0 y0 layer ${ada}`],
      card: ["Refused", `Overlaps another ${BASEPLATE_NAME} on hidden layer "Ada"`],
      click: {
        tone: "refused",
        headline: "Can't place",
        detail: `overlaps another ${BASEPLATE_NAME} on hidden layer "Ada" · ${SHOW_IT}`,
      },
      renamed: ["Refused", `Overlaps another ${BASEPLATE_NAME} on hidden layer "Grace"`],
      shownAgain: ["Refused", `Overlaps another ${BASEPLATE_NAME}`],
    };
    const held = await shown(() => card(editor), wanted.card);
    editor.click(0, 0, 0);
    const click = await shown(() => said(editor), wanted.click);
    expect(layers.rename(ada, "Grace")).toEqual([]);
    const renamed = await shown(() => card(editor), wanted.renamed);
    expect(layers.setVisible(ada, true)).toEqual([]);
    const shownAgain = await shown(() => card(editor), wanted.shownAgain);
    expect({ built, card: held, click, renamed, shownAgain }).toEqual(wanted);
  },
  TIMEOUT_MS,
);

it(
  "tells a builder whose kiosk lands on a hidden kiosk that what holds it up is on hidden layer Ada, on the card and in the Placed line, so it doesn't just hang over a bare table",
  async () => {
    const { editor, backend, kiosk, ada } = await kioskOnHiddenAda();
    await hold(editor, backend, kiosk, KIOSK_X, KIOSK_Z);
    const wanted = {
      card: [
        "Joins",
        `16 studs of ${KIOSK_FILE} on hidden layer "Ada" hold it`,
        `Lands ${KIOSK_PLATES} plates up on ${KIOSK_FILE} on hidden layer "Ada"`,
      ],
      placed: {
        tone: "done",
        headline: `Placed ${KIOSK_FILE}`,
        detail: `it stands on ${KIOSK_NAME} on hidden layer "Ada" · ${SHOW_IT}`,
      },
      standing: [
        `${KIOSK_X},${KIOSK_Z} y0 layer ${ada}`,
        `${KIOSK_X},${KIOSK_Z} y${KIOSK_PLATES} layer ${BASE_LAYER_ID}`,
        `0,0 y0 layer ${ada}`,
      ],
    };
    const held = await shown(() => card(editor), wanted.card);
    editor.click(0, 0, 0);
    const placed = await shown(() => said(editor), wanted.placed);
    expect({ card: held, placed, standing: standing(editor) }).toEqual(wanted);
  },
  TIMEOUT_MS,
);

it(
  "tells a builder who drags or nudges a baseplate onto a hidden one that the one in the way is on hidden layer Ada, while it is dragged and when the move is refused",
  async () => {
    const { editor, backend } = await kioskOnHiddenAda();
    await placeAt(editor, backend, BASEPLATE, BASEPLATE_LDU, 0);
    editor.chooseItem(null);
    await settled();
    backend.aim(BASEPLATE_LDU, 0);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    await settled();
    const overlap = `${BASEPLATE_NAME}: overlaps ${BASEPLATE_NAME} at stud 0, 0 on hidden layer "Ada"`;
    const refused = { tone: "refused", headline: "Can't move", detail: `${overlap} · ${SHOW_IT}` };
    const wanted = { dragging: overlap, dropped: refused, nudged: refused };
    editor.selectDragStart(0, 0, false);
    backend.aim(DRAGGED_ONTO_X, 0);
    editor.selectDragMove(0, 0);
    const dragging = await shown(() => {
      const gesture = editor.snapshot().gesture;
      return gesture?.kind === "move" ? gesture.refusal : null;
    }, wanted.dragging);
    editor.selectDragEnd(0, 0, 0);
    const dropped = await shown(() => said(editor), wanted.dropped);
    editor["outcomes"].dropShown();
    editor.moveSelectionBy(-STUD_LDU, 0, 0);
    const nudged = await shown(() => said(editor), wanted.nudged);
    expect({ dragging, dropped, nudged }).toEqual(wanted);
  },
  TIMEOUT_MS,
);

it(
  "tells a builder whose kiosk on a nudged baseplate runs into a kiosk on hidden layer Ada both how to show it and how to move the baseplate alone",
  async () => {
    const { editor, backend, kiosk } = await kioskOnHiddenAda(PAST_THE_EDGE_X);
    editor.setPlacementMode("precise");
    await placeAt(editor, backend, BASEPLATE, -BASEPLATE_LDU, FAR_AWAY);
    await placeAt(editor, backend, kiosk, BESIDE_THE_EDGE_X, FAR_AWAY + KIOSK_Z);
    editor.chooseItem(null);
    await settled();
    const built = standing(editor);
    backend.aim(-BASEPLATE_LDU, FAR_AWAY);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    await settled();
    editor.moveSelectionBy(0, -FAR_AWAY, 0);
    const wanted = {
      tone: "refused",
      headline: "Can't move",
      detail: `${KIOSK_NAME}: overlaps ${KIOSK_NAME} at stud ${PAST_THE_EDGE_X / STUD_LDU}, ${KIOSK_Z / STUD_LDU} on hidden layer "Ada" · ${SHOW_IT} or ${LEAVE_IT}`,
    };
    const nudged = await shown(() => said(editor), wanted);
    expect({ nudged, standing: standing(editor) }).toEqual({ nudged: wanted, standing: built });
  },
  TIMEOUT_MS,
);

function layTrackAlongZ(editor: Editor, backend: AimedBackend): void {
  editor.chooseItem(TRACK_TOOL);
  backend.aim(TRACK_FROM_X, TRACK_Z);
  editor.dragStart(0, 0);
  for (let step = 1; step <= TRACK_STEPS; step++) {
    backend.aim(TRACK_FROM_X + TRACK_STEP_LDU * step, TRACK_Z);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
  editor.dropTrackEnd();
  editor.chooseItem(null);
}

it(
  "tells a builder whose own siding would cross track laid on hidden layer Ada that the track is hidden, on the card, the refused click, the drag and the refused move, and stops saying so once Ada is shown",
  async () => {
    const { editor, backend } = await startFramedEditor();
    const layers = editor["layers"];
    const siding = await importUsersBricks(editor, SIDING_FILE, SIDING_BRICKS);
    const ada = layers.create("Ada", "parts");
    if (!ada.ok) throw new Error("layer Ada wasn't made");
    layTrackAlongZ(editor, backend);
    await settled();
    const laidOn = editor.dump().laidTrack.map(({ layer }) => layer);
    expect(layers.setActiveLayer(BASE_LAYER_ID)).toEqual([]);
    expect(layers.setVisible(ada.value, false)).toEqual([]);
    await settled();
    const crosses = `the ${STRAIGHT_NAME} laid there`;
    const hidden = `rosses ${crosses} on hidden layer "Ada"`;
    const wanted = {
      laidOn: [ada.value, ada.value, ada.value],
      card: ["Refused", `C${hidden}`, "track joins at 0 of 2 ends"],
      click: { tone: "refused", headline: "Can't place", detail: `c${hidden} · ${SHOW_IT}` },
      dragging: `${SIDING_NAME}: c${hidden}`,
      dropped: {
        tone: "refused",
        headline: "Can't move",
        detail: `${SIDING_NAME}: c${hidden} · ${SHOW_IT}`,
      },
      shownAgain: ["Refused", `Crosses ${crosses}`, "track joins at 0 of 2 ends"],
    };
    await hold(editor, backend, siding, ACROSS_TRACK_X, TRACK_Z);
    const held = await shown(() => card(editor), wanted.card);
    editor.click(0, 0, 0);
    const click = await shown(() => said(editor), wanted.click);
    await placeAt(editor, backend, siding, 0, CLEAR_OF_TRACK_Z);
    editor.chooseItem(null);
    await settled();
    backend.aim(0, CLEAR_OF_TRACK_Z);
    editor.pointerMove(0, 0);
    editor.click(0, 0, 0);
    await settled();
    editor.selectDragStart(0, 0, false);
    backend.aim(ACROSS_TRACK_X, TRACK_Z);
    editor.selectDragMove(0, 0);
    const dragging = await shown(() => {
      const gesture = editor.snapshot().gesture;
      return gesture?.kind === "move" ? gesture.refusal : null;
    }, wanted.dragging);
    editor.selectDragEnd(0, 0, 0);
    const dropped = await shown(() => said(editor), wanted.dropped);
    expect(layers.setVisible(ada.value, true)).toEqual([]);
    await hold(editor, backend, siding, FAR_AWAY, FAR_AWAY);
    await hold(editor, backend, siding, ACROSS_TRACK_X, TRACK_Z);
    const shownAgain = await shown(() => card(editor), wanted.shownAgain);
    expect({ laidOn, card: held, click, dragging, dropped, shownAgain }).toEqual(wanted);
  },
  TIMEOUT_MS,
);
