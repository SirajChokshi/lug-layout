import {
  CONTRIBUTOR_ROSTER,
  EDITOR,
  LAYER_SERVICE,
  mainThreadModules,
  TRAIN_PLAY,
  type EditorActionId,
  type EditorSnapshot,
  type IContributorRoster,
  type IEditor,
  type ILayerService,
  type ItemSize,
  type PlaySnapshot,
  type ModelSelectionView,
} from "@brr/client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { PlacementToolbar, SelectionPanel } from "./editor-panels.tsx";

const STUD_LDU = 20;

function studField(wide: number, deep: number): ItemSize {
  return { kind: "field", studs: [wide, deep], reachLdu: [wide * STUD_LDU, deep * STUD_LDU] };
}

afterEach(cleanup);

const EDITING_BUTTONS = [/^Rotate/u, /^Delete/u, /^Undo/u, /^Redo/u];
const PLAY_SAFE_BUTTONS = [/^Draw track/u, /^Select/u, /^Find/u, /^Annotate/u];

const SELECTED: ModelSelectionView = {
  kind: "model",
  item: "ldraw:3811",
  label: "3811 Baseplate 32 x 32",
  yPlates: 0,
  rot: 0,
  box: { minX: 0, minY: 0, minZ: 0, maxX: 640, maxY: 8, maxZ: 640 },
  assembly: null,
};

function services(): {
  readonly editor: IEditor;
  readonly play: PlaySnapshot;
  readonly roster: IContributorRoster;
  readonly layers: ILayerService;
} {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  return {
    editor: container.get(EDITOR),
    play: container.get(TRAIN_PLAY).snapshot(),
    roster: container.get(CONTRIBUTOR_ROSTER),
    layers: container.get(LAYER_SERVICE),
  };
}

function editableSnapshot(editor: IEditor): EditorSnapshot {
  return {
    ...editor.snapshot(),
    status: "ready",
    readOnly: false,
    mode: "place",
    selection: {
      primary: SELECTED,
      members: [SELECTED],
      box: SELECTED.box,
      tally: { models: 1, pieces: 0, trains: 0 },
      groups: [],
      groupIds: [],
      loose: 1,
      movable: true,
      pivotStuds: { x: 0, z: 0 },
      labels: null,
      layer: { kind: "one" as const, layer: 0 },
      size: studField(2, 4),
    },
    history: {
      undo: "place",
      redo: "place",
      undoLabel: "place",
      redoLabel: "place",
      undoTitle: null,
      redoTitle: null,
      undoDepth: 1,
      redoDepth: 1,
    },
    catalog: [
      {
        id: "track:ldraw:74746",
        label: "Track",
        group: "track",
        shortLabel: "Track",
        groupLabel: "Track",
        color: null,
        kind: "track",
        parts: 1,
        studsWide: 0,
        studsDeep: 0,
        size: studField(0, 0),
        thumbnail: null,
        aliases: [],
        elements: [],
        displayColor: false,
        draggable: false,
        toggleable: true,
        listedUnder: null,
        customParts: 0,
        shelf: null,
      },
    ],
    trackTools: [{ item: "track:ldraw:74746", status: "certified", active: true }],
  };
}

function disabledStates(names: ReadonlyArray<RegExp>): ReadonlyArray<boolean> {
  return names.map((name) => {
    const button = screen.getByRole("button", { name });
    return button.hasAttribute("disabled") || button.getAttribute("aria-disabled") === "true";
  });
}

it("disables the toolbar's editing buttons while a train runs, as the keys are", () => {
  const { editor, play } = services();
  const snapshot = editableSnapshot(editor);
  const toolbar = (status: PlaySnapshot["status"]) =>
    createElement(PlacementToolbar, {
      editor,
      snapshot,
      play: { ...play, status },
      editing: true,
      onEditorAction: () => {},
      onShellCommand: () => {},
    });

  const { rerender } = render(toolbar("idle"));
  expect(disabledStates(EDITING_BUTTONS)).toEqual(EDITING_BUTTONS.map(() => false));

  rerender(toolbar("running"));
  expect(disabledStates(EDITING_BUTTONS)).toEqual(EDITING_BUTTONS.map(() => true));
  expect(disabledStates(PLAY_SAFE_BUTTONS)).toEqual(PLAY_SAFE_BUTTONS.map(() => false));
});

function pressEach(names: ReadonlyArray<RegExp>): ReadonlyArray<string> {
  return names.map((name) => {
    const button = screen.getByRole("button", { name });
    fireEvent.click(button);
    if (button.hasAttribute("disabled")) return "can't be focused";
    return button.getAttribute("aria-disabled") === "true" ? "off" : "on";
  });
}

