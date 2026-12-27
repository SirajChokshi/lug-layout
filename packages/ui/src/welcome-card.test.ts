import {
  CONFIRMATIONS,
  EDITOR,
  mainThreadModules,
  type EditorSnapshot,
  type IStarterWorlds,
  type WelcomeView,
} from "@brr/client";
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { Container } from "inversify";
import { createElement, Fragment } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ConfirmHost, ConfirmationsContext } from "./confirm-dialog.tsx";
import { WelcomeCard } from "./welcome-card.tsx";

const emptyView: WelcomeView = {
  open: true,
  shelf: "ready",
  starters: [
    {
      id: "harbour",
      name: "Harbour",
      summary: "A quay with a crane.",
      placements: 3,
      track: 0,
      picture: null,
    },
  ],
  opening: null,
  startingEmpty: false,
  error: null,
  blockedByUnsaved: null,
  tableEmpty: true,
};

const UNSTORED_WORLD: Partial<EditorSnapshot> = {
  storageError: "storage is off",
  unsavedEdits: true,
  world: {
    id: null,
    name: "World 1",
    placements: 0,
    track: 4,
    shards: 1,
    save: "saved",
    pinnedBundleVersion: "1",
    openMs: 0,
    newerStations: false,
  },
};

function shownStarters(
  shown: Partial<EditorSnapshot> = {},
  view: WelcomeView = emptyView,
): IStarterWorlds {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  const editor = container.get(EDITOR);
  const snapshot = { ...editor.snapshot(), ...shown };
  const starters: IStarterWorlds = {
    view: () => view,
    subscribe: () => () => undefined,
    show: vi.fn<IStarterWorlds["show"]>(),
    dismiss: vi.fn<IStarterWorlds["dismiss"]>(),
    prepare: vi.fn<IStarterWorlds["prepare"]>(),
    open: vi.fn<IStarterWorlds["open"]>(),
    startEmpty: vi.fn<IStarterWorlds["startEmpty"]>(),
    discardUnsavedAndOpen: vi.fn<IStarterWorlds["discardUnsavedAndOpen"]>(),
  };
  render(
    createElement(
      ConfirmationsContext.Provider,
      { value: container.get(CONFIRMATIONS) },
      createElement(
        Fragment,
        null,
        createElement(WelcomeCard, {
          editor: { snapshot: () => snapshot },
          starters,
          view,
          onImport: () => undefined,
        }),
        createElement(ConfirmHost),
      ),
    ),
  );
  return starters;
}

afterEach(cleanup);

it.each([
  ["pointed at", (starter: HTMLElement) => userEvent.hover(starter)],
  ["reached by keyboard", () => userEvent.tab()],
])("prepares starters once one is %s, not when the card shows", async (_, reach) => {
  const starters = shownStarters();
  expect(starters.prepare).not.toHaveBeenCalled();

  await reach(screen.getByRole("button", { name: /Harbour/u }));

  expect(starters.prepare).toHaveBeenCalled();
  expect(starters.open).not.toHaveBeenCalled();
});

it.each([
  ["opens a starter over", "Replace", 1],
  ["keeps", "Cancel", 0],
])("%s a world this browser can't store only as the builder answers", async (_, answer, opened) => {
  const starters = shownStarters(UNSTORED_WORLD);

  await userEvent.click(screen.getByRole("button", { name: /Harbour/u }));

  expect(screen.getByRole("alertdialog", { name: 'Replace unsaved "World 1"?' })).toBeTruthy();
  expect(starters.open).not.toHaveBeenCalled();
  screen.getByRole("button", { name: answer }).focus();
  await userEvent.keyboard("{Enter}");
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(starters.open).toHaveBeenCalledTimes(opened);
});

it.each([
  ["a stored world", { ...UNSTORED_WORLD, storageError: null }],
  ["a world with nothing unsaved", { ...UNSTORED_WORLD, unsavedEdits: false }],
])("opens a starter over %s without asking", async (_, shown) => {
  const starters = shownStarters(shown);

  await userEvent.click(screen.getByRole("button", { name: /Harbour/u }));

  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(starters.open).toHaveBeenCalledWith("harbour");
});

it("starts with an empty table over a world that isn't empty, and only closes the card on Close", async () => {
  const starters = shownStarters({}, { ...emptyView, tableEmpty: false });

  await userEvent.click(screen.getByRole("button", { name: "Start with an empty table" }));
  expect(starters.startEmpty).toHaveBeenCalledTimes(1);
  expect(starters.dismiss).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Close Esc" }));
  expect(starters.startEmpty).toHaveBeenCalledTimes(1);
  expect(starters.dismiss).toHaveBeenCalledTimes(1);
});

it("takes no second press of Start with an empty table while the first is making its world", async () => {
  const starters = shownStarters({}, { ...emptyView, tableEmpty: false, startingEmpty: true });

  await userEvent.click(screen.getByRole("button", { name: "Start with an empty table" }));

  expect(starters.startEmpty).not.toHaveBeenCalled();
});
