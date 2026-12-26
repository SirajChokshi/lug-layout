import {
  EDITOR,
  mainThreadModules,
  type EditorSnapshot,
  type IStarterWorlds,
  type WelcomeView,
} from "@brr/client";
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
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

function shownStarters(shown: Partial<EditorSnapshot> = {}): IStarterWorlds {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const editor = container.get(EDITOR);
  const snapshot = { ...editor.snapshot(), ...shown };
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
    createElement(WelcomeCard, {
      editor: { snapshot: () => snapshot },
      starters,
      view,
      onImport: () => undefined,
    }),
  );
  return starters;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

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
  ["opens a starter over", true, 1],
  ["keeps", false, 0],
])(
  "%s a world this browser can't store only as the builder answers",
  async (_, replaces, opened) => {
    const confirm = vi.fn<typeof window.confirm>(() => replaces);
    vi.stubGlobal("confirm", confirm);
    const starters = shownStarters(UNSTORED_WORLD);

    await userEvent.click(screen.getByRole("button", { name: /Harbour/u }));

    expect(confirm.mock.calls).toEqual([['Replace unsaved "World 1"?']]);
    expect(starters.open).toHaveBeenCalledTimes(opened);
  },
);

it.each([
  ["a stored world", { ...UNSTORED_WORLD, storageError: null }],
  ["a world with nothing unsaved", { ...UNSTORED_WORLD, unsavedEdits: false }],
])("opens a starter over %s without asking", async (_, shown) => {
  const confirm = vi.fn<typeof window.confirm>(() => false);
  vi.stubGlobal("confirm", confirm);
  const starters = shownStarters(shown);

  await userEvent.click(screen.getByRole("button", { name: /Harbour/u }));

  expect(confirm).not.toHaveBeenCalled();
  expect(starters.open).toHaveBeenCalledWith("harbour");
});