it("turns Delete, Undo and Redo off once they have nothing to do but leaves them focusable, so the one just pressed keeps the keyboard's place and does nothing pressed again", () => {
  const { editor, play } = services();
  const busy = editableSnapshot(editor);
  const actions = [
    vi.spyOn(editor, "deleteSelection").mockReturnValue(),
    vi.spyOn(editor, "undo").mockReturnValue(),
    vi.spyOn(editor, "redo").mockReturnValue(),
  ];
  const toolbar = (snapshot: EditorSnapshot) =>
    createElement(PlacementToolbar, {
      editor,
      snapshot,
      play,
      editing: true,
      onEditorAction: () => {},
      onShellCommand: () => {},
    });
  const { rerender } = render(toolbar(busy));
  const names = [/^Delete/u, /^Undo/u, /^Redo/u];
  const withWork = pressEach(names);
  const history = { ...busy.history, undo: null, redo: null, undoDepth: 0, redoDepth: 0 };
  rerender(toolbar({ ...busy, mode: "select", selection: null, history }));
  const withNone = pressEach(names);

  expect({ withWork, withNone, ran: actions.map(({ mock }) => mock.calls.length) }).toEqual({
    withWork: ["on", "on", "on"],
    withNone: ["off", "off", "off"],
    ran: [1, 1, 1],
  });
});

it("runs the client's draw-track command from the toolbar's draw button", () => {
  const { editor, play } = services();
  const ran: EditorActionId[] = [];
  render(
    createElement(PlacementToolbar, {
      editor,
      snapshot: editableSnapshot(editor),
      play,
      editing: true,
      onEditorAction: (id) => ran.push(id),
      onShellCommand: () => {},
    }),
  );

  fireEvent.click(screen.getByRole("button", { name: /^Draw track/u }));
  expect(ran).toEqual(["draw-track"]);
});

function panelOffers() {
  return {
    fields: ["X studs", "Z studs"].map(
      (label) => !screen.getByLabelText(label).hasAttribute("disabled"),
    ),
    rotations: screen
      .getAllByRole("button", { name: /^(?:\d+°$|Turn)/u })
      .map((button) => !button.hasAttribute("disabled")),
    grouping: Array.from(
      document.querySelectorAll(".inspector-section-actions [data-action]"),
      (button) => button.getAttribute("data-action"),
    ),
  };
}

const DRAGGING = {
  kind: "move" as const,
  dx: 0,
  dz: 0,
  refusal: null,
  cause: null,
  opensJoins: 0,
  trackJoins: 0,
  mixedRails: null,
  placement: null,
  leaves: [],
  plan: [],
  models: 1,
  pieces: 0,
  trains: 0,
};

it("offers the selection panel's position, rotation and grouping only when the arrows could move the selection, not while a train runs, the world is read-only or a drag is in hand, and Group only for two or more parts or groups, Ungroup only for a group", () => {
  const { editor, play, roster, layers } = services();
  const selecting = { ...editableSnapshot(editor), mode: "select" as const };
  const panel = (snapshot: EditorSnapshot, status: PlaySnapshot["status"]) =>
    createElement(SelectionPanel, {
      editor,
      snapshot,
      play: { ...play, status },
      roster,
      layers,
      onEditorAction: () => {},
    });

  const { rerender } = render(panel(selecting, "idle"));
  const editable = panelOffers();
  rerender(panel(selecting, "running"));
  const running = panelOffers();
  rerender(panel({ ...selecting, readOnly: true }, "idle"));
  const readOnly = panelOffers();
  rerender(
    panel(
      {
        ...selecting,
        gesture: DRAGGING,
      },
      "idle",
    ),
  );
  const dragging = panelOffers();
  const grouped = {
    ...selecting,
    selection: {
      primary: SELECTED,
      members: [SELECTED, SELECTED],
      box: SELECTED.box,
      tally: { models: 2, pieces: 0, trains: 0 },
      groups: [],
      groupIds: [],
      loose: 2,
      movable: true,
      pivotStuds: { x: 0, z: 0 },
      labels: null,
      layer: { kind: "one" as const, layer: 0 },
      size: studField(2, 4),
    },
  };
  rerender(panel(grouped, "idle"));
  const group = panelOffers();
  rerender(
    panel(
      {
        ...grouped,
        selection: { ...grouped.selection, groups: ["Group 1"], groupIds: [0], loose: 0 },
      },
      "idle",
    ),
  );
  const oneGroup = panelOffers();
  rerender(
    panel(
      {
        ...grouped,
        gesture: { ...DRAGGING, models: 2 },
      },
      "idle",
    ),
  );
  const groupDragging = panelOffers();

  expect({ editable, running, readOnly, dragging, group, oneGroup, groupDragging }).toEqual({
    editable: {
      fields: [true, true],
      rotations: [true, true, true, true],
      grouping: [],
    },
    running: {
      fields: [false, false],
      rotations: [false, false, false, false],
      grouping: [],
    },
    readOnly: {
      fields: [false, false],
      rotations: [false, false, false, false],
      grouping: [],
    },
    dragging: {
      fields: [false, false],
      rotations: [false, false, false, false],
      grouping: [],
    },
    group: {
      fields: [true, true],
      rotations: [true, true],
      grouping: ["group"],
    },
    oneGroup: {
      fields: [true, true],
      rotations: [true, true],
      grouping: ["ungroup"],
    },
    groupDragging: {
      fields: [false, false],
      rotations: [false, false],
      grouping: [],
    },
  });
});

