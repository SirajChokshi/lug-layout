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

function control(label: string): HTMLInputElement {
  const input = screen.getByLabelText(label);
  if (!(input instanceof HTMLInputElement)) throw new Error(`${label} is not an input`);
  return input;
}

function shownRows(root: HTMLElement): ReadonlyArray<string> {
  return Array.from(root.querySelectorAll("tbody tr"), (row) => {
    const [name, shown, locked, active] = Array.from(row.querySelectorAll("input"));
    const kind = row.querySelector(".layer-kind")?.textContent ?? "";
    const flags = [
      shown?.checked ? "shown" : "hidden",
      locked?.checked ? "locked" : "open",
      ...(active?.checked ? ["adds"] : []),
    ];
    return `${name?.value ?? ""} (${kind}) ${flags.join(" ")}`;
  });
}

function typed(label: string, name: string): HTMLInputElement {
  const input = control(label);
  act(() => input.focus());
  fireEvent.change(input, { target: { value: name } });
  return input;
}

function addLayer(name: string, kind: string): void {
  fireEvent.change(screen.getByLabelText("New layer kind"), { target: { value: kind } });
  fireEvent.change(control("New layer name"), { target: { value: name } });
  fireEvent.submit(screen.getByRole("form", { name: "Add a layer" }));
}

it("lists layers top first, and adds, hides, locks, renames, reorders and picks where new parts go, each edit one undo step", () => {
  const { editor, layers } = services();
  const depth = editor.snapshot().history.undoDepth;
  const { container: root } = render(
    createElement(LayersPanel, {
      layers,
      readOnly: false,
      opening: false,
      open: true,
      onOpenChange: () => undefined,
      revealed: 0,
    }),
  );
  const glance = () => root.querySelector(".layers-glance")?.textContent;
  const opened = shownRows(root);

  addLayer("", "notes");
  addLayer("  Scenery ", "parts");
  const added = shownRows(root);
  fireEvent.click(control("Show Scenery"));
  fireEvent.click(control("Lock Parts"));
  const renamed = control("Name of layer Notes 1");
  fireEvent.change(renamed, { target: { value: "Club areas" } });
  fireEvent.blur(renamed);
  fireEvent.click(screen.getByRole("button", { name: "Move Parts up" }));
  fireEvent.click(control("Add new parts to Parts"));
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
    steps: 6,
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
  const { layers } = services();
  const { container: root } = render(
    createElement(LayersPanel, {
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

  const cancelled = typed("Name of layer Parts", "Track bed");
  fireEvent.keyDown(cancelled, { key: "Escape" });
  const afterEscape = state(cancelled);
  const entered = typed("Name of layer Parts", "Track bed");
  fireEvent.keyDown(entered, { key: "Enter" });
  const afterEnter = state(entered);
  const left = typed("Name of layer Track bed", "Scenery");
  act(() => left.blur());
  const afterLeaving = state(left);

  expect({ afterEscape, afterEnter, afterLeaving }).toEqual({
    afterEscape: { rows: ["Parts (Parts) shown open adds"], renaming: false, steps: 0 },
    afterEnter: { rows: ["Track bed (Parts) shown open adds"], renaming: false, steps: 1 },
    afterLeaving: { rows: ["Scenery (Parts) shown open adds"], renaming: false, steps: 2 },
  });
});
