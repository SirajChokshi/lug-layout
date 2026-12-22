import { EDITOR, LAYER_SERVICE, mainThreadModules } from "@brr/client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { LayersPanel } from "./layers-panel.tsx";

afterEach(cleanup);

function services() {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  return { editor: container.get(EDITOR), layers: container.get(LAYER_SERVICE) };
}

function focusedField(): HTMLInputElement {
  const field = document.activeElement;
  if (!(field instanceof HTMLInputElement)) throw new Error("no name field has focus");
  return field;
}

function shownRows(root: HTMLElement): ReadonlyArray<string> {
  return Array.from(root.querySelectorAll("li.layer-row"), (row) => {
    const name =
      row.querySelector(".layer-name")?.textContent ??
      row.querySelector("input")?.getAttribute("value") ??
      "";
    const kind = row.querySelector(".layer-kind")?.textContent ?? "";
    const [shown, locked] = Array.from(
      row.querySelectorAll(".layer-toggle"),
      (toggle) => toggle.getAttribute("aria-pressed") === "true",
    );
    const flags = [
      shown ? "shown" : "hidden",
      locked ? "locked" : "open",
      ...(row.hasAttribute("data-current") ? ["adds"] : []),
    ];
    return `${name} (${kind}) ${flags.join(" ")}`;
  });
}

function click(name: string): void {
  fireEvent.click(screen.getByRole("button", { name }));
}

function named(name: string, how: "Enter" | "Escape"): HTMLInputElement {
  const field = focusedField();
  fireEvent.change(field, { target: { value: name } });
  fireEvent.keyDown(field, { key: how });
  return field;
}

function offeredForRemoval(): ReadonlyArray<string> | null {
  const select = screen.queryByLabelText("Layer to remove");
  return select instanceof HTMLSelectElement
    ? Array.from(select.options, (option) => option.text)
    : null;
}

function partsLabel(): HTMLElement {
  return screen.getByRole("button", { name: /^Add new parts to/u });
}

function addLayer(kind: string, name: string | null): void {
  click("Add a layer");
  fireEvent.click(screen.getByRole("menuitem", { name: `${kind} layer` }));
  if (name === null) fireEvent.keyDown(focusedField(), { key: "Escape" });
  else named(name, "Enter");
}

it("lists layers top first, and adds, hides, locks, renames, reorders and picks where new parts go, each edit one undo step", () => {
  const { editor, layers } = services();
  const depth = editor.snapshot().history.undoDepth;
  const { container: root } = render(
    createElement(LayersPanel, {
      editor,
      layers,
      readOnly: false,
      opening: false,
      open: true,
      onOpenChange: () => undefined,
      revealed: 0,
    }),
  );
  const glance = () => root.querySelector(".inspector-section-glance")?.textContent;
  const opened = shownRows(root);

  addLayer("Notes", null);
  addLayer("Parts", "Scenery");
  const added = shownRows(root);
  click("Show Scenery");
  click("Lock Parts");
  click("Rename Notes 1");
  named("Club areas", "Enter");
  click("Move Parts up");
  click("Add new parts to Parts");
  const edited = { rows: shownRows(root), glance: glance(), active: layers.activeLayer() };
  const steps = editor.snapshot().history.undoDepth - depth;
  const lastStep = editor.snapshot().history.undoLabel;
  act(() => editor.undo(0));

  expect({ opened, added, edited, steps, lastStep, undone: shownRows(root) }).toEqual({
    opened: ["Parts (Parts) shown open adds"],
    added: [
      "Scenery (Parts) shown open adds",
      "Notes 1 (Notes) shown open",
      "Parts (Parts) shown open",
    ],
    edited: {
      rows: [
        "Scenery (Parts) hidden open",
        "Parts (Parts) shown locked adds",
        "Club areas (Notes) shown open",
      ],
      glance: "3 layers · 1 hidden · 1 locked",
      active: 0,
    },
    steps: 7,
    lastStep: 'reorder layer "Parts"',
    undone: [
      "Scenery (Parts) hidden open",
      "Club areas (Notes) shown open",
      "Parts (Parts) shown locked adds",
    ],
  });
});

it.each([
  {
    holding: "in a tab that holds the world read-only",
    opening: false,
    note: "This world is open in another tab, so its layers can't change here.",
  },
  {
    holding: "while the world is still opening",
    opening: true,
    note: "This world is still opening, so its layers can't change until every model is in.",
  },
])("shows every layer control disabled, and says why, $holding", ({ opening, note }) => {
  const { editor, layers } = services();
  const { container: root } = render(
    createElement(LayersPanel, {
      editor,
      layers,
      readOnly: true,
      opening,
      open: true,
      onOpenChange: () => undefined,
      revealed: 0,
    }),
  );

  expect({
    enabled: Array.from(root.querySelectorAll("input, select, button")).filter(
      (element) =>
        (element instanceof HTMLInputElement ||
          element instanceof HTMLSelectElement ||
          element instanceof HTMLButtonElement) &&
        !element.disabled,
    ).length,
    note: root.querySelector(".layers-note")?.textContent,
  }).toEqual({ enabled: 0, note });
});

