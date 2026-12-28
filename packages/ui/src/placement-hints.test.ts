import {
  EDITOR,
  EDITOR_CAMERA,
  HOTBAR,
  OUTCOMES,
  mainThreadModules,
  TRAIN_PLAY,
  type CatalogItemView,
  type EditorActionId,
  type EditorSnapshot,
  type HoverRefusalHit,
  type IEditor,
  type IToolTips,
  type PlacementHover,
  type PlaySnapshot,
  type ShellMode,
} from "@brr/client";
import { act, cleanup, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement, Fragment } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PlacementToolbar } from "./editor-panels.tsx";
import { PlacementChip } from "./placement-chip.tsx";
import { LAYOUT_ID } from "./skip-links.tsx";
import { HotbarDock, ToolStatus } from "./tool-hud.tsx";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
});

const PENDING_CUE_MS = 150;
const STEADY_SPEECH_MS = 400;
const SWEEP_STEP_MS = 100;
const FINDING_A_FIT = "Finding a fit…";
const TURN_LINE = "Turn it to 90° to snap here";

function refusalOf(hit: HoverRefusalHit | null): string {
  return hit ? `Overlaps ${hit.placed.label.replace(/\.ldr$/u, "")}` : "Nothing here to rest on";
}

const REFUSED: PlacementHover = {
  pose: { x: 0, z: 0, yPlates: 0, rot: 0 },
  accepted: false,
  hit: {
    placed: {
      id: "0:0:1",
      item: "custom:pinned",
      label: "custom-modular-pinned.ldr",
      pose: { x: -320, z: 0, yPlates: 0, rot: 0 },
    },
    part: "ldraw:3867",
    partLabel: "Baseplate 16 x 16",
    wholeModel: false,
    inTheWay: null,
    hasCopies: false,
    cellX: -11,
    cellZ: -8,
    placedBottomLdu: -4,
    placedTopLdu: 0,
    heldBottomLdu: -4,
    heldTopLdu: 0,
  },
  mates: [],
  joints: 0,
  bridges: [],
  lifted: false,
  restsOn: [],
  lifts: [],
  turnBlocksSnap: false,
  turnMates: [],
  turnJoints: 0,
  turnRot: 1,
  mode: "assist",
  magnetised: false,
  magnet: { dxLdu: 0, dzLdu: 0, dyPlates: 0, distanceLdu: 0 },
  assistNeighbourhood: { ldu: 40, cells: 2, plates: 2 },
  settled: true,
  turnSettled: true,
  trackEnds: 0,
  trackJoins: 0,
};

function services(held?: Partial<EditorSnapshot>) {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const editor = container.get(EDITOR);
  if (held) vi.spyOn(editor, "snapshot").mockReturnValue({ ...editor.snapshot(), ...held });
  return {
    editor,
    play: container.get(TRAIN_PLAY).snapshot(),
    hotbar: container.get(HOTBAR),
    outcomes: container.get(OUTCOMES),
    camera: container.get(EDITOR_CAMERA),
  };
}

function placing(
  editor: IEditor,
  placement: Partial<PlacementHover>,
  held: Partial<EditorSnapshot> = {},
  waiting: string | null = null,
): EditorSnapshot {
  const hovered = { ...REFUSED, ...placement };
  return {
    ...editor.snapshot(),
    ...held,
    status: "ready",
    mode: "place",
    hover: {
      x: hovered.pose.x,
      z: hovered.pose.z,
      yPlates: 0,
      onRails: false,
      couples: null,
      refusal: hovered.accepted ? null : refusalOf(hovered.hit),
      cause: null,
      waiting,
      pastStage: false,
      trackRoom: null,
      placement: hovered,
      plan: [],
      streetFacing: null,
      turnOnR: hovered.turnBlocksSnap,
    },
  };
}

const NO_TIPS: IToolTips = {
  subscribe: () => () => undefined,
  shown: () => null,
  enter: () => undefined,
  dismiss: () => undefined,
};

