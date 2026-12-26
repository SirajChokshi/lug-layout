import {
  EDITOR,
  mainThreadModules,
  SHOWCASE,
  STARTER_WORLDS,
  type EditorSnapshot,
} from "@brr/client";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useFileCommands } from "./file-menu.tsx";
import { useModelFilePicker } from "./model-file-picker.tsx";
import { WorldTitle } from "./world-title.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const TRACK_ONLY = { placements: 0, track: 20 } as const;

it("counts a track-only world's track in the Worlds list and the delete question, names each row's buttons after its world, and warns that the browser may clear it", () => {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const editor = container.get(EDITOR);
  const starters = container.get(STARTER_WORLDS);
  const showcase = container.get(SHOWCASE);
  const base = editor.snapshot();
  const snapshot: EditorSnapshot = {
    ...base,
    status: "ready",
    storageError: null,
    storageKept: "best-effort",
    placements: 0,
    world: {
      id: "open",
      name: "Yard",
      ...TRACK_ONLY,
      shards: 1,
      save: "saved",
      pinnedBundleVersion: "",
      openMs: 0,
      newerStations: false,
    },
    worlds: [
      { id: "open", name: "Yard", ...TRACK_ONLY, shards: 1, savedAt: 0 },
      { id: "oval", name: "Oval", ...TRACK_ONLY, shards: 1, savedAt: 0 },
    ],
  };
  const asked = vi.fn<(question: string) => boolean>(() => false);
  vi.stubGlobal("confirm", asked);
  function Shell() {
    const { picker } = useModelFilePicker(editor);
    const { run, elements } = useFileCommands(editor, snapshot, starters, picker);
    return createElement(
      "div",
      null,
      createElement(WorldTitle, { editor, snapshot, showcase, narrow: false }),
      createElement("button", { type: "button", onClick: () => run("open-world") }, "Worlds"),
      elements,
    );
  }
  render(createElement(Shell));
  fireEvent.click(screen.getByRole("button", { name: "Worlds" }));
  fireEvent.click(screen.getByRole("button", { name: "Delete Oval" }));

  expect({
    contents: screen
      .getByRole("button", { name: "Delete Oval" })
      .closest("li")
      ?.querySelector("[data-world-contents]")?.textContent,
    asked: asked.mock.calls.flat(),
    opens: screen.queryByRole("button", { name: "Open Oval" }) !== null,
    warned: screen.queryByText("Browser may clear it") !== null,
  }).toEqual({
    contents: "0 placements · 20 track pieces",
    asked: ['Delete "Oval"? It has 0 placements · 20 track pieces.'],
    opens: true,
    warned: true,
  });
});
