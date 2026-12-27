import {
  CONFIRMATIONS,
  EDITOR,
  mainThreadModules,
  type EditorSnapshot,
  type IShowcase,
  type PictureStatus,
} from "@brr/client";
import { act, cleanup, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfirmationsContext } from "./confirm-dialog.tsx";
import { WorldTitle } from "./world-title.tsx";

const A_MINUTE_MS = 60_000;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it.each<[string, PictureStatus, boolean]>([
  [
    "a saved picture's name leaves",
    { kind: "saved", fileName: "Club.3d.png", widthPx: 2880, heightPx: 1800 },
    false,
  ],
  ["a failed picture's reason stays", { kind: "failed", reason: "out of memory" }, true],
])("%s the world's title a minute later", (_, picture, stays) => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  const editor = container.get(EDITOR);
  const snapshot: EditorSnapshot = {
    ...editor.snapshot(),
    status: "ready",
    world: {
      id: "w1",
      name: "Club",
      placements: 0,
      track: 0,
      shards: 0,
      save: "saved",
      pinnedBundleVersion: "",
      openMs: 0,
      newerStations: false,
    },
  };
  const state = { on: false, picture };
  const showcase: IShowcase = {
    subscribe: () => () => {},
    snapshot: () => state,
    setOn: () => {},
    savePicture: async () => null,
  };

  render(
    createElement(
      ConfirmationsContext.Provider,
      { value: container.get(CONFIRMATIONS) },
      createElement(WorldTitle, { editor, snapshot, showcase, narrow: false }),
    ),
  );
  const atFirst = screen.queryByRole("status") !== null;
  act(() => vi.advanceTimersByTime(A_MINUTE_MS));

  expect({ atFirst, stays: screen.queryByRole("status") !== null }).toEqual({
    atFirst: true,
    stays,
  });
});