it("goes on to Owner when Tab leaves a name that was just typed", async () => {
  const { editor, play, roster, layers } = services();
  const snapshot = { ...editableSnapshot(editor), mode: "select" as const };
  const named = (name: string | null) =>
    createElement(SelectionPanel, {
      editor,
      snapshot: {
        ...snapshot,
        selection: snapshot.selection && {
          ...snapshot.selection,
          labels: {
            target: "model",
            name,
            unnamed: "3811 Baseplate 32 x 32",
            owner: null,
            mixedOwners: false,
          },
        },
      },
      play,
      roster,
      layers,
      onEditorAction: () => {},
    });
  const { rerender } = render(named(null));
  vi.spyOn(editor, "labelSelection").mockImplementation(({ name }) =>
    rerender(named(name ?? null)),
  );
  const user = userEvent.setup();

  await user.click(screen.getByRole("textbox", { name: "Name" }));
  await user.keyboard("Front yard");
  await user.tab();

  expect(screen.getByRole("textbox", { name: "Name" })).toHaveProperty("value", "Front yard");
  expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Owner" }));
});

function renderKitForm() {
  const { editor, play, roster, layers } = services();
  render(
    createElement(SelectionPanel, {
      editor,
      snapshot: { ...editableSnapshot(editor), mode: "select" },
      play,
      roster,
      layers,
      onEditorAction: () => {},
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Save as kit…" }));
  return editor;
}

it("closes the kit form on Esc without passing the key to the editor, gives focus back to Save as kit, and opens it next time with no name", () => {
  const reached: string[] = [];
  const onKey = (event: KeyboardEvent): void => {
    reached.push(event.key);
  };
  window.addEventListener("keydown", onKey);
  renderKitForm();
  const typedIn = document.activeElement === screen.getByLabelText("Kit name");
  fireEvent.change(screen.getByLabelText("Kit name"), { target: { value: "Yard" } });
  fireEvent.keyDown(screen.getByLabelText("Kit name"), { key: "Escape" });
  window.removeEventListener("keydown", onKey);
  const formOpen = screen.queryByRole("form", { name: "Save selection as kit" }) !== null;
  const focusBack = document.activeElement === screen.getByRole("button", { name: "Save as kit…" });
  fireEvent.click(screen.getByRole("button", { name: "Save as kit…" }));

  expect({
    typedIn,
    formOpen,
    focusBack,
    reached,
    reopenedName: screen.getByLabelText("Kit name").getAttribute("value"),
  }).toEqual({ typedIn: true, formOpen: false, focusBack: true, reached: [], reopenedName: "" });
});

it("saves a kit once when Save kit is pressed twice while saving, keeps the form open through Esc and Cancel until the save ends, then closes it and gives focus back to Save as kit", async () => {
  const editor = renderKitForm();
  const saved: string[] = [];
  const pending: Array<(file: null) => void> = [];
  vi.spyOn(editor, "saveKit").mockImplementation((name) => {
    saved.push(name);
    return new Promise((resolve) => {
      pending.push(resolve);
    });
  });
  fireEvent.change(screen.getByLabelText("Kit name"), { target: { value: "Yard" } });
  const save = screen.getByRole("button", { name: "Save kit" });
  act(() => save.focus());
  fireEvent.click(save, { detail: 0 });
  fireEvent.click(save, { detail: 0 });
  const whileSaving = save.hasAttribute("disabled");
  fireEvent.keyDown(screen.getByLabelText("Kit name"), { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  const openThroughEscAndCancel =
    screen.queryByRole("form", { name: "Save selection as kit" }) !== null;
  await act(async () => {
    for (const resolve of pending) resolve(null);
  });
  const afterFailure = screen.queryByRole("form", { name: "Save selection as kit" }) !== null;
  vi.spyOn(editor, "saveKit").mockResolvedValue({
    fileName: "Yard.brr.zip",
    bytes: new Uint8Array(),
  });
  act(() => screen.getByRole("button", { name: "Save kit" }).focus());
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save kit" }), { detail: 0 });
  });

  expect({
    saved,
    whileSaving,
    openThroughEscAndCancel,
    afterFailure,
    formOpen: screen.queryByRole("form", { name: "Save selection as kit" }) !== null,
    focusBack: document.activeElement === screen.getByRole("button", { name: "Save as kit…" }),
  }).toEqual({
    saved: ["Yard"],
    whileSaving: true,
    openThroughEscAndCancel: true,
    afterFailure: true,
    formOpen: false,
    focusBack: true,
  });
});