it("keeps a layer's name when Escape cancels a rename and leaves the field, and renames it when Enter or leaving the field commits, each commit one undo step", () => {
  const { editor, layers } = services();
  const { container: root } = render(
    createElement(LayersPanel, {
      editor,
      layers,
      readOnly: false,
      opening: false,
      open: true,
      onOpenChange: () => undefined,
      revealed: 0,
    }),
  );
  const depth = editor.snapshot().history.undoDepth;
  const state = (field: HTMLInputElement) => ({
    rows: shownRows(root),
    renaming: document.activeElement === field,
    steps: editor.snapshot().history.undoDepth - depth,
  });

  fireEvent.keyDown(partsLabel(), { key: "F2" });
  const cancelled = named("Track bed", "Escape");
  const afterEscape = {
    ...state(cancelled),
    labelFocused: document.activeElement === partsLabel(),
  };
  fireEvent.keyDown(partsLabel(), { key: "F2" });
  const entered = named("Track bed", "Enter");
  const afterEnter = { ...state(entered), labelFocused: document.activeElement === partsLabel() };
  fireEvent.doubleClick(partsLabel());
  const left = focusedField();
  fireEvent.change(left, { target: { value: "Scenery" } });
  act(() => left.blur());
  const afterLeaving = state(left);

  expect({ afterEscape, afterEnter, afterLeaving }).toEqual({
    afterEscape: {
      rows: ["Parts (Parts) shown open adds"],
      renaming: false,
      steps: 0,
      labelFocused: true,
    },
    afterEnter: {
      rows: ["Track bed (Parts) shown open adds"],
      renaming: false,
      steps: 1,
      labelFocused: true,
    },
    afterLeaving: { rows: ["Scenery (Parts) shown open adds"], renaming: false, steps: 2 },
  });
});

it("ends a rename in progress, keeping the name, when the world turns read-only, and doesn't reopen it when the world can change again", () => {
  const { editor, layers } = services();
  const panel = (readOnly: boolean) =>
    createElement(LayersPanel, {
      editor,
      layers,
      readOnly,
      opening: true,
      open: true,
      onOpenChange: () => undefined,
      revealed: 0,
    });
  const { container: root, rerender } = render(panel(false));
  const depth = editor.snapshot().history.undoDepth;
  fireEvent.keyDown(partsLabel(), { key: "F2" });
  fireEvent.change(focusedField(), { target: { value: "Track bed" } });
  rerender(panel(true));
  const readOnly = { field: root.querySelector("input") !== null, rows: shownRows(root) };
  rerender(panel(false));

  expect({
    readOnly,
    editable: root.querySelector("input") !== null,
    steps: editor.snapshot().history.undoDepth - depth,
  }).toEqual({
    readOnly: { field: false, rows: ["Parts (Parts) shown open adds"] },
    editable: false,
    steps: 0,
  });
});

it("offers no layer to remove until one can go, keeps the base layer and the last notes layer, refuses a locked layer with its reason, and removes an empty one in one undo step", () => {
  const { editor, layers } = services();
  const { container: root } = render(
    createElement(LayersPanel, {
      editor,
      layers,
      readOnly: false,
      opening: false,
      open: true,
      onOpenChange: () => undefined,
      revealed: 0,
    }),
  );
  const none = offeredForRemoval();
  addLayer("Notes", "Notes");
  addLayer("Notes", "Labels");
  addLayer("Parts", "Scenery");
  const choices = offeredForRemoval();
  click("Lock Scenery");
  click("Remove layer");
  const locked = root.querySelector(".layers-issue")?.textContent;
  click("Lock Scenery");
  const beforeRemoval = editor.snapshot().history.undoDepth;
  click("Remove layer");
  const removed = {
    rows: shownRows(root),
    steps: editor.snapshot().history.undoDepth - beforeRemoval,
    issue: root.querySelector(".layers-issue")?.textContent ?? null,
  };
  act(() => editor.undo(0));
  const undone = shownRows(root);
  const removeChoice = screen.getByLabelText("Layer to remove");
  if (!(removeChoice instanceof HTMLSelectElement)) throw new Error("no layer to remove");
  const scenery = layers.table().layers.find((layer) => layer.name === "Scenery")?.id ?? -1;
  fireEvent.change(removeChoice, { target: { value: String(scenery) } });
  act(() => {
    editor.removeLayer(scenery);
  });
  let reusedId = false;
  act(() => {
    const reused = layers.create("Spare", "notes");
    reusedId = reused.ok && reused.value === scenery;
  });
  click("Remove layer");
  const afterReuse = layers.table().layers.map((layer) => layer.name);

  expect({
    none,
    choices,
    locked,
    removed,
    undone,
    reusedId,
    afterReuse,
  }).toEqual({
    reusedId: true,
    afterReuse: ["Parts", "Notes", "Spare"],
    none: null,
    choices: ["Scenery", "Labels", "Notes"],
    locked: '"Scenery": is locked; unlock it before removing it',
    removed: {
      rows: [
        "Labels (Notes) shown open",
        "Notes (Notes) shown open",
        "Parts (Parts) shown open adds",
      ],
      steps: 1,
      issue: null,
    },
    undone: [
      "Scenery (Parts) shown open",
      "Labels (Notes) shown open",
      "Notes (Notes) shown open",
      "Parts (Parts) shown open adds",
    ],
  });
});