function hintScene(
  first: Partial<PlacementHover> = { settled: false },
  firstWaiting: string | null = null,
) {
  const { editor, play, camera } = services();
  const view = (
    placement: Partial<PlacementHover>,
    held: Partial<EditorSnapshot> = {},
    waiting: string | null = null,
  ) => {
    const snapshot = placing(editor, placement, held, waiting);
    return createElement(
      Fragment,
      null,
      createElement(ToolStatus, {
        snapshot,
        play,
        shellMode: "build",
        toolTips: NO_TIPS,
        welcomeOpen: false,
        camera,
        onTryAgain: () => editor.retryStart(),
        onToggleSeated: () => editor.toggleSeated(),
      }),
      createElement(PlacementChip, { snapshot }),
    );
  };
  const { container, rerender } = render(view(first, {}, firstWaiting));
  const hud = (): HTMLElement => {
    const found = container.querySelector<HTMLElement>(".tool-hud");
    if (!found) throw new Error("the tool hint is not mounted");
    return found;
  };
  const status = (): Element | null => hud().querySelector(".tool-title");
  const chip = (): HTMLElement | null => container.querySelector(".placement-chip");
  const spoken = (which: "verdict" | "turn"): HTMLElement => {
    const found = container.querySelector<HTMLElement>(`[data-speech="${which}"]`);
    if (!found) throw new Error(`the ${which} speech is not mounted`);
    return found;
  };
  const shown = () => ({
    region: `${status()?.getAttribute("role")} ${status()?.getAttribute("aria-live")}`,
    tone: hud().getAttribute("data-tone"),
    detail: hud().querySelector(".tool-detail")?.textContent ?? null,
    chip: chip()?.hidden === false ? (chip()?.textContent ?? null) : null,
    busy: spoken("verdict").getAttribute("aria-busy"),
    said: spoken("verdict").textContent,
  });
  const chipLines = (): string[] =>
    chip()?.hidden === false
      ? [...(chip()?.querySelectorAll(".placement-chip-line") ?? [])].map(
          (line) => line.textContent ?? "",
        )
      : [];
  const show = (
    placement: Partial<PlacementHover>,
    held: Partial<EditorSnapshot> = {},
    waiting: string | null = null,
  ) => rerender(view(placement, held, waiting));
  const verdict = () => {
    const line = chip()?.hidden === false ? chip()?.querySelector(".placement-chip-verdict") : null;
    if (!line) return null;
    return {
      word: line.textContent,
      accepted: line.getAttribute("data-accepted"),
      marked: line.querySelector("svg path") !== null,
    };
  };
  return { shown, show, spoken, chipLines, verdict };
}

