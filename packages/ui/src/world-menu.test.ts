import {
  EDITOR,
  mainThreadModules,
  OUTCOMES,
  SHOWCASE,
  STARTER_WORLDS,
  type EditorSnapshot,
} from "@brr/client";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { WorldMenu } from "./world-menu.tsx";

afterEach(cleanup);

const UNSTORED =
  "the plan opened, but its model files couldn't be stored on this device (this browser's storage for the site is full), so this world can't reopen with them after a reload. Export the world while this tab holds them.";

const NO_PICKER = {
  pickModels: () => undefined,
  pickLayout: () => undefined,
  pickBlueBrick: () => undefined,
};

function worldMenuServices() {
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
    outcomes: container.get(OUTCOMES),
    showcase: container.get(SHOWCASE),
    starters: container.get(STARTER_WORLDS),
  };
}

it("keeps a world's standing storage warning on the World card beside a newer result, which never replaces it", () => {
  const services = worldMenuServices();
  const { editor, outcomes } = services;
  outcomes.report(
    { name: "Export the world", done: "Exported", object: '"World 1" to World-1.brr.zip' },
    {
      status: "applied",
      changes: [{ kind: "added", subject: { kind: "lug:file", id: "World-1.brr.zip" } }],
      reasons: [],
    },
    "document",
  );

  render(
    createElement(WorldMenu, {
      ...services,
      picker: NO_PICKER,
      snapshot: { ...editor.snapshot(), status: "ready", storageWarnings: [UNSTORED] },
    }),
  );

  expect(screen.getByText('Exported "World 1" to World-1.brr.zip')).toBeTruthy();
  expect(screen.getByText(UNSTORED).getAttribute("data-storage")).toBe("unstored");
  expect(screen.getByRole("group", { name: "World" }).hasAttribute("open")).toBe(true);
});

it("opens the World card while a world opens and closes it again once the open is done, and keeps it open through a later open when the builder opened it", () => {
  const services = worldMenuServices();
  const ready: EditorSnapshot = { ...services.editor.snapshot(), status: "ready" };
  const opening: EditorSnapshot = {
    ...ready,
    openingFile: { file: "club-loop.brr.zip", model: null },
  };
  const menu = (snapshot: EditorSnapshot) =>
    createElement(WorldMenu, { ...services, picker: NO_PICKER, snapshot });

  const { rerender } = render(menu(opening));
  const card = screen.getByRole("group", { name: "World" });
  const whileOpening = card.hasAttribute("open");
  fireEvent(card, new Event("toggle"));
  rerender(menu(ready));
  const afterOpening = card.hasAttribute("open");
  card.setAttribute("open", "");
  fireEvent(card, new Event("toggle"));
  rerender(menu(ready));
  rerender(menu(opening));
  rerender(menu(ready));
  const openedByBuilder = card.hasAttribute("open");

  expect({ whileOpening, afterOpening, openedByBuilder }).toEqual({
    whileOpening: true,
    afterOpening: false,
    openedByBuilder: true,
  });
});
