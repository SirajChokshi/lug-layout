import {
  CONFIRMATIONS,
  mainThreadModules,
  type IConfirmations,
  type IStarterWorlds,
  type WelcomeView,
} from "@brr/client";
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ConfirmationsContext } from "./confirm-dialog.tsx";
import { WelcomeCard } from "./welcome-card.tsx";

const view: WelcomeView = {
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
  error: null,
  blockedByUnsaved: null,
};

function confirmations(): IConfirmations {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  return container.get(CONFIRMATIONS);
}

function shownStarters(): IStarterWorlds {
  const starters: IStarterWorlds = {
    view: () => view,
    subscribe: () => () => undefined,
    show: vi.fn<IStarterWorlds["show"]>(),
    dismiss: vi.fn<IStarterWorlds["dismiss"]>(),
    prepare: vi.fn<IStarterWorlds["prepare"]>(),
    open: vi.fn<IStarterWorlds["open"]>(),
    discardUnsavedAndOpen: vi.fn<IStarterWorlds["discardUnsavedAndOpen"]>(),
  };
  render(
    createElement(
      ConfirmationsContext.Provider,
      { value: confirmations() },
      createElement(WelcomeCard, { starters, view, onImport: () => undefined }),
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