function wait(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function changes(node: Element): () => number {
  const observer = new MutationObserver(() => {});
  observer.observe(node, { childList: true, subtree: true, characterData: true });
  return () => observer.takeRecords().length;
}

const LIVE_REGIONS = '[aria-live]:not([aria-live="off"]), [role="status"]:not([aria-live])';

it("shows the keys that work now in Build and in Play and announces only the tool's name, never the keys", () => {
  const { editor, play, camera } = services({ status: "ready" });
  const status = (shellMode: ShellMode, driven: PlaySnapshot) =>
    createElement(ToolStatus, {
      snapshot: editor.snapshot(),
      play: driven,
      shellMode,
      toolTips: NO_TIPS,
      welcomeOpen: false,
      camera,
      onTryAgain: () => editor.retryStart(),
      onToggleSeated: () => editor.toggleSeated(),
    });
  const { container, rerender } = render(status("build", play));
  const read = () => ({
    shown: screen.getAllByRole("listitem").map((hint) => hint.lastElementChild?.textContent),
    announced: [...container.querySelectorAll(LIVE_REGIONS)]
      .map((region) => region.textContent)
      .filter(Boolean),
  });
  const building = read();
  rerender(status("play", { ...play, status: "running", targetLduPerS: 100 }));
  const playing = read();

  expect(building.shown).toContain("find a part");
  expect(playing.shown).toContain("stop");
  expect({ building: building.announced, playing: playing.announced }).toEqual({
    building: ["Select"],
    playing: ["Playing"],
  });
});

it("says nothing while an assist search is unsettled, shows the searching cue only after a beat, then speaks the settled refusal once it holds steady", () => {
  const { shown, show } = hintScene();
  const atOnce = shown();
  wait(PENDING_CUE_MS);
  const afterBeat = shown();
  show({ settled: true });
  const settled = shown();
  wait(STEADY_SPEECH_MS);

  expect({ atOnce, afterBeat, settled, steady: shown() }).toEqual({
    atOnce: {
      region: "status off",
      tone: "place",
      detail: "Magnetic · 0°",
      chip: null,
      busy: "true",
      said: "",
    },
    afterBeat: {
      region: "status off",
      tone: "place",
      detail: "Magnetic · 0°",
      chip: FINDING_A_FIT,
      busy: "true",
      said: "",
    },
    settled: {
      region: "status off",
      tone: "warn",
      detail: "Magnetic · 0°",
      chip: "RefusedOverlaps custom-modular-pinned",
      busy: "false",
      said: "",
    },
    steady: {
      region: "status off",
      tone: "warn",
      detail: "Magnetic · 0°",
      chip: "RefusedOverlaps custom-modular-pinned",
      busy: "false",
      said: "Magnetic, 0°. Refused: Overlaps custom-modular-pinned",
    },
  });
});

it("names the verdict beside the pointer in a word with a tick or a cross, not by colour alone, and names none while it's still looking", () => {
  const { show, verdict } = hintScene({ accepted: true, hit: null, settled: true });
  const fits = verdict();
  show({ settled: true });
  const refused = verdict();
  show({ settled: false });
  const looking = verdict();

  expect({ fits, refused, looking }).toEqual({
    fits: { word: "Fits", accepted: "true", marked: true },
    refused: { word: "Refused", accepted: "false", marked: true },
    looking: null,
  });
});

it("never shows the searching cue for a search that settles within the beat, nor at once when a search comes back to the same pose", () => {
  const { shown, show } = hintScene();
  const cues: Array<string | null> = [];
  wait(PENDING_CUE_MS - 1);
  show({ settled: true });
  wait(PENDING_CUE_MS);
  cues.push(shown().chip, shown().detail);
  show({ settled: false });
  wait(PENDING_CUE_MS);
  show({ settled: true });
  show({ settled: false });
  cues.push(shown().chip, shown().detail);

  expect(cues.filter((cue) => cue?.includes(FINDING_A_FIT))).toEqual([]);
});

it("shows a refusal once, by the pointer, and in the status only while the keyboard cursor aims, since the pointer's chip isn't beside that cursor", () => {
  const { shown, show } = hintScene({ settled: true });
  const byPointer = shown();
  show({ settled: true }, { keyboardCursor: { x: 0, z: 0 } });
  const byCursor = shown();

  expect({ byPointer: byPointer.detail, byCursor: byCursor.detail }).toEqual({
    byPointer: "Magnetic · 0°",
    byCursor: "Magnetic · 0° · Overlaps custom-modular-pinned",
  });
  expect(byPointer.chip).toBe("RefusedOverlaps custom-modular-pinned");
});

it("speaks nothing while the pointer sweeps across models and the verdict where it comes to rest, once", () => {
  const { show, spoken } = hintScene();
  const verdict = spoken("verdict");
  const heard: string[] = [];
  for (let cellX = -11; cellX <= -6; cellX++) {
    const hit = REFUSED.hit
      ? {
          ...REFUSED.hit,
          cellX,
          placed: { ...REFUSED.hit.placed, label: `module-${cellX + 12}.ldr` },
        }
      : null;
    show({ hit, pose: { x: cellX * 20, z: 0, yPlates: 0, rot: 0 } });
    wait(SWEEP_STEP_MS);
    heard.push(verdict.textContent ?? "");
  }
  wait(STEADY_SPEECH_MS);
  heard.push(verdict.textContent ?? "");

  expect(heard.filter((said) => said !== "")).toEqual(["Magnetic, 0°. Refused: Overlaps module-6"]);
});

const SHAPES_WAIT: Partial<PlacementHover> = {
  accepted: false,
  hit: null,
  settled: false,
  turnSettled: false,
};
const WAITING_LINE = "Waiting for part shapes to check Baseplate 32 x 32 against Market Street…";
const QUEUED_LINE = "Queued on Table 1, 4 studs from the left edge and 16 studs from the back edge";
const QUEUED = {
  queuedPlacement: {
    item: "ldraw:3811@2",
    x: -320,
    z: 320,
    rot: 0,
    location: "on Table 1, 4 studs from the left edge and 16 studs from the back edge",
  },
};

function waitingAt(cellX: number, rot: number): Partial<PlacementHover> {
  return { ...SHAPES_WAIT, pose: { x: cellX * 20, z: 0, yPlates: 0, rot } };
}

it("shows a wait on part shapes after a beat, with the ghost's search unspoken, and announces it once however the pointer sweeps or turns", () => {
  const { shown, show, spoken } = hintScene(SHAPES_WAIT, WAITING_LINE);
  const verdictChanges = changes(spoken("verdict"));
  const atOnce = shown();
  wait(PENDING_CUE_MS);
  const afterBeat = shown();
  wait(STEADY_SPEECH_MS);
  const announced = { said: shown().said, changed: verdictChanges() > 0 };
  for (let cellX = 1; cellX <= 5; cellX++) {
    show(waitingAt(cellX, cellX % 4), { ghostRot: cellX % 4 }, WAITING_LINE);
    wait(SWEEP_STEP_MS);
  }
  wait(STEADY_SPEECH_MS);

  expect({ atOnce, afterBeat, announced, changedAgain: verdictChanges() > 0 }).toEqual({
    atOnce: {
      region: "status off",
      tone: "place",
      detail: "Magnetic · 0°",
      chip: null,
      busy: "false",
      said: "",
    },
    afterBeat: {
      region: "status off",
      tone: "place",
      detail: "Magnetic · 0°",
      chip: WAITING_LINE,
      busy: "false",
      said: "",
    },
    announced: { said: WAITING_LINE, changed: true },
    changedAgain: false,
  });
});

it("shows a queued click at once wherever the pointer goes, ahead of the wait once its beat passes, until the queue clears", () => {
  const { show, chipLines } = hintScene(SHAPES_WAIT, WAITING_LINE);
  wait(PENDING_CUE_MS);
  show(SHAPES_WAIT, QUEUED, WAITING_LINE);
  const clicked = chipLines();
  show(waitingAt(1, 0), QUEUED, WAITING_LINE);
  const moved = chipLines();
  wait(PENDING_CUE_MS);
  const movedAfterBeat = chipLines();
  show(waitingAt(1, 0), { queuedPlacement: null }, WAITING_LINE);

  expect({ clicked, moved, movedAfterBeat, cleared: chipLines() }).toEqual({
    clicked: [QUEUED_LINE, WAITING_LINE],
    moved: [QUEUED_LINE],
    movedAfterBeat: [QUEUED_LINE, WAITING_LINE],
    cleared: [WAITING_LINE],
  });
});

it("shows the held item loading at the cursor once its beat passes, and a click queued meanwhile in the same words in the tool hint and the chip", () => {
  const { show, shown, chipLines } = hintScene(SHAPES_WAIT, WAITING_LINE);
  const loading = { activeItem: "ldraw:3811@2", pendingItem: "ldraw:3811@2" };
  show({}, loading);
  const picked = chipLines();
  wait(PENDING_CUE_MS);
  const afterBeat = chipLines();
  show({}, { ...loading, ...QUEUED });

  expect({ picked, afterBeat, detail: shown().detail, chip: chipLines() }).toEqual({
    picked: [],
    afterBeat: ["Loading ldraw:3811@2…"],
    detail: QUEUED_LINE,
    chip: [QUEUED_LINE, "Loading ldraw:3811@2…"],
  });
});

const FITS: Partial<PlacementHover> = { accepted: true, hit: null };

function chipAcrossTheApp(holding: (hover: EditorSnapshot["hover"]) => EditorSnapshot) {
  const { editor } = services();
  const aim = placing(editor, FITS).hover;
  const view = (aimed: boolean) =>
    createElement(
      Fragment,
      null,
      createElement("canvas", { id: LAYOUT_ID }),
      createElement("aside"),
      createElement(PlacementChip, { snapshot: holding(aimed ? aim : null) }),
    );
  const { container, rerender } = render(view(true));
  const pointer = (over: "canvas" | "aside" | "nothing", aimed: boolean): boolean => {
    act(() => {
      if (over === "nothing")
        document.documentElement.dispatchEvent(new MouseEvent("pointerleave"));
      else
        container
          .querySelector(over)
          ?.dispatchEvent(new MouseEvent("pointermove", { bubbles: true }));
    });
    rerender(view(aimed));
    return container.querySelector<HTMLElement>(".placement-chip")?.hidden === false;
  };
  return { editor, pointer };
}

it.each([
  {
    held: "a layout held to be added",
    holding: (editor: IEditor, hover: EditorSnapshot["hover"]): EditorSnapshot => ({
      ...editor.snapshot(),
      status: "ready",
      mode: "select",
      hover,
      gesture: {
        kind: "paste",
        dx: 0,
        dz: 0,
        refusal: null,
        cause: null,
        opensJoins: 0,
        trackJoins: 0,
        placement: null,
        leaves: [],
        mixedRails: null,
        plan: [],
        models: 32,
        pieces: 0,
        trains: 0,
      },
    }),
  },
  {
    held: "a part still loading",
    holding: (editor: IEditor, hover: EditorSnapshot["hover"]): EditorSnapshot => ({
      ...placing(editor, FITS, {
        ...QUEUED,
        activeItem: "ldraw:3811@2",
        pendingItem: "ldraw:3811@2",
      }),
      hover,
    }),
  },
])(
  "shows the card for $held only while the pointer is over the layout or the keyboard aims it",
  ({ holding }) => {
    const { editor } = services();
    const { pointer } = chipAcrossTheApp((hover) => holding(editor, hover));

    expect({
      beforeAnyPointer: pointer("canvas", true),
      overAPanel: pointer("aside", false),
      backOverTheLayout: pointer("canvas", true),
      outsideTheWindow: pointer("nothing", false),
      arrowKeysWhileOutside: pointer("nothing", true),
      arrowKeysWhileOverAPanel: pointer("aside", true),
      backOverTheLayoutUnaimed: pointer("canvas", false),
    }).toEqual({
      beforeAnyPointer: true,
      overAPanel: false,
      backOverTheLayout: true,
      outsideTheWindow: false,
      arrowKeysWhileOutside: true,
      arrowKeysWhileOverAPanel: true,
      backOverTheLayoutUnaimed: true,
    });
  },
);

it.each([
  {
    name: "speaks a late turn hint once for the hover it belongs to, without reading the verdict again",
    steps: [
      { x: 0, turnSettled: false, turnBlocksSnap: false },
      { x: 0, turnSettled: true, turnBlocksSnap: true },
      { x: 0, turnSettled: true, turnBlocksSnap: true },
    ],
    expected: [
      { turn: "", turnChanged: false, verdictChanged: true },
      { turn: TURN_LINE, turnChanged: true, verdictChanged: false },
      { turn: TURN_LINE, turnChanged: false, verdictChanged: false },
    ],
  },
  {
    name: "never speaks the turn hint of a hover the pointer left before it held, and speaks the new hover's own once",
    steps: [
      { x: 0, turnSettled: true, turnBlocksSnap: true, leftAfterMs: SWEEP_STEP_MS },
      { x: 20, turnSettled: false, turnBlocksSnap: false },
      { x: 20, turnSettled: true, turnBlocksSnap: true },
    ],
    expected: [
      { turn: "", turnChanged: false, verdictChanged: false },
      { turn: "", turnChanged: false, verdictChanged: true },
      { turn: TURN_LINE, turnChanged: true, verdictChanged: false },
    ],
  },
  {
    name: "says nothing about turning when the turn probe settles without a snapping turn",
    steps: [
      { x: 0, turnSettled: false, turnBlocksSnap: false },
      { x: 0, turnSettled: true, turnBlocksSnap: false },
    ],
    expected: [
      { turn: "", turnChanged: false, verdictChanged: true },
      { turn: "", turnChanged: false, verdictChanged: false },
    ],
  },
])("$name", ({ steps, expected }) => {
  const { show, spoken } = hintScene();
  const turnChanges = changes(spoken("turn"));
  const verdictChanges = changes(spoken("verdict"));
  const heard = steps.map(({ x, turnSettled, turnBlocksSnap, ...step }) => {
    show({ ...FITS, pose: { x, z: 0, yPlates: 0, rot: 0 }, turnSettled, turnBlocksSnap });
    wait("leftAfterMs" in step ? step.leftAfterMs : STEADY_SPEECH_MS);
    return {
      turn: spoken("turn").textContent,
      turnChanged: turnChanges() > 0,
      verdictChanged: verdictChanges() > 0,
    };
  });

  expect(heard).toEqual(expected);
});

function switchScene(snapshot: (editor: IEditor) => EditorSnapshot, playing = false) {
  const { editor, play } = services();
  const asked: EditorActionId[] = [];
  const shownPlay: PlaySnapshot = playing ? { ...play, status: "running" } : play;
  render(
    createElement(PlacementToolbar, {
      editor,
      snapshot: snapshot(editor),
      play: shownPlay,
      editing: true,
      onEditorAction: (id: EditorActionId) => asked.push(id),
      onShellCommand: () => {},
    }),
  );
  const control = screen.getByRole("switch", { name: "Precise placement" });
  return {
    asked,
    control,
    read: () => ({
      checked: control.getAttribute("aria-checked"),
      description: control.getAttribute("aria-describedby")
        ? (document.getElementById(control.getAttribute("aria-describedby") ?? "")?.textContent ??
          null)
        : null,
      shortcut: control.getAttribute("aria-keyshortcuts"),
      disabled: control.hasAttribute("disabled"),
    }),
  };
}

it("is a switch named Precise placement whose state is the chosen mode, describes a held Alt, toggles on click and rests while a train runs", () => {
  const magnetic = switchScene((editor) => placing(editor, FITS));
  const { asked, control, read } = magnetic;
  const chosen = read();
  act(() => control.click());
  cleanup();
  const held = switchScene((editor) => ({
    ...placing(editor, FITS),
    placementModeOverride: true,
  })).read();
  cleanup();
  const precise = switchScene((editor) => ({
    ...placing(editor, FITS),
    placementMode: "precise",
  })).read();
  cleanup();
  const playing = switchScene((editor) => placing(editor, FITS), true).read();

  expect({ chosen, asked, held, precise, playing }).toEqual({
    chosen: { checked: "false", description: null, shortcut: "a", disabled: false },
    asked: ["toggle-placement-mode"],
    held: {
      checked: "false",
      description: "Temporarily on while Alt is held",
      shortcut: "a",
      disabled: false,
    },
    precise: { checked: "true", description: null, shortcut: "a", disabled: false },
    playing: { checked: "false", description: null, shortcut: "a", disabled: true },
  });
});

function plate(id: string): CatalogItemView {
  return {
    id,
    label: id,
    shortLabel: id,
    group: id,
    groupLabel: id,
    color: null,
    kind: "model",
    parts: 1,
    studsWide: 32,
    studsDeep: 32,
    size: { kind: "field", studs: [32, 32], reachLdu: [640, 640] },
    thumbnail: null,
    aliases: [],
    elements: [],
    displayColor: false,
    draggable: true,
    toggleable: false,
    listedUnder: null,
    customParts: 0,
    shelf: null,
  };
}

function pinButton(label: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name: `Pin ${label}` });
}

function pinShown(label: string) {
  const button = pinButton(label);
  const { title, disabled } = button;
  return { title, disabled, pinned: button.getAttribute("aria-pressed") };
}

it("offers no pin a full hotbar would refuse, says one of the five pins isn't in this world, and offers it again once a pin here is taken off", () => {
  const pins = ["Road", "Park", "Yard", "Pier", "Mine from another world"];
  localStorage.setItem(
    "brr.hotbar",
    JSON.stringify({
      version: 1,
      clock: 6,
      slots: [...pins, "Tree"].map((item, at) => ({
        item,
        pick: item,
        lastUsed: at + 1,
        pinned: item !== "Tree",
      })),
    }),
  );
  const { editor, hotbar, outcomes } = services({
    status: "ready",
    catalog: ["Road", "Park", "Yard", "Pier", "Tree"].map(plate),
  });
  render(
    createElement(HotbarDock, {
      thumbnails: null,
      editor,
      snapshot: editor.snapshot(),
      hotbar,
      outcomes,
      shellMode: "build",
      driving: null,
    }),
  );

  const full = pinShown("Tree");
  act(() => pinButton("Road").click());
  const freed = pinShown("Tree");
  act(() => pinButton("Tree").click());

  expect({ full, freed, after: pinShown("Tree") }).toEqual({
    full: { title: "5 slots pinned, 1 not in this world", disabled: true, pinned: "false" },
    freed: { title: "Pin Tree", disabled: false, pinned: "false" },
    after: { title: "Unpin Tree", disabled: false, pinned: "true" },
  });
});
